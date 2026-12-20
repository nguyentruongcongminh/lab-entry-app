package vn.labentry.app;

import android.app.Activity;
import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.AudioTrack;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

/**
 * Cầu nối đọc thành tiếng native (TextToSpeech) cho vỏ Android của LabEntry.
 * WebView Android không hỗ trợ window.speechSynthesis ổn định nên phía web ưu
 * tiên gọi window.LabTtsNative.speakSegments(json) (hoặc speak(text)) khi có cầu nối này.
 * Từ v130: tổng hợp ra WAV tạm, nâng RMS + soft-knee tanh + LoudnessEnhancer phát
 * qua AudioTrack để giọng đọc to, rõ như chuông báo thức.
 */
public class LabTtsBridge {
    private static final long SYNTH_TIMEOUT_MS = 12000L;

    private static final class SynthWaiter {
        final CountDownLatch latch = new CountDownLatch(1);
        volatile boolean ok = false;
    }

    private static final class SpeechSegment {
        final int origIdx;
        final String text;
        final int pauseMs;
        final float rate;

        SpeechSegment(int origIdx, String text, int pauseMs, float rate) {
            this.origIdx = origIdx;
            this.text = text;
            this.pauseMs = pauseMs;
            this.rate = rate;
        }
    }

    private final Activity activity;
    private final Context ctx;
    private final AudioManager audioManager;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final Object lock = new Object();
    private final ExecutorService playExecutor = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "LabTtsBoostPlay");
        t.setDaemon(true);
        return t;
    });
    private final AtomicInteger playbackGen = new AtomicInteger(0);
    private final AtomicReference<AudioTrack> activeTrack = new AtomicReference<>(null);
    private final ConcurrentHashMap<String, SynthWaiter> waiters = new ConcurrentHashMap<>();

    private volatile WebView webView;
    private TextToSpeech tts;
    private boolean ready = false;
    private boolean destroyed = false;
    private int savedAlarmVolume = -1;
    private int savedMusicVolume = -1;
    private boolean volumeBoosted = false;
    private AudioFocusRequest focusRequest = null;
    private AudioFocusRequest mediaFocusRequest = null;
    private Runnable restoreTimeoutTask = null;

    public LabTtsBridge(Activity activity) {
        this.activity = activity;
        this.ctx = activity.getApplicationContext();
        this.audioManager = (AudioManager) this.ctx.getSystemService(Context.AUDIO_SERVICE);
        LabVoiceBoost.cleanupTempDir(this.ctx);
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
                        this.tts.setAudioAttributes(buildAlarmAttrs());
                        this.tts.setSpeechRate(0.90f);
                        this.tts.setPitch(1.0f);
                        this.tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                            @Override
                            public void onStart(String utteranceId) {}

                            @Override
                            public void onDone(String utteranceId) {
                                completeWaiter(utteranceId, true);
                            }

                            @Override
                            @Deprecated
                            public void onError(String utteranceId) {
                                completeWaiter(utteranceId, false);
                            }

                            @Override
                            public void onError(String utteranceId, int errorCode) {
                                completeWaiter(utteranceId, false);
                            }

                            @Override
                            public void onStop(String utteranceId, boolean interrupted) {
                                completeWaiter(utteranceId, false);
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

    private void completeWaiter(String utteranceId, boolean ok) {
        if (utteranceId == null) return;
        SynthWaiter w = waiters.remove(utteranceId);
        if (w != null) {
            w.ok = ok;
            w.latch.countDown();
        }
    }

    private void clearAllWaiters() {
        for (String key : waiters.keySet()) {
            SynthWaiter w = waiters.remove(key);
            if (w != null) {
                w.ok = false;
                w.latch.countDown();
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

    private void emitTrackedToJs(String token, int idx, String eventName) {
        if (token == null) return;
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

    private void cancelRestoreTaskLocked() {
        if (restoreTimeoutTask != null) {
            mainHandler.removeCallbacks(restoreTimeoutTask);
            restoreTimeoutTask = null;
        }
    }

    private void scheduleRestoreForGenLocked(final int gen, long delayMs) {
        cancelRestoreTaskLocked();
        restoreTimeoutTask = () -> restoreAudioIfGenMatches(gen);
        mainHandler.postDelayed(restoreTimeoutTask, delayMs);
    }

    private void prepareMediaFocusOnlyLocked(final int gen, long timeoutMs) {
        cancelRestoreTaskLocked();
        if (audioManager != null) {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    if (mediaFocusRequest == null) {
                        mediaFocusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
                                .setAudioAttributes(buildMediaAttrs())
                                .build();
                    }
                    audioManager.requestAudioFocus(mediaFocusRequest);
                } else {
                    audioManager.requestAudioFocus(null, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT);
                }
            } catch (Exception ignored) {}
        }
        scheduleRestoreForGenLocked(gen, timeoutMs);
    }

    private void prepareLoudAudioLocked(final int gen, long timeoutMs) {
        cancelRestoreTaskLocked();
        if (audioManager != null) {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    if (focusRequest == null) {
                        focusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
                                .setAudioAttributes(buildAlarmAttrs())
                                .build();
                    }
                    audioManager.requestAudioFocus(focusRequest);
                } else {
                    audioManager.requestAudioFocus(null, AudioManager.STREAM_ALARM, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT);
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
        scheduleRestoreForGenLocked(gen, timeoutMs);
    }

    private void restoreAudioIfGenMatches(int expectedGen) {
        synchronized (lock) {
            if (playbackGen.get() != expectedGen) return;
            restoreAudioIfNeeded();
        }
    }

    private void restoreAudioIfNeeded() {
        synchronized (lock) {
            cancelRestoreTaskLocked();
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
        List<SpeechSegment> segs = new ArrayList<>();
        segs.add(new SpeechSegment(0, text.trim(), 0, 0.90f));
        return startBoostedPlayback(segs, null, true);
    }

    /**
     * Đọc nhiều đoạn nối tiếp kèm khoảng lặng cứng để tách rõ
     * phần mã mẫu với tên loại xét nghiệm, tránh TTS tiếng Việt đọc dính liền.
     */
    @JavascriptInterface
    public String speakSegments(String json) {
        List<SpeechSegment> segs = parseSegmentsJson(json, 2000);
        if (segs.isEmpty()) return "ERR";
        return startBoostedPlayback(segs, null, true);
    }

    /**
     * Đọc nhiều đoạn có theo dõi tiến độ từng đoạn về WebView (window.__onNativeTtsEvent)
     * phục vụ chế độ Phát hành liên tục bằng giọng đọc. Khi boostVolume=false dùng kênh
     * STREAM_MUSIC / USAGE_MEDIA để KTV chỉnh âm lượng thoải mái bằng nút cứng điện thoại.
     */
    @JavascriptInterface
    public String speakSegmentsTracked(String json, String token, boolean boostVolume) {
        List<SpeechSegment> segs = parseSegmentsJson(json, 8000);
        if (segs.isEmpty()) return "ERR";
        String safeToken = token == null ? "vr" : token.replace("|", "_");
        return startBoostedPlayback(segs, safeToken, boostVolume);
    }

    private List<SpeechSegment> parseSegmentsJson(String json, int maxPauseMs) {
        List<SpeechSegment> out = new ArrayList<>();
        if (json == null || json.trim().isEmpty()) return out;
        try {
            JSONArray arr = new JSONArray(json);
            for (int i = 0; i < arr.length(); i++) {
                JSONObject obj = arr.optJSONObject(i);
                if (obj == null) continue;
                String segText = obj.optString("text", "").trim();
                if (segText.isEmpty()) continue;
                int pauseMs = Math.max(0, Math.min(maxPauseMs, obj.optInt("pauseMs", 0)));
                float reqRate = (float) obj.optDouble("rate", 0.90);
                float clampedRate = Math.max(0.60f, Math.min(1.35f, reqRate));
                out.add(new SpeechSegment(i, segText, pauseMs, clampedRate));
            }
        } catch (Exception ignored) {
            out.clear();
        }
        return out;
    }

    private String startBoostedPlayback(List<SpeechSegment> segs, String trackedToken, boolean boostVolume) {
        if (segs.isEmpty()) return "ERR";
        final int gen;
        synchronized (lock) {
            if (destroyed || !ready || tts == null) return "NOT_READY";
            gen = playbackGen.incrementAndGet();
            LabVoiceBoost.stopTrack(activeTrack);
            clearAllWaiters();
            try { tts.stop(); } catch (Exception ignored) {}
            if (boostVolume) {
                prepareLoudAudioLocked(gen, 95000L);
            } else {
                restoreAudioIfNeeded();
                prepareMediaFocusOnlyLocked(gen, 95000L);
            }
        }
        final AudioAttributes playAttrs = boostVolume ? buildAlarmAttrs() : buildMediaAttrs();
        final int streamType = boostVolume ? AudioManager.STREAM_ALARM : AudioManager.STREAM_MUSIC;
        final int loudnessMb = boostVolume ? LabVoiceBoost.LOUDNESS_ALARM_MB : LabVoiceBoost.LOUDNESS_MEDIA_MB;

        try {
            if (!boostVolume) {
                playExecutor.execute(() -> runDirectSequence(gen, segs, trackedToken, playAttrs, streamType));
            } else {
                playExecutor.execute(() -> runBoostedSequence(gen, segs, trackedToken, playAttrs, streamType, loudnessMb));
            }
            return "OK";
        } catch (Exception e) {
            synchronized (lock) {
                if (playbackGen.get() == gen) {
                    restoreAudioIfNeeded();
                }
            }
            return "ERR";
        }
    }

    private boolean isCancelled(int gen) {
        return destroyed || playbackGen.get() != gen;
    }

    private LabVoiceBoost.BoostedPcm synthesizeBoostedSegment(int gen, SpeechSegment seg, int seqIdx) {
        if (isCancelled(gen)) return null;
        TextToSpeech engine;
        synchronized (lock) {
            if (destroyed || !ready || tts == null || playbackGen.get() != gen) return null;
            engine = tts;
        }
        File wav = LabVoiceBoost.createTempWav(ctx, "fg-" + gen + "-" + seqIdx);
        String uid = "syn-fg-" + gen + "-" + seqIdx + "-" + System.nanoTime();
        SynthWaiter waiter = new SynthWaiter();
        waiters.put(uid, waiter);
        try {
            int r;
            synchronized (lock) {
                if (destroyed || !ready || tts == null || playbackGen.get() != gen) {
                    waiters.remove(uid);
                    return null;
                }
                tts.setSpeechRate(seg.rate);
                r = engine.synthesizeToFile(seg.text, new Bundle(), wav, uid);
            }
            if (r != TextToSpeech.SUCCESS) {
                waiters.remove(uid);
                return null;
            }
            waiter.latch.await(SYNTH_TIMEOUT_MS, TimeUnit.MILLISECONDS);
            waiters.remove(uid);
            if (!waiter.ok || isCancelled(gen)) return null;
            return LabVoiceBoost.parseAndBoostWav(wav, LabVoiceBoost.TARGET_ACTIVE_RMS, LabVoiceBoost.MAX_GAIN);
        } catch (InterruptedException ie) {
            Thread.currentThread().interrupt();
            waiters.remove(uid);
            return null;
        } catch (Exception e) {
            waiters.remove(uid);
            return null;
        } finally {
            LabVoiceBoost.safeDelete(wav);
        }
    }

    private boolean speakFallbackDirect(int gen, SpeechSegment seg, AudioAttributes attrs, int streamType) {
        if (isCancelled(gen)) return false;
        String uid = "fb-fg-" + gen + "-" + seg.origIdx + "-" + System.nanoTime();
        SynthWaiter waiter = new SynthWaiter();
        waiters.put(uid, waiter);
        try {
            int r;
            synchronized (lock) {
                if (destroyed || !ready || tts == null || playbackGen.get() != gen) {
                    waiters.remove(uid);
                    return false;
                }
                tts.setAudioAttributes(attrs);
                tts.setSpeechRate(seg.rate);
                r = tts.speak(seg.text, TextToSpeech.QUEUE_FLUSH, buildSpeakParams(streamType), uid);
            }
            if (r != TextToSpeech.SUCCESS) {
                waiters.remove(uid);
                return false;
            }
            waiter.latch.await(SYNTH_TIMEOUT_MS, TimeUnit.MILLISECONDS);
            waiters.remove(uid);
            return waiter.ok && !isCancelled(gen);
        } catch (InterruptedException ie) {
            Thread.currentThread().interrupt();
            waiters.remove(uid);
            return false;
        } catch (Exception e) {
            waiters.remove(uid);
            return false;
        }
    }

    private void runDirectSequence(
            int gen,
            List<SpeechSegment> segs,
            String trackedToken,
            AudioAttributes playAttrs,
            int streamType
    ) {
        LabVoiceBoost.CancelCheck cancelCheck = () -> isCancelled(gen);
        boolean spokenAny = false;
        try {
            for (int i = 0; i < segs.size(); i++) {
                if (isCancelled(gen)) return;
                SpeechSegment seg = segs.get(i);
                if (trackedToken != null) {
                    emitTrackedToJs(trackedToken, seg.origIdx, "start");
                }
                boolean ok = speakFallbackDirect(gen, seg, playAttrs, streamType);
                if (ok) spokenAny = true;
                if (isCancelled(gen)) return;
                if (i + 1 < segs.size() && seg.pauseMs > 0) {
                    if (!LabVoiceBoost.sleepInterruptible(seg.pauseMs, cancelCheck)) return;
                }
            }
            if (!isCancelled(gen)) {
                restoreAudioIfGenMatches(gen);
                if (trackedToken != null) {
                    SpeechSegment last = segs.get(segs.size() - 1);
                    emitTrackedToJs(trackedToken, last.origIdx, spokenAny ? "done" : "error");
                }
            }
        } catch (Throwable t) {
            if (!isCancelled(gen)) {
                restoreAudioIfGenMatches(gen);
                if (trackedToken != null) {
                    SpeechSegment last = segs.get(segs.size() - 1);
                    emitTrackedToJs(trackedToken, last.origIdx, "error");
                }
            }
        }
    }

    private void runBoostedSequence(
            int gen,
            List<SpeechSegment> segs,
            String trackedToken,
            AudioAttributes playAttrs,
            int streamType,
            int loudnessMb
    ) {
        LabVoiceBoost.CancelCheck cancelCheck = () -> isCancelled(gen);
        boolean spokenAny = false;
        try {
            LabVoiceBoost.BoostedPcm prefetched = synthesizeBoostedSegment(gen, segs.get(0), 0);
            for (int i = 0; i < segs.size(); i++) {
                if (isCancelled(gen)) return;
                SpeechSegment seg = segs.get(i);
                if (trackedToken != null) {
                    emitTrackedToJs(trackedToken, seg.origIdx, "start");
                }
                LabVoiceBoost.BoostedPcm pcm = prefetched;
                prefetched = null;
                boolean ok = false;
                if (pcm != null) {
                    ok = LabVoiceBoost.playBoostedPcm(pcm, playAttrs, loudnessMb, cancelCheck, activeTrack);
                }
                if (!ok && !isCancelled(gen)) {
                    ok = speakFallbackDirect(gen, seg, playAttrs, streamType);
                }
                if (ok) spokenAny = true;
                if (isCancelled(gen)) return;

                boolean hasNext = (i + 1 < segs.size());
                long pauseStart = SystemClock.elapsedRealtime();
                if (hasNext) {
                    prefetched = synthesizeBoostedSegment(gen, segs.get(i + 1), i + 1);
                }
                if (seg.pauseMs > 0) {
                    long spent = SystemClock.elapsedRealtime() - pauseStart;
                    long rem = seg.pauseMs - spent;
                    if (rem > 0) {
                        if (!LabVoiceBoost.sleepInterruptible(rem, cancelCheck)) return;
                    }
                }
            }
            if (!isCancelled(gen)) {
                restoreAudioIfGenMatches(gen);
                if (trackedToken != null) {
                    SpeechSegment last = segs.get(segs.size() - 1);
                    emitTrackedToJs(trackedToken, last.origIdx, spokenAny ? "done" : "error");
                }
            }
        } catch (Throwable t) {
            if (!isCancelled(gen)) {
                restoreAudioIfGenMatches(gen);
                if (trackedToken != null) {
                    SpeechSegment last = segs.get(segs.size() - 1);
                    emitTrackedToJs(trackedToken, last.origIdx, "error");
                }
            }
        }
    }

    @JavascriptInterface
    public void stop() {
        synchronized (lock) {
            playbackGen.incrementAndGet();
            LabVoiceBoost.stopTrack(activeTrack);
            clearAllWaiters();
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
            playbackGen.incrementAndGet();
            LabVoiceBoost.stopTrack(activeTrack);
            clearAllWaiters();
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
        try { playExecutor.shutdownNow(); } catch (Exception ignored) {}
        LabVoiceBoost.cleanupTempDir(ctx);
    }
}
