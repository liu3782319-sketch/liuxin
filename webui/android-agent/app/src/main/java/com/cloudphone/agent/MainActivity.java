package com.cloudphone.agent;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import java.net.Inet4Address;
import java.net.NetworkInterface;
import java.util.Collections;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

public class MainActivity extends Activity {
    private static final int REQUEST_CAPTURE = 1001;
    private static final int REQUEST_NOTIFICATIONS = 1002;

    private EditText hostInput;
    private EditText portInput;
    private EditText deviceInput;
    private TextView statusView;
    private MediaProjectionManager projectionManager;
    private SharedPreferences preferences;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        projectionManager = getSystemService(MediaProjectionManager.class);
        preferences = getSharedPreferences("agent", MODE_PRIVATE);
        setContentView(buildContent());

        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQUEST_NOTIFICATIONS);
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        updateStatus();
    }

    private View buildContent() {
        int padding = dp(24);
        LinearLayout content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setPadding(padding, padding, padding, padding);
        content.setBackgroundColor(Color.rgb(248, 250, 252));

        TextView title = text("云手机 Agent", 28, Color.rgb(15, 23, 42));
        title.setPadding(0, 0, 0, dp(8));
        content.addView(title);

        TextView intro = text("手机通过 Tailscale 连接电脑，不需要 USB 或无线 ADB。", 15, Color.rgb(71, 85, 105));
        intro.setPadding(0, 0, 0, dp(20));
        content.addView(intro);

        hostInput = input("电脑 Tailscale IP", preferences.getString("host", BuildConfig.DEFAULT_SERVER_HOST));
        portInput = input("Agent 端口", preferences.getString("port", String.valueOf(BuildConfig.DEFAULT_SERVER_PORT)));
        portInput.setInputType(android.text.InputType.TYPE_CLASS_NUMBER);
        deviceInput = input("手机 Tailscale IP", preferences.getString("device", detectTailscaleIp()));
        content.addView(hostInput);
        content.addView(portInput);
        content.addView(deviceInput);

        Button accessibility = button("1. 开启远程控制权限");
        accessibility.setOnClickListener(v -> startActivity(new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)));
        content.addView(accessibility);

        Button start = button("2. 开始投屏");
        start.setOnClickListener(v -> requestProjection());
        content.addView(start);

        Button stop = button("停止投屏");
        stop.setOnClickListener(v -> {
            stopService(new Intent(this, ProjectionService.class));
            statusView.setText("投屏已停止");
        });
        content.addView(stop);

        statusView = text("", 15, Color.rgb(30, 64, 175));
        statusView.setPadding(0, dp(18), 0, 0);
        content.addView(statusView);

        ScrollView scroll = new ScrollView(this);
        scroll.addView(content);
        return scroll;
    }

    private EditText input(String hint, String value) {
        EditText input = new EditText(this);
        input.setHint(hint);
        input.setText(value);
        input.setSingleLine(true);
        input.setTextSize(16);
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(-1, dp(54));
        params.setMargins(0, 0, 0, dp(12));
        input.setLayoutParams(params);
        return input;
    }

    private Button button(String label) {
        Button button = new Button(this);
        button.setText(label);
        button.setTextSize(16);
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(-1, dp(54));
        params.setMargins(0, dp(8), 0, 0);
        button.setLayoutParams(params);
        return button;
    }

    private TextView text(String value, int size, int color) {
        TextView view = new TextView(this);
        view.setText(value);
        view.setTextSize(size);
        view.setTextColor(color);
        return view;
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private String detectTailscaleIp() {
        try {
            for (NetworkInterface network : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                for (java.net.InetAddress address : Collections.list(network.getInetAddresses())) {
                    if (address instanceof Inet4Address && !address.isLoopbackAddress()) {
                        byte[] bytes = address.getAddress();
                        int first = bytes[0] & 0xff;
                        int second = bytes[1] & 0xff;
                        if (first == 100 && second >= 64 && second <= 127) return address.getHostAddress();
                    }
                }
            }
        } catch (Exception ignored) {}
        return BuildConfig.DEFAULT_DEVICE_ID;
    }

    private void requestProjection() {
        String host = hostInput.getText().toString().trim();
        String port = portInput.getText().toString().trim();
        String device = deviceInput.getText().toString().trim();
        if (host.isEmpty() || port.isEmpty() || device.isEmpty()) {
            statusView.setText("请填写电脑 IP、端口和手机 Tailscale IP");
            return;
        }
        preferences.edit().putString("host", host).putString("port", port).putString("device", device).apply();
        startActivityForResult(projectionManager.createScreenCaptureIntent(), REQUEST_CAPTURE);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQUEST_CAPTURE) return;
        if (resultCode != RESULT_OK || data == null) {
            statusView.setText("未获得录屏权限");
            return;
        }

        ProjectionService.start(
                this,
                resultCode,
                data,
                hostInput.getText().toString().trim(),
                Integer.parseInt(portInput.getText().toString().trim()),
                deviceInput.getText().toString().trim()
        );
        statusView.setText("正在连接电脑…可返回桌面，投屏会继续运行");
    }

    private void updateStatus() {
        String control = RemoteControlService.isEnabled() ? "远程控制：已开启" : "远程控制：未开启";
        String projection = ProjectionService.isRunning() ? "投屏：运行中" : "投屏：未启动";
        if (statusView != null) statusView.setText(control + "\n" + projection);
    }
}
