package vn.labentry.app;

import android.app.Notification;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.ToneGenerator;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.app.ServiceCompat;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.List;
import java.util.Locale;

/**
 * Foreground Service đọc giọng nói tiếng Việt qua kênh báo thức ngay cả khi app bị
 * thu nhỏ, tắt màn hình hoặc đã đóng WebView. Tự nâng tạm thời mức âm lượng báo thức/media,
 * phát bíp báo trước khi đọc lặp 2 lượt rồi khôi phục âm lượng cũ và tự dừng.
 */
public class LabAlarmService extends Service {
    public static final String EXTRA_ALARM_ID = "alarm_id";
    public static final String EXTRA_TITLE = "alarm_title";
    public static final String EXTRA_LABEL = "alarm_label";
    public static final String EXTRA_SEGMENTS = "alarm_segments";

    private static final int FG_NOTIF_ID = 79001;
    private static final long JOB_TIMEOUT_MS = 45000L;
    private static final long WAKE_LOCK_MS = 60000L;
    private static final long CHIME_BEFORE_SPEAK_MS = 400L;
    private static final long REPEAT_PAUSE_MS = 2000L;
    private static final long TAIL_RESTORE_DELAY_MS = 250L;

    private static final Object SERVICE_LOCK = new Object();
    private static LabAlarmService activeInstance = null;

    private static final class SpeechJob {
        final String alarmId;
        final String title;
        final String label;
        final String segmentsJson;

        SpeechJob(String alarmId, String title, String label, String segmentsJson) {
            this.alarmId = alarmId;
            this.title = title;
            this.label = label;
            this.segmentsJson = segmentsJson;
        }
    }

    private static final class Segment {
        final String text;
        final int pauseMs;

        Segment(String text, int pauseMs) {
            this.text = text;
            this.pauseMs = pauseMs;
        }
    }

    private final Object lock = new Object();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final Deque<SpeechJob> queue = new ArrayDeque<>();

    private AudioManager audioManager;
    private PowerManager.WakeLock wakeLock;
    private ToneGenerator activeTone;
    private TextToSpeech tts;
    private boolean ttsInitializing = false;
    private boolean ttsReady = false;
    private boolean destroyed = false;
    private int generation = 0;

    private SpeechJob currentJob = null;
    private String activeFinalUtteranceId = null;

    private int savedAlarmVolume = -1;
    private int savedMusicVolume = -1;
    private boolean volumeBoosted = false;
    private AudioFocusRequest focusRequest = null;

    private Runnable pendingSpeakTask = null;
    private Runnable pendingTimeoutTask = null;
    private Runnable pendingFinishTask = null;
    private Runnable pendingToneReleaseTask = null;

    public static void stopNow(Context ctx) {
        LabAlarmService inst;
        synchronized (SERVICE_LOCK) {
            inst = activeInstance;
        }
        if (inst != null) {
            inst.stopPlaybackAndSelf();
        }
        if (ctx != null) {
            try {
                ctx.getApplicationContext().stopService(new Intent(ctx.getApplicationContext(), LabAlarmService.class));
            } catch (Exception ignored) {}
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        audioManager = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
        synchronized (SERVICE_LOCK) {
            activeInstance = this;
        }
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String alarmId = intent != null ? intent.getStringExtra(EXTRA_ALARM_ID) : null;
        String title = intent != null ? intent.getStringExtra(EXTRA_TITLE) : null;
        String label = intent != null ? intent.getStringExtra(EXTRA_LABEL) : null;
        String segments = intent != null ? intent.getStringExtra(EXTRA_SEGMENTS) : null;
        if (title == null || title.trim().isEmpty()) title = "LabEntry nhắc kết quả";
        if (label == null) label = "";

        /* Gọi startForeground NGAY lập tức trước mọi kiểm tra khác để Android 14/15
           không báo ForegroundServiceDidNotStartInTimeException */
        LabAlarmReceiver.ensureChannel(this);
        Notification fgNotif = buildForegroundNotification(alarmId, title, label);
        try {
            int fgsType = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                    ? ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
                    : 0;
            ServiceCompat.startForeground(this, FG_NOTIF_ID, fgNotif, fgsType);
        } catch (Exception ignored) {
            try {
                startForeground(FG_NOTIF_ID, fgNotif);
            } catch (Exception ignored2) {}
        }

        if (intent == null || (label.trim().isEmpty() && (segments == null || segments.trim().isEmpty()))) {
            synchronized (lock) {
                if (currentJob == null && queue.isEmpty()) {
                    stopPlaybackAndSelf();
                }
            }
            return START_NOT_STICKY;
        }

        synchronized (lock) {
            if (destroyed) {
                stopSelf(startId);
                return START_NOT_STICKY;
            }
            acquireWakeLockLocked();
            queue.addLast(new SpeechJob(alarmId == null ? "alarm" : alarmId, title, label, segments == null ? "" : segments));
            if (tts == null && !ttsInitializing) {
                initTtsLocked();
            } else if (ttsReady && currentJob == null) {
                runNextJobLocked();
            }
        }
        return START_NOT_STICKY;
    }

    private Notification buildForegroundNotification(String alarmId, String title, String label) {
        Intent open = new Intent(this, MainActivity.class);
        open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int reqBase = (alarmId == null || alarmId.isEmpty()) ? FG_NOTIF_ID : alarmId.hashCode();
        PendingIntent contentPi = PendingIntent.getActivity(this, reqBase, open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        NotificationCompat.Builder b = new NotificationCompat.Builder(this, LabAlarmReceiver.CHANNEL_VOICE_ID)
                .setSmallIcon(android.R.drawable.ic_lock_idle_alarm)
                .setContentTitle(title)
                .setContentText(label.isEmpty() ? "Đang đọc thông báo kết quả..." : label)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setCategory(NotificationCompat.CATEGORY_ALARM)
                .setContentIntent(contentPi)
                .setSilent(true)
                .setOngoing(true);

        if (alarmId != null && !alarmId.isEmpty()) {
            Intent dismiss = new Intent(this, LabAlarmReceiver.class);
            dismiss.setAction(LabAlarmBridge.ACTION_DISMISS);
            dismiss.putExtra(EXTRA_ALARM_ID, alarmId);
            PendingIntent dismissPi = PendingIntent.getBroadcast(this, reqBase ^ 0x55AA, dismiss,
                    PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            b.addAction(android.R.drawable.ic_menu_close_clear_cancel, "Tắt nhắc", dismissPi);
        }
        return b.build();
    }

    private void updateForegroundNotification(SpeechJob job) {
        if (job == null) return;
        try {
            NotificationManagerCompat.from(this).notify(
                    FG_NOTIF_ID,
                    buildForegroundNotification(job.alarmId, job.title, job.label)
            );
        } catch (SecurityException ignored) {
        } catch (Exception ignored) {}
    }

    private void acquireWakeLockLocked() {
        try {
            if (wakeLock == null) {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "labentry:alarm_tts");
                    wakeLock.setReferenceCounted(false);
                }
            }
            if (wakeLock != null) {
                wakeLock.acquire(WAKE_LOCK_MS);
            }
        } catch (Exception ignored) {}
    }

    private void releaseWakeLockLocked() {
        try {
            if (wakeLock != null && wakeLock.isHeld()) {
                wakeLock.release();
            }
        } catch (Exception ignored) {}
    }

    private void initTtsLocked() {
        ttsInitializing = true;
        final TextToSpeech[] holder = new TextToSpeech[1];
        try {
            holder[0] = new TextToSpeech(getApplicationContext(), status -> {
                synchronized (lock) {
                    ttsInitializing = false;
                    if (this.tts == null && holder[0] != null) {
                        this.tts = holder[0];
                    }
                    if (destroyed || status != TextToSpeech.SUCCESS || this.tts == null) {
                        ttsReady = false;
                        fallbackNotifyPendingJobsLocked();
                        stopPlaybackAndSelf();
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
                        ttsReady = true;
                        if (currentJob == null) {
                            runNextJobLocked();
                        }
                    } catch (Exception ignored) {
                        ttsReady = false;
                        fallbackNotifyPendingJobsLocked();
                        stopPlaybackAndSelf();
                    }
                }
            });
            if (destroyed) {
                if (holder[0] != null) {
                    try { holder[0].stop(); holder[0].shutdown(); } catch (Exception ignored) {}
                }
                this.tts = null;
                this.ttsInitializing = false;
                this.ttsReady = false;
            } else if (this.tts == null) {
                this.tts = holder[0];
            }
        } catch (Exception ignored) {
            ttsInitializing = false;
            ttsReady = false;
            this.tts = null;
            fallbackNotifyPendingJobsLocked();
            stopPlaybackAndSelf();
        }
    }

    private void fallbackNotifyPendingJobsLocked() {
        if (currentJob != null) {
            LabAlarmReceiver.postFallbackAudibleNotification(
                    this, currentJob.alarmId, currentJob.title, currentJob.label);
            currentJob = null;
        }
        while (!queue.isEmpty()) {
            SpeechJob j = queue.pollFirst();
            if (j != null) {
                LabAlarmReceiver.postFallbackAudibleNotification(this, j.alarmId, j.title, j.label);
            }
        }
    }

    private void cancelScheduledJobTasksLocked() {
        if (pendingSpeakTask != null) {
            mainHandler.removeCallbacks(pendingSpeakTask);
            pendingSpeakTask = null;
        }
        if (pendingTimeoutTask != null) {
            mainHandler.removeCallbacks(pendingTimeoutTask);
            pendingTimeoutTask = null;
        }
        if (pendingFinishTask != null) {
            mainHandler.removeCallbacks(pendingFinishTask);
            pendingFinishTask = null;
        }
        if (pendingToneReleaseTask != null) {
            mainHandler.removeCallbacks(pendingToneReleaseTask);
            pendingToneReleaseTask = null;
        }
        releaseToneLocked();
    }

    private void releaseToneLocked() {
        if (activeTone != null) {
            try { activeTone.stopTone(); } catch (Exception ignored) {}
            try { activeTone.release(); } catch (Exception ignored) {}
            activeTone = null;
        }
    }

    private void prepareLoudAudioLocked() {
        if (audioManager == null) return;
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

    private void restoreAudioLocked() {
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

    private void runNextJobLocked() {
        if (destroyed) return;
        cancelScheduledJobTasksLocked();
        SpeechJob next = queue.pollFirst();
        if (next == null) {
            currentJob = null;
            stopPlaybackAndSelf();
            return;
        }
        currentJob = next;
        activeFinalUtteranceId = null;
        final int jobGen = ++generation;
        updateForegroundNotification(next);
        acquireWakeLockLocked();
        prepareLoudAudioLocked();

        pendingTimeoutTask = () -> finishJob(jobGen);
        mainHandler.postDelayed(pendingTimeoutTask, JOB_TIMEOUT_MS);

        try {
            activeTone = new ToneGenerator(AudioManager.STREAM_ALARM, 100);
            activeTone.startTone(ToneGenerator.TONE_PROP_BEEP2, 260);
            pendingToneReleaseTask = () -> {
                synchronized (lock) {
                    releaseToneLocked();
                }
            };
            mainHandler.postDelayed(pendingToneReleaseTask, 320L);
        } catch (Exception ignored) {
            releaseToneLocked();
        }

        pendingSpeakTask = () -> speakJob(next, jobGen);
        mainHandler.postDelayed(pendingSpeakTask, CHIME_BEFORE_SPEAK_MS);
    }

    private List<Segment> parseSegments(SpeechJob job) {
        List<Segment> out = new ArrayList<>();
        if (job.segmentsJson != null && !job.segmentsJson.trim().isEmpty()) {
            try {
                JSONArray arr = new JSONArray(job.segmentsJson);
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject o = arr.optJSONObject(i);
                    if (o == null) continue;
                    String text = o.optString("text", "").trim();
                    int pauseMs = o.optInt("pauseMs", 0);
                    if (!text.isEmpty()) {
                        out.add(new Segment(text, pauseMs));
                    }
                }
            } catch (Exception ignored) {}
        }
        if (out.isEmpty()) {
            String fb = job.label != null && !job.label.trim().isEmpty()
                    ? (job.title + ". " + job.label)
                    : job.title;
            out.add(new Segment(fb, 0));
        }
        return out;
    }

    private void speakJob(SpeechJob job, int jobGen) {
        synchronized (lock) {
            if (destroyed || jobGen != generation || !ttsReady || tts == null) {
                return;
            }
            List<Segment> segs = parseSegments(job);
            Bundle params = new Bundle();
            params.putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, 1.0f);
            params.putInt(TextToSpeech.Engine.KEY_PARAM_STREAM, AudioManager.STREAM_ALARM);

            long ts = System.currentTimeMillis();
            boolean first = true;
            boolean spokenAny = false;
            String lastId = null;

            for (int pass = 0; pass < 2; pass++) {
                if (pass == 1) {
                    int gapMode = first ? TextToSpeech.QUEUE_FLUSH : TextToSpeech.QUEUE_ADD;
                    String gapId = "bg-repeat-gap-" + jobGen + "-" + ts;
                    tts.playSilentUtterance(REPEAT_PAUSE_MS, gapMode, gapId);
                    first = false;
                    lastId = gapId;
                }
                for (int i = 0; i < segs.size(); i++) {
                    Segment s = segs.get(i);
                    int mode = first ? TextToSpeech.QUEUE_FLUSH : TextToSpeech.QUEUE_ADD;
                    String uid = "bg-tts-" + jobGen + "-" + pass + "-" + i + "-" + ts;
                    int res = tts.speak(s.text, mode, params, uid);
                    if (res == TextToSpeech.SUCCESS) {
                        spokenAny = true;
                        first = false;
                        lastId = uid;
                    }
                    if (s.pauseMs > 0) {
                        int clamped = Math.max(50, Math.min(2000, s.pauseMs));
                        int pMode = first ? TextToSpeech.QUEUE_FLUSH : TextToSpeech.QUEUE_ADD;
                        String pId = "bg-pause-" + jobGen + "-" + pass + "-" + i + "-" + ts;
                        tts.playSilentUtterance(clamped, pMode, pId);
                        first = false;
                        lastId = pId;
                    }
                }
            }

            if (spokenAny && lastId != null) {
                activeFinalUtteranceId = lastId;
            } else {
                LabAlarmReceiver.postFallbackAudibleNotification(this, job.alarmId, job.title, job.label);
                finishJobLocked(jobGen);
            }
        }
    }

    private void onUtteranceFinished(String utteranceId, boolean withTailDelay) {
        synchronized (lock) {
            if (destroyed || utteranceId == null || !utteranceId.equals(activeFinalUtteranceId)) {
                return;
            }
            activeFinalUtteranceId = null;
            final int jobGen = generation;
            if (pendingFinishTask != null) {
                mainHandler.removeCallbacks(pendingFinishTask);
                pendingFinishTask = null;
            }
            if (withTailDelay) {
                pendingFinishTask = () -> finishJob(jobGen);
                mainHandler.postDelayed(pendingFinishTask, TAIL_RESTORE_DELAY_MS);
            } else {
                finishJobLocked(jobGen);
            }
        }
    }

    private void finishJob(int jobGen) {
        synchronized (lock) {
            finishJobLocked(jobGen);
        }
    }

    private void finishJobLocked(int jobGen) {
        if (destroyed || jobGen != generation) return;
        cancelScheduledJobTasksLocked();
        currentJob = null;
        activeFinalUtteranceId = null;
        if (!queue.isEmpty()) {
            runNextJobLocked();
        } else {
            stopPlaybackAndSelf();
        }
    }

    private void stopPlaybackAndSelf() {
        synchronized (lock) {
            generation++;
            queue.clear();
            currentJob = null;
            activeFinalUtteranceId = null;
            cancelScheduledJobTasksLocked();
            if (tts != null) {
                try { tts.stop(); } catch (Exception ignored) {}
                try { tts.shutdown(); } catch (Exception ignored) {}
                tts = null;
            }
            ttsInitializing = false;
            ttsReady = false;
            restoreAudioLocked();
            releaseWakeLockLocked();
        }
        try {
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE);
        } catch (Exception ignored) {}
        stopSelf();
    }

    @Override
    public void onDestroy() {
        synchronized (SERVICE_LOCK) {
            if (activeInstance == this) {
                activeInstance = null;
            }
        }
        synchronized (lock) {
            destroyed = true;
            generation++;
            queue.clear();
            currentJob = null;
            activeFinalUtteranceId = null;
            cancelScheduledJobTasksLocked();
            if (tts != null) {
                try { tts.stop(); } catch (Exception ignored) {}
                try { tts.shutdown(); } catch (Exception ignored) {}
                tts = null;
            }
            ttsInitializing = false;
            ttsReady = false;
            restoreAudioLocked();
            releaseWakeLockLocked();
        }
        super.onDestroy();
    }
}
