import React, { useEffect, Suspense, lazy } from 'react';
import { useStore } from './store/useStore';
import { AdblockModule } from './components/AdblockModule';
import { SetupModule } from './components/SetupModule';
import { FirewallModule } from './components/FirewallModule';
import { GuestWifiModule } from './components/GuestWifiModule';
import { DeviceModule } from './components/DeviceModule';
import { PeopleModule } from './components/PeopleModule';
import { VpnModule } from './components/VpnModule';
import { PerformanceModule } from './components/PerformanceModule';
import { ApplyBanner } from './components/ApplyBanner';

// Heavy modules lazy loaded
const WiFiModule = lazy(() => import('./components/WiFiModule').then(m => ({ default: m.WiFiModule })));
const StatusModule = lazy(() => import('./components/StatusModule').then(m => ({ default: m.StatusModule })));

import './styles/main.css';
import './styles/firewall.css';
import './styles/guest.css';
import './styles/devices.css';
import './styles/vpn.css';

// Each poll is a batch of authenticated ubus calls, so it is not free —
// especially for the packaged phone app sitting in the background.
const POLL_INTERVAL_MS = 15000;

const App: React.FC = () => {
  // Performance optimization: Subscribe to Zustand state using granular selectors.
  // Calling useStore() with no arguments subscribes the root App component to EVERY
  // store update (e.g. trafficHistory, uptime, devices, firewallRules, settingsMessage).
  // Because App renders all module components, unnecessary re-renders here trigger
  // re-rendering across the entire dashboard hierarchy every 15s polling cycle.
  const fetchData = useStore((s) => s.fetchData);
  const loading = useStore((s) => s.loading);
  const error = useStore((s) => s.error);
  const theme = useStore((s) => s.theme);
  const setTheme = useStore((s) => s.setTheme);
  const connected = useStore((s) => !!s.wifiConfig);
  const routerIp = useStore((s) => s.routerIp);
  const routerPass = useStore((s) => s.routerPass);

  useEffect(() => {
    // No credentials, no polling: there is nothing to ask the router yet, and
    // the app must never try a guessed default password on its own.
    if (!routerIp || !routerPass) return;

    let interval: ReturnType<typeof setInterval> | null = null;

    const startPolling = () => {
      if (interval) return;
      // Refresh immediately on return, rather than waiting out an interval.
      fetchData();
      interval = setInterval(fetchData, POLL_INTERVAL_MS);
    };

    const stopPolling = () => {
      if (!interval) return;
      clearInterval(interval);
      interval = null;
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') startPolling();
      else stopPolling();
    };

    onVisibilityChange();
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      stopPolling();
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [fetchData, routerIp, routerPass]);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  return (
    <div className="container">
      <header>
        <h1>EZ-WRT</h1>
        <p className="subtitle">Simple Router Management</p>
        <button className="btn-small theme-toggle" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>
          {theme === 'dark' ? '☀️ Light mode' : '🌙 Dark mode'}
        </button>
      </header>
      <main>
        <ApplyBanner />
        <SetupModule />
        {loading && !connected && <div className="loading">Connecting to Router...</div>}
        {error && <div className="error">Error connecting to {routerIp}: {error}</div>}
        {/* Once connected, a failed poll shows the banner but keeps the dashboard. */}
        {(connected || (!loading && !error)) && (
          <Suspense fallback={<div className="loading">Loading Module...</div>}>
            <div className="left-column">
              <StatusModule />
              <VpnModule />
              <PerformanceModule />
              <FirewallModule />
            </div>
            <div className="right-column">
              <WiFiModule />
              <PeopleModule />
              <DeviceModule />
              <AdblockModule />
              <GuestWifiModule />
            </div>
          </Suspense>
        )}
      </main>
      <footer>
        <p>© 2026 EZ-WRT Project</p>
      </footer>
    </div>
  );
};

export default App;
