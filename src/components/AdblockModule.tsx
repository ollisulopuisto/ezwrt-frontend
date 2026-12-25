import type { FC } from 'react';
import { useLocked, useStore } from '../store/useStore';
import { Module, Pill } from './Module';

export const AdblockModule: FC = () => {
  const enabled = useStore((s) => s.adblockEnabled);
  const toggleAdblock = useStore((s) => s.toggleAdblock);
  const locked = useLocked();

  if (enabled === null) return null;

  return (
    <Module title="Adblock" className="adblock" aside={<Pill on={enabled}>{enabled ? 'ON' : 'OFF'}</Pill>}>
      <p className="hint">Blocks ads and trackers for every device on your network.</p>
      <button onClick={toggleAdblock} disabled={locked} className={enabled ? 'btn-danger' : 'btn-success'}>
        {enabled ? 'Disable Adblock' : 'Enable Adblock'}
      </button>
    </Module>
  );
};
