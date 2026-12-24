package com.ezwrt.app;

import static org.junit.Assert.assertTrue;

import android.os.SystemClock;
import android.webkit.WebView;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import androidx.test.uiautomator.By;
import androidx.test.uiautomator.UiDevice;
import androidx.test.uiautomator.UiObject2;
import androidx.test.uiautomator.Until;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import org.junit.Test;
import org.junit.runner.RunWith;

/**
 * Logs in to a router over plain http, the way a user does. Needs the mock
 * server (npm run mock-server) on the machine that runs the emulator, which
 * the emulator sees as 10.0.2.2.
 */
@RunWith(AndroidJUnit4.class)
public class ConnectTest {

    private static final String FILL_IN_AND_CONNECT =
        "(() => {" +
        "  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;" +
        "  const values = ['10.0.2.2:3001', 'root', 'admin'];" +
        "  document.querySelectorAll('.setup-form input').forEach((input, i) => {" +
        "    set.call(input, values[i]);" +
        "    input.dispatchEvent(new Event('input', { bubbles: true }));" +
        "  });" +
        "  setTimeout(() => document.querySelector('.setup-form .btn-primary').click(), 100);" +
        "})()";

    @Test
    public void connectsToAnHttpRouter() throws Exception {
        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            allowLocalNetworkIfAsked();
            waitFor(scenario, "document.querySelectorAll('.setup-form input').length === 3", 30);
            evaluate(scenario, FILL_IN_AND_CONNECT);
            waitFor(scenario, "document.body.innerText.includes('Dads-iPhone')", 30);
        }
    }

    private static void allowLocalNetworkIfAsked() {
        UiDevice device = UiDevice.getInstance(InstrumentationRegistry.getInstrumentation());
        UiObject2 allow = device.wait(
            Until.findObject(By.res("com.android.permissioncontroller", "permission_allow_button")), 10_000);
        if (allow != null) allow.click();
    }

    private static void waitFor(ActivityScenario<MainActivity> scenario, String condition, int seconds) throws Exception {
        long deadline = SystemClock.elapsedRealtime() + seconds * 1000L;
        while (!"true".equals(evaluate(scenario, condition))) {
            assertTrue(
                "Timed out waiting for " + condition + " on " + evaluate(scenario, "location.origin")
                    + ", showing: " + evaluate(scenario, "document.body.innerText"),
                SystemClock.elapsedRealtime() < deadline);
            SystemClock.sleep(500);
        }
    }

    private static String evaluate(ActivityScenario<MainActivity> scenario, String js) throws Exception {
        CompletableFuture<String> result = new CompletableFuture<>();
        scenario.onActivity((activity) -> {
            WebView web = activity.getBridge().getWebView();
            web.evaluateJavascript(js, result::complete);
        });
        return result.get(10, TimeUnit.SECONDS);
    }
}
