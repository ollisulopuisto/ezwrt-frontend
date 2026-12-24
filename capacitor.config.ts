import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.ezwrt.app',
  appName: 'EZ-WRT',
  webDir: 'dist',
  server: {
    // From the default https page, the WebView blocks requests to an http
    // router. http://localhost still counts as a secure context.
    androidScheme: 'http'
  }
};

export default config;
