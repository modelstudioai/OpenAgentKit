package dev.openagentkit.collaboration.demo

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.os.IBinder

internal class ToolService : Service() {
    private val demo get() = application as DemoApplication

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == STOP) {
            demo.enableTools(false)
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
            return START_NOT_STICKY
        }
        val notifications = getSystemService(NotificationManager::class.java)
        notifications.createNotificationChannel(
            NotificationChannel(CHANNEL, "Android 文件工具", NotificationManager.IMPORTANCE_LOW),
        )
        val open = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE,
        )
        val stop = PendingIntent.getService(
            this, 0, Intent(this, ToolService::class.java).setAction(STOP), PendingIntent.FLAG_IMMUTABLE,
        )
        startForeground(
            1,
            Notification.Builder(this, CHANNEL)
                .setSmallIcon(android.R.drawable.ic_menu_save)
                .setContentTitle("Android 文件工具运行中")
                .setContentText("已授权文件夹 · ${demo.folderName(demo.folder.value)}")
                .setContentIntent(open)
                .setOngoing(true)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .addAction(Notification.Action.Builder(null, "停止工具", stop).build())
                .build(),
        )
        demo.enableTools(true)
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        if (demo.toolsActive.value) demo.enableTools(false)
        super.onDestroy()
    }

    companion object {
        private const val CHANNEL = "device_tools"
        private const val STOP = "dev.openagentkit.collaboration.demo.STOP_TOOLS"
    }
}
