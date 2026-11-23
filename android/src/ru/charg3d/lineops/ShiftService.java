package ru.charg3d.lineops;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.net.wifi.WifiManager;
import android.os.VibrationEffect;
import android.os.Vibrator;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

/**
 * Смена инженера: постоянное уведомление «на смене» держит процесс живым, а
 * частичная блокировка сна не даёт телефону в кармане оборвать связь с
 * сервером. Вызовы приходят по тому же WebSocket, что и в браузере; служба
 * лишь показывает их уведомлением, когда экран погашен или открыт другой экран.
 */
public class ShiftService extends Service {
    private static final String CH_SHIFT = "shift";
    private static final String CH_CALL = "calls";
    private static final String CH_AOG = "aog";
    private static final String CH_CHAT = "chat";
    private static final int ID_SHIFT = 1;
    private static final int ID_CALL = 2;
    private static final int ID_CHAT = 3;
    private static final long[] CALL_VIBRATION = {0, 400, 200, 400};
    private static final long[] AOG_VIBRATION = {0, 800, 300, 800, 300, 800, 300, 800};
    private static final long[] CHAT_VIBRATION = {0, 80, 40, 80};

    private PowerManager.WakeLock wake;
    private WifiManager.WifiLock wifiLock;
    private ScheduledExecutorService executor;
    private static String lastCallId;

    static void start(Context ctx, String title) {
        Intent i = new Intent(ctx, ShiftService.class).putExtra("title", title);
        if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i);
        else ctx.startService(i);
    }

    static void stop(Context ctx) {
        clearCall(ctx);
        ctx.stopService(new Intent(ctx, ShiftService.class));
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        channels(this);
        String title = intent != null ? intent.getStringExtra("title") : null;
        Notification n = builder(this, CH_SHIFT)
                .setContentTitle(title == null || title.isEmpty() ? "LineOps · на смене" : title)
                .setContentText("Вызовы диспетчерской придут сюда")
                .setOngoing(true)
                .build();
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(ID_SHIFT, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE | ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
        } else {
            startForeground(ID_SHIFT, n);
        }
        if (wake == null) {
            PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
            wake = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "LineOps:shift");
            wake.setReferenceCounted(false);
            // Смена не длиннее 14 часов: забытая блокировка не посадит батарею насовсем
            wake.acquire(14L * 60 * 60 * 1000);
        }
        if (wifiLock == null) {
            WifiManager wm = (WifiManager) getApplicationContext().getSystemService(WIFI_SERVICE);
            if (wm != null) {
                wifiLock = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "LineOps:wifi");
                wifiLock.setReferenceCounted(false);
                wifiLock.acquire();
            }
        }
        if (executor == null || executor.isShutdown()) {
            executor = Executors.newSingleThreadScheduledExecutor();
            executor.scheduleWithFixedDelay(() -> {
                MainActivity act = MainActivity.getInstance();
                if (act != null) {
                    act.runOnUiThread(act::pingWebView);
                }
            }, 2, 5, TimeUnit.SECONDS);
        }
        return START_NOT_STICKY;
    }

    @Override
    public void onDestroy() {
        if (executor != null) {
            executor.shutdownNow();
            executor = null;
        }
        if (wifiLock != null && wifiLock.isHeld()) {
            wifiLock.release();
            wifiLock = null;
        }
        if (wake != null && wake.isHeld()) wake.release();
        wake = null;
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    static void showCall(Context ctx, String id, String title, String text, boolean aog) {
        // Тот же вызов приходит с каждым снимком: звенит только новый
        if (id != null && id.equals(lastCallId)) return;
        lastCallId = id;
        channels(ctx);
        Notification.Builder b = builder(ctx, aog ? CH_AOG : CH_CALL)
                .setContentTitle(title)
                .setContentText(text)
                .setStyle(new Notification.BigTextStyle().bigText(text))
                .setCategory(Notification.CATEGORY_CALL)
                .setAutoCancel(true);
        if (Build.VERSION.SDK_INT < 26) {
            b.setPriority(aog ? Notification.PRIORITY_MAX : Notification.PRIORITY_HIGH)
             .setVibrate(aog ? AOG_VIBRATION : CALL_VIBRATION)
             .setSound(RingtoneManager.getDefaultUri(aog ? RingtoneManager.TYPE_ALARM : RingtoneManager.TYPE_NOTIFICATION));
        }
        b.setFullScreenIntent(openApp(ctx), true);
        nm(ctx).notify(ID_CALL, b.build());
        vibrate(ctx, aog ? AOG_VIBRATION : CALL_VIBRATION);
    }

    static void clearCall(Context ctx) {
        lastCallId = null;
        nm(ctx).cancel(ID_CALL);
    }

    static void showChat(Context ctx, String id, String title, String text) {
        channels(ctx);
        Notification.Builder b = builder(ctx, CH_CHAT)
                .setContentTitle(title == null || title.isEmpty() ? "Сообщение LineTime" : title)
                .setContentText(text == null ? "" : text)
                .setStyle(new Notification.BigTextStyle().bigText(text == null ? "" : text))
                .setCategory(Notification.CATEGORY_MESSAGE)
                .setAutoCancel(true);
        if (Build.VERSION.SDK_INT < 26) {
            b.setPriority(Notification.PRIORITY_DEFAULT)
             .setVibrate(CHAT_VIBRATION)
             .setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION));
        }
        nm(ctx).notify(ID_CHAT, b.build());
        vibrate(ctx, CHAT_VIBRATION);
    }

    private static void vibrate(Context ctx, long[] pattern) {
        Vibrator v = (Vibrator) ctx.getSystemService(VIBRATOR_SERVICE);
        if (v == null || !v.hasVibrator()) return;
        if (Build.VERSION.SDK_INT >= 26) v.vibrate(VibrationEffect.createWaveform(pattern, -1));
        else v.vibrate(pattern, -1);
    }

    private static Notification.Builder builder(Context ctx, String channel) {
        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(ctx, channel) : new Notification.Builder(ctx);
        return b.setSmallIcon(R.drawable.ic_stat)
                .setColor(0xFF3B82F6)
                .setContentIntent(openApp(ctx))
                .setShowWhen(true);
    }

    private static PendingIntent openApp(Context ctx) {
        Intent i = new Intent(ctx, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT);
        return PendingIntent.getActivity(ctx, 0, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private static NotificationManager nm(Context ctx) {
        return (NotificationManager) ctx.getSystemService(NOTIFICATION_SERVICE);
    }

    private static void channels(Context ctx) {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager m = nm(ctx);
        NotificationChannel shift = new NotificationChannel(CH_SHIFT, "Смена", NotificationManager.IMPORTANCE_LOW);
        shift.setShowBadge(false);
        NotificationChannel call = new NotificationChannel(CH_CALL, "Вызовы", NotificationManager.IMPORTANCE_HIGH);
        call.enableVibration(true);
        call.setVibrationPattern(CALL_VIBRATION);
        NotificationChannel aog = new NotificationChannel(CH_AOG, "Тревога AOG", NotificationManager.IMPORTANCE_HIGH);
        aog.enableVibration(true);
        aog.setVibrationPattern(AOG_VIBRATION);
        aog.setBypassDnd(true);
        aog.setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM),
                new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build());
        m.createNotificationChannel(shift);
        m.createNotificationChannel(call);
        m.createNotificationChannel(aog);
        NotificationChannel chat = new NotificationChannel(CH_CHAT, "Сообщения LineTime", NotificationManager.IMPORTANCE_HIGH);
        chat.enableVibration(true);
        chat.setVibrationPattern(CHAT_VIBRATION);
        m.createNotificationChannel(chat);
    }
}
