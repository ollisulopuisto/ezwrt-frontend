import { useMemo, useState, type FC } from 'react';
import { useLocked, useStore } from '../store/useStore';
import { isOn, macKey, readBedtime, readPeople } from '../utils/people';
import { BedtimeForm } from './BedtimeForm';
import { Module } from './Module';
import { PauseCard } from './PauseCard';

export const DeviceModule: FC = () => {
  const devices = useStore((s) => s.devices);
  const firewallRules = useStore((s) => s.firewallRules);
  const toggleDeviceInternet = useStore((s) => s.toggleDeviceInternet);
  const setDeviceBedtime = useStore((s) => s.setDeviceBedtime);
  const locked = useLocked();
  const [open, setOpen] = useState<string | null>(null);

  const pausedPeople = useMemo(
    () => readPeople(firewallRules).filter((person) => person.paused),
    [firewallRules]
  );

  return (
    <Module title="Connected Devices" className="devices">
      <div className="list">
        {!devices.length && <p className="hint">No devices found.</p>}
        {devices.map(({ mac, ip, hostname }) => {
          const key = macKey(mac);
          const paused = isOn(firewallRules?.[`block_${key}`]);
          const pausedWith = pausedPeople.find((person) => person.macs.includes(mac))?.name;
          const bedtime = readBedtime(firewallRules, key);
          return (
            <PauseCard
              key={mac}
              name={hostname || 'Unknown Device'}
              details={`${ip} • ${mac}${pausedWith ? ` • Paused with ${pausedWith}` : ''}`}
              bedtime={bedtime}
              paused={paused}
              blocked={paused || !!pausedWith}
              disabled={locked}
              onPause={(pause) => toggleDeviceInternet(mac, pause)}
              open={open === mac}
              onToggle={() => setOpen(open === mac ? null : mac)}
            >
              <h3>🌙 Bedtime Schedule</h3>
              <BedtimeForm bedtime={bedtime} disabled={locked} onSave={(next) => setDeviceBedtime(mac, next)} />
            </PauseCard>
          );
        })}
      </div>
    </Module>
  );
};
