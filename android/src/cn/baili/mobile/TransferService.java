package cn.baili.mobile;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;

/** One foreground session shared by the running transfers in this process. */
public final class TransferService extends Service {
    private static final String CHANNEL = "active_transfers";
    private static final int NOTICE = 1404;
    private static final long LOCK_MS = 15 * 60 * 1000L;
    private static final long HANDOFF_MS = 1500;

    // BackgroundTasks and the service callbacks both run on the main thread.
    private static TransferService current;
    private static boolean starting;
    private static int tasks;
    private static String label;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable finish = () -> {
        if (current == this && tasks == 0) stopSession();
    };
    private PowerManager.WakeLock cpu;
    private NotificationManager notices;

    static void update(Context context, int count, String state) {
        tasks = Math.max(0, count);
        if (tasks == 0) {
            // A reply may hand off to search or image generation in the following UI turn.
            if (current != null) current.deferStop();
            return;
        }
        label = state;
        if (current != null) {
            current.handler.removeCallbacks(current.finish);
            current.refresh();
        } else if (!starting) {
            starting = true;
            try {
                context.startForegroundService(new Intent(context, TransferService.class));
            } catch (IllegalStateException | SecurityException restricted) {
                // Background starts can be restricted. Keep the existing user request running.
                starting = false;
            }
        }
    }

    private Notification notification() {
        Intent returnToApp = new Intent(this, MainActivity.class)
                .setAction(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent open = PendingIntent.getActivity(this, 0, returnToApp,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        int icon = getResources().getIdentifier("ic_transfer", "drawable", getPackageName());
        String status = tasks > 1 ? tasks + " 个任务进行中" : label;
        return new Notification.Builder(this, CHANNEL)
                .setSmallIcon(icon == 0 ? android.R.drawable.stat_notify_sync : icon)
                .setContentTitle("白璃")
                .setContentText(status == null ? "正在处理" : status)
                .setContentIntent(open)
                .setCategory(Notification.CATEGORY_SERVICE)
                .setVisibility(Notification.VISIBILITY_PRIVATE)
                .setShowWhen(false).setOngoing(true).setOnlyAlertOnce(true)
                .build();
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        starting = false;
        notices = getSystemService(NotificationManager.class);
        NotificationChannel channel = new NotificationChannel(CHANNEL, "聊天和画图进度",
                NotificationManager.IMPORTANCE_LOW);
        channel.setSound(null, null);
        channel.enableVibration(false);
        notices.createNotificationChannel(channel);
        try {
            // Android requires prompt promotion even if the request just finished.
            if (Build.VERSION.SDK_INT >= 29)
                startForeground(NOTICE, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            else startForeground(NOTICE, notification());
        } catch (IllegalStateException | SecurityException restricted) {
            stopSelf();
            return START_NOT_STICKY;
        }
        current = this;
        if (tasks == 0) deferStop();
        else holdCpu();
        return START_NOT_STICKY;
    }

    private void refresh() {
        holdCpu();
        if (notices.areNotificationsEnabled()) notices.notify(NOTICE, notification());
    }

    private void holdCpu() {
        if (cpu == null) {
            PowerManager power = getSystemService(PowerManager.class);
            if (power == null) return;
            cpu = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "cn.baili.mobile:transfer");
            cpu.setReferenceCounted(false);
        }
        if (!cpu.isHeld()) cpu.acquire(LOCK_MS);
    }

    private void deferStop() {
        handler.removeCallbacks(finish);
        handler.postDelayed(finish, HANDOFF_MS);
    }

    private void release() {
        handler.removeCallbacks(finish);
        if (cpu != null && cpu.isHeld()) cpu.release();
        if (current == this) current = null;
    }

    private void stopSession() {
        release();
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    @Override public void onTimeout(int startId, int fgsType) {
        try { BackgroundTasks.timeout(); }
        finally { stopSession(); }
    }

    @Override public void onDestroy() {
        release();
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent intent) { return null; }
}
