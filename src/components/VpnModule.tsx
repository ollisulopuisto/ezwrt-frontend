import type { FC } from 'react';
import { useLocked, useStore } from '../store/useStore';
import { Module, Pill } from './Module';

export const VpnModule: FC = () => {
  const vpnStatus = useStore((s) => s.vpnStatus);
  const toggleVpn = useStore((s) => s.toggleVpn);
  const locked = useLocked();

  if (!vpnStatus) return null;
  const { up, ip, uptime } = vpnStatus;

  return (
    <Module title="Privacy (VPN)" className="vpn" aside={<Pill on={up}>{up ? 'PROTECTED' : 'UNPROTECTED'}</Pill>}>
      <p className="hint">Encrypt your entire home network with WireGuard.</p>
      {up && (
        <dl className="facts">
          <div><dt>VPN IP</dt><dd>{ip}</dd></div>
          <div><dt>Connection Time</dt><dd>{Math.floor(uptime / 60)} minutes</dd></div>
        </dl>
      )}
      <button onClick={toggleVpn} disabled={locked} className={up ? 'btn-danger' : 'btn-primary'}>
        {up ? 'Disconnect VPN' : 'Connect VPN'}
      </button>
    </Module>
  );
};
