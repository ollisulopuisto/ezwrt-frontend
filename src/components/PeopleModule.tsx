import React, { useMemo, useState } from 'react';
import { useStore } from '../store/useStore';
import type { Device } from '../services/UbusClient';
import { DEFAULT_BEDTIME, describeBedtime, readPeople, type Person } from '../utils/people';
import { BedtimeFields } from './BedtimeForm';

const NEW = 'new';
const newPerson = (): Person => ({
  id: Date.now().toString(36), name: '', macs: [], paused: false, bedtime: null,
});

const labelOf = (devices: Device[], mac: string) =>
  devices.find((device) => device.mac === mac)?.hostname || mac;

const PersonForm: React.FC<{ person: Person; isNew: boolean; onDone: () => void }> = ({ person, isNew, onDone }) => {
  const devices = useStore((s) => s.devices);
  const pendingApply = useStore((s) => s.pendingApply);
  const savePerson = useStore((s) => s.savePerson);
  const deletePerson = useStore((s) => s.deletePerson);
  const [draft, setDraft] = useState(person);

  // Members that are away right now still belong to the person.
  const macs = [...new Set([...devices.map((device) => device.mac), ...person.macs])];

  return (
    <div className="device-expanded">
      <label className="input-group person-name">
        <span>Name</span>
        <input
          type="text"
          value={draft.name}
          maxLength={32}
          placeholder="For example: Emma"
          onChange={(e) => setDraft({ ...draft, name: e.target.value })}
        />
      </label>
      {macs.map((mac) => (
        <label key={mac} className="person-option">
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
      <label className="person-option person-bedtime">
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
      <div className="form-actions">
        <button
          className="btn-small btn-primary"
          disabled={!!pendingApply || !draft.name.trim() || !draft.macs.length || draft.bedtime?.days.length === 0}
          onClick={() => { savePerson(draft); onDone(); }}
        >
          Save
        </button>
        <button className="btn-small" onClick={onDone}>Cancel</button>
        {!isNew && (
          <button
            className="btn-small btn-danger"
            disabled={!!pendingApply}
            onClick={() => {
              if (!window.confirm(`Remove ${person.name}? Their pause and bedtime are removed too.`)) return;
              deletePerson(person);
              onDone();
            }}
          >
            Remove
          </button>
        )}
      </div>
    </div>
  );
};

/** Pause a few devices together, or give them one bedtime. */
export const PeopleModule: React.FC = () => {
  const devices = useStore((s) => s.devices);
  const firewallRules = useStore((s) => s.firewallRules);
  const pendingApply = useStore((s) => s.pendingApply);
  const savePerson = useStore((s) => s.savePerson);
  const [editing, setEditing] = useState<string | null>(null);

  const people = useMemo(() => readPeople(firewallRules), [firewallRules]);
  if (!firewallRules) return null;

  return (
    <div className="module people">
      <h2>People</h2>
      <div className="device-list">
        {!people.length && editing !== NEW && (
          <p className="empty-state">Group a child's devices to pause them together or give them one bedtime.</p>
        )}
        {people.map((person) => (
          <div key={person.id} className="device-card-wrapper">
            <div className={`device-card ${person.paused ? 'paused' : ''}`}>
              <div className="device-info" onClick={() => setEditing(editing === person.id ? null : person.id)}>
                <span className="hostname">{person.name}</span>
                <span className="details">
                  {person.macs.map((mac) => labelOf(devices, mac)).join(', ')}
                  {person.bedtime && <span className="bedtime-indicator"> 🌙 {describeBedtime(person.bedtime)}</span>}
                </span>
              </div>
              <div className="device-actions">
                <button
                  className={`btn-pause ${person.paused ? 'btn-success' : 'btn-danger'}`}
                  aria-label={`${person.paused ? 'Resume' : 'Pause'} internet for ${person.name}`}
                  disabled={!!pendingApply}
                  onClick={() => savePerson({ ...person, paused: !person.paused })}
                >
                  {person.paused ? '▶' : '⏸'}
                </button>
              </div>
            </div>
            {editing === person.id && <PersonForm person={person} isNew={false} onDone={() => setEditing(null)} />}
          </div>
        ))}
        {editing === NEW
          ? <PersonForm person={newPerson()} isNew onDone={() => setEditing(null)} />
          : <button className="btn-small" onClick={() => setEditing(NEW)}>Add a person</button>}
      </div>
    </div>
  );
};
