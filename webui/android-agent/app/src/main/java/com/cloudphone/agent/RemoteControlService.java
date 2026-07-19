package com.cloudphone.agent;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.GestureDescription;
import android.graphics.Path;
import android.view.accessibility.AccessibilityEvent;

public class RemoteControlService extends AccessibilityService {
    private static volatile RemoteControlService instance;
    private float downX;
    private float downY;
    private float lastX;
    private float lastY;
    private boolean pointerDown;

    static boolean isEnabled() {
        return instance != null;
    }

    static void touch(float x, float y, String action, int captureWidth, int captureHeight, int displayWidth, int displayHeight) {
        RemoteControlService service = instance;
        if (service == null || captureWidth <= 0 || captureHeight <= 0) return;
        float mappedX = x * displayWidth / captureWidth;
        float mappedY = y * displayHeight / captureHeight;
        service.handleTouch(mappedX, mappedY, action);
    }

    static boolean key(String key) {
        RemoteControlService service = instance;
        if (service == null || key == null) return false;
        switch (key.toLowerCase()) {
            case "home":
                return service.performGlobalAction(GLOBAL_ACTION_HOME);
            case "back":
                return service.performGlobalAction(GLOBAL_ACTION_BACK);
            case "app_switch":
            case "menu":
                return service.performGlobalAction(GLOBAL_ACTION_RECENTS);
            default:
                return false;
        }
    }

    private synchronized void handleTouch(float x, float y, String action) {
        if ("down".equals(action)) {
            downX = lastX = x;
            downY = lastY = y;
            pointerDown = true;
            return;
        }
        if (!pointerDown) return;
        if ("move".equals(action)) {
            lastX = x;
            lastY = y;
            return;
        }
        if ("up".equals(action)) {
            lastX = x;
            lastY = y;
            dispatchCurrentGesture();
        }
        pointerDown = false;
    }

    private void dispatchCurrentGesture() {
        Path path = new Path();
        path.moveTo(downX, downY);
        float distance = (float) Math.hypot(lastX - downX, lastY - downY);
        long duration;
        if (distance < 12f) {
            duration = 60;
        } else {
            path.lineTo(lastX, lastY);
            duration = Math.min(700, Math.max(180, (long) (distance * 0.6f)));
        }
        GestureDescription gesture = new GestureDescription.Builder()
                .addStroke(new GestureDescription.StrokeDescription(path, 0, duration))
                .build();
        dispatchGesture(gesture, null, null);
    }

    @Override
    protected void onServiceConnected() {
        instance = this;
    }

    @Override
    public void onAccessibilityEvent(AccessibilityEvent event) {
    }

    @Override
    public void onInterrupt() {
    }

    @Override
    public void onDestroy() {
        if (instance == this) instance = null;
        super.onDestroy();
    }
}
