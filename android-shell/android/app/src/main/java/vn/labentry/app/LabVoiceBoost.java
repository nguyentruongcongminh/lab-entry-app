package vn.labentry.app;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioTrack;
import android.media.audiofx.LoudnessEnhancer;
import android.os.SystemClock;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.util.Locale;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

/**
 * Bộ khuếch đại giọng đọc TTS bằng xử lý PCM + giới hạn mềm tanh + LoudnessEnhancer.
 * TTS tiếng Việt thường tổng hợp ở mức -18..-22 dBFS nên nghe nhỏ ngay cả khi đẩy
 * âm lượng hệ thống lên 100%; lớp này chuẩn hóa RMS đoạn có tiếng nói kèm bù DSP.
 */
public final class LabVoiceBoost {
    public static final float TARGET_ACTIVE_RMS = 0.38f;
    public static final float MIN_GAIN = 2.0f;
    public static final float MAX_GAIN = 4.5f;
    public static final int LOUDNESS_ALARM_MB = 600;
    public static final int LOUDNESS_MEDIA_MB = 500;

    private static final String TMP_DIR_NAME = "lab_tts_tmp";
    private static final AtomicInteger FILE_SEQ = new AtomicInteger(0);

    public interface CancelCheck {
        boolean isCancelled();
    }

    public static final class BoostedPcm {
        public final byte[] pcm16;
        public final int sampleRate;
        public final int channels;

        public BoostedPcm(byte[] pcm16, int sampleRate, int channels) {
            this.pcm16 = pcm16;
            this.sampleRate = sampleRate;
            this.channels = channels;
        }
    }

    private LabVoiceBoost() {}

    public static File createTempWav(Context ctx, String prefix) {
        File dir = new File(ctx.getCacheDir(), TMP_DIR_NAME);
        if (!dir.exists()) {
            //noinspection ResultOfMethodCallIgnored
            dir.mkdirs();
        }
        String clean = (prefix == null || prefix.isEmpty()) ? "tts" : prefix.replaceAll("[^a-zA-Z0-9_-]", "_");
        return new File(dir, clean + "-" + System.currentTimeMillis() + "-" + FILE_SEQ.incrementAndGet() + ".wav");
    }

    public static void safeDelete(File f) {
        if (f != null && f.exists()) {
            try {
                //noinspection ResultOfMethodCallIgnored
                f.delete();
            } catch (Exception ignored) {}
        }
    }

    public static void cleanupTempDir(Context ctx) {
        if (ctx == null) return;
        try {
            File dir = new File(ctx.getCacheDir(), TMP_DIR_NAME);
            File[] files = dir.listFiles();
            if (files != null) {
                for (File f : files) {
                    safeDelete(f);
                }
            }
        } catch (Exception ignored) {}
    }

    private static int readLe16(byte[] b, int off) {
        return (b[off] & 0xFF) | ((b[off + 1] & 0xFF) << 8);
    }

    private static long readLe32Unsigned(byte[] b, int off) {
        return (b[off] & 0xFFL)
                | ((b[off + 1] & 0xFFL) << 8)
                | ((b[off + 2] & 0xFFL) << 16)
                | ((b[off + 3] & 0xFFL) << 24);
    }

    private static byte[] readAllBytes(File file) {
        if (file == null || !file.isFile()) return null;
        long len = file.length();
        if (len < 44L || len > 32L * 1024L * 1024L) return null;
        try (FileInputStream fis = new FileInputStream(file);
             ByteArrayOutputStream out = new ByteArrayOutputStream((int) len)) {
            byte[] buf = new byte[8192];
            int n;
            while ((n = fis.read(buf)) >= 0) {
                if (n > 0) out.write(buf, 0, n);
            }
            return out.toByteArray();
        } catch (Exception e) {
            return null;
        }
    }

    public static BoostedPcm parseAndBoostWav(File wavFile, float targetRms, float maxGain) {
        byte[] raw = readAllBytes(wavFile);
        if (raw == null || raw.length < 44) return null;
        if (raw[0] != 'R' || raw[1] != 'I' || raw[2] != 'F' || raw[3] != 'F'
                || raw[8] != 'W' || raw[9] != 'A' || raw[10] != 'V' || raw[11] != 'E') {
            return null;
        }

        int audioFormat = -1;
        int channels = 0;
        int sampleRate = 0;
        int bitsPerSample = 0;
        int dataOffset = -1;
        int dataLength = 0;

        int pos = 12;
        while (pos + 8 <= raw.length) {
            String chunkId = new String(raw, pos, 4, java.nio.charset.StandardCharsets.US_ASCII);
            long chunkSize = readLe32Unsigned(raw, pos + 4);
            int bodyStart = pos + 8;
            if ("fmt ".equals(chunkId) && bodyStart + 16 <= raw.length) {
                audioFormat = readLe16(raw, bodyStart);
                channels = readLe16(raw, bodyStart + 2);
                sampleRate = (int) readLe32Unsigned(raw, bodyStart + 4);
                bitsPerSample = readLe16(raw, bodyStart + 14);
            } else if ("data".equals(chunkId)) {
                int avail = raw.length - bodyStart;
                int actual = (chunkSize == 0L || chunkSize == 0xFFFFFFFFL || chunkSize > avail)
                        ? avail
                        : (int) chunkSize;
                dataOffset = bodyStart;
                dataLength = actual & ~1;
                break;
            }
            long step = chunkSize + (chunkSize & 1L);
            if (bodyStart + step > raw.length || step < 0) break;
            pos = (int) (bodyStart + step);
        }

        if (audioFormat != 1 || bitsPerSample != 16 || (channels != 1 && channels != 2)
                || sampleRate < 8000 || sampleRate > 96000 || dataOffset < 0 || dataLength <= 0) {
            return null;
        }

        byte[] pcm = new byte[dataLength];
        System.arraycopy(raw, dataOffset, pcm, 0, dataLength);

        int sampleCount = dataLength / 2;
        long activeSqSum = 0L;
        int activeCount = 0;
        int peak = 0;
        for (int i = 0; i < dataLength; i += 2) {
            short s = (short) ((pcm[i] & 0xFF) | (pcm[i + 1] << 8));
            int abs = s == Short.MIN_VALUE ? 32768 : Math.abs((int) s);
            if (abs > peak) peak = abs;
            if (abs >= 300) {
                activeSqSum += (long) abs * (long) abs;
                activeCount++;
            }
        }

        if (peak < 150 || activeCount == 0 || sampleCount == 0) {
            return new BoostedPcm(pcm, sampleRate, channels);
        }

        double activeRms = Math.sqrt((double) activeSqSum / activeCount) / 32768.0;
        float gain = (float) (targetRms / Math.max(activeRms, 0.01));
        if (gain < MIN_GAIN) gain = MIN_GAIN;
        if (gain > maxGain) gain = maxGain;

        for (int i = 0; i < dataLength; i += 2) {
            short s = (short) ((pcm[i] & 0xFF) | (pcm[i + 1] << 8));
            double x = (s / 32768.0) * gain;
            double ax = Math.abs(x);
            double y;
            if (ax <= 0.72) {
                y = x;
            } else {
                double soft = 0.72 + 0.26 * Math.tanh((ax - 0.72) / 0.26);
                y = x < 0.0 ? -soft : soft;
            }
            int out = (int) Math.round(y * 32767.0);
            if (out > 32767) out = 32767;
            else if (out < -32768) out = -32768;
            pcm[i] = (byte) (out & 0xFF);
            pcm[i + 1] = (byte) ((out >> 8) & 0xFF);
        }

        return new BoostedPcm(pcm, sampleRate, channels);
    }

    public static boolean playBoostedPcm(
            BoostedPcm pcm,
            AudioAttributes attrs,
            int loudnessGainMb,
            CancelCheck cancelCheck,
            AtomicReference<AudioTrack> activeTrackRef
    ) {
        if (pcm == null || pcm.pcm16 == null || pcm.pcm16.length == 0) return false;
        if (cancelCheck != null && cancelCheck.isCancelled()) return false;

        int channelMask = (pcm.channels == 2)
                ? AudioFormat.CHANNEL_OUT_STEREO
                : AudioFormat.CHANNEL_OUT_MONO;
        int minBuf = AudioTrack.getMinBufferSize(pcm.sampleRate, channelMask, AudioFormat.ENCODING_PCM_16BIT);
        if (minBuf <= 0) return false;
        int bufSize = Math.max(minBuf * 2, 8192);

        AudioTrack track = null;
        LoudnessEnhancer enhancer = null;
        try {
            AudioFormat format = new AudioFormat.Builder()
                    .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                    .setSampleRate(pcm.sampleRate)
                    .setChannelMask(channelMask)
                    .build();
            track = new AudioTrack.Builder()
                    .setAudioAttributes(attrs)
                    .setAudioFormat(format)
                    .setTransferMode(AudioTrack.MODE_STREAM)
                    .setBufferSizeInBytes(bufSize)
                    .build();
            if (track.getState() != AudioTrack.STATE_INITIALIZED) {
                return false;
            }
            if (activeTrackRef != null) {
                activeTrackRef.set(track);
            }
            if (loudnessGainMb > 0) {
                try {
                    enhancer = new LoudnessEnhancer(track.getAudioSessionId());
                    enhancer.setTargetGain(loudnessGainMb);
                    enhancer.setEnabled(true);
                } catch (Throwable ignored) {
                    enhancer = null;
                }
            }
            try {
                track.setVolume(AudioTrack.getMaxVolume());
            } catch (Exception ignored) {}

            track.play();

            int offset = 0;
            byte[] data = pcm.pcm16;
            while (offset < data.length) {
                if (cancelCheck != null && cancelCheck.isCancelled()) {
                    return false;
                }
                int chunk = Math.min(4096, data.length - offset);
                int written = track.write(data, offset, chunk);
                if (written < 0) {
                    return false;
                }
                if (written == 0) {
                    SystemClock.sleep(10L);
                    continue;
                }
                offset += written;
            }

            int frameBytes = Math.max(2, pcm.channels * 2);
            int tailBytes = ((pcm.sampleRate * 120) / 1000) * frameBytes;
            byte[] silence = new byte[Math.min(tailBytes, 4096)];
            int tailLeft = tailBytes;
            while (tailLeft > 0) {
                if (cancelCheck != null && cancelCheck.isCancelled()) {
                    return false;
                }
                int chunk = Math.min(silence.length, tailLeft);
                int written = track.write(silence, 0, chunk);
                if (written <= 0) break;
                tailLeft -= written;
            }

            int dataFrames = data.length / frameBytes;
            long deadline = SystemClock.elapsedRealtime() + 1200L;
            while (SystemClock.elapsedRealtime() < deadline) {
                if (cancelCheck != null && cancelCheck.isCancelled()) {
                    return false;
                }
                if (track.getPlaybackHeadPosition() >= dataFrames) {
                    break;
                }
                SystemClock.sleep(20L);
            }
            return cancelCheck == null || !cancelCheck.isCancelled();
        } catch (Throwable t) {
            return false;
        } finally {
            if (activeTrackRef != null) {
                activeTrackRef.compareAndSet(track, null);
            }
            if (enhancer != null) {
                try { enhancer.setEnabled(false); } catch (Throwable ignored) {}
                try { enhancer.release(); } catch (Throwable ignored) {}
            }
            if (track != null) {
                try {
                    if (track.getPlayState() == AudioTrack.PLAYSTATE_PLAYING) {
                        track.pause();
                        track.flush();
                    }
                    track.stop();
                } catch (Exception ignored) {}
                try { track.release(); } catch (Exception ignored) {}
            }
        }
    }

    public static void stopTrack(AtomicReference<AudioTrack> ref) {
        if (ref == null) return;
        AudioTrack t = ref.getAndSet(null);
        if (t != null) {
            try { t.pause(); } catch (Exception ignored) {}
            try { t.flush(); } catch (Exception ignored) {}
            try { t.stop(); } catch (Exception ignored) {}
        }
    }

    public static boolean sleepInterruptible(long ms, CancelCheck cancelCheck) {
        if (ms <= 0L) return cancelCheck == null || !cancelCheck.isCancelled();
        long end = SystemClock.elapsedRealtime() + ms;
        while (true) {
            if (cancelCheck != null && cancelCheck.isCancelled()) return false;
            long rem = end - SystemClock.elapsedRealtime();
            if (rem <= 0L) return true;
            SystemClock.sleep(Math.min(25L, rem));
        }
    }

    @SuppressWarnings("unused")
    private static String unusedLocaleMarker() {
        return Locale.ROOT.toString();
    }
}
