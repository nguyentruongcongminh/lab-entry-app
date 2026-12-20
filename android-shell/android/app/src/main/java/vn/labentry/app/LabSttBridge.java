package vn.labentry.app;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import androidx.core.content.ContextCompat;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Cầu nối nhận dạng giọng nói native (SpeechRecognizer vi-VN) cho vỏ Android của LabEntry.
 * WebView Android không hỗ trợ webkitSpeechRecognition ổn định nên phía web ưu tiên
 * gọi window.LabSttNative.start(optionsJson) / stop() / cancel() khi có cầu nối này.
 * Mọi thao tác với SpeechRecognizer đều chạy trên Main Thread theo yêu cầu của Android.
 */
public class LabSttBridge {
    private static final long RMS_THROTTLE_MS = 120L;

    private final MainActivity activity;
    private final Context ctx;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final AtomicInteger sessionGen = new AtomicInteger(0);

    private volatile WebView webView;
    private SpeechRecognizer recognizer;
    private volatile boolean listening = false;
    private volatile boolean destroyed = false;
    private boolean pendingStart = false;
    private int pendingGen = 0;
    private String pendingOptionsJson = "{}";
    private boolean recreateOnNextStart = false;
    private long lastRmsEmitMs = 0L;

    public LabSttBridge(MainActivity activity) {
        this.activity = activity;
        this.ctx = activity.getApplicationContext();
    }

    public void setWebView(WebView wv) {
        this.webView = wv;
    }

    @JavascriptInterface
    public boolean isAvailable() {
        if (destroyed) return false;
        try {
            return SpeechRecognizer.isRecognitionAvailable(ctx);
        } catch (Exception ignored) {
            return false;
        }
    }

    @JavascriptInterface
    public boolean isOnDeviceAvailable() {
        if (destroyed) return false;
        try {
            return android.os.Build.VERSION.SDK_INT >= 33 && SpeechRecognizer.isOnDeviceRecognitionAvailable(ctx);
        } catch (Exception ignored) {
            return false;
        }
    }

    @JavascriptInterface
    public boolean hasPermission() {
        try {
            return ContextCompat.checkSelfPermission(ctx, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
        } catch (Exception ignored) {
            return false;
        }
    }

    @JavascriptInterface
    public String start(String optionsJson) {
        if (destroyed) return "ERR";
        if (!isAvailable()) return "UNAVAILABLE";
        final String opts = (optionsJson == null || optionsJson.trim().isEmpty()) ? "{}" : optionsJson;
        final int gen = sessionGen.incrementAndGet();

        if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            synchronized (this) {
                pendingStart = true;
                pendingGen = gen;
                pendingOptionsJson = opts;
            }
            activity.requestAudioForStt();
            return "NEED_PERM";
        }

        synchronized (this) {
            pendingStart = false;
            pendingOptionsJson = opts;
        }
        mainHandler.post(() -> startInternalOnMain(gen, opts));
        return "OK";
    }

    @JavascriptInterface
    public void stop() {
        final int gen = sessionGen.get();
        mainHandler.post(() -> {
            if (destroyed || gen != sessionGen.get()) return;
            if (recognizer != null && listening) {
                try {
                    recognizer.stopListening();
                } catch (Exception ignored) {}
            }
        });
    }

    @JavascriptInterface
    public void cancel() {
        final int prevGen = sessionGen.getAndIncrement();
        synchronized (this) {
            pendingStart = false;
        }
        mainHandler.post(() -> {
            boolean wasListening = listening;
            listening = false;
            if (recognizer != null) {
                try {
                    recognizer.cancel();
                } catch (Exception ignored) {}
            }
            if (wasListening && !destroyed) {
                emitEvent(buildSimpleEvent("end", prevGen));
            }
        });
    }

    public void onAudioPermissionResult(boolean granted) {
        final boolean shouldStart;
        final int gen;
        final String opts;
        synchronized (this) {
            shouldStart = pendingStart;
            gen = pendingGen;
            opts = pendingOptionsJson;
            pendingStart = false;
        }
        if (destroyed || gen != sessionGen.get()) return;
        if (!granted) {
            emitErrorEvent("permission", SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS, "Chưa cấp quyền micro để nhận dạng giọng nói", gen);
            return;
        }
        if (shouldStart) {
            mainHandler.post(() -> startInternalOnMain(gen, opts));
        }
    }

    public void onHostPause() {
        synchronized (this) {
            if (pendingStart) return;
        }
        cancel();
    }

    public void shutdown() {
        destroyed = true;
        sessionGen.incrementAndGet();
        synchronized (this) {
            pendingStart = false;
        }
        if (Looper.myLooper() == Looper.getMainLooper()) {
            destroyRecognizerOnMain();
        } else {
            mainHandler.post(this::destroyRecognizerOnMain);
        }
    }

    private void destroyRecognizerOnMain() {
        listening = false;
        if (recognizer != null) {
            try { recognizer.cancel(); } catch (Exception ignored) {}
            try { recognizer.destroy(); } catch (Exception ignored) {}
            recognizer = null;
        }
    }

    private void startInternalOnMain(final int gen, String optionsJson) {
        if (destroyed || gen != sessionGen.get()) return;
        if (!isAvailable()) {
            emitErrorEvent("unavailable", -1, "Thiết bị chưa bật dịch vụ nhận dạng giọng nói", gen);
            return;
        }

        if (listening && recognizer != null) {
            try { recognizer.cancel(); } catch (Exception ignored) {}
            listening = false;
        }
        if (recreateOnNextStart || recognizer == null) {
            destroyRecognizerOnMain();
            try {
                recognizer = SpeechRecognizer.createSpeechRecognizer(ctx);
                recreateOnNextStart = false;
            } catch (Exception e) {
                recognizer = null;
                emitErrorEvent("client", SpeechRecognizer.ERROR_CLIENT, "Không khởi tạo được bộ nhận dạng giọng nói", gen);
                return;
            }
        }
        if (recognizer == null) {
            emitErrorEvent("client", SpeechRecognizer.ERROR_CLIENT, "Không khởi tạo được bộ nhận dạng giọng nói", gen);
            return;
        }

        String lang = "vi-VN";
        long silenceMs = 1400L;
        long minLengthMs = 0L;
        int maxResults = 6;
        boolean preferOffline = false;
        try {
            JSONObject obj = new JSONObject(optionsJson == null ? "{}" : optionsJson);
            String optLang = obj.optString("lang", "vi-VN").trim();
            if (!optLang.isEmpty()) lang = optLang;
            long optSil = obj.optLong("silenceMs", 1400L);
            if (optSil >= 500L && optSil <= 6000L) silenceMs = optSil;
            long optMinLen = obj.optLong("minLengthMs", 0L);
            if (optMinLen >= 0L && optMinLen <= 10000L) minLengthMs = optMinLen;
            int optMax = obj.optInt("maxResults", 6);
            if (optMax >= 1 && optMax <= 10) maxResults = optMax;
            preferOffline = obj.optBoolean("preferOffline", false);
        } catch (Exception ignored) {}

        recognizer.setRecognitionListener(createListener(gen));

        Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, lang);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, lang);
        intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
        intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, maxResults);
        intent.putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, ctx.getPackageName());
        intent.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, silenceMs);
        intent.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, Math.max(450L, silenceMs - 250L));
        if (minLengthMs > 0L) {
            intent.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_MINIMUM_LENGTH_MILLIS, minLengthMs);
        }
        if (preferOffline) {
            intent.putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true);
        }

        try {
            lastRmsEmitMs = 0L;
            listening = true;
            recognizer.startListening(intent);
        } catch (Exception e) {
            listening = false;
            recreateOnNextStart = true;
            emitErrorEvent("client", SpeechRecognizer.ERROR_CLIENT, "Không bật được micro nhận dạng giọng nói", gen);
        }
    }

    private RecognitionListener createListener(final int gen) {
        return new RecognitionListener() {
            @Override
            public void onReadyForSpeech(Bundle params) {
                if (destroyed || gen != sessionGen.get()) return;
                emitEvent(buildSimpleEvent("ready", gen));
            }

            @Override
            public void onBeginningOfSpeech() {
                if (destroyed || gen != sessionGen.get()) return;
                emitEvent(buildSimpleEvent("speech_start", gen));
            }

            @Override
            public void onRmsChanged(float rmsdB) {
                if (destroyed || gen != sessionGen.get()) return;
                long now = SystemClock.elapsedRealtime();
                if (now - lastRmsEmitMs < RMS_THROTTLE_MS) return;
                lastRmsEmitMs = now;
                try {
                    JSONObject ev = new JSONObject();
                    ev.put("type", "rms");
                    ev.put("value", rmsdB);
                    ev.put("gen", gen);
                    emitEvent(ev);
                } catch (Exception ignored) {}
            }

            @Override
            public void onBufferReceived(byte[] buffer) {}

            @Override
            public void onEndOfSpeech() {
                if (destroyed || gen != sessionGen.get()) return;
                emitEvent(buildSimpleEvent("speech_end", gen));
            }

            @Override
            public void onError(int error) {
                if (destroyed || gen != sessionGen.get()) return;
                listening = false;
                if (error == SpeechRecognizer.ERROR_CLIENT
                        || error == SpeechRecognizer.ERROR_RECOGNIZER_BUSY
                        || error == SpeechRecognizer.ERROR_AUDIO) {
                    recreateOnNextStart = true;
                }
                emitErrorEvent(mapErrorCode(error), error, mapErrorMessage(error), gen);
            }

            @Override
            public void onResults(Bundle results) {
                if (destroyed || gen != sessionGen.get()) return;
                listening = false;
                ArrayList<String> list = results != null
                        ? results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                        : null;
                float[] scores = results != null
                        ? results.getFloatArray(SpeechRecognizer.CONFIDENCE_SCORES)
                        : null;
                String best = (list != null && !list.isEmpty() && list.get(0) != null) ? list.get(0).trim() : "";
                try {
                    JSONArray alts = new JSONArray();
                    JSONArray confs = new JSONArray();
                    if (list != null) {
                        int limit = Math.min(10, list.size());
                        for (int i = 0; i < limit; i++) {
                            String s = list.get(i);
                            if (s != null && !s.trim().isEmpty()) {
                                alts.put(s.trim());
                                double c = (scores != null && i < scores.length && !Float.isNaN(scores[i]) && !Float.isInfinite(scores[i])) ? scores[i] : -1.0;
                                confs.put(c);
                            }
                        }
                    }
                    JSONObject ev = new JSONObject();
                    ev.put("type", "final");
                    ev.put("text", best);
                    ev.put("alternatives", alts);
                    ev.put("confidences", confs);
                    ev.put("gen", gen);
                    emitEvent(ev);
                } catch (Exception ignored) {}
            }

            @Override
            public void onPartialResults(Bundle partialResults) {
                if (destroyed || gen != sessionGen.get()) return;
                ArrayList<String> list = partialResults != null
                        ? partialResults.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                        : null;
                String text = (list != null && !list.isEmpty() && list.get(0) != null) ? list.get(0).trim() : "";
                if (text.isEmpty()) return;
                try {
                    JSONObject ev = new JSONObject();
                    ev.put("type", "partial");
                    ev.put("text", text);
                    ev.put("gen", gen);
                    emitEvent(ev);
                } catch (Exception ignored) {}
            }

            @Override
            public void onEvent(int eventType, Bundle params) {}
        };
    }

    private String mapErrorCode(int error) {
        switch (error) {
            case SpeechRecognizer.ERROR_NO_MATCH:
                return "no_match";
            case SpeechRecognizer.ERROR_SPEECH_TIMEOUT:
                return "speech_timeout";
            case SpeechRecognizer.ERROR_NETWORK:
            case SpeechRecognizer.ERROR_NETWORK_TIMEOUT:
                return "network";
            case SpeechRecognizer.ERROR_AUDIO:
                return "audio";
            case SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS:
                return "permission";
            case SpeechRecognizer.ERROR_RECOGNIZER_BUSY:
                return "busy";
            case SpeechRecognizer.ERROR_SERVER:
                return "server";
            case SpeechRecognizer.ERROR_CLIENT:
                return "client";
            default:
                return "unknown";
        }
    }

    private String mapErrorMessage(int error) {
        switch (error) {
            case SpeechRecognizer.ERROR_NO_MATCH:
                return "Không nghe rõ — thử nói lại";
            case SpeechRecognizer.ERROR_SPEECH_TIMEOUT:
                return "Hết thời gian chờ nói";
            case SpeechRecognizer.ERROR_NETWORK:
            case SpeechRecognizer.ERROR_NETWORK_TIMEOUT:
                return "Mạng chậm hoặc mất kết nối khi nhận dạng giọng nói";
            case SpeechRecognizer.ERROR_AUDIO:
                return "Lỗi thu âm từ micro";
            case SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS:
                return "Chưa cấp quyền micro";
            case SpeechRecognizer.ERROR_RECOGNIZER_BUSY:
                return "Bộ nhận dạng giọng nói đang bận";
            case SpeechRecognizer.ERROR_SERVER:
                return "Dịch vụ nhận dạng giọng nói tạm thời lỗi";
            default:
                return "Không nhận dạng được giọng nói";
        }
    }

    private JSONObject buildSimpleEvent(String type, int gen) {
        JSONObject ev = new JSONObject();
        try {
            ev.put("type", type);
            ev.put("gen", gen);
        } catch (Exception ignored) {}
        return ev;
    }

    private void emitErrorEvent(String code, int rawCode, String message, int gen) {
        try {
            JSONObject ev = new JSONObject();
            ev.put("type", "error");
            ev.put("code", code);
            ev.put("rawCode", rawCode);
            ev.put("message", message);
            ev.put("gen", gen);
            emitEvent(ev);
        } catch (Exception ignored) {}
    }

    private void emitEvent(JSONObject ev) {
        if (destroyed || ev == null) return;
        final WebView wv = this.webView;
        if (wv == null) return;
        final String js = "window.__onNativeSttEvent && window.__onNativeSttEvent(" + JSONObject.quote(ev.toString()) + ");";
        activity.runOnUiThread(() -> {
            try {
                wv.evaluateJavascript(js, null);
            } catch (Exception ignored) {}
        });
    }
}
