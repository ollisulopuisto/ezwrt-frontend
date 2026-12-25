import { useState, type FC, type SubmitEvent } from 'react';
import { useLocked, useStore } from '../store/useStore';
import type { UciSection } from '../services/UbusClient';
import { isOn } from '../utils/people';
import { Module } from './Module';

const EMPTY = { name: '', proto: 'tcp', src_dport: '', dest_ip: '', dest_port: '' };

const PortForwardForm: FC<{ onDone: () => void }> = ({ onDone }) => {
  const addPortForward = useStore((s) => s.addPortForward);
  const locked = useLocked();
  const [draft, setDraft] = useState(EMPTY);

  const submit = async (e: SubmitEvent) => {
    e.preventDefault();
    const { name, proto, src_dport, dest_ip, dest_port } = draft;
    const added = await addPortForward({
      name: name.trim(), proto, src_dport: src_dport.trim(), dest_ip: dest_ip.trim(), dest_port: dest_port.trim(),
    });
    if (added) onDone();
  };
  const field = (key: keyof typeof EMPTY, label: string, placeholder: string, inputMode?: 'numeric' | 'decimal') => (
    <label>
      {label}
      <input
        value={draft[key]}
        onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
        placeholder={placeholder}
        inputMode={inputMode}
        required
      />
    </label>
  );

  return (
    <form className="panel" onSubmit={submit}>
      <h3>New Port Forward</h3>
      {field('name', 'Rule Name', 'NAS')}
      <label>
        Protocol
        <select value={draft.proto} onChange={(e) => setDraft({ ...draft, proto: e.target.value })}>
          <option value="tcp">TCP</option>
          <option value="udp">UDP</option>
          <option value="tcp udp">TCP and UDP</option>
        </select>
      </label>
      {field('src_dport', 'External Port', '8080', 'numeric')}
      {field('dest_ip', 'Internal IP', '192.168.1.100', 'decimal')}
      {field('dest_port', 'Internal Port', '80', 'numeric')}
      <div className="actions">
        <button type="submit" className="btn-primary" disabled={locked}>Add Rule</button>
        <button type="button" onClick={onDone}>Cancel</button>
      </div>
    </form>
  );
};

const PortForwardRow: FC<{ id: string; rule: UciSection }> = ({ id, rule }) => {
  const setPortForwardEnabled = useStore((s) => s.setPortForwardEnabled);
  const deletePortForward = useStore((s) => s.deletePortForward);
  const locked = useLocked();
  const on = isOn(rule);
  const name = String(rule.name ?? 'Unnamed Rule');
  // Without a protocol the firewall takes both.
  const proto = [rule.proto ?? 'tcp udp'].flat().join(' ').toUpperCase().replace(' ', '+');

  return (
    <div className={`card ${on ? '' : 'off'}`}>
      <div className="card-info">
        <strong>{name}{!on && ' (off)'}</strong>
        <small>{proto} {String(rule.src_dport ?? 'any')} → {String(rule.dest_ip ?? 'router')}{rule.dest_port ? `:${rule.dest_port}` : ''}</small>
      </div>
      <button className="btn-small" disabled={locked} onClick={() => setPortForwardEnabled(id, !on)}>
        {on ? 'Turn Off' : 'Turn On'}
      </button>
      <button
        className="btn-small btn-danger"
        disabled={locked}
        onClick={() => { if (window.confirm(`Remove the port forward "${name}"?`)) deletePortForward(id); }}
      >
        Remove
      </button>
    </div>
  );
};

export const FirewallModule: FC = () => {
  const firewallRules = useStore((s) => s.firewallRules);
  const [adding, setAdding] = useState(false);

  if (!firewallRules) return null;
  const forwards = Object.entries(firewallRules).filter(
    ([, rule]) => rule['.type'] === 'redirect' && (rule.target ?? 'DNAT') === 'DNAT'
  );

  return (
    <Module
      title="Port Forwarding"
      className="firewall"
      aside={!adding && <button className="btn-small" onClick={() => setAdding(true)}>Add</button>}
    >
      <div className="list">
        {!forwards.length && <p className="hint">Nothing on your network can be reached from the internet.</p>}
        {forwards.map(([id, rule]) => <PortForwardRow key={id} id={id} rule={rule} />)}
      </div>
      {adding && <PortForwardForm onDone={() => setAdding(false)} />}
    </Module>
  );
};
