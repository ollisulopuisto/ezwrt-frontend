import React, { useEffect, useState } from 'react';
import { useStore } from '../store/useStore';

export const SetupModule: React.FC = () => {
  // Performance optimization: Subscribe using granular selectors.
  // Calling useStore() with no arguments subscribes SetupModule to every store update
  // (such as trafficHistory, uptime, and devices on each 15s poll).
  // Granular selectors prevent SetupModule from re-rendering during periodic polls
  // when router connection settings, backup state, and apply state have not changed.
  const routerIp = useStore((s) => s.routerIp);
  const routerUser = useStore((s) => s.routerUser);
  const routerPass = useStore((s) => s.routerPass);
  const setRouterIp = useStore((s) => s.setRouterIp);
  const fetchData = useStore((s) => s.fetchData);
  const saveSettingsBackup = useStore((s) => s.saveSettingsBackup);
  const restoreSettingsBackup = useStore((s) => s.restoreSettingsBackup);
  const settingsBackupAt = useStore((s) => s.settingsBackupAt);
  const settingsMessage = useStore((s) => s.settingsMessage);
  const clearSettingsMessage = useStore((s) => s.clearSettingsMessage);
  const pendingApply = useStore((s) => s.pendingApply);

  const [ip, setIp] = useState(routerIp);
  const [user, setUser] = useState(routerUser);
  const [pass, setPass] = useState(routerPass);

  useEffect(() => {
    if (!settingsMessage) return;
    const timer = setTimeout(() => clearSettingsMessage(), 2500);
    return () => clearTimeout(timer);
  }, [settingsMessage, clearSettingsMessage]);

  return (
    <div className="module setup">
      <h2>Router Connection</h2>
      <p>Configure the connection to your OpenWrt router.</p>
      <div className="setup-form">
        <input 
          value={ip} 
          onChange={(e) => setIp(e.target.value)} 
          placeholder="Router IP (e.g. 192.168.1.1 or https://192.168.1.1)" 
        />
        <input 
          value={user} 
          onChange={(e) => setUser(e.target.value)} 
          placeholder="Username (e.g. root)" 
        />
        <input 
          type="password"
          value={pass} 
          onChange={(e) => setPass(e.target.value)} 
          placeholder="Router password (required, never prefilled)" 
        />
        <div className="setup-hint">
          <small>Current: {routerIp}</small>
          <button className="btn-small" onClick={() => { setIp('127.0.0.1:3001'); setUser('root'); setPass('admin'); }}>Use Local Mock</button>
        </div>
        <button onClick={() => { setRouterIp(ip, user, pass); fetchData(); }} className="btn-primary">
          Update & Connect
        </button>
        <div className="setup-backup-actions">
          <button onClick={saveSettingsBackup} className="btn-small">Save Settings Snapshot</button>
          <button onClick={restoreSettingsBackup} className="btn-small" disabled={!!pendingApply}>Restore Saved Snapshot</button>
        </div>
        {settingsBackupAt && (
          <div className="setup-hint">
            <small>Saved: {new Date(settingsBackupAt).toLocaleString()}</small>
          </div>
        )}
        {settingsMessage && (
          <div className="setup-message">
            <small>{settingsMessage}</small>
          </div>
        )}
      </div>
    </div>
  );
};
