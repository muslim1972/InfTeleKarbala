package com.inftelekarbala.app;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.util.Log;
import androidx.annotation.NonNull;
import androidx.core.app.NotificationCompat;
import com.capacitorjs.plugins.pushnotifications.MessagingService;
import com.google.firebase.messaging.RemoteMessage;
import java.util.Map;

public class AppFirebaseMessagingService extends MessagingService {
    private static final String TAG = "AppFirebaseMsgService";
    private static final String CALL_CHANNEL_ID = "khr_itpc_calls_channel_v1";
    private static final String CALL_CHANNEL_NAME = "مكالمات وتنبيهات عاجلة (نظام الإدارة)";

    @Override
    public void onMessageReceived(@NonNull RemoteMessage remoteMessage) {
        Log.d(TAG, "From: " + remoteMessage.getFrom());

        Map<String, String> data = remoteMessage.getData();
        boolean isCall = false;
        boolean isBuzz = false;
        String callerName = "زميل";
        String callId = null;

        if (data != null && !data.isEmpty()) {
            String type = data.get("type");
            callId = data.get("callId");
            isBuzz = "true".equalsIgnoreCase(data.get("isBuzz"));
            if ("voice_call".equalsIgnoreCase(type) || "call".equalsIgnoreCase(type) || callId != null) {
                isCall = true;
            }
            if (data.containsKey("callerName")) {
                callerName = data.get("callerName");
            }
        }

        // If incoming call or urgent buzz, wake phone and ring
        if (isCall || isBuzz) {
            wakePhoneAndNotify(remoteMessage, isCall, callerName, callId);
        }

        // Forward to Capacitor PushNotificationsPlugin so JS handlers receive it too
        super.onMessageReceived(remoteMessage);
    }

    private void wakePhoneAndNotify(RemoteMessage remoteMessage, boolean isCall, String callerName, String callId) {
        try {
            // 1. Wake the screen via PowerManager WakeLock
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            if (pm != null) {
                @SuppressWarnings("deprecation")
                PowerManager.WakeLock wakeLock = pm.newWakeLock(
                    PowerManager.SCREEN_BRIGHT_WAKE_LOCK |
                    PowerManager.ACQUIRE_CAUSES_WAKEUP |
                    PowerManager.ON_AFTER_RELEASE,
                    "com.inftelekarbala.app:CallWakeLock"
                );
                wakeLock.acquire(15000); // Hold for 15s
            }

            // 2. Prepare Intent to launch MainActivity over Lock Screen
            Intent fullScreenIntent = new Intent(this, MainActivity.class);
            fullScreenIntent.addFlags(
                Intent.FLAG_ACTIVITY_NEW_TASK |
                Intent.FLAG_ACTIVITY_CLEAR_TOP |
                Intent.FLAG_ACTIVITY_SINGLE_TOP
            );
            fullScreenIntent.putExtra("isIncomingCall", isCall);
            if (callId != null) fullScreenIntent.putExtra("callId", callId);
            fullScreenIntent.putExtra("callerName", callerName);

            int pendingFlags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                pendingFlags |= PendingIntent.FLAG_IMMUTABLE;
            }

            PendingIntent fullScreenPendingIntent = PendingIntent.getActivity(
                this,
                (int) System.currentTimeMillis(),
                fullScreenIntent,
                pendingFlags
            );

            // 3. Notification Sound and Channel
            Uri ringtoneUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
            if (ringtoneUri == null) {
                ringtoneUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
            }

            NotificationManager notificationManager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && notificationManager != null) {
                NotificationChannel channel = new NotificationChannel(
                    CALL_CHANNEL_ID,
                    CALL_CHANNEL_NAME,
                    NotificationManager.IMPORTANCE_HIGH
                );
                channel.setDescription("إشعارات المكالمات الواردة مع إيقاظ شاشة الهاتف");
                channel.enableVibration(true);
                channel.setVibrationPattern(new long[]{0, 500, 250, 500, 250, 1000});
                channel.setLockscreenVisibility(NotificationCompat.VISIBILITY_PUBLIC);

                AudioAttributes audioAttributes = new AudioAttributes.Builder()
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                    .build();
                channel.setSound(ringtoneUri, audioAttributes);
                notificationManager.createNotificationChannel(channel);
            }

            // 4. Build Notification with Full Screen Intent
            String title = isCall ? ("📞 مكالمة واردة: " + callerName) : "🚨 تنبيه عاجل من النظام";
            String content = isCall ? "اضغط هنا للرد على المكالمة أو فتح التطبيق" : "وصلك تنبيه هام يتطلب الانتباه الفوري";

            NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CALL_CHANNEL_ID)
                .setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle(title)
                .setContentText(content)
                .setPriority(NotificationCompat.PRIORITY_MAX)
                .setCategory(NotificationCompat.CATEGORY_CALL)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setAutoCancel(true)
                .setOngoing(isCall)
                .setSound(ringtoneUri)
                .setVibrate(new long[]{0, 500, 250, 500, 250, 1000})
                .setFullScreenIntent(fullScreenPendingIntent, true)
                .setContentIntent(fullScreenPendingIntent);

            if (notificationManager != null) {
                int notificationId = (int) (System.currentTimeMillis() % 100000);
                notificationManager.notify(notificationId, builder.build());
            }

            // 5. Direct launch if permitted
            try {
                startActivity(fullScreenIntent);
            } catch (Exception ex) {
                Log.w(TAG, "Direct startActivity deferred to full-screen intent: " + ex.getMessage());
            }

        } catch (Exception e) {
            Log.e(TAG, "Error waking phone or showing notification: " + e.getMessage(), e);
        }
    }
}
