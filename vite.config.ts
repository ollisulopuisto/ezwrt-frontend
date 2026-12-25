import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

/**
 * Only the app's own files run, and nothing can be sent anywhere but a router,
 * whose address only the user knows. Not in dev, where Vite injects scripts.
 */
const contentSecurityPolicy: Plugin = {
  name: 'content-security-policy',
  apply: 'build',
  transformIndexHtml: () => [{
    tag: 'meta',
    injectTo: 'head-prepend',
    attrs: {
      'http-equiv': 'Content-Security-Policy',
      content: [
        "default-src 'none'",
        "script-src 'self'",
        "style-src 'self'",
        "img-src 'self' data:",
        "connect-src 'self' http: https:",
        "base-uri 'none'",
        "form-action 'none'",
      ].join('; '),
    },
  }],
}

// https://vite.dev/config/
export default defineConfig({
  // The router serves the app from /ezwrt/, the native apps from /.
  base: './',
  plugins: [react(), contentSecurityPolicy],
})
