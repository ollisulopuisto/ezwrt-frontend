package com.ezwrt.uitest;

import android.os.SystemClock;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import androidx.test.uiautomator.By;
import androidx.test.uiautomator.BySelector;
import androidx.test.uiautomator.UiDevice;
import androidx.test.uiautomator.UiObject2;
import androidx.test.uiautomator.Until;
import java.io.ByteArrayOutputStream;
import java.util.List;
import org.junit.Test;
import org.junit.runner.RunWith;

/**
 * Logs in to a router over plain http, the way a user does. Needs a freshly
 * installed app, and the mock server (npm run mock-server) on the machine that
 * runs the emulator, which the emulator sees as 10.0.2.2.
 */
@RunWith(AndroidJUnit4.class)
public class ConnectTest {

    private static final BySelector FIELD = By.clazz("android.widget.EditText");

    private final UiDevice device = UiDevice.getInstance(InstrumentationRegistry.getInstrumentation());

    @Test
    public void connectsToAnHttpRouter() throws Exception {
        // A locked screen would cover the app, and take the swipes below.
        device.wakeUp();
        device.executeShellCommand("svc power stayon true");
        device.executeShellCommand("wm dismiss-keyguard");
        device.executeShellCommand("am start -W -n com.ezwrt.app/.MainActivity");
        allowLocalNetworkIfAsked();

        String[] values = { "10.0.2.2:3001", "root", "admin" };
        scrollTo(FIELD, values.length);
        for (int i = 0; i < values.length; i++) {
            device.findObjects(FIELD).get(i).setText(values[i]);
        }
        scrollTo(By.text("Update & Connect"), 1).get(0).click();
        scrollTo(By.textContains("Dads-iPhone"), 1);

        // Google Play Services restart when they update themselves. Android
        // then kills every app that is using them, so ours must not.
        device.executeShellCommand("am force-stop com.google.android.gms");
        SystemClock.sleep(3_000);
        scrollTo(By.textContains("Dads-iPhone"), 1);
    }

    private void allowLocalNetworkIfAsked() {
        BySelector allow = By.res("com.android.permissioncontroller", "permission_allow_button");
        if (!device.wait(Until.hasObject(allow), 10_000)) return;
        // A tap while the question is still appearing can get lost.
        for (int taps = 0; taps < 5; taps++) {
            UiObject2 button = device.findObject(allow);
            if (button != null) button.click();
            if (device.wait(Until.gone(allow), 5_000)) return;
        }
        throw new AssertionError("The question about the local network does not go away");
    }

    /** Scrolls down and up again until that many matches are on screen. */
    private List<UiObject2> scrollTo(BySelector selector, int count) throws Exception {
        long deadline = SystemClock.elapsedRealtime() + 60_000;
        int x = device.getDisplayWidth() / 2, top = device.getDisplayHeight() / 5, bottom = top * 4;
        for (int swipes = 0; SystemClock.elapsedRealtime() < deadline; swipes++) {
            device.wait(Until.hasObject(selector), 2_000);
            List<UiObject2> found = device.findObjects(selector);
            if (found.size() >= count) return found;
            // Say so when the app is gone, instead of swiping around the system.
            String front = device.getCurrentPackageName();
            if (front != null && !front.equals("com.ezwrt.app")) {
                throw new AssertionError("The app left the screen, " + front + " is in front");
            }
            boolean down = swipes / 8 % 2 == 0;
            device.swipe(x, down ? bottom : top, x, down ? top : bottom, 40);
        }
        ByteArrayOutputStream screen = new ByteArrayOutputStream();
        device.dumpWindowHierarchy(screen);
        throw new AssertionError("Not on screen: " + selector + "\n" + screen);
    }
}
