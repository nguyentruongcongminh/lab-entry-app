package vn.labentry.app;

import android.app.Activity;
import android.content.Context;
import android.speech.tts.TextToSpeech;
import android.webkit.JavascriptInterface;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.Locale;

/**
 * Cầu nối đọc thành tiếng native (TextToSpeech) cho vỏ Android của LabEntry.
 * WebView Android không hỗ trợ window.speechSynthesis ổn định nên phía web ưu
 * tiên gọi window.LabTtsNative.speakSegments(json) (hoặc speak(text)) khi có cầu nối này.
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
                        this.tts.setSpeechRate(0.90f);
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

    /**
     * Đọc nhiều đoạn nối tiếp kèm khoảng lặng cứng (playSilentUtterance) để tách rõ
     * phần mã mẫu với tên loại xét nghiệm, tránh TTS tiếng Việt đọc dính liền.
     */
    @JavascriptInterface
    public String speakSegments(String json) {
        if (json == null || json.trim().isEmpty()) return "ERR";
        JSONArray arr;
        try {
            arr = new JSONArray(json);
        } catch (Exception e) {
            return "ERR";
        }
        if (arr.length() == 0) return "ERR";
        synchronized (lock) {
            if (!ready || tts == null) return "NOT_READY";
            try {
                long ts = System.currentTimeMillis();
                boolean first = true;
                boolean spokenAny = false;
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject obj = arr.optJSONObject(i);
                    if (obj == null) continue;
                    String segText = obj.optString("text", "").trim();
                    int pauseMs = obj.optInt("pauseMs", 0);
                    if (!segText.isEmpty()) {
                        int mode = first ? TextToSpeech.QUEUE_FLUSH : TextToSpeech.QUEUE_ADD;
                        int r = tts.speak(segText, mode, null, "labentry-tts-" + ts + "-" + i);
                        if (r == TextToSpeech.SUCCESS) {
                            spokenAny = true;
                            first = false;
                        }
                    }
                    if (pauseMs > 0) {
                        int clamped = Math.max(50, Math.min(2000, pauseMs));
                        int pMode = first ? TextToSpeech.QUEUE_FLUSH : TextToSpeech.QUEUE_ADD;
                        tts.playSilentUtterance(clamped, pMode, "labentry-pause-" + ts + "-" + i);
                        first = false;
                    }
                }
                return spokenAny ? "OK" : "ERR";
            } catch (Exception e) {
                return "ERR";
            }
        }
    }

    @JavascriptInterface
    public void stop() {
        synchronized (lock) {
            if (tts != null) {
                try {
                    tts.stop();
                } catch (Exception ignored) {
                    /* bỏ qua lỗi dừng TTS */
                }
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
