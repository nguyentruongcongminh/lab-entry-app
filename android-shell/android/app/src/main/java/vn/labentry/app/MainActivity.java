package vn.labentry.app;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import android.webkit.WebView;

import androidx.activity.OnBackPressedCallback;

import com.getcapacitor.BridgeActivity;

import org.json.JSONObject;

public class MainActivity extends BridgeActivity {
    private static volatile boolean foreground = false;
    private static String pendingAlarmTapJson = "";
    private LabTtsBridge ttsBridge;
    private LabSttBridge sttBridge;
    private LabScannerBridge scannerBridge;

    public static boolean isForeground() {
        return foreground;
    }

    public static synchronized String consumePendingAlarmTap() {
        String out = pendingAlarmTapJson == null ? "" : pendingAlarmTapJson;
        pendingAlarmTapJson = "";
        return out;
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        LabAlarmReceiver.ensureChannel(this);
        ttsBridge = new LabTtsBridge(this);
        sttBridge = new LabSttBridge(this);
        scannerBridge = new LabScannerBridge(this);
        /* Gắn cầu nối báo thức native vào WebView: phía web (LabEntry v46) chỉ gọi
           window.LabAlarmNative khi tồn tại — trên trình duyệt thường không có gì thay đổi.
           Phía web tự đồng bộ lại ở nhiều thời điểm (khởi động, bấm giờ, lưu form,
           quay lại app) nên kể cả khi cầu nối gắn xong sau lúc trang bắt đầu tải,
           báo thức vẫn khớp đúng trong cùng phiên. */
        if (getBridge() != null && getBridge().getWebView() != null) {
            WebView webView = getBridge().getWebView();
            ttsBridge.setWebView(webView);
            sttBridge.setWebView(webView);
            webView.addJavascriptInterface(new LabAlarmBridge(this), "LabAlarmNative");
            /* Cầu nối ghi file (v52, F28): xuất sao lưu/CSV/nhắc Lịch ghi thẳng
               vào thư mục Tải xuống — WebView tự nó nuốt mất tải file blob */
            webView.addJavascriptInterface(new LabFileBridge(this), "LabFileNative");
            /* Cầu nối đọc thành tiếng native (v123/v124): WebView Android thiếu speechSynthesis ổn định */
            webView.addJavascriptInterface(ttsBridge, "LabTtsNative");
            /* Cầu nối nhận dạng giọng nói native (v131): điều khiển & nhập kết quả bằng giọng nói */
            webView.addJavascriptInterface(sttBridge, "LabSttNative");
            /* Cầu nối quét CameraX + ML Kit offline (v124): quét mã vạch & chữ trên mẫu chính xác */
            webView.addJavascriptInterface(scannerBridge, "LabScannerNative");
        }
        handleAlarmLaunchIntent(getIntent());
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (scannerBridge != null && scannerBridge.handleBackPress()) {
                    return;
                }
                setEnabled(false);
                getOnBackPressedDispatcher().onBackPressed();
                setEnabled(true);
            }
        });
        if (Build.VERSION.SDK_INT >= 33
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 7001);
        }
    }

    public void requestCameraForScanner() {
        runOnUiThread(() -> {
            if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                if (scannerBridge != null) scannerBridge.onCameraPermissionResult(true);
            } else {
                requestPermissions(new String[]{Manifest.permission.CAMERA}, 7002);
            }
        });
    }

    public void requestAudioForStt() {
        runOnUiThread(() -> {
            if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                if (sttBridge != null) sttBridge.onAudioPermissionResult(true);
            } else {
                requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, 7003);
            }
        });
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == 7002 && scannerBridge != null) {
            boolean granted = grantResults != null && grantResults.length > 0
                    && grantResults[0] == PackageManager.PERMISSION_GRANTED;
            scannerBridge.onCameraPermissionResult(granted);
        } else if (requestCode == 7003 && sttBridge != null) {
            boolean granted = grantResults != null && grantResults.length > 0
                    && grantResults[0] == PackageManager.PERMISSION_GRANTED;
            sttBridge.onAudioPermissionResult(granted);
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleAlarmLaunchIntent(intent);
    }

    private void handleAlarmLaunchIntent(Intent intent) {
        if (intent == null || !intent.getBooleanExtra(LabAlarmBridge.EXTRA_FROM_ALARM_TAP, false)) return;
        intent.removeExtra(LabAlarmBridge.EXTRA_FROM_ALARM_TAP);
        String alarmId = intent.getStringExtra(LabAlarmBridge.EXTRA_OPEN_ALARM_ID);
        String kind = intent.getStringExtra(LabAlarmBridge.EXTRA_OPEN_ALARM_KIND);
        if (alarmId == null) alarmId = "";
        if (kind == null || kind.isEmpty()) kind = "due";

        LabAlarmService.stopNow(this);
        if (!alarmId.isEmpty()) {
            LabAlarmBridge.cancelAndClear(this, alarmId);
        }
        try {
            JSONObject obj = new JSONObject();
            obj.put("id", alarmId);
            obj.put("kind", kind);
            synchronized (MainActivity.class) {
                pendingAlarmTapJson = obj.toString();
            }
        } catch (Exception ignored) {}

        final String jsId = JSONObject.quote(alarmId);
        final String jsKind = JSONObject.quote(kind);
        runOnUiThread(() -> {
            if (getBridge() != null && getBridge().getWebView() != null) {
                getBridge().getWebView().evaluateJavascript(
                        "window.__onNativeAlarmTap && window.__onNativeAlarmTap(" + jsId + "," + jsKind + ");",
                        null
                );
            }
        });
    }

    @Override
    public void onResume() {
        super.onResume();
        foreground = true;
        LabAlarmService.stopNow(this);
    }

    @Override
    public void onPause() {
        foreground = false;
        if (sttBridge != null) {
            sttBridge.onHostPause();
        }
        super.onPause();
    }

    @Override
    public void onDestroy() {
        if (scannerBridge != null) {
            scannerBridge.shutdown();
            scannerBridge = null;
        }
        if (sttBridge != null) {
            sttBridge.shutdown();
            sttBridge = null;
        }
        if (ttsBridge != null) {
            ttsBridge.shutdown();
            ttsBridge = null;
        }
        super.onDestroy();
    }
}
