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
    private final AudioManager audioManager;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final Object lock = new Object();
    private TextToSpeech tts;
    private boolean ready = false;
    private boolean destroyed = false;
    private int savedAlarmVolume = -1;
    private int savedMusicVolume = -1;
    private boolean volumeBoosted = false;
    private String activeFinalUtteranceId = null;
    private AudioFocusRequest focusRequest = null;
    private final Runnable restoreTimeoutTask = this::restoreAudioIfNeeded;

    public LabTtsBridge(Activity activity) {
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
                            public void onStart(String utteranceId) {}

                            @Override
                            public void onDone(String utteranceId) {
                                onUtteranceFinished(utteranceId, true);
                            }

                            @Override
                            @Deprecated
                            public void onError(String utteranceId) {
                                onUtteranceFinished(utteranceId, false);
                            }

                            @Override
                            public void onError(String utteranceId, int errorCode) {
                                onUtteranceFinished(utteranceId, false);
                            }

                            @Override
                            public void onStop(String utteranceId, boolean interrupted) {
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

    private Bundle buildSpeakParams() {
        Bundle params = new Bundle();
        params.putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, 1.0f);
        params.putInt(TextToSpeech.Engine.KEY_PARAM_STREAM, AudioManager.STREAM_ALARM);
        return params;
    }

    private void prepareLoudAudioLocked() {
        mainHandler.removeCallbacks(restoreTimeoutTask);
        if (audioManager != null) {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    if (focusRequest == null) {
                        AudioAttributes attrs = new AudioAttributes.Builder()
                                .setUsage(AudioAttributes.USAGE_ALARM)
                                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                                .build();
                        focusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
                                .setAudioAttributes(attrs)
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
        mainHandler.postDelayed(restoreTimeoutTask, 25000L);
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
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && focusRequest != null) {
                        audioManager.abandonAudioFocusRequest(focusRequest);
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
                String uid = "labentry-tts-" + System.currentTimeMillis();
                int r = tts.speak(text, TextToSpeech.QUEUE_FLUSH, buildSpeakParams(), uid);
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
                Bundle params = buildSpeakParams();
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
