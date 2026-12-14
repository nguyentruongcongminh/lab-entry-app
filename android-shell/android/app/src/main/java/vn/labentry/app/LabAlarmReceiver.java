package vn.labentry.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;

import java.util.HashSet;
import java.util.Set;

/**
 * Nhận sự kiện báo thức tới giờ (và BOOT_COMPLETED để khôi phục báo thức sau reboot):
 * hiện thông báo hệ thống ưu tiên cao — âm thanh + rung — chạm vào thì mở LabEntry.
 */
public class LabAlarmReceiver extends BroadcastReceiver {
    static final String CHANNEL_ID = "labentry_due_alarm";
    static final String CHANNEL_VOICE_ID = "labentry_voice_alarm";

    static void ensureChannel(Context ctx) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            NotificationChannel ch = new NotificationChannel(
                    CHANNEL_ID, "Mẫu tới giờ nhập kết quả", NotificationManager.IMPORTANCE_HIGH);
            ch.setDescription("Báo đúng giờ hẹn nhập kết quả của các xét nghiệm hẹn giờ");
            /* Âm thanh dùng NHẠC BÁO THỨC của máy qua luồng âm thanh BÁO THỨC
               (USAGE_ALARM) — độc lập với âm lượng thông báo thường, để máy đang
               tắt tiếng thông báo vẫn kêu như đồng hồ báo thức. Kênh mới
               (labentry_due_alarm) vì kênh Android không sửa được sau khi đã tạo. */
            android.net.Uri alarmSound = android.media.RingtoneManager.getDefaultUri(
                    android.media.RingtoneManager.TYPE_ALARM);
            android.media.AudioAttributes alarmAttrs = new android.media.AudioAttributes.Builder()
                    .setUsage(android.media.AudioAttributes.USAGE_ALARM)
                    .setContentType(android.media.AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build();
            ch.setSound(alarmSound, alarmAttrs);
            ch.enableVibration(true);
            ch.setVibrationPattern(new long[]{0, 500, 200, 500, 200, 500});
            ch.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
            nm.createNotificationChannel(ch);

            /* Kênh im lặng âm chuông (chỉ rung + hiện thẻ) dành cho nhắc bằng giọng nói
               LabAlarmService, tránh nhạc chuông reo lặp làm át tiếng đọc TTS. */
            NotificationChannel voiceCh = new NotificationChannel(
                    CHANNEL_VOICE_ID, "Đọc nhắc kết quả bằng giọng nói", NotificationManager.IMPORTANCE_HIGH);
            voiceCh.setDescription("Thông báo kèm giọng đọc tiếng Việt khi ứng dụng thu nhỏ hoặc đóng");
            voiceCh.setSound(null, null);
            voiceCh.enableVibration(true);
            voiceCh.setVibrationPattern(new long[]{0, 400, 180, 400});
            voiceCh.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
            nm.createNotificationChannel(voiceCh);
        }
    }

    static Intent buildOpenAppIntent(Context context, String id, String kind) {
        Intent open = new Intent(context, MainActivity.class);
        open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        if (id != null && !id.isEmpty()) {
            open.putExtra(LabAlarmBridge.EXTRA_OPEN_ALARM_ID, id);
            open.putExtra(LabAlarmBridge.EXTRA_OPEN_ALARM_KIND, (kind != null && !kind.isEmpty()) ? kind : "due");
            open.putExtra(LabAlarmBridge.EXTRA_FROM_ALARM_TAP, true);
        }
        return open;
    }

    static PendingIntent dismissPendingIntent(Context context, String id) {
        Intent dismiss = new Intent(context, LabAlarmReceiver.class);
        dismiss.setAction(LabAlarmBridge.ACTION_DISMISS);
        dismiss.putExtra("alarm_id", id);
        return PendingIntent.getBroadcast(context, id.hashCode() ^ 0x55AA, dismiss,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    static void postFallbackAudibleNotification(Context context, String id, String title, String label) {
        postFallbackAudibleNotification(context, id, "due", title, label);
    }

    static void postFallbackAudibleNotification(Context context, String id, String kind, String title, String label) {
        if (context == null || id == null || id.isEmpty()) return;
        ensureChannel(context);
        Intent open = buildOpenAppIntent(context, id, kind);
        PendingIntent content = PendingIntent.getActivity(context, id.hashCode(), open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification notification = new NotificationCompat.Builder(context, CHANNEL_ID)
                .setSmallIcon(android.R.drawable.ic_lock_idle_alarm)
                .setContentTitle(title != null && !title.trim().isEmpty() ? title : "Tới giờ nhập kết quả")
                .setContentText(label)
                .setStyle(new NotificationCompat.BigTextStyle()
                        .bigText(label + " — mở LabEntry để nhập kết quả."))
                .setPriority(NotificationCompat.PRIORITY_MAX)
                .setCategory(NotificationCompat.CATEGORY_ALARM)
                .setContentIntent(content)
                .setFullScreenIntent(content, true)
                .setAutoCancel(true)
                .setVibrate(new long[]{0, 500, 200, 500, 200, 500})
                .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Tắt nhắc", dismissPendingIntent(context, id))
                .build();
        notification.flags |= Notification.FLAG_INSISTENT;
        try {
            NotificationManagerCompat.from(context).notify(id.hashCode(), notification);
        } catch (SecurityException ignored) {
        } catch (Exception ignored) {}
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent == null ? null : intent.getAction();
        SharedPreferences sp = LabAlarmBridge.prefs(context);

        if (LabAlarmBridge.ACTION_DISMISS.equals(action)) {
            String dismissId = intent.getStringExtra("alarm_id");
            LabAlarmService.stopNow(context);
            LabAlarmBridge.cancelAndClear(context, dismissId);
            return;
        }

        if (Intent.ACTION_BOOT_COMPLETED.equals(action)) {
            /* Máy vừa khởi động lại: đặt lại mọi báo thức còn trong tương lai từ registry */
            long now = System.currentTimeMillis();
            Set<String> ids = new HashSet<>(sp.getStringSet(LabAlarmBridge.KEY_IDS, new HashSet<>()));
            for (String id : ids) {
                long at = sp.getLong(id + "|at", 0);
                if (at > now) LabAlarmBridge.scheduleOne(context, id, at);
            }
            return;
        }

        String id = intent == null ? null : intent.getStringExtra("alarm_id");
        if (id == null) return;
        String label = sp.getString(id + "|label", id);
        String kind = sp.getString(id + "|kind", "due");
        String title = sp.getString(id + "|title", "overdue".equals(kind) ? "Mẫu quá hạn chờ kết quả" : "Tới giờ nhập kết quả");
        boolean speak = sp.getBoolean(id + "|speak", false);
        String segments = sp.getString(id + "|segments", "");
        String repeatSegments = sp.getString(id + "|repeatSegments", "");
        long repeatMs = sp.getLong(id + "|repeatMs", 0L);
        int repeatLeft = sp.getInt(id + "|repeatLeft", 0);

        /* Lên lịch nhắc lại nếu còn lượt lặp; nếu hết lượt mới dọn khỏi registry */
        if (repeatLeft > 0 && repeatMs >= 30000L) {
            long nextAt = System.currentTimeMillis() + repeatMs;
            SharedPreferences.Editor ed = sp.edit();
            ed.putLong(id + "|at", nextAt);
            ed.putInt(id + "|repeatLeft", repeatLeft - 1);
            if (repeatSegments != null && !repeatSegments.trim().isEmpty()) {
                ed.putString(id + "|segments", repeatSegments);
            }
            ed.apply();
            LabAlarmBridge.scheduleOne(context, id, nextAt);
        } else {
            Set<String> ids = new HashSet<>(sp.getStringSet(LabAlarmBridge.KEY_IDS, new HashSet<>()));
            ids.remove(id);
            SharedPreferences.Editor ed = sp.edit().putStringSet(LabAlarmBridge.KEY_IDS, ids);
            LabAlarmBridge.removeKeys(ed, id);
            ed.apply();
        }

        ensureChannel(context);
        Intent open = buildOpenAppIntent(context, id, kind);
        PendingIntent content = PendingIntent.getActivity(context, id.hashCode(), open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        if (speak) {
            if (!MainActivity.isForeground()) {
                Notification voiceNotif = new NotificationCompat.Builder(context, CHANNEL_VOICE_ID)
                        .setSmallIcon(android.R.drawable.ic_lock_idle_alarm)
                        .setContentTitle(title)
                        .setContentText(label)
                        .setStyle(new NotificationCompat.BigTextStyle()
                                .bigText(label + " — mở LabEntry để xử lý."))
                        .setPriority(NotificationCompat.PRIORITY_MAX)
                        .setCategory(NotificationCompat.CATEGORY_ALARM)
                        .setContentIntent(content)
                        .setAutoCancel(true)
                        .setVibrate(new long[]{0, 400, 180, 400})
                        .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Tắt nhắc", dismissPendingIntent(context, id))
                        .build();
                try {
                    NotificationManagerCompat.from(context).notify(id.hashCode(), voiceNotif);
                } catch (SecurityException ignored) {}

                Intent svc = new Intent(context, LabAlarmService.class);
                svc.putExtra(LabAlarmService.EXTRA_ALARM_ID, id);
                svc.putExtra(LabAlarmService.EXTRA_KIND, kind);
                svc.putExtra(LabAlarmService.EXTRA_TITLE, title);
                svc.putExtra(LabAlarmService.EXTRA_LABEL, label);
                svc.putExtra(LabAlarmService.EXTRA_SEGMENTS, segments);
                try {
                    ContextCompat.startForegroundService(context, svc);
                } catch (Exception e) {
                    postFallbackAudibleNotification(context, id, kind, title, label);
                }
            } else if ("due".equals(kind)) {
                /* App đang mở ở foreground: JS timerTick() tự đọc qua LabTtsNative nên chỉ hiện thẻ nhẹ không reo chuông */
                Notification silentDue = new NotificationCompat.Builder(context, CHANNEL_VOICE_ID)
                        .setSmallIcon(android.R.drawable.ic_lock_idle_alarm)
                        .setContentTitle(title)
                        .setContentText(label)
                        .setPriority(NotificationCompat.PRIORITY_HIGH)
                        .setCategory(NotificationCompat.CATEGORY_ALARM)
                        .setContentIntent(content)
                        .setAutoCancel(true)
                        .setSilent(true)
                        .build();
                try {
                    NotificationManagerCompat.from(context).notify(id.hashCode(), silentDue);
                } catch (SecurityException ignored) {}
            }
            return;
        }

        /* Chế độ báo thức không đọc giọng nói: kêu chuông báo thức lặp liên tục tới khi mở app */
        postFallbackAudibleNotification(context, id, kind, title, label);
    }
}
