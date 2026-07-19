package com.cloudphone.agent;

import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.res.Configuration;
import android.graphics.PixelFormat;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.MediaCodec;
import android.media.MediaCodecInfo;
import android.media.MediaFormat;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;
import android.os.Looper;
import android.util.DisplayMetrics;
import android.view.Surface;
import android.view.WindowManager;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.Arrays;
import java.util.concurrent.TimeUnit;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;
import okio.ByteString;

public class ProjectionService extends Service {
    private static final String CHANNEL_ID = "cloud_phone_projection";
    private static final int NOTIFICATION_ID = 41;
    private static final String EXTRA_RESULT_CODE = "result_code";
    private static final String EXTRA_RESULT_DATA = "result_data";
    private static final String EXTRA_HOST = "host";
    private static final String EXTRA_PORT = "port";
    private static final String EXTRA_DEVICE = "device";
    private static volatile boolean running;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final MediaCodec.BufferInfo bufferInfo = new MediaCodec.BufferInfo();
    private OkHttpClient httpClient;
    private WebSocket webSocket;
    private MediaProjection projection;
    private VirtualDisplay virtualDisplay;
    private MediaCodec encoder;
    private Surface encoderSurface;
    private HandlerThread encoderThread;
    private Handler encoderHandler;
    private String serverHost;
    private int serverPort;
    private String deviceId;
    private int displayWidth;
    private int displayHeight;
    private int captureWidth;
    private int captureHeight;
    private int densityDpi;
    private byte[] codecConfig;
    private volatile boolean stopping;
    private long framesSent;

    public static boolean isRunning() {
        return running;
    }

    public static void start(Context context, int resultCode, Intent resultData, String host, int port, String deviceId) {
        Intent intent = new Intent(context, ProjectionService.class);
        intent.putExtra(EXTRA_RESULT_CODE, resultCode);
        intent.putExtra(EXTRA_RESULT_DATA, resultData);
        intent.putExtra(EXTRA_HOST, host);
        intent.putExtra(EXTRA_PORT, port);
        intent.putExtra(EXTRA_DEVICE, deviceId);
        if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent);
        else context.startService(intent);
    }

    @Override
    public void onCreate() {
        super.onCreate();
        createNotificationChannel();
        httpClient = new OkHttpClient.Builder()
                .connectTimeout(8, TimeUnit.SECONDS)
                .pingInterval(15, TimeUnit.SECONDS)
                .retryOnConnectionFailure(true)
                .build();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        startForeground(NOTIFICATION_ID, buildNotification("正在启动投屏…"));
        if (intent == null || intent.getParcelableExtra(EXTRA_RESULT_DATA) == null) {
            stopSelf();
            return START_NOT_STICKY;
        }

        stopping = false;
        running = true;
        serverHost = intent.getStringExtra(EXTRA_HOST);
        serverPort = intent.getIntExtra(EXTRA_PORT, BuildConfig.DEFAULT_SERVER_PORT);
        deviceId = intent.getStringExtra(EXTRA_DEVICE);
        int resultCode = intent.getIntExtra(EXTRA_RESULT_CODE, Activity.RESULT_CANCELED);
        Intent resultData = intent.getParcelableExtra(EXTRA_RESULT_DATA);

        try {
            resolveScreenSize();
            startProjection(resultCode, resultData);
            connectWebSocket();
        } catch (Exception error) {
            updateNotification("启动失败：" + error.getMessage());
            stopSelf();
        }
        return START_NOT_STICKY;
    }

    private void resolveScreenSize() {
        DisplayMetrics metrics = new DisplayMetrics();
        WindowManager windowManager = (WindowManager) getSystemService(WINDOW_SERVICE);
        if (Build.VERSION.SDK_INT >= 30) {
            android.graphics.Rect bounds = windowManager.getMaximumWindowMetrics().getBounds();
            displayWidth = bounds.width();
            displayHeight = bounds.height();
            metrics = getResources().getDisplayMetrics();
        } else {
            windowManager.getDefaultDisplay().getRealMetrics(metrics);
            displayWidth = metrics.widthPixels;
            displayHeight = metrics.heightPixels;
        }
        densityDpi = metrics.densityDpi;

        boolean landscape = displayWidth > displayHeight;
        int shortEdge = 360;
        if (landscape) {
            captureHeight = shortEdge;
            captureWidth = even((int) Math.round(shortEdge * (displayWidth / (double) displayHeight)));
        } else {
            captureWidth = shortEdge;
            captureHeight = even((int) Math.round(shortEdge * (displayHeight / (double) displayWidth)));
        }
    }

    private int even(int value) {
        return value % 2 == 0 ? value : value + 1;
    }

    private void startProjection(int resultCode, Intent resultData) throws Exception {
        MediaProjectionManager manager = getSystemService(MediaProjectionManager.class);
        projection = manager.getMediaProjection(resultCode, resultData);
        if (projection == null) throw new IllegalStateException("无法创建录屏会话");
        projection.registerCallback(new MediaProjection.Callback() {
            @Override
            public void onStop() {
                stopSelf();
            }
        }, mainHandler);

        MediaFormat format = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, captureWidth, captureHeight);
        format.setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface);
        format.setInteger(MediaFormat.KEY_BIT_RATE, 500_000);
        format.setInteger(MediaFormat.KEY_FRAME_RATE, 30);
        format.setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 1);
        format.setInteger(MediaFormat.KEY_BITRATE_MODE, MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_CBR);
        if (Build.VERSION.SDK_INT >= 30) {
            format.setInteger(MediaFormat.KEY_LATENCY, 0);
        }

        encoder = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_VIDEO_AVC);
        encoder.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE);
        encoderSurface = encoder.createInputSurface();
        encoder.start();

        virtualDisplay = projection.createVirtualDisplay(
                "CloudPhoneAgent",
                captureWidth,
                captureHeight,
                densityDpi,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
                encoderSurface,
                null,
                mainHandler
        );

        encoderThread = new HandlerThread("cloud-phone-encoder");
        encoderThread.start();
        encoderHandler = new Handler(encoderThread.getLooper());
        encoderHandler.post(this::drainEncoder);
    }

    private void drainEncoder() {
        if (stopping || encoder == null) return;
        boolean produced = false;
        try {
            while (true) {
                int index = encoder.dequeueOutputBuffer(bufferInfo, 0);
                if (index == MediaCodec.INFO_TRY_AGAIN_LATER) break;
                if (index == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                    codecConfig = readCodecConfig(encoder.getOutputFormat());
                    continue;
                }
                if (index < 0) continue;
                produced = true;
                ByteBuffer output = encoder.getOutputBuffer(index);
                if (output != null && bufferInfo.size > 0) {
                    output.position(bufferInfo.offset);
                    output.limit(bufferInfo.offset + bufferInfo.size);
                    byte[] data = new byte[bufferInfo.size];
                    output.get(data);
                    data = toAnnexB(data);
                    boolean config = (bufferInfo.flags & MediaCodec.BUFFER_FLAG_CODEC_CONFIG) != 0;
                    boolean key = (bufferInfo.flags & MediaCodec.BUFFER_FLAG_KEY_FRAME) != 0;
                    if (config) codecConfig = data;
                    else sendFrame(data, key, bufferInfo.presentationTimeUs);
                }
                encoder.releaseOutputBuffer(index, false);
            }
        } catch (Exception ignored) {
        }
        if (!stopping && encoderHandler != null) {
            encoderHandler.postDelayed(this::drainEncoder, produced ? 0 : 3);
        }
    }

    private byte[] readCodecConfig(MediaFormat format) {
        ByteArrayOutputStream output = new ByteArrayOutputStream();
        for (String key : new String[]{"csd-0", "csd-1"}) {
            ByteBuffer value = format.getByteBuffer(key);
            if (value == null) continue;
            ByteBuffer copy = value.duplicate();
            byte[] bytes = new byte[copy.remaining()];
            copy.get(bytes);
            byte[] annexB = toAnnexB(bytes);
            output.write(annexB, 0, annexB.length);
        }
        return output.toByteArray();
    }

    private byte[] toAnnexB(byte[] data) {
        if (data.length < 4) return data;
        if ((data[0] == 0 && data[1] == 0 && data[2] == 1) ||
                (data[0] == 0 && data[1] == 0 && data[2] == 0 && data[3] == 1)) return data;

        ByteArrayOutputStream output = new ByteArrayOutputStream(data.length + 16);
        int offset = 0;
        while (offset + 4 <= data.length) {
            int length = ByteBuffer.wrap(data, offset, 4).order(ByteOrder.BIG_ENDIAN).getInt();
            offset += 4;
            if (length <= 0 || offset + length > data.length) return data;
            output.write(0);
            output.write(0);
            output.write(0);
            output.write(1);
            output.write(data, offset, length);
            offset += length;
        }
        return offset == data.length ? output.toByteArray() : data;
    }

    private void sendFrame(byte[] frame, boolean key, long timestampUs) {
        WebSocket socket = webSocket;
        // Let the server apply backpressure and discard stale frames. Blocking the
        // Android socket here can stop the stream after the first key frame.
        if (socket == null) return;
        boolean includeConfig = key && codecConfig != null && codecConfig.length > 0;
        int configLength = includeConfig ? codecConfig.length : 0;
        ByteBuffer packet = ByteBuffer.allocate(17 + configLength + frame.length).order(ByteOrder.BIG_ENDIAN);
        packet.put((byte) 'H').put((byte) '2').put((byte) '6').put((byte) '4');
        packet.put((byte) ((key ? 1 : 0) | (includeConfig ? 2 : 0)));
        packet.putLong(timestampUs);
        packet.putShort((short) captureWidth);
        packet.putShort((short) captureHeight);
        if (includeConfig) packet.put(codecConfig);
        packet.put(frame);
        if (socket.send(ByteString.of(packet.array()))) framesSent++;
    }

    private void connectWebSocket() {
        if (stopping) return;
        Request request = new Request.Builder()
                .url("ws://" + serverHost + ":" + serverPort + "/agent-ws")
                .header("Authorization", "Bearer " + BuildConfig.MOBILE_AGENT_TOKEN)
                .build();
        webSocket = httpClient.newWebSocket(request, new WebSocketListener() {
            @Override
            public void onOpen(WebSocket socket, Response response) {
                if (stopping) return;
                sendRegistration(socket);
                requestKeyFrame();
                updateNotification("已连接 " + serverHost + " · " + captureWidth + "×" + captureHeight);
                scheduleMetrics(socket);
            }

            @Override
            public void onMessage(WebSocket socket, String text) {
                handleMessage(text);
            }

            @Override
            public void onFailure(WebSocket socket, Throwable error, Response response) {
                if (webSocket == socket) webSocket = null;
                if (!stopping) {
                    updateNotification("连接中断，正在重连…");
                    mainHandler.postDelayed(ProjectionService.this::connectWebSocket, 3000);
                }
            }

            @Override
            public void onClosed(WebSocket socket, int code, String reason) {
                if (webSocket == socket) webSocket = null;
                if (!stopping) mainHandler.postDelayed(ProjectionService.this::connectWebSocket, 3000);
            }
        });
    }

    private void sendRegistration(WebSocket socket) {
        try {
            JSONObject info = new JSONObject()
                    .put("model", Build.MANUFACTURER + " " + Build.MODEL)
                    .put("androidVersion", Build.VERSION.RELEASE)
                    .put("resolution", captureWidth + "x" + captureHeight)
                    .put("serial", "ANDROID-AGENT-" + deviceId);
            JSONObject message = new JSONObject()
                    .put("type", "register")
                    .put("deviceId", deviceId)
                    .put("platform", "android")
                    .put("info", info);
            socket.send(message.toString());
        } catch (Exception ignored) {
        }
    }

    private void scheduleMetrics(WebSocket socket) {
        mainHandler.postDelayed(() -> {
            if (stopping || webSocket != socket) return;
            try {
                JSONObject data = new JSONObject()
                        .put("connected", true)
                        .put("framesSent", framesSent)
                        .put("pipeline", "android-mediaprojection-h264")
                        .put("fps", 30)
                        .put("resolution", captureWidth + "x" + captureHeight);
                socket.send(new JSONObject().put("type", "metrics").put("data", data).toString());
            } catch (Exception ignored) {
            }
            scheduleMetrics(socket);
        }, 10000);
    }

    private void handleMessage(String text) {
        try {
            JSONObject message = new JSONObject(text);
            String type = message.optString("type");
            if ("viewer_requested".equals(type) || "stream_mode".equals(type)) {
                requestKeyFrame();
                return;
            }
            if ("touch".equals(type)) {
                RemoteControlService.touch(
                        (float) message.optDouble("x"),
                        (float) message.optDouble("y"),
                        message.optString("action", "up"),
                        captureWidth,
                        captureHeight,
                        displayWidth,
                        displayHeight
                );
                return;
            }
            if ("key".equals(type)) {
                RemoteControlService.key(message.optString("key"));
                return;
            }
            if ("stream_settings".equals(type)) {
                JSONObject settings = message.optJSONObject("settings");
                if (settings != null) updateBitrate(settings.optInt("quality", 65));
            }
        } catch (Exception ignored) {
        }
    }

    private void requestKeyFrame() {
        try {
            Bundle params = new Bundle();
            params.putInt(MediaCodec.PARAMETER_KEY_REQUEST_SYNC_FRAME, 0);
            encoder.setParameters(params);
        } catch (Exception ignored) {
        }
    }

    private void updateBitrate(int quality) {
        int bounded = Math.max(20, Math.min(95, quality));
        int bitrate = 250_000 + (bounded - 20) * 12_000;
        try {
            Bundle params = new Bundle();
            params.putInt(MediaCodec.PARAMETER_KEY_VIDEO_BITRATE, bitrate);
            encoder.setParameters(params);
            requestKeyFrame();
        } catch (Exception ignored) {
        }
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationChannel channel = new NotificationChannel(CHANNEL_ID, "云手机投屏", NotificationManager.IMPORTANCE_LOW);
        channel.setDescription("保持手机屏幕安全传输到云手机控制台");
        getSystemService(NotificationManager.class).createNotificationChannel(channel);
    }

    private Notification buildNotification(String text) {
        Intent open = new Intent(this, MainActivity.class);
        PendingIntent pending = PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder builder = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);
        return builder
                .setSmallIcon(android.R.drawable.stat_sys_upload)
                .setContentTitle("云手机 Agent 正在投屏")
                .setContentText(text)
                .setOngoing(true)
                .setContentIntent(pending)
                .build();
    }

    private void updateNotification(String text) {
        getSystemService(NotificationManager.class).notify(NOTIFICATION_ID, buildNotification(text));
    }

    @Override
    public void onDestroy() {
        stopping = true;
        running = false;
        mainHandler.removeCallbacksAndMessages(null);
        if (webSocket != null) webSocket.close(1000, "service stopped");
        webSocket = null;
        if (virtualDisplay != null) virtualDisplay.release();
        virtualDisplay = null;
        if (encoder != null) {
            try { encoder.stop(); } catch (Exception ignored) {}
            encoder.release();
        }
        encoder = null;
        if (encoderSurface != null) encoderSurface.release();
        encoderSurface = null;
        if (projection != null) projection.stop();
        projection = null;
        if (encoderThread != null) encoderThread.quitSafely();
        encoderThread = null;
        if (httpClient != null) httpClient.dispatcher().executorService().shutdown();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
    }
}
