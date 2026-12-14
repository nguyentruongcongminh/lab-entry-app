package vn.labentry.app;

import android.Manifest;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;

import androidx.activity.OnBackPressedCallback;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private static volatile boolean foreground = false;
    private LabTtsBridge ttsBridge;
    private LabScannerBridge scannerBridge;

    public static boolean isForeground() {
        return foreground;
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        LabAlarmReceiver.ensureChannel(this);
        ttsBridge = new LabTtsBridge(this);
        scannerBridge = new LabScannerBridge(this);
        /* Gắn cầu nối báo thức native vào WebView: phía web (LabEntry v46) chỉ gọi
           window.LabAlarmNative khi tồn tại — trên trình duyệt thường không có gì thay đổi.
           Phía web tự đồng bộ lại ở nhiều thời điểm (khởi động, bấm giờ, lưu form,
           quay lại app) nên kể cả khi cầu nối gắn xong sau lúc trang bắt đầu tải,
           báo thức vẫn khớp đúng trong cùng phiên. */
        if (getBridge() != null && getBridge().getWebView() != null) {
            getBridge().getWebView().addJavascriptInterface(new LabAlarmBridge(this), "LabAlarmNative");
            /* Cầu nối ghi file (v52, F28): xuất sao lưu/CSV/nhắc Lịch ghi thẳng
               vào thư mục Tải xuống — WebView tự nó nuốt mất tải file blob */
            getBridge().getWebView().addJavascriptInterface(new LabFileBridge(this), "LabFileNative");
            /* Cầu nối đọc thành tiếng native (v123/v124): WebView Android thiếu speechSynthesis ổn định */
            getBridge().getWebView().addJavascriptInterface(ttsBridge, "LabTtsNative");
            /* Cầu nối quét CameraX + ML Kit offline (v124): quét mã vạch & chữ trên mẫu chính xác */
            getBridge().getWebView().addJavascriptInterface(scannerBridge, "LabScannerNative");
        }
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

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == 7002 && scannerBridge != null) {
            boolean granted = grantResults != null && grantResults.length > 0
                    && grantResults[0] == PackageManager.PERMISSION_GRANTED;
            scannerBridge.onCameraPermissionResult(granted);
        }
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
        super.onPause();
    }

    @Override
    public void onDestroy() {
        if (scannerBridge != null) {
            scannerBridge.shutdown();
            scannerBridge = null;
        }
        if (ttsBridge != null) {
            ttsBridge.shutdown();
            ttsBridge = null;
        }
        super.onDestroy();
    }
}
