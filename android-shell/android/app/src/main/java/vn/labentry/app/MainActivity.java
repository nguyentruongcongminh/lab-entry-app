package vn.labentry.app;

import android.Manifest;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private LabTtsBridge ttsBridge;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        LabAlarmReceiver.ensureChannel(this);
        ttsBridge = new LabTtsBridge(this);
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
            /* Cầu nối đọc thành tiếng native (v123): WebView Android thiếu speechSynthesis ổn định */
            getBridge().getWebView().addJavascriptInterface(ttsBridge, "LabTtsNative");
        }
        if (Build.VERSION.SDK_INT >= 33
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 7001);
        }
    }

    @Override
    public void onDestroy() {
        if (ttsBridge != null) {
            ttsBridge.shutdown();
            ttsBridge = null;
        }
        super.onDestroy();
    }
}
