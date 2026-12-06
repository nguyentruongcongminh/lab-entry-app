package vn.labentry.app;

import android.app.Activity;
import android.content.Context;
import android.speech.tts.TextToSpeech;
import android.webkit.JavascriptInterface;

import java.util.Locale;

/**
 * Cầu nối đọc thành tiếng native (TextToSpeech) cho vỏ Android của LabEntry.
 * WebView Android không hỗ trợ window.speechSynthesis ổn định nên phía web ưu
 * tiên gọi window.LabTtsNative.speak(text) khi có cầu nối này.
 */
public class LabTtsBridge {
    private final Context ctx;
    private final Object lock = new Object();
    private TextToSpeech tts;
    private boolean ready = false;
    private boolean destroyed = false;

    public LabTtsBridge(Activity activity) {
        this.ctx = activity.getApplicationContext();
        try {
            TextToSpeech created = new TextToSpeech(this.ctx, status -> {
                synchronized (lock) {
                    if (destroyed || status != TextToSpeech.SUCCESS || this.tts == null) {
                        ready = false;
                        return;
                    }
                    try {
                        int langRes = this.tts.setLanguage(new Locale("vi", "VN"));
                        if (langRes == TextToSpeech.LANG_MISSING_DATA || langRes == TextToSpeech.LANG_NOT_SUPPORTED) {
                            this.tts.setLanguage(Locale.getDefault());
                        }
                        this.tts.setSpeechRate(0.95f);
                        ready = true;
                    } catch (Exception ignored) {
                        ready = false;
                    }
                }
            });
            synchronized (lock) {
                if (destroyed) {
                    created.stop();
                    created.shutdown();
                    this.tts = null;
                    this.ready = false;
                } else {
                    this.tts = created;
                }
            }
        } catch (Exception ignored) {
            synchronized (lock) {
                ready = false;
                this.tts = null;
            }
        }
    }

    @JavascriptInterface
    public boolean isAvailable() {
        synchronized (lock) {
            return ready && tts != null;
        }
    }

    @JavascriptInterface
    public String speak(String text) {
        if (text == null || text.trim().isEmpty()) return "ERR";
        synchronized (lock) {
            if (!ready || tts == null) return "NOT_READY";
            try {
                int r = tts.speak(text, TextToSpeech.QUEUE_FLUSH, null, "labentry-tts-" + System.currentTimeMillis());
                return r == TextToSpeech.SUCCESS ? "OK" : "ERR";
            } catch (Exception e) {
                return "ERR";
            }
        }
    }

    public void shutdown() {
        synchronized (lock) {
            destroyed = true;
            ready = false;
            if (tts != null) {
                try {
                    tts.stop();
                    tts.shutdown();
                } catch (Exception ignored) {
                    /* bỏ qua khi đóng activity */
                }
                tts = null;
            }
        }
    }
}
