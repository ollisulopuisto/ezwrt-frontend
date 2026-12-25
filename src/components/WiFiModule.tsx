import { lazy, Suspense, useState, type FC, type SubmitEvent } from 'react';
import { useLocked, useStore } from '../store/useStore';
import type { WifiSection } from '../services/UbusClient';
import { Module } from './Module';

const WifiQr = lazy(() => import('./WifiQr'));

const BANDS: Record<string, string> = { '2g': '2.4GHz', '5g': '5GHz', '6g': '6GHz' };

const WifiForm: FC<{ id: string; network: WifiSection; onDone: () => void }> = ({ id, network, onDone }) => {
  const updateWifi = useStore((s) => s.updateWifi);
  const locked = useLocked();
  const [ssid, setSsid] = useState(network.ssid ?? '');
  const [key, setKey] = useState(network.key);

  const submit = async (e: SubmitEvent) => {
    e.preventDefault();
    const saved = await updateWifi(id, {
      ...(ssid !== network.ssid && { ssid }),
      ...(key !== network.key && { key }),
    });
    if (saved) onDone();
  };

  return (
    <form onSubmit={submit}>
      <label>
        Network name
        <input value={ssid} onChange={(e) => setSsid(e.target.value)} autoCapitalize="none" autoCorrect="off" spellCheck={false} required />
      </label>
      {/* An open network has no password, and needs more than one to become a closed one. */}
      {key !== undefined && (
        <label>
          Password
          <input value={key} onChange={(e) => setKey(e.target.value)} autoCapitalize="none" autoCorrect="off" spellCheck={false} autoComplete="off" required />
        </label>
      )}
      <div className="actions">
        <button type="submit" className="btn-primary" disabled={locked || (ssid === network.ssid && key === network.key)}>Save</button>
        <button type="button" onClick={onDone}>Cancel</button>
      </div>
    </form>
  );
};

export const WiFiModule: FC = () => {
  const wifiConfig = useStore((s) => s.wifiConfig);
  const guestWifiSection = useStore((s) => s.guestWifiSection);
  const [open, setOpen] = useState<{ id: string; what: 'edit' | 'qr' } | null>(null);

  if (!wifiConfig) return null;

  const isOpen = (id: string, what: 'edit' | 'qr') => open?.id === id && open.what === what;

  return (
    <Module title="WiFi Settings" className="wifi">
      {Object.entries(wifiConfig).map(([id, network]) => {
        const { ssid, key, device = '', disabled } = network;
        if (!ssid) return null;
        // Which radio is which differs per router; the radio itself knows.
        const band = BANDS[wifiConfig[device]?.band ?? ''] ?? 'WiFi';
        const off = String(disabled) === '1';
        return (
          <div key={id} className="wifi-section">
            <h3>
              {band}
              {id === guestWifiSection && ' (Guest)'}
              {off && ', turned off'}
            </h3>
            {isOpen(id, 'edit') ? (
              <WifiForm id={id} network={network} onDone={() => setOpen(null)} />
            ) : (
              <>
                <p>{ssid}</p>
                {isOpen(id, 'qr') && <Suspense><WifiQr ssid={ssid} wifiKey={key} /></Suspense>}
                <div className="actions">
                  <button className="btn-small" onClick={() => setOpen({ id, what: 'edit' })}>Edit</button>
                  {!off && (
                    <button
                      className="btn-small"
                      aria-expanded={isOpen(id, 'qr')}
                      onClick={() => setOpen(isOpen(id, 'qr') ? null : { id, what: 'qr' })}
                    >
                      {isOpen(id, 'qr') ? 'Hide QR Code' : 'Show QR Code'}
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        );
      })}
    </Module>
  );
};
