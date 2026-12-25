import { useState, type FC, type SubmitEvent } from 'react';
import { useLocked, useStore } from '../store/useStore';
import { Module } from './Module';

const ConnectionForm: FC<{ onDone: () => void }> = ({ onDone }) => {
  const connect = useStore((s) => s.connect);
  const busy = useStore((s) => s.busy);
  const [draft, setDraft] = useState(() => {
    const { routerIp, routerUser, routerPass, rememberPassword } = useStore.getState();
    return { routerIp, routerUser, routerPass, rememberPassword };
  });

  const submit = (e: SubmitEvent) => {
    e.preventDefault();
    connect(draft);
    onDone();
  };

  return (
    <form className="setup-form" onSubmit={submit}>
      <label>
        Router address
        <input
          value={draft.routerIp}
          onChange={(e) => setDraft({ ...draft, routerIp: e.target.value })}
          placeholder="192.168.1.1 or https://192.168.1.1"
          inputMode="url"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          required
        />
      </label>
      <label>
        Username
        <input
          value={draft.routerUser}
          onChange={(e) => setDraft({ ...draft, routerUser: e.target.value })}
          autoComplete="username"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          required
        />
      </label>
      <label>
        Router password
        <input
          type="password"
          value={draft.routerPass}
          onChange={(e) => setDraft({ ...draft, routerPass: e.target.value })}
          autoComplete="current-password"
          required
        />
      </label>
      <label className="check-option">
        <input
          type="checkbox"
          checked={draft.rememberPassword}
          onChange={(e) => setDraft({ ...draft, rememberPassword: e.target.checked })}
        />
        Remember the password on this device
      </label>
      {import.meta.env.DEV && (
        <button
          type="button"
          className="btn-small"
          onClick={() => setDraft({ ...draft, routerIp: '127.0.0.1:3001', routerUser: 'root', routerPass: 'admin' })}
        >
          Use Local Mock
        </button>
      )}
      <button type="submit" className="btn-primary" disabled={busy}>Update & Connect</button>
    </form>
  );
};

const Connected: FC<{ onChange: () => void }> = ({ onChange }) => {
  const routerIp = useStore((s) => s.routerIp);
  const routerUser = useStore((s) => s.routerUser);
  const signOut = useStore((s) => s.signOut);
  const saveSettingsBackup = useStore((s) => s.saveSettingsBackup);
  const restoreSettingsBackup = useStore((s) => s.restoreSettingsBackup);
  const settingsBackupAt = useStore((s) => s.settingsBackupAt);
  const locked = useLocked();

  const restore = () => {
    if (window.confirm('Restore the saved settings snapshot to the router? WiFi passwords are not part of it and stay as they are.')) {
      restoreSettingsBackup();
    }
  };

  return (
    <>
      <p>Signed in to <strong>{routerIp}</strong> as {routerUser}.</p>
      <div className="actions">
        <button className="btn-small" onClick={onChange}>Change</button>
        <button className="btn-small" onClick={signOut} disabled={locked}>Sign out</button>
        <button className="btn-small" onClick={saveSettingsBackup}>Save Settings Snapshot</button>
        {settingsBackupAt && (
          <button className="btn-small" onClick={restore} disabled={locked}>Restore Saved Snapshot</button>
        )}
      </div>
      {settingsBackupAt && <p className="hint">Snapshot saved: {new Date(settingsBackupAt).toLocaleString()}</p>}
    </>
  );
};

export const SetupModule: FC = () => {
  const connected = useStore((s) => !!s.wifiConfig);
  const [changing, setChanging] = useState(false);

  return (
    <Module title="Router Connection" className="setup">
      {connected && !changing
        ? <Connected onChange={() => setChanging(true)} />
        : <ConnectionForm onDone={() => setChanging(false)} />}
    </Module>
  );
};
