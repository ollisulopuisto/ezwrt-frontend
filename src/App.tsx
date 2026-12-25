import { useEffect, useLayoutEffect, type FC } from 'react';
import { useStore } from './store/useStore';
import { AdblockModule } from './components/AdblockModule';
import { ApplyBanner } from './components/ApplyBanner';
import { DeviceModule } from './components/DeviceModule';
import { FirewallModule } from './components/FirewallModule';
import { GuestWifiModule } from './components/GuestWifiModule';
import { NoticeBar } from './components/NoticeBar';
import { PeopleModule } from './components/PeopleModule';
import { PerformanceModule } from './components/PerformanceModule';
import { SetupModule } from './components/SetupModule';
import { StatusModule } from './components/StatusModule';
import { VpnModule } from './components/VpnModule';
import { WiFiModule } from './components/WiFiModule';
import './styles/main.css';

// Every poll costs the router some work, so not too often, and not at all while
// nobody is looking.
const POLL_INTERVAL_MS = 15000;

const App: FC = () => {
  const fetchData = useStore((s) => s.fetchData);
  const loading = useStore((s) => s.loading);
  const error = useStore((s) => s.error);
  const theme = useStore((s) => s.theme);
  const setTheme = useStore((s) => s.setTheme);
  const connected = useStore((s) => !!s.wifiConfig);
  const signedIn = useStore((s) => !!s.routerPass);

  useEffect(() => {
    // Nothing to ask the router without a password, and the app must never try
    // a guessed one on its own.
    if (!signedIn) return;

    let interval: ReturnType<typeof setInterval> | undefined;
    const update = () => {
      clearInterval(interval);
      if (document.visibilityState !== 'visible') return;
      // Refresh immediately on return, rather than waiting out an interval.
      fetchData();
      interval = setInterval(fetchData, POLL_INTERVAL_MS);
    };

    update();
    document.addEventListener('visibilitychange', update);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', update);
    };
  }, [fetchData, signedIn]);

  // Before the first paint, or a dark page would flash up light.
  useLayoutEffect(() => {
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
        <div className="messages">
          <ApplyBanner />
          <NoticeBar />
          {error && <div className="notice error" role="alert">{error}</div>}
          {loading && <div className="loading" role="status">Connecting to Router...</div>}
        </div>
        <div className="column">
          <SetupModule />
          {/* A failed poll shows its message, but keeps the dashboard. */}
          {connected && (
            <>
              <StatusModule />
              <VpnModule />
              <PerformanceModule />
              <FirewallModule />
            </>
          )}
        </div>
        {connected && (
          <div className="column">
            <PeopleModule />
            <DeviceModule />
            <WiFiModule />
            <GuestWifiModule />
            <AdblockModule />
          </div>
        )}
      </main>
      <footer>
        <p>© 2026 EZ-WRT Project</p>
      </footer>
    </div>
  );
};

export default App;
