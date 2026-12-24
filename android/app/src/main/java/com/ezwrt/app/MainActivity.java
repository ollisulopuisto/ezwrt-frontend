package com.ezwrt.app;

import android.Manifest;
import android.os.Build;
import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        // Without it, every request to the router times out on Android 17.
        if (Build.VERSION.SDK_INT >= 37) {
            requestPermissions(new String[] { Manifest.permission.ACCESS_LOCAL_NETWORK }, 0);
        }
    }
}
