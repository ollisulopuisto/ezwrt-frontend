import { useMemo, useState, type FC } from 'react';
import { useLocked, useStore } from '../store/useStore';
import type { Device } from '../services/UbusClient';
import { DEFAULT_BEDTIME, readPeople, type Person } from '../utils/people';
import { BedtimeFields } from './BedtimeForm';
import { Module } from './Module';
import { PauseCard } from './PauseCard';

const NEW = 'new';
const newPerson = (): Person => ({
  id: Date.now().toString(36), name: '', macs: [], paused: false, bedtime: null,
});

const labelOf = (devices: Device[], mac: string) =>
  devices.find((device) => device.mac === mac)?.hostname || mac;

const PersonForm: FC<{ person?: Person; onDone: () => void }> = ({ person, onDone }) => {
  const devices = useStore((s) => s.devices);
  const savePerson = useStore((s) => s.savePerson);
  const deletePerson = useStore((s) => s.deletePerson);
  const locked = useLocked();
  const [draft, setDraft] = useState(() => person ?? newPerson());

  // Members that are away right now still belong to the person.
  const macs = [...new Set([...devices.map((device) => device.mac), ...(person?.macs ?? [])])];

  const save = async () => {
    if (await savePerson(draft)) onDone();
  };
  const remove = async () => {
    if (!person || !window.confirm(`Remove ${person.name}? Their pause and bedtime are removed too.`)) return;
    if (await deletePerson(person)) onDone();
  };

  return (
    <>
      <label>
        Name
        <input
          type="text"
          value={draft.name}
          maxLength={32}
          placeholder="For example: Emma"
          onChange={(e) => setDraft({ ...draft, name: e.target.value })}
        />
      </label>
      {macs.map((mac) => (
        <label key={mac} className="check-option">
          <input
            type="checkbox"
            checked={draft.macs.includes(mac)}
            onChange={(e) => setDraft({
              ...draft,
              macs: e.target.checked ? [...draft.macs, mac] : draft.macs.filter((m) => m !== mac),
            })}
          />
          {labelOf(devices, mac)}
        </label>
      ))}
      <label className="check-option">
        <input
          type="checkbox"
          checked={!!draft.bedtime}
          onChange={(e) => setDraft({ ...draft, bedtime: e.target.checked ? DEFAULT_BEDTIME : null })}
        />
        🌙 Bedtime, from the evening of these days
      </label>
      {draft.bedtime && (
        <BedtimeFields value={draft.bedtime} onChange={(bedtime) => setDraft({ ...draft, bedtime })} />
      )}
      <div className="actions">
        <button
          className="btn-small btn-primary"
          disabled={locked || !draft.name.trim() || !draft.macs.length || draft.bedtime?.days.length === 0}
          onClick={save}
        >
          Save
        </button>
        <button className="btn-small" onClick={onDone}>Cancel</button>
        {person && <button className="btn-small btn-danger" disabled={locked} onClick={remove}>Remove</button>}
      </div>
    </>
  );
};

/** Pause a few devices together, or give them one bedtime. */
export const PeopleModule: FC = () => {
  const devices = useStore((s) => s.devices);
  const firewallRules = useStore((s) => s.firewallRules);
  const savePerson = useStore((s) => s.savePerson);
  const locked = useLocked();
  const [open, setOpen] = useState<string | null>(null);

  const people = useMemo(() => readPeople(firewallRules), [firewallRules]);
  if (!firewallRules) return null;
  const close = () => setOpen(null);

  return (
    <Module
      title="People"
      className="people"
      aside={open !== NEW && <button className="btn-small" onClick={() => setOpen(NEW)}>Add a person</button>}
    >
      <div className="list">
        {!people.length && open !== NEW && (
          <p className="hint">Group a child's devices to pause them together or give them one bedtime.</p>
        )}
        {people.map((person) => (
          <PauseCard
            key={person.id}
            name={person.name}
            details={person.macs.map((mac) => labelOf(devices, mac)).join(', ')}
            bedtime={person.bedtime}
            paused={person.paused}
            disabled={locked}
            onPause={(paused) => savePerson({ ...person, paused })}
            open={open === person.id}
            onToggle={() => setOpen(open === person.id ? null : person.id)}
          >
            <PersonForm person={person} onDone={close} />
          </PauseCard>
        ))}
        {open === NEW && <div className="panel"><PersonForm onDone={close} /></div>}
      </div>
    </Module>
  );
};
