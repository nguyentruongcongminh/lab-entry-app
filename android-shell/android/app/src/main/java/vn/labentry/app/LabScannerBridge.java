package vn.labentry.app;

import android.Manifest;
import android.app.AlertDialog;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.Matrix;
import android.graphics.Rect;
import android.graphics.RectF;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.text.TextUtils;
import android.util.Base64;
import android.util.Size;
import android.view.GestureDetector;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.ScaleGestureDetector;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.camera.core.Camera;
import androidx.camera.core.CameraSelector;
import androidx.camera.core.FocusMeteringAction;
import androidx.camera.core.ImageAnalysis;
import androidx.camera.core.ImageProxy;
import androidx.camera.core.MeteringPoint;
import androidx.camera.core.Preview;
import androidx.camera.core.ZoomState;
import androidx.camera.core.resolutionselector.ResolutionSelector;
import androidx.camera.core.resolutionselector.ResolutionStrategy;
import androidx.camera.lifecycle.ProcessCameraProvider;
import androidx.camera.view.PreviewView;
import androidx.core.content.ContextCompat;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;

import com.google.common.util.concurrent.ListenableFuture;
import com.google.mlkit.vision.barcode.BarcodeScanner;
import com.google.mlkit.vision.barcode.BarcodeScannerOptions;
import com.google.mlkit.vision.barcode.BarcodeScanning;
import com.google.mlkit.vision.barcode.common.Barcode;
import com.google.mlkit.vision.common.InputImage;
import com.google.mlkit.vision.text.Text;
import com.google.mlkit.vision.text.TextRecognition;
import com.google.mlkit.vision.text.TextRecognizer;
import com.google.mlkit.vision.text.latin.TextRecognizerOptions;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Cầu nối quét mã native (CameraX + Google ML Kit Barcode & Text Recognition v2,
 * chạy 100% offline trên máy) cho vỏ Android của LabEntry.
 * Phía web gọi window.LabScannerNative.open(json) / close() / setPaused(bool) /
 * setStatus(...) / captureNow(); native trả sự kiện qua window.__labNativeScanEvent(json).
 */
public class LabScannerBridge {
    private final MainActivity activity;
    private final ExecutorService cameraExecutor = Executors.newSingleThreadExecutor();
    private final Object mlLock = new Object();

    private BarcodeScanner barcodeScannerWith39;
    private BarcodeScanner barcodeScannerNo39;
    private TextRecognizer textRecognizer;

    private FrameLayout rootOverlay;
    private PreviewView previewView;
    private ScannerOverlayView overlayView;
    private TextView titleView;
    private TextView typeView;
    private TextView statusView;
    private Button switchTypeBtn;
    private Button listBtn;
    private AlertDialog activeTypeDialog;
    private Button torchBtn;
    private Button zoomBtn;
    private Button captureBtn;
    private LinearLayout topBar;
    private LinearLayout toolsRow;
    private LinearLayout bottomBar;

    private ProcessCameraProvider cameraProvider;
    private Camera activeCamera;

    private volatile boolean open = false;
    private volatile boolean paused = false;
    private volatile boolean destroyed = false;
    private volatile boolean pickerOpen = false;
    private volatile boolean allowCode39 = true;
    private volatile boolean pendingCapture = false;
    private volatile boolean resetConsensusFlag = false;

    private final AtomicBoolean liveBusy = new AtomicBoolean(false);
    private final AtomicBoolean captureInFlight = new AtomicBoolean(false);
    private long lastLiveMs = 0L;

    /* Bộ đệm đồng thuận đa khung hình chạy trên cameraExecutor */
    private String consCode = "";
    private final List<Long> consHits = new ArrayList<>();
    private String lastDeliveredCode = "";
    private long lastDeliveredMs = 0L;

    private boolean torchOn = false;
    private int zoomStepIdx = 0;
    private final float[] zoomSteps = new float[]{1.0f, 1.5f, 2.0f};

    private String pendingOptionsJson = "{}";
    private String curMode = "receive";
    private String curTitle = "Quét mã mẫu";
    private String curTypeId = "";
    private String curTypeLabel = "";
    private boolean canSwitchType = false;
    private boolean showListBtn = true;
    private final List<String> typeIds = new ArrayList<>();
    private final List<String> typeNames = new ArrayList<>();
    private int curCount = 0;

    public LabScannerBridge(MainActivity activity) {
        this.activity = activity;
    }

    @JavascriptInterface
    public boolean isAvailable() {
        return !destroyed;
    }

    public boolean isOpen() {
        return open && !paused;
    }

    @JavascriptInterface
    public String open(String optionsJson) {
        if (destroyed) return "ERR";
        pendingOptionsJson = optionsJson != null ? optionsJson : "{}";
        if (activity.checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            activity.requestCameraForScanner();
            return "PENDING_PERM";
        }
        activity.runOnUiThread(() -> openInternal(pendingOptionsJson));
        return "OK";
    }

    public void onCameraPermissionResult(boolean granted) {
        if (destroyed) return;
        if (granted) {
            activity.runOnUiThread(() -> openInternal(pendingOptionsJson));
        } else {
            JSONObject ev = new JSONObject();
            try {
                ev.put("type", "perm-denied");
            } catch (Exception ignored) {}
            emitEvent(ev);
        }
    }

    @JavascriptInterface
    public void close() {
        activity.runOnUiThread(this::closeInternal);
    }

    public void closeFromBackPress() {
        activity.runOnUiThread(() -> {
            closeInternal();
            JSONObject ev = new JSONObject();
            try { ev.put("type", "closed"); } catch (Exception ignored) {}
            emitEvent(ev);
        });
    }

    public boolean handleBackPress() {
        if (!open) return false;
        if (paused) {
            JSONObject ev = new JSONObject();
            try { ev.put("type", "back-while-paused"); } catch (Exception ignored) {}
            emitEvent(ev);
            return true;
        }
        closeFromBackPress();
        return true;
    }

    @JavascriptInterface
    public void setPaused(boolean pause) {
        this.paused = pause;
        this.resetConsensusFlag = true;
        activity.runOnUiThread(() -> {
            if (rootOverlay == null) return;
            if (open) {
                rootOverlay.setVisibility(pause ? View.GONE : View.VISIBLE);
                if (!pause) {
                    applyCurrentOverlayInsets(null);
                    ViewCompat.requestApplyInsets(rootOverlay);
                }
            }
        });
    }

    @JavascriptInterface
    public void setStatus(String msg, String kind, int count, String typeLabel) {
        curCount = count;
        if (typeLabel != null) curTypeLabel = typeLabel;
        activity.runOnUiThread(() -> {
            if (listBtn != null) listBtn.setText(formatListBtnText(curCount));
            if (typeView != null) {
                typeView.setText(curTypeLabel);
                typeView.setVisibility(curTypeLabel.isEmpty() ? View.GONE : View.VISIBLE);
            }
            if (statusView != null && msg != null) {
                statusView.setText(msg);
                if ("ok".equals(kind)) {
                    statusView.setTextColor(0xFF4ADE80);
                    statusView.setBackground(makeRoundedBg(0xCC14532D, dp(10)));
                } else if ("err".equals(kind)) {
                    statusView.setTextColor(0xFFFCA5A5);
                    statusView.setBackground(makeRoundedBg(0xCC7F1D1D, dp(10)));
                } else {
                    statusView.setTextColor(0xFFE2E8F0);
                    statusView.setBackground(makeRoundedBg(0xCC1E293B, dp(10)));
                }
            }
        });
    }

    @JavascriptInterface
    public void captureNow() {
        if (!open || paused || destroyed || pickerOpen) return;
        if (captureInFlight.get()) return;
        pendingCapture = true;
        activity.runOnUiThread(() -> {
            if (statusView != null) {
                statusView.setText("Đang chụp & nhận dạng (ML Kit)...");
                statusView.setTextColor(0xFF93C5FD);
                statusView.setBackground(makeRoundedBg(0xCC1E293B, dp(10)));
            }
        });
    }

    private BarcodeScanner getBarcodeScanner() {
        synchronized (mlLock) {
            if (allowCode39) {
                if (barcodeScannerWith39 == null) {
                    BarcodeScannerOptions opts = new BarcodeScannerOptions.Builder()
                            .setBarcodeFormats(
                                    Barcode.FORMAT_CODE_128,
                                    Barcode.FORMAT_QR_CODE,
                                    Barcode.FORMAT_CODE_39,
                                    Barcode.FORMAT_EAN_13,
                                    Barcode.FORMAT_EAN_8)
                            .build();
                    barcodeScannerWith39 = BarcodeScanning.getClient(opts);
                }
                return barcodeScannerWith39;
            }
            if (barcodeScannerNo39 == null) {
                BarcodeScannerOptions opts = new BarcodeScannerOptions.Builder()
                        .setBarcodeFormats(
                                Barcode.FORMAT_CODE_128,
                                Barcode.FORMAT_QR_CODE,
                                Barcode.FORMAT_EAN_13,
                                Barcode.FORMAT_EAN_8)
                        .build();
                barcodeScannerNo39 = BarcodeScanning.getClient(opts);
            }
            return barcodeScannerNo39;
        }
    }

    private TextRecognizer getTextRecognizer() {
        synchronized (mlLock) {
            if (textRecognizer == null) {
                textRecognizer = TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS);
            }
            return textRecognizer;
        }
    }

    private void openInternal(String json) {
        typeIds.clear();
        typeNames.clear();
        curMode = "receive";
        curTypeId = "";
        canSwitchType = false;
        showListBtn = true;
        try {
            JSONObject obj = new JSONObject(json);
            curMode = obj.optString("mode", "receive");
            curTitle = obj.optString("title", "Quét mã mẫu");
            curTypeId = obj.optString("typeId", "");
            curTypeLabel = obj.optString("typeLabel", "");
            canSwitchType = obj.optBoolean("canSwitchType", false);
            boolean defaultList = !("single".equals(curMode) || "find".equals(curMode));
            showListBtn = obj.optBoolean("showList", defaultList);
            allowCode39 = obj.optBoolean("allowCode39", true);
            curCount = obj.optInt("count", 0);
            JSONArray typesArr = obj.optJSONArray("types");
            if (typesArr != null) {
                for (int i = 0; i < typesArr.length(); i++) {
                    JSONObject t = typesArr.optJSONObject(i);
                    if (t == null) continue;
                    String id = t.optString("id", "").trim();
                    String name = t.optString("name", "").trim();
                    if (id.isEmpty()) continue;
                    typeIds.add(id);
                    typeNames.add(name.isEmpty() ? id : name);
                }
            }
        } catch (Exception ignored) {}

        ensureOverlay();
        if (activeTypeDialog != null) {
            try { activeTypeDialog.dismiss(); } catch (Exception ignored) {}
            activeTypeDialog = null;
        }
        pickerOpen = false;
        open = true;
        paused = false;
        pendingCapture = false;
        resetConsensusFlag = true;
        lastDeliveredCode = "";
        lastDeliveredMs = 0L;
        torchOn = false;
        zoomStepIdx = 0;

        if (titleView != null) titleView.setText(curTitle);
        if (typeView != null) {
            typeView.setText(curTypeLabel);
            typeView.setVisibility(curTypeLabel.isEmpty() ? View.GONE : View.VISIBLE);
        }
        if (switchTypeBtn != null) {
            switchTypeBtn.setVisibility((canSwitchType && typeIds.size() > 1) ? View.VISIBLE : View.GONE);
        }
        if (listBtn != null) {
            listBtn.setText(formatListBtnText(curCount));
            listBtn.setVisibility(showListBtn ? View.VISIBLE : View.GONE);
        }
        if (statusView != null) {
            statusView.setText("Đưa mã vạch vào khung hoặc bấm Chụp để đọc chữ/mã");
            statusView.setTextColor(0xFFE2E8F0);
            statusView.setBackground(makeRoundedBg(0xCC1E293B, dp(10)));
        }
        if (zoomBtn != null) zoomBtn.setText("1×");
        if (torchBtn != null) {
            torchBtn.setText("🔦 Đèn");
            torchBtn.setBackground(makeRoundedBg(0xB30F172A, dp(18)));
            torchBtn.setTextColor(0xFFF1F5F9);
        }

        rootOverlay.setVisibility(View.VISIBLE);
        applyCurrentOverlayInsets(null);
        ViewCompat.requestApplyInsets(rootOverlay);
        rootOverlay.post(() -> {
            if (!destroyed && rootOverlay != null) {
                applyCurrentOverlayInsets(null);
                ViewCompat.requestApplyInsets(rootOverlay);
            }
        });
        startCameraX();
    }

    private void closeInternal() {
        open = false;
        paused = false;
        pickerOpen = false;
        pendingCapture = false;
        torchOn = false;
        if (activeTypeDialog != null) {
            try { activeTypeDialog.dismiss(); } catch (Exception ignored) {}
            activeTypeDialog = null;
        }
        if (activeCamera != null) {
            try {
                activeCamera.getCameraControl().enableTorch(false);
            } catch (Exception ignored) {}
            activeCamera = null;
        }
        if (cameraProvider != null) {
            try {
                cameraProvider.unbindAll();
            } catch (Exception ignored) {}
        }
        if (rootOverlay != null) {
            rootOverlay.setVisibility(View.GONE);
        }
    }

    private void ensureOverlay() {
        if (rootOverlay != null) return;
        ViewGroup content = activity.findViewById(android.R.id.content);
        rootOverlay = new FrameLayout(activity);
        rootOverlay.setLayoutParams(new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        rootOverlay.setBackgroundColor(0xFF000000);
        rootOverlay.setClickable(true);
        rootOverlay.setFocusable(true);

        previewView = new PreviewView(activity);
        previewView.setLayoutParams(new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        previewView.setImplementationMode(PreviewView.ImplementationMode.COMPATIBLE);
        previewView.setScaleType(PreviewView.ScaleType.FILL_CENTER);
        rootOverlay.addView(previewView);

        overlayView = new ScannerOverlayView(activity);
        overlayView.setLayoutParams(new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setupTouchGestures(overlayView);
        rootOverlay.addView(overlayView);

        /* Thanh trên: Tiêu đề + Loại XN + nút Đổi loại + nút Đóng */
        topBar = new LinearLayout(activity);
        topBar.setOrientation(LinearLayout.HORIZONTAL);
        topBar.setGravity(Gravity.CENTER_VERTICAL);
        topBar.setBackgroundColor(0xCC0F172A);
        topBar.setPadding(dp(14), dp(10), dp(14), dp(10));
        FrameLayout.LayoutParams topLp = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.TOP);
        rootOverlay.addView(topBar, topLp);

        LinearLayout titleBox = new LinearLayout(activity);
        titleBox.setOrientation(LinearLayout.VERTICAL);
        LinearLayout.LayoutParams tbLp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        titleView = new TextView(activity);
        titleView.setTextColor(0xFFFFFFFF);
        titleView.setTextSize(17f);
        titleView.setTypeface(Typeface.DEFAULT_BOLD);
        titleView.setSingleLine(true);
        titleView.setEllipsize(TextUtils.TruncateAt.END);
        typeView = new TextView(activity);
        typeView.setTextColor(0xFF38BDF8);
        typeView.setTextSize(13f);
        typeView.setSingleLine(true);
        typeView.setEllipsize(TextUtils.TruncateAt.END);
        titleBox.addView(titleView);
        titleBox.addView(typeView);
        topBar.addView(titleBox, tbLp);

        switchTypeBtn = makePillButton("Đổi loại", 0xFF1E293B, 0xFFE2E8F0);
        switchTypeBtn.setOnClickListener(v -> showTypePickerDialog());
        LinearLayout.LayoutParams minLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, dp(36));
        minLp.setMarginEnd(dp(8));
        topBar.addView(switchTypeBtn, minLp);

        Button closeBtn = makePillButton("✕", 0xFF334155, 0xFFFFFFFF);
        closeBtn.setOnClickListener(v -> {
            closeInternal();
            JSONObject ev = new JSONObject();
            try { ev.put("type", "closed"); } catch (Exception ignored) {}
            emitEvent(ev);
        });
        LinearLayout.LayoutParams clLp = new LinearLayout.LayoutParams(dp(40), dp(36));
        topBar.addView(closeBtn, clLp);

        /* Thanh dưới: trạng thái, nút đèn/zoom nổi ngay trên bảng dưới, nút Chụp ML Kit + Dừng */
        LinearLayout bottomWrap = new LinearLayout(activity);
        bottomWrap.setOrientation(LinearLayout.VERTICAL);
        FrameLayout.LayoutParams botLp = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM);
        rootOverlay.addView(bottomWrap, botLp);

        toolsRow = new LinearLayout(activity);
        toolsRow.setOrientation(LinearLayout.HORIZONTAL);
        toolsRow.setGravity(Gravity.END);
        toolsRow.setPadding(dp(14), dp(6), dp(14), dp(10));

        torchBtn = makePillButton("🔦 Đèn", 0xB30F172A, 0xFFF1F5F9);
        torchBtn.setOnClickListener(v -> toggleTorch());
        LinearLayout.LayoutParams tLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, dp(36));
        tLp.setMarginEnd(dp(8));
        toolsRow.addView(torchBtn, tLp);

        zoomBtn = makePillButton("1×", 0xB30F172A, 0xFFF1F5F9);
        zoomBtn.setOnClickListener(v -> cycleZoom());
        toolsRow.addView(zoomBtn, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, dp(36)));
        bottomWrap.addView(toolsRow);

        bottomBar = new LinearLayout(activity);
        bottomBar.setOrientation(LinearLayout.VERTICAL);
        bottomBar.setBackgroundColor(0xEB0F172A);
        bottomBar.setPadding(dp(14), dp(12), dp(14), dp(14));
        bottomWrap.addView(bottomBar);

        statusView = new TextView(activity);
        statusView.setTextColor(0xFFE2E8F0);
        statusView.setTextSize(14f);
        statusView.setPadding(dp(12), dp(8), dp(12), dp(8));
        statusView.setBackground(makeRoundedBg(0xCC1E293B, dp(10)));
        bottomBar.addView(statusView, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        listBtn = new Button(activity);
        listBtn.setAllCaps(false);
        listBtn.setTextSize(14f);
        listBtn.setTypeface(Typeface.DEFAULT_BOLD);
        listBtn.setTextColor(0xFFE0F2FE);
        GradientDrawable listBg = makeRoundedBg(0xFF1E293B, dp(10));
        listBg.setStroke(dp(1), 0xFF38BDF8);
        listBtn.setBackground(listBg);
        listBtn.setGravity(Gravity.CENTER_VERTICAL | Gravity.START);
        listBtn.setPadding(dp(14), 0, dp(14), 0);
        listBtn.setMinHeight(0);
        listBtn.setMinimumHeight(0);
        listBtn.setOnClickListener(v -> {
            if (!open || paused || destroyed || pickerOpen) return;
            setPaused(true);
            JSONObject ev = new JSONObject();
            try { ev.put("type", "open-list"); } catch (Exception ignored) {}
            emitEvent(ev);
        });
        LinearLayout.LayoutParams cntLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(42));
        cntLp.topMargin = dp(8);
        cntLp.bottomMargin = dp(10);
        bottomBar.addView(listBtn, cntLp);

        LinearLayout btnRow = new LinearLayout(activity);
        btnRow.setOrientation(LinearLayout.HORIZONTAL);
        captureBtn = makeActionButton("🎯 Chụp đọc chữ & mã", 0xFF1E88E5, 0xFFFFFFFF);
        captureBtn.setOnClickListener(v -> captureNow());
        LinearLayout.LayoutParams capLp = new LinearLayout.LayoutParams(0, dp(48), 1.6f);
        capLp.setMarginEnd(dp(8));
        btnRow.addView(captureBtn, capLp);

        Button stopBtn = makeActionButton("■ Dừng", 0xFFDC2626, 0xFFFFFFFF);
        stopBtn.setOnClickListener(v -> {
            closeInternal();
            JSONObject ev = new JSONObject();
            try { ev.put("type", "closed"); } catch (Exception ignored) {}
            emitEvent(ev);
        });
        btnRow.addView(stopBtn, new LinearLayout.LayoutParams(0, dp(48), 1f));
        bottomBar.addView(btnRow);

        /* Tôn trọng thanh trạng thái, phần khuyết màn hình và thanh điều hướng/cử chỉ (Android 15 edge-to-edge) */
        ViewCompat.setOnApplyWindowInsetsListener(rootOverlay, (v, insets) -> {
            applyCurrentOverlayInsets(insets);
            return insets;
        });
        rootOverlay.addOnAttachStateChangeListener(new View.OnAttachStateChangeListener() {
            @Override
            public void onViewAttachedToWindow(View v) {
                applyCurrentOverlayInsets(null);
                ViewCompat.requestApplyInsets(v);
            }

            @Override
            public void onViewDetachedFromWindow(View v) {}
        });

        content.addView(rootOverlay);
        applyCurrentOverlayInsets(null);
        ViewCompat.requestApplyInsets(rootOverlay);
        rootOverlay.post(() -> {
            if (!destroyed && rootOverlay != null) {
                applyCurrentOverlayInsets(null);
                ViewCompat.requestApplyInsets(rootOverlay);
            }
        });
    }

    private void applyOverlayBarInsets(int top, int bottom, int left, int right) {
        if (topBar != null) {
            topBar.setPadding(dp(14) + left, dp(10) + top, dp(14) + right, dp(10));
        }
        if (toolsRow != null) {
            toolsRow.setPadding(dp(14) + left, dp(6), dp(14) + right, dp(10));
        }
        if (bottomBar != null) {
            bottomBar.setPadding(dp(14) + left, dp(12), dp(14) + right, dp(14) + bottom);
        }
    }

    private Insets computeContentOverlapInsets() {
        View decor = activity.getWindow() != null ? activity.getWindow().getDecorView() : null;
        ViewGroup content = activity.findViewById(android.R.id.content);
        WindowInsetsCompat rootInsets = decor != null ? ViewCompat.getRootWindowInsets(decor) : null;
        if (rootInsets == null && content != null) rootInsets = ViewCompat.getRootWindowInsets(content);
        if (rootInsets == null) return Insets.NONE;
        Insets sys = rootInsets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
        if (decor != null && content != null
                && decor.getWidth() > 0 && decor.getHeight() > 0
                && content.getWidth() > 0 && content.getHeight() > 0) {
            int[] dLoc = new int[2];
            int[] cLoc = new int[2];
            decor.getLocationOnScreen(dLoc);
            content.getLocationOnScreen(cLoc);
            int topGap = Math.max(0, cLoc[1] - dLoc[1]);
            int bottomGap = Math.max(0, (dLoc[1] + decor.getHeight()) - (cLoc[1] + content.getHeight()));
            int leftGap = Math.max(0, cLoc[0] - dLoc[0]);
            int rightGap = Math.max(0, (dLoc[0] + decor.getWidth()) - (cLoc[0] + content.getWidth()));
            return Insets.of(
                    Math.max(0, sys.left - leftGap),
                    Math.max(0, sys.top - topGap),
                    Math.max(0, sys.right - rightGap),
                    Math.max(0, sys.bottom - bottomGap)
            );
        }
        return sys;
    }

    private void applyCurrentOverlayInsets(WindowInsetsCompat dispatched) {
        Insets disp = dispatched != null
                ? dispatched.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout())
                : Insets.NONE;
        Insets overlap = computeContentOverlapInsets();
        applyOverlayBarInsets(
                Math.max(disp.top, overlap.top),
                Math.max(disp.bottom, overlap.bottom),
                Math.max(disp.left, overlap.left),
                Math.max(disp.right, overlap.right)
        );
    }

    private void setupTouchGestures(View touchTarget) {
        ScaleGestureDetector scaleDetector = new ScaleGestureDetector(activity,
                new ScaleGestureDetector.SimpleOnScaleGestureListener() {
                    @Override
                    public boolean onScale(ScaleGestureDetector detector) {
                        if (activeCamera == null) return false;
                        ZoomState zs = activeCamera.getCameraInfo().getZoomState().getValue();
                        if (zs == null) return false;
                        float next = zs.getZoomRatio() * detector.getScaleFactor();
                        float clamped = Math.max(zs.getMinZoomRatio(), Math.min(zs.getMaxZoomRatio(), next));
                        activeCamera.getCameraControl().setZoomRatio(clamped);
                        updateZoomButtonText(clamped);
                        return true;
                    }
                });

        GestureDetector tapDetector = new GestureDetector(activity,
                new GestureDetector.SimpleOnGestureListener() {
                    @Override
                    public boolean onSingleTapUp(MotionEvent e) {
                        if (activeCamera == null || previewView == null) return false;
                        MeteringPoint pt = previewView.getMeteringPointFactory().createPoint(e.getX(), e.getY());
                        FocusMeteringAction action = new FocusMeteringAction.Builder(pt).build();
                        activeCamera.getCameraControl().startFocusAndMetering(action);
                        if (overlayView != null) overlayView.showFocusRing(e.getX(), e.getY());
                        return true;
                    }
                });

        touchTarget.setOnTouchListener((v, event) -> {
            scaleDetector.onTouchEvent(event);
            if (!scaleDetector.isInProgress()) tapDetector.onTouchEvent(event);
            return true;
        });
    }

    private void startCameraX() {
        ListenableFuture<ProcessCameraProvider> future = ProcessCameraProvider.getInstance(activity);
        future.addListener(() -> {
            if (destroyed || !open) return;
            try {
                cameraProvider = future.get();
                bindCameraUseCases();
            } catch (Exception e) {
                closeInternal();
                JSONObject ev = new JSONObject();
                try {
                    ev.put("type", "native-error");
                    ev.put("message", e != null && e.getMessage() != null ? e.getMessage() : "camera-error");
                } catch (Exception ignored) {}
                emitEvent(ev);
            }
        }, ContextCompat.getMainExecutor(activity));
    }

    private void bindCameraUseCases() {
        if (cameraProvider == null || !open || destroyed) return;
        cameraProvider.unbindAll();

        ResolutionSelector resSelector = new ResolutionSelector.Builder()
                .setResolutionStrategy(new ResolutionStrategy(
                        new Size(1280, 720),
                        ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER))
                .build();

        Preview preview = new Preview.Builder()
                .setResolutionSelector(resSelector)
                .build();
        preview.setSurfaceProvider(previewView.getSurfaceProvider());

        ImageAnalysis analysis = new ImageAnalysis.Builder()
                .setResolutionSelector(resSelector)
                .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                .setOutputImageFormat(ImageAnalysis.OUTPUT_IMAGE_FORMAT_RGBA_8888)
                .build();
        analysis.setAnalyzer(cameraExecutor, this::analyzeFrame);

        activeCamera = cameraProvider.bindToLifecycle(
                activity, CameraSelector.DEFAULT_BACK_CAMERA, preview, analysis);

        boolean hasFlash = activeCamera.getCameraInfo().hasFlashUnit();
        if (torchBtn != null) torchBtn.setVisibility(hasFlash ? View.VISIBLE : View.GONE);
    }

    private void toggleTorch() {
        if (activeCamera == null || !activeCamera.getCameraInfo().hasFlashUnit()) return;
        torchOn = !torchOn;
        activeCamera.getCameraControl().enableTorch(torchOn);
        if (torchBtn != null) {
            torchBtn.setBackground(makeRoundedBg(torchOn ? 0xFFEAB308 : 0xB30F172A, dp(18)));
            torchBtn.setTextColor(torchOn ? 0xFF0F172A : 0xFFF1F5F9);
        }
    }

    private void cycleZoom() {
        if (activeCamera == null) return;
        ZoomState zs = activeCamera.getCameraInfo().getZoomState().getValue();
        float maxZoom = zs != null ? zs.getMaxZoomRatio() : 1.0f;
        zoomStepIdx = (zoomStepIdx + 1) % zoomSteps.length;
        float target = Math.min(maxZoom, zoomSteps[zoomStepIdx]);
        activeCamera.getCameraControl().setZoomRatio(target);
        updateZoomButtonText(target);
    }

    private void updateZoomButtonText(float z) {
        if (zoomBtn == null) return;
        if (Math.abs(z - Math.round(z)) < 0.08f) {
            zoomBtn.setText(Math.round(z) + "×");
        } else {
            zoomBtn.setText(String.format(java.util.Locale.US, "%.1f×", z));
        }
    }

    private String formatListBtnText(int count) {
        if ("tray".equals(curMode)) {
            return "📋 Danh sách đã cắm (" + count + ")  ›";
        }
        return "📋 Danh sách đã quét (" + count + ")  ›";
    }

    private void showTypePickerDialog() {
        activity.runOnUiThread(() -> {
            if (!open || paused || destroyed || typeIds.isEmpty()) return;
            if (activeTypeDialog != null) {
                try { activeTypeDialog.dismiss(); } catch (Exception ignored) {}
                activeTypeDialog = null;
            }
            int checked = -1;
            for (int i = 0; i < typeIds.size(); i++) {
                if (typeIds.get(i).equals(curTypeId)) {
                    checked = i;
                    break;
                }
            }
            CharSequence[] labels = typeNames.toArray(new CharSequence[0]);
            pickerOpen = true;
            resetConsensusFlag = true;
            AlertDialog.Builder builder = new AlertDialog.Builder(
                    activity, android.R.style.Theme_DeviceDefault_Dialog_Alert);
            builder.setTitle("Chọn loại xét nghiệm");
            builder.setSingleChoiceItems(labels, checked, (dialog, which) -> {
                if (which >= 0 && which < typeIds.size()) {
                    curTypeId = typeIds.get(which);
                    curTypeLabel = typeNames.get(which);
                    resetConsensusFlag = true;
                    if (typeView != null) {
                        typeView.setText(curTypeLabel);
                        typeView.setVisibility(curTypeLabel.isEmpty() ? View.GONE : View.VISIBLE);
                    }
                    JSONObject ev = new JSONObject();
                    try {
                        ev.put("type", "select-type");
                        ev.put("typeId", curTypeId);
                        ev.put("typeName", curTypeLabel);
                    } catch (Exception ignored) {}
                    emitEvent(ev);
                }
                dialog.dismiss();
            });
            builder.setNegativeButton("Đóng", null);
            builder.setOnDismissListener(dialog -> {
                pickerOpen = false;
                activeTypeDialog = null;
            });
            activeTypeDialog = builder.show();
        });
    }

    private void analyzeFrame(ImageProxy imageProxy) {
        if (!open || paused || destroyed || pickerOpen) {
            imageProxy.close();
            return;
        }
        if (resetConsensusFlag) {
            resetConsensusFlag = false;
            consCode = "";
            consHits.clear();
            lastDeliveredCode = "";
            lastDeliveredMs = 0L;
        }

        boolean doCapture = pendingCapture;
        if (doCapture) {
            if (!captureInFlight.compareAndSet(false, true)) {
                imageProxy.close();
                return;
            }
            pendingCapture = false;
            Bitmap upright = extractUprightBitmap(imageProxy);
            imageProxy.close();
            if (upright == null) {
                captureInFlight.set(false);
                return;
            }
            runCapturePipeline(upright);
            return;
        }

        long now = System.currentTimeMillis();
        if (captureInFlight.get() || (now - lastLiveMs < 110L) || !liveBusy.compareAndSet(false, true)) {
            imageProxy.close();
            return;
        }
        lastLiveMs = now;

        Bitmap upright = extractUprightBitmap(imageProxy);
        imageProxy.close();
        if (upright == null) {
            liveBusy.set(false);
            return;
        }

        InputImage input = InputImage.fromBitmap(upright, 0);
        getBarcodeScanner().process(input)
                .addOnSuccessListener(cameraExecutor, barcodes -> {
                    try {
                        handleLiveBarcodes(barcodes, upright);
                    } finally {
                        liveBusy.set(false);
                    }
                })
                .addOnFailureListener(cameraExecutor, e -> liveBusy.set(false));
    }

    private void handleLiveBarcodes(List<Barcode> barcodes, Bitmap upright) {
        if (!open || paused || destroyed || pickerOpen || barcodes == null || barcodes.isEmpty()) {
            consCode = "";
            consHits.clear();
            return;
        }
        int imgW = upright.getWidth();
        int imgH = upright.getHeight();
        Barcode picked = null;
        for (Barcode bc : barcodes) {
            String raw = bc.getRawValue();
            if (raw == null || raw.trim().isEmpty()) continue;
            Rect box = bc.getBoundingBox();
            if (box != null && imgW > 0 && imgH > 0) {
                float cx = (box.left + box.right) / (2f * imgW);
                float cy = (box.top + box.bottom) / (2f * imgH);
                if (cx < 0.05f || cx > 0.95f || cy < 0.08f || cy > 0.92f) continue;
            }
            picked = bc;
            break;
        }
        if (picked == null) {
            consCode = "";
            consHits.clear();
            return;
        }
        String code = picked.getRawValue().trim();
        int fmt = picked.getFormat();
        String fmtName = formatName(fmt);
        int need = (fmt == Barcode.FORMAT_CODE_39 || fmt == Barcode.FORMAT_ITF || fmt == Barcode.FORMAT_CODABAR) ? 3 : 2;
        long winMs = need >= 3 ? 1200L : 900L;
        long now = System.currentTimeMillis();

        if (!code.equalsIgnoreCase(consCode)) {
            consCode = code;
            consHits.clear();
            consHits.add(now);
            return;
        }
        for (int i = consHits.size() - 1; i >= 0; i--) {
            if (now - consHits.get(i) > winMs) consHits.remove(i);
        }
        consHits.add(now);
        if (consHits.size() < need) return;
        consHits.clear();

        if (code.equalsIgnoreCase(lastDeliveredCode) && (now - lastDeliveredMs < 2500L)) return;
        lastDeliveredCode = code;
        lastDeliveredMs = now;

        Bitmap reticleBmp = cropReticleBitmap(upright);
        String cropBase64 = bitmapToJpegDataUrl(reticleBmp, 480, 76);
        JSONObject ev = new JSONObject();
        try {
            ev.put("type", "barcode");
            ev.put("code", code);
            ev.put("format", fmtName);
            ev.put("cropBase64", cropBase64);
        } catch (Exception ignored) {}
        emitEvent(ev);
    }

    private void runCapturePipeline(Bitmap upright) {
        Bitmap reticle = cropReticleBitmap(upright);
        Bitmap reticle90 = rotateBitmap(reticle, 90f);
        Bitmap wide = cropCenterFraction(upright, 0.82f);
        String cropBase64 = bitmapToJpegDataUrl(reticle, 560, 80);

        List<Bitmap> candidates = new ArrayList<>();
        candidates.add(reticle);
        candidates.add(reticle90);
        candidates.add(wide);

        detectBarcodeCascade(candidates, 0, (bCode, bFmt) ->
                detectTextCascade(candidates, 0, (ocrText, ocrLines) -> {
                    captureInFlight.set(false);
                    if (!open || destroyed) return;
                    JSONObject ev = new JSONObject();
                    try {
                        ev.put("type", "capture");
                        ev.put("barcode", bCode != null ? bCode : "");
                        ev.put("format", bFmt != null ? bFmt : "");
                        ev.put("ocrText", ocrText != null ? ocrText : "");
                        JSONArray arr = new JSONArray();
                        if (ocrLines != null) {
                            for (String s : ocrLines) arr.put(s);
                        }
                        ev.put("ocrLines", arr);
                        ev.put("cropBase64", cropBase64);
                    } catch (Exception ignored) {}
                    emitEvent(ev);
                }));
    }

    private interface BarcodeCallback {
        void onDone(String code, String format);
    }

    private interface TextCallback {
        void onDone(String fullText, List<String> orderedLines);
    }

    private void detectBarcodeCascade(List<Bitmap> bmps, int idx, BarcodeCallback cb) {
        if (destroyed || !open || idx >= bmps.size()) {
            cb.onDone("", "");
            return;
        }
        Bitmap b = bmps.get(idx);
        if (b == null) {
            detectBarcodeCascade(bmps, idx + 1, cb);
            return;
        }
        getBarcodeScanner().process(InputImage.fromBitmap(b, 0))
                .addOnSuccessListener(cameraExecutor, list -> {
                    if (list != null) {
                        for (Barcode bc : list) {
                            String raw = bc.getRawValue();
                            if (raw != null && !raw.trim().isEmpty()) {
                                cb.onDone(raw.trim(), formatName(bc.getFormat()));
                                return;
                            }
                        }
                    }
                    detectBarcodeCascade(bmps, idx + 1, cb);
                })
                .addOnFailureListener(cameraExecutor, e -> detectBarcodeCascade(bmps, idx + 1, cb));
    }

    private void detectTextCascade(List<Bitmap> bmps, int idx, TextCallback cb) {
        if (destroyed || !open || idx >= bmps.size()) {
            cb.onDone("", Collections.emptyList());
            return;
        }
        Bitmap b = bmps.get(idx);
        if (b == null) {
            detectTextCascade(bmps, idx + 1, cb);
            return;
        }
        getTextRecognizer().process(InputImage.fromBitmap(b, 0))
                .addOnSuccessListener(cameraExecutor, visionText -> {
                    List<String> lines = extractOrderedLines(visionText, b.getWidth(), b.getHeight());
                    String joined = TextUtils.join("\n", lines);
                    if (!joined.trim().isEmpty() || idx + 1 >= bmps.size()) {
                        cb.onDone(joined, lines);
                    } else {
                        detectTextCascade(bmps, idx + 1, cb);
                    }
                })
                .addOnFailureListener(cameraExecutor, e -> detectTextCascade(bmps, idx + 1, cb));
    }

    private List<String> extractOrderedLines(Text visionText, int w, int h) {
        List<Text.Line> allLines = new ArrayList<>();
        if (visionText != null) {
            for (Text.TextBlock block : visionText.getTextBlocks()) {
                allLines.addAll(block.getLines());
            }
        }
        float cx = w / 2f;
        float cy = h / 2f;
        Collections.sort(allLines, new Comparator<Text.Line>() {
            @Override
            public int compare(Text.Line a, Text.Line b) {
                return Double.compare(lineDistSq(a, cx, cy), lineDistSq(b, cx, cy));
            }
        });
        List<String> out = new ArrayList<>();
        for (Text.Line l : allLines) {
            String t = l.getText();
            if (t != null && !t.trim().isEmpty()) out.add(t.trim());
        }
        return out;
    }

    private double lineDistSq(Text.Line l, float cx, float cy) {
        Rect r = l.getBoundingBox();
        if (r == null) return Double.MAX_VALUE;
        double dx = (r.left + r.right) * 0.5 - cx;
        double dy = (r.top + r.bottom) * 0.5 - cy;
        return dx * dx + dy * dy;
    }

    private Bitmap extractUprightBitmap(ImageProxy proxy) {
        try {
            Bitmap raw = proxy.toBitmap();
            int deg = proxy.getImageInfo().getRotationDegrees();
            if (deg == 0) return raw;
            return rotateBitmap(raw, deg);
        } catch (Exception e) {
            return null;
        }
    }

    private Bitmap rotateBitmap(Bitmap src, float deg) {
        if (src == null) return null;
        if (deg == 0f) return src;
        Matrix m = new Matrix();
        m.postRotate(deg);
        return Bitmap.createBitmap(src, 0, 0, src.getWidth(), src.getHeight(), m, true);
    }

    private Bitmap cropReticleBitmap(Bitmap upright) {
        if (upright == null) return null;
        int bmpW = upright.getWidth();
        int bmpH = upright.getHeight();
        RectF norm = overlayView != null ? overlayView.getReticleNormalizedRect()
                : new RectF(0.06f, 0.36f, 0.94f, 0.58f);

        int viewW = previewView != null ? previewView.getWidth() : 0;
        int viewH = previewView != null ? previewView.getHeight() : 0;

        float visX = 0f, visY = 0f, visW = bmpW, visH = bmpH;
        if (viewW > 0 && viewH > 0) {
            float imgAR = (float) bmpW / bmpH;
            float viewAR = (float) viewW / viewH;
            if (imgAR > viewAR) {
                visW = bmpH * viewAR;
                visX = (bmpW - visW) / 2f;
            } else if (imgAR < viewAR) {
                visH = bmpW / viewAR;
                visY = (bmpH - visH) / 2f;
            }
        }
        int sx = Math.max(0, (int) Math.floor(visX + visW * norm.left));
        int sy = Math.max(0, (int) Math.floor(visY + visH * norm.top));
        int ex = Math.min(bmpW, (int) Math.ceil(visX + visW * norm.right));
        int ey = Math.min(bmpH, (int) Math.ceil(visY + visH * norm.bottom));
        int cw = Math.max(16, ex - sx);
        int ch = Math.max(16, ey - sy);
        if (sx + cw > bmpW) cw = bmpW - sx;
        if (sy + ch > bmpH) ch = bmpH - sy;
        return Bitmap.createBitmap(upright, sx, sy, cw, ch);
    }

    private Bitmap cropCenterFraction(Bitmap src, float frac) {
        if (src == null) return null;
        int w = src.getWidth();
        int h = src.getHeight();
        int cw = Math.max(32, Math.round(w * frac));
        int ch = Math.max(32, Math.round(h * frac));
        int sx = Math.max(0, (w - cw) / 2);
        int sy = Math.max(0, (h - ch) / 2);
        return Bitmap.createBitmap(src, sx, sy, cw, ch);
    }

    private String bitmapToJpegDataUrl(Bitmap bmp, int maxW, int quality) {
        if (bmp == null) return "";
        try {
            Bitmap target = bmp;
            if (bmp.getWidth() > maxW) {
                int newH = Math.max(1, Math.round((float) bmp.getHeight() * maxW / bmp.getWidth()));
                target = Bitmap.createScaledBitmap(bmp, maxW, newH, true);
            }
            ByteArrayOutputStream baos = new ByteArrayOutputStream();
            target.compress(Bitmap.CompressFormat.JPEG, quality, baos);
            return "data:image/jpeg;base64," + Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP);
        } catch (Exception e) {
            return "";
        }
    }

    private String formatName(int fmt) {
        if (fmt == Barcode.FORMAT_CODE_128) return "code_128";
        if (fmt == Barcode.FORMAT_QR_CODE) return "qr_code";
        if (fmt == Barcode.FORMAT_CODE_39) return "code_39";
        if (fmt == Barcode.FORMAT_EAN_13) return "ean_13";
        if (fmt == Barcode.FORMAT_EAN_8) return "ean_8";
        return "";
    }

    private void emitEvent(JSONObject payload) {
        if (destroyed) return;
        String arg = JSONObject.quote(payload.toString());
        activity.runOnUiThread(() -> {
            if (destroyed || activity.getBridge() == null) return;
            WebView wv = activity.getBridge().getWebView();
            if (wv != null) {
                wv.evaluateJavascript("window.__labNativeScanEvent && window.__labNativeScanEvent(" + arg + ")", null);
            }
        });
    }

    private Button makePillButton(String text, int bg, int fg) {
        Button b = new Button(activity);
        b.setText(text);
        b.setAllCaps(false);
        b.setTextSize(13f);
        b.setTextColor(fg);
        b.setBackground(makeRoundedBg(bg, dp(18)));
        b.setPadding(dp(12), 0, dp(12), 0);
        b.setMinHeight(0);
        b.setMinimumHeight(0);
        b.setMinWidth(0);
        b.setMinimumWidth(0);
        return b;
    }

    private Button makeActionButton(String text, int bg, int fg) {
        Button b = new Button(activity);
        b.setText(text);
        b.setAllCaps(false);
        b.setTextSize(15f);
        b.setTypeface(Typeface.DEFAULT_BOLD);
        b.setTextColor(fg);
        b.setBackground(makeRoundedBg(bg, dp(10)));
        b.setPadding(dp(10), 0, dp(10), 0);
        return b;
    }

    private GradientDrawable makeRoundedBg(int color, int radiusPx) {
        GradientDrawable d = new GradientDrawable();
        d.setColor(color);
        d.setCornerRadius(radiusPx);
        return d;
    }

    private int dp(int v) {
        return Math.round(v * activity.getResources().getDisplayMetrics().density);
    }

    public void shutdown() {
        destroyed = true;
        open = false;
        paused = false;
        pickerOpen = false;
        if (activeTypeDialog != null) {
            activity.runOnUiThread(() -> {
                if (activeTypeDialog != null) {
                    try { activeTypeDialog.dismiss(); } catch (Exception ignored) {}
                    activeTypeDialog = null;
                }
            });
        }
        if (cameraProvider != null) {
            try { cameraProvider.unbindAll(); } catch (Exception ignored) {}
        }
        synchronized (mlLock) {
            if (barcodeScannerWith39 != null) {
                try { barcodeScannerWith39.close(); } catch (Exception ignored) {}
                barcodeScannerWith39 = null;
            }
            if (barcodeScannerNo39 != null) {
                try { barcodeScannerNo39.close(); } catch (Exception ignored) {}
                barcodeScannerNo39 = null;
            }
            if (textRecognizer != null) {
                try { textRecognizer.close(); } catch (Exception ignored) {}
                textRecognizer = null;
            }
        }
        cameraExecutor.shutdownNow();
    }
}
