package vn.labentry.app;

import android.app.Activity;
import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * Cầu nối đọc thành tiếng native (TextToSpeech) cho vỏ Android của LabEntry.
 * WebView Android không hỗ trợ window.speechSynthesis ổn định nên phía web ưu
 * tiên gọi window.LabTtsNative.speakSegments(json) (hoặc speak(text)) khi có cầu nối này.
 */
public class LabTtsBridge {
    private final Activity activity;
    private final Context ctx;
    private final AudioManager audioManager;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final Object lock = new Object();
    private volatile WebView webView;
    private TextToSpeech tts;
    private boolean ready = false;
    private boolean destroyed = false;
    private int savedAlarmVolume = -1;
    private int savedMusicVolume = -1;
    private boolean volumeBoosted = false;
    private String activeFinalUtteranceId = null;
    private AudioFocusRequest focusRequest = null;
    private AudioFocusRequest mediaFocusRequest = null;
    private final Runnable restoreTimeoutTask = this::restoreAudioIfNeeded;

    public LabTtsBridge(Activity activity) {
        this.activity = activity;
        this.ctx = activity.getApplicationContext();
        this.audioManager = (AudioManager) this.ctx.getSystemService(Context.AUDIO_SERVICE);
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
                        AudioAttributes attrs = new AudioAttributes.Builder()
                                .setUsage(AudioAttributes.USAGE_ALARM)
                                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                                .build();
                        this.tts.setAudioAttributes(attrs);
                        this.tts.setSpeechRate(0.90f);
                        this.tts.setPitch(1.0f);
                        this.tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                            @Override
                            public void onStart(String utteranceId) {
                                emitTrackedEvent(utteranceId, "start");
                            }

                            @Override
                            public void onDone(String utteranceId) {
                                emitTrackedEvent(utteranceId, "done");
                                onUtteranceFinished(utteranceId, true);
                            }

                            @Override
                            @Deprecated
                            public void onError(String utteranceId) {
                                emitTrackedEvent(utteranceId, "error");
                                onUtteranceFinished(utteranceId, false);
                            }

                            @Override
                            public void onError(String utteranceId, int errorCode) {
                                emitTrackedEvent(utteranceId, "error");
                                onUtteranceFinished(utteranceId, false);
                            }

                            @Override
                            public void onStop(String utteranceId, boolean interrupted) {
                                emitTrackedEvent(utteranceId, "stop");
                                onUtteranceFinished(utteranceId, false);
                            }
                        });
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

    public void setWebView(WebView wv) {
        this.webView = wv;
    }

    private void emitTrackedEvent(String utteranceId, String eventName) {
        if (utteranceId == null) return;
        boolean isSpeech = utteranceId.startsWith("tr|");
        boolean isPause = utteranceId.startsWith("trp|");
        if (!isSpeech && !isPause) return;
        if ("start".equals(eventName) && !isSpeech) return;
        String[] parts = utteranceId.split("\\|");
        if (parts.length < 4) return;
        String token = parts[1];
        int idx;
        try {
            idx = Integer.parseInt(parts[2]);
        } catch (Exception e) {
            return;
        }
        boolean isFinal = "1".equals(parts[3]);
        if ("done".equals(eventName) && !isFinal) return;
        final WebView wv = this.webView;
        if (wv == null || activity == null) return;
        final String js = "window.__onNativeTtsEvent && window.__onNativeTtsEvent("
                + JSONObject.quote(token) + "," + idx + "," + JSONObject.quote(eventName) + ");";
        activity.runOnUiThread(() -> {
            try {
                wv.evaluateJavascript(js, null);
            } catch (Exception ignored) {}
        });
    }

    private AudioAttributes buildAlarmAttrs() {
        return new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_ALARM)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                .build();
    }

    private AudioAttributes buildMediaAttrs() {
        return new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_MEDIA)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                .build();
    }

    private Bundle buildSpeakParams(int streamType) {
        Bundle params = new Bundle();
        params.putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, 1.0f);
        params.putInt(TextToSpeech.Engine.KEY_PARAM_STREAM, streamType);
        return params;
    }

    private void prepareMediaFocusOnlyLocked(long timeoutMs) {
        mainHandler.removeCallbacks(restoreTimeoutTask);
        if (audioManager != null) {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    if (mediaFocusRequest == null) {
                        mediaFocusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
                                .setAudioAttributes(buildMediaAttrs())
                                .build();
                    }
                    audioManager.requestAudioFocus(mediaFocusRequest);
                } else {
                    audioManager.requestAudioFocus(null, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK);
                }
            } catch (Exception ignored) {}
        }
        mainHandler.postDelayed(restoreTimeoutTask, timeoutMs);
    }

    private void prepareLoudAudioLocked() {
        prepareLoudAudioLocked(25000L);
    }

    private void prepareLoudAudioLocked(long timeoutMs) {
        mainHandler.removeCallbacks(restoreTimeoutTask);
        if (audioManager != null) {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    if (focusRequest == null) {
                        focusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
                                .setAudioAttributes(buildAlarmAttrs())
                                .build();
                    }
                    audioManager.requestAudioFocus(focusRequest);
                } else {
                    audioManager.requestAudioFocus(null, AudioManager.STREAM_ALARM, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK);
                }
            } catch (Exception ignored) {}

            if (!volumeBoosted) {
                try { savedAlarmVolume = audioManager.getStreamVolume(AudioManager.STREAM_ALARM); } catch (Exception ignored) { savedAlarmVolume = -1; }
                try { savedMusicVolume = audioManager.getStreamVolume(AudioManager.STREAM_MUSIC); } catch (Exception ignored) { savedMusicVolume = -1; }
            }
            boolean raised = false;
            try {
                int maxAlarm = audioManager.getStreamMaxVolume(AudioManager.STREAM_ALARM);
                if (maxAlarm > 0 && audioManager.getStreamVolume(AudioManager.STREAM_ALARM) < maxAlarm) {
                    audioManager.setStreamVolume(AudioManager.STREAM_ALARM, maxAlarm, 0);
                    raised = true;
                }
            } catch (Exception ignored) {}
            try {
                int maxMusic = audioManager.getStreamMaxVolume(AudioManager.STREAM_MUSIC);
                if (maxMusic > 0 && audioManager.getStreamVolume(AudioManager.STREAM_MUSIC) < maxMusic) {
                    audioManager.setStreamVolume(AudioManager.STREAM_MUSIC, maxMusic, 0);
                    raised = true;
                }
            } catch (Exception ignored) {}
            if (raised) volumeBoosted = true;
        }
        mainHandler.postDelayed(restoreTimeoutTask, timeoutMs);
    }

    private void onUtteranceFinished(String utteranceId, boolean withTailDelay) {
        synchronized (lock) {
            if (utteranceId == null || !utteranceId.equals(activeFinalUtteranceId)) return;
            activeFinalUtteranceId = null;
            if (withTailDelay) {
                mainHandler.removeCallbacks(restoreTimeoutTask);
                mainHandler.postDelayed(restoreTimeoutTask, 250L);
            } else {
                restoreAudioIfNeeded();
            }
        }
    }

    private void restoreAudioIfNeeded() {
        synchronized (lock) {
            mainHandler.removeCallbacks(restoreTimeoutTask);
            activeFinalUtteranceId = null;
            if (volumeBoosted && audioManager != null) {
                if (savedAlarmVolume >= 0) {
                    try { audioManager.setStreamVolume(AudioManager.STREAM_ALARM, savedAlarmVolume, 0); } catch (Exception ignored) {}
                }
                if (savedMusicVolume >= 0) {
                    try { audioManager.setStreamVolume(AudioManager.STREAM_MUSIC, savedMusicVolume, 0); } catch (Exception ignored) {}
                }
            }
            volumeBoosted = false;
            savedAlarmVolume = -1;
            savedMusicVolume = -1;
            if (audioManager != null) {
                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        if (focusRequest != null) audioManager.abandonAudioFocusRequest(focusRequest);
                        if (mediaFocusRequest != null) audioManager.abandonAudioFocusRequest(mediaFocusRequest);
                    } else {
                        audioManager.abandonAudioFocus(null);
                    }
                } catch (Exception ignored) {}
            }
        }
    }

    @JavascriptInterface
    public String speak(String text) {
        if (text == null || text.trim().isEmpty()) return "ERR";
        synchronized (lock) {
            if (!ready || tts == null) return "NOT_READY";
            try {
                activeFinalUtteranceId = null;
                prepareLoudAudioLocked();
                tts.setAudioAttributes(buildAlarmAttrs());
                tts.setSpeechRate(0.90f);
                String uid = "labentry-tts-" + System.currentTimeMillis();
                int r = tts.speak(text, TextToSpeech.QUEUE_FLUSH, buildSpeakParams(AudioManager.STREAM_ALARM), uid);
                if (r == TextToSpeech.SUCCESS) {
                    activeFinalUtteranceId = uid;
                    return "OK";
                }
                restoreAudioIfNeeded();
                return "ERR";
            } catch (Exception e) {
                restoreAudioIfNeeded();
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
                activeFinalUtteranceId = null;
                prepareLoudAudioLocked();
                tts.setAudioAttributes(buildAlarmAttrs());
                tts.setSpeechRate(0.90f);
                Bundle params = buildSpeakParams(AudioManager.STREAM_ALARM);
                long ts = System.currentTimeMillis();
                boolean first = true;
                boolean spokenAny = false;
                String lastId = null;
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject obj = arr.optJSONObject(i);
                    if (obj == null) continue;
                    String segText = obj.optString("text", "").trim();
                    int pauseMs = obj.optInt("pauseMs", 0);
                    if (!segText.isEmpty()) {
                        int mode = first ? TextToSpeech.QUEUE_FLUSH : TextToSpeech.QUEUE_ADD;
                        String id = "labentry-tts-" + ts + "-" + i;
                        int r = tts.speak(segText, mode, params, id);
                        if (r == TextToSpeech.SUCCESS) {
                            spokenAny = true;
                            first = false;
                            lastId = id;
                        }
                    }
                    if (pauseMs > 0) {
                        int clamped = Math.max(50, Math.min(2000, pauseMs));
                        int pMode = first ? TextToSpeech.QUEUE_FLUSH : TextToSpeech.QUEUE_ADD;
                        String pId = "labentry-pause-" + ts + "-" + i;
                        tts.playSilentUtterance(clamped, pMode, pId);
                        first = false;
                        lastId = pId;
                    }
                }
                if (spokenAny && lastId != null) {
                    activeFinalUtteranceId = lastId;
                    return "OK";
                }
                restoreAudioIfNeeded();
                return "ERR";
            } catch (Exception e) {
                restoreAudioIfNeeded();
                return "ERR";
            }
        }
    }

    private static final class QueuedPart {
        final boolean isPause;
        final int segIdx;
        final String text;
        final int pauseMs;

        QueuedPart(boolean isPause, int segIdx, String text, int pauseMs) {
            this.isPause = isPause;
            this.segIdx = segIdx;
            this.text = text;
            this.pauseMs = pauseMs;
        }
    }

    /**
     * Đọc nhiều đoạn có theo dõi tiến độ từng đoạn về WebView (window.__onNativeTtsEvent)
     * phục vụ chế độ Phát hành liên tục bằng giọng đọc. Khi boostVolume=false dùng kênh
     * STREAM_MUSIC / USAGE_MEDIA để KTV chỉnh âm lượng thoải mái bằng nút cứng điện thoại.
     */
    @JavascriptInterface
    public String speakSegmentsTracked(String json, String token, boolean boostVolume) {
        if (json == null || json.trim().isEmpty()) return "ERR";
        JSONArray arr;
        try {
            arr = new JSONArray(json);
        } catch (Exception e) {
            return "ERR";
        }
        if (arr.length() == 0) return "ERR";
        String safeToken = token == null ? "vr" : token.replace("|", "_");
        List<QueuedPart> parts = new ArrayList<>();
        float reqRate = 0.90f;
        boolean foundRate = false;
        for (int i = 0; i < arr.length(); i++) {
            JSONObject obj = arr.optJSONObject(i);
            if (obj == null) continue;
            String segText = obj.optString("text", "").trim();
            int pauseMs = obj.optInt("pauseMs", 0);
            if (!foundRate && obj.has("rate")) {
                reqRate = (float) obj.optDouble("rate", 0.90);
                foundRate = true;
            }
            if (!segText.isEmpty()) {
                parts.add(new QueuedPart(false, i, segText, 0));
            }
            if (pauseMs > 0) {
                int clamped = Math.max(50, Math.min(8000, pauseMs));
                parts.add(new QueuedPart(true, i, "", clamped));
            }
        }
        if (parts.isEmpty()) return "ERR";
        float clampedRate = Math.max(0.60f, Math.min(1.35f, reqRate));
        synchronized (lock) {
            if (!ready || tts == null) return "NOT_READY";
            try {
                activeFinalUtteranceId = null;
                if (boostVolume) {
                    prepareLoudAudioLocked(90000L);
                    tts.setAudioAttributes(buildAlarmAttrs());
                } else {
                    restoreAudioIfNeeded();
                    prepareMediaFocusOnlyLocked(90000L);
                    tts.setAudioAttributes(buildMediaAttrs());
                }
                tts.setSpeechRate(clampedRate);
                int streamType = boostVolume ? AudioManager.STREAM_ALARM : AudioManager.STREAM_MUSIC;
                Bundle params = buildSpeakParams(streamType);
                boolean first = true;
                boolean spokenAny = false;
                String lastId = null;
                for (int k = 0; k < parts.size(); k++) {
                    QueuedPart qp = parts.get(k);
                    String fin = (k == parts.size() - 1) ? "1" : "0";
                    int mode = first ? TextToSpeech.QUEUE_FLUSH : TextToSpeech.QUEUE_ADD;
                    if (!qp.isPause) {
                        String uid = "tr|" + safeToken + "|" + qp.segIdx + "|" + fin;
                        int r = tts.speak(qp.text, mode, params, uid);
                        if (r == TextToSpeech.SUCCESS) {
                            spokenAny = true;
                            first = false;
                            lastId = uid;
                        }
                    } else {
                        String pId = "trp|" + safeToken + "|" + qp.segIdx + "|" + fin;
                        tts.playSilentUtterance(qp.pauseMs, mode, pId);
                        first = false;
                        lastId = pId;
                    }
                }
                if (spokenAny && lastId != null) {
                    activeFinalUtteranceId = lastId;
                    return "OK";
                }
                restoreAudioIfNeeded();
                return "ERR";
            } catch (Exception e) {
                restoreAudioIfNeeded();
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
            restoreAudioIfNeeded();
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
            restoreAudioIfNeeded();
        }
    }
}
