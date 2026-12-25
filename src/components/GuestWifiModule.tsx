import type { FC } from 'react';
import { useLocked, useStore } from '../store/useStore';
import { Module, Pill } from './Module';

export const GuestWifiModule: FC = () => {
  const guest = useStore((s) => (s.guestWifiSection ? s.wifiConfig?.[s.guestWifiSection] : undefined));
  const enabled = useStore((s) => s.guestWifiEnabled);
  const toggleGuestWifi = useStore((s) => s.toggleGuestWifi);
  const locked = useLocked();

  if (!guest) return null;

  return (
    <Module title="Guest WiFi" className="guest-wifi" aside={<Pill on={enabled}>{enabled ? 'ON' : 'OFF'}</Pill>}>
      <p className="hint">Provide internet access to visitors without sharing your main password.</p>
      <dl className="facts">
        <div><dt>Network Name</dt><dd>{guest.ssid}</dd></div>
        <div><dt>Password</dt><dd>{guest.key ?? 'None'}</dd></div>
      </dl>
      <button onClick={toggleGuestWifi} disabled={locked} className={enabled ? 'btn-danger' : 'btn-success'}>
        {enabled ? 'Turn Off Guest WiFi' : 'Turn On Guest WiFi'}
      </button>
    </Module>
  );
};
