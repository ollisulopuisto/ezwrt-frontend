import React, { useState, useMemo } from 'react';
import { useStore } from '../store/useStore';
import { describeBedtime, readBedtime, readPeople } from '../utils/people';
import { BedtimeForm } from './BedtimeForm';

export const DeviceModule: React.FC = () => {
  // Performance optimization: Subscribe using granular selectors.
  // Calling useStore() with no arguments subscribes DeviceModule to every store update
  // (such as trafficHistory and uptime on each 15s poll).
  // Granular selectors ensure DeviceModule only re-renders when connected devices,
  // firewall rules, or apply state change.
  const devices = useStore((s) => s.devices);
  const toggleDeviceInternet = useStore((s) => s.toggleDeviceInternet);
  const setDeviceBedtime = useStore((s) => s.setDeviceBedtime);
  const firewallRules = useStore((s) => s.firewallRules);
  const pendingApply = useStore((s) => s.pendingApply);

  const [expanded, setExpanded] = useState<string | null>(null);

  // Memoized: the rules change far less often than this component renders.
  const pausedPeople = useMemo(() => {
    const byMac = new Map<string, string>();
    for (const person of readPeople(firewallRules)) {
      if (person.paused) person.macs.forEach((mac) => byMac.set(mac, person.name));
    }
    return byMac;
  }, [firewallRules]);

  return (
    <div className="module devices">
      <h2>Connected Devices</h2>
      <div className="device-list">
        {devices.length === 0 && <p className="empty-state">No devices found.</p>}
        {devices.map((dev) => {
          const cleanMac = dev.mac ? dev.mac.replace(/:/g, '') : '';
          const rule = firewallRules?.[`block_${cleanMac}`];
          const paused = !!rule && rule.enabled !== '0';
          const pausedWith = pausedPeople.get(dev.mac);
          const bedtime = readBedtime(firewallRules, cleanMac);

          return (
            <div key={dev.mac} className={`device-card-wrapper`}>
              <div className={`device-card ${paused || pausedWith ? 'paused' : ''}`}>
                <div className="device-info" onClick={() => setExpanded(expanded === dev.mac ? null : dev.mac)}>
                  <span className="hostname">{dev.hostname || 'Unknown Device'}</span>
                  <span className="details">
                    {dev.ip} • {dev.mac}
                    {bedtime && <span className="bedtime-indicator"> 🌙 {describeBedtime(bedtime)}</span>}
                    {pausedWith && <span> • Paused with {pausedWith}</span>}
                  </span>
                </div>
                <div className="device-actions">
                  <button 
                    className={`btn-pause ${paused ? 'btn-success' : 'btn-danger'}`}
                    aria-label={paused ? 'Resume internet' : 'Pause internet'}
                    disabled={!!pendingApply}
                    onClick={() => toggleDeviceInternet(dev.mac, !paused)}
                  >
                    {paused ? '▶' : '⏸'}
                  </button>
                </div>
              </div>

              {expanded === dev.mac && (
                <div className="device-expanded">
                  <h3>🌙 Bedtime Schedule</h3>
                  <BedtimeForm
                    bedtime={bedtime}
                    disabled={!!pendingApply}
                    onSave={(next) => setDeviceBedtime(dev.mac, next)}
                  />
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
