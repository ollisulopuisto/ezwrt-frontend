import { create } from 'zustand';
import { ubusClient } from '../services/UbusClient';
import { APPLY_TIMEOUT_SECONDS, type ApplyResult } from '../services/UbusSession';
import {
  errorMessage, hasStatus, UbusError, UnreachableError, UBUS_STATUS_NO_DATA,
} from '../services/errors';
import { isValidRouterEndpoint, type PortForward } from '../utils/validation';
import { describeBedtime, type Bedtime, type Person } from '../utils/people';
import { backupTimestamp, loadBackup, saveBackup, scrubLegacyBackup } from './backup';
import { forgetPassword, loadConnection, saveConnection, ubusUrl, type Connection } from './connection';
import { loadPendingApply, savePendingApply, type PendingApply } from './pendingApply';
import { NO_DATA, RouterReader, VPN_INTERFACE, type RouterData } from './routerData';

export interface Notice {
  text: string;
  tone: 'info' | 'error';
}

/** Actions that change the router resolve to whether the change went through. */
export interface AppState extends RouterData, Connection {
  theme: 'light' | 'dark';
  /** Waiting for the first answer of a router. */
  loading: boolean;
  /** A change is on its way to the router. */
  busy: boolean;
  /** Why the router cannot be read. Clears itself when it can be again. */
  error: string | null;
  /** The outcome of something the user did. */
  notice: Notice | null;
  settingsBackupAt: string | null;
  pendingApply: PendingApply | null;

  fetchData: () => Promise<void>;
  connect: (connection: Connection) => void;
  signOut: () => void;
  confirmApply: () => Promise<void>;
  revertApply: () => Promise<void>;
  applyExpired: () => Promise<void>;
  updateWifi: (section: string, values: { ssid?: string; key?: string }) => Promise<boolean>;
  toggleGuestWifi: () => Promise<boolean>;
  toggleAdblock: () => Promise<boolean>;
  toggleVpn: () => Promise<boolean>;
  setFlowOffloading: (enabled: boolean) => Promise<boolean>;
  toggleDeviceInternet: (mac: string, block: boolean) => Promise<boolean>;
  setDeviceBedtime: (mac: string, bedtime: Bedtime | null) => Promise<boolean>;
  savePerson: (person: Person) => Promise<boolean>;
  deletePerson: (person: Person) => Promise<boolean>;
  addPortForward: (rule: PortForward) => Promise<boolean>;
  setPortForwardEnabled: (section: string, enabled: boolean) => Promise<boolean>;
  deletePortForward: (section: string) => Promise<boolean>;
  rebootRouter: () => Promise<void>;
  saveSettingsBackup: () => void;
  restoreSettingsBackup: () => Promise<boolean>;
  clearNotice: () => void;
  setTheme: (theme: 'light' | 'dark') => void;
}

const RESTORED = 'No confirmation received, so the router restored the previous settings.';

/**
 * The parts of `next` that differ. A read parses everything anew, and handing
 * out new objects for the same data would re-render every module on every poll.
 */
const changedParts = (next: RouterData, current: RouterData): Partial<RouterData> =>
  Object.fromEntries(Object.entries(next).filter(
    ([key, value]) => JSON.stringify(value) !== JSON.stringify(current[key as keyof RouterData])
  ));

export const useStore = create<AppState>((set, get) => {
  scrubLegacyBackup();
  const connection = loadConnection();
  ubusClient.connect(ubusUrl(connection.routerIp), connection.routerUser, connection.routerPass);

  let reader = new RouterReader();
  let polling: Promise<void> | null = null;
  // Only the latest read may land: an older one can hold another router's data,
  // or the state from before a change.
  let latestRead = 0;
  // A confirmation whose answer got lost may well have arrived.
  let confirmationLost = false;

  const tell = (text: string, tone: Notice['tone'] = 'info') => set({ notice: { text, tone } });

  const setPending = (pendingApply: PendingApply | null) => {
    savePendingApply(pendingApply);
    confirmationLost = false;
    set({ pendingApply });
  };

  const read = async () => {
    const id = ++latestRead;
    if (!get().wifiConfig) set({ loading: true, error: null });
    try {
      const data = await reader.read(get().trafficHistory);
      if (id === latestRead) set({ ...changedParts(data, get()), loading: false, error: null });
    } catch (err) {
      if (id === latestRead) set({ error: errorMessage(err), loading: false });
    }
  };

  /**
   * Stage a change, apply it with a rollback timer, and hand the user the
   * confirm/revert decision. Only one change can be in flight: rpcd allows a
   * single pending apply, and stacking changes onto an unconfirmed one would
   * make the rollback point meaningless.
   */
  const runChange = async (
    configs: string[],
    summary: string,
    stageEdits: () => Promise<void>,
    afterApply?: () => Promise<void>
  ): Promise<boolean> => {
    if (get().busy) return false;
    if (get().pendingApply) {
      tell('Keep or undo the last change first.', 'error');
      return false;
    }

    latestRead++; // A read under way would show the change half made.
    set({ busy: true, notice: null });
    let result: ApplyResult, startedAt: number;
    try {
      await stageEdits();
      startedAt = Date.now();
      result = await ubusClient.applyChanges(configs);
    } catch (err) {
      ubusClient.discardStaged();
      set({ busy: false });
      tell(errorMessage(err), 'error');
      return false;
    }

    if (result === 'committed') {
      tell('Applied. This router does not support automatic rollback.');
    } else if (result === 'unchanged') {
      tell('Nothing to change: the router already has these settings.');
    } else {
      // Before afterApply: the router's timer is already running, so the user
      // needs the confirm button even if the follow-up step fails. Counted from
      // the request, so that the router is never the first to give up.
      setPending({
        summary,
        expiresAt: startedAt + APPLY_TIMEOUT_SECONDS * 1000,
        timeout: APPLY_TIMEOUT_SECONDS,
      });
    }

    if (result === 'unanswered') {
      tell('The connection dropped while the change was applied. Reconnect to your WiFi if needed, then keep or undo it.', 'error');
    } else if (afterApply) {
      await afterApply().catch((err) => tell(errorMessage(err), 'error'));
    }
    set({ busy: false });
    await read();
    return true;
  };

  /** After a rollback the session holds the rejected edit; see discardStaged(). */
  const finishRollback = async (text: string) => {
    ubusClient.discardStaged();
    setPending(null);
    tell(text);
    set({ busy: false });
    await read();
  };

  const deviceName = (mac: string) => get().devices.find((device) => device.mac === mac)?.hostname || mac;
  const forwardName = (section: string) => String(get().firewallRules?.[section]?.name ?? section);

  return {
    ...NO_DATA,
    ...connection,
    theme: localStorage.getItem('theme') === 'dark' ? 'dark' : 'light',
    loading: false,
    busy: false,
    error: null,
    notice: null,
    settingsBackupAt: backupTimestamp(),
    pendingApply: loadPendingApply(),

    fetchData: async () => {
      const { busy, pendingApply, applyExpired } = get();
      if (busy) return;
      // The countdown ended while the router was out of reach.
      if (pendingApply && pendingApply.expiresAt <= Date.now()) return applyExpired();
      // On a slow router, wait for the last read instead of piling up new ones.
      polling ??= read().finally(() => { polling = null; });
      return polling;
    },

    connect: ({ routerIp, routerUser, routerPass, rememberPassword }) => {
      // A trailing space from a phone keyboard turns into a login loop that is
      // miserable to diagnose.
      const next: Connection = {
        routerIp: routerIp.trim(),
        routerUser: routerUser.trim(),
        routerPass: routerPass.trim(),
        rememberPassword,
      };
      if (!isValidRouterEndpoint(next.routerIp)) {
        tell(`"${next.routerIp}" is not a router address. Enter for example 192.168.1.1, openwrt.lan or https://192.168.1.1.`, 'error');
        return;
      }
      if (get().busy) return;
      saveConnection(next);
      ubusClient.connect(ubusUrl(next.routerIp), next.routerUser, next.routerPass);
      reader = new RouterReader();
      polling = null;
      set({ ...NO_DATA, ...next, error: null, notice: null });
      void get().fetchData();
    },

    signOut: () => {
      if (get().busy) return;
      forgetPassword();
      ubusClient.connect(ubusUrl(get().routerIp), get().routerUser, '');
      latestRead++;
      polling = null;
      set({ ...NO_DATA, routerPass: '', loading: false, error: null, notice: null });
    },

    confirmApply: async () => {
      if (!get().pendingApply || get().busy) return;
      set({ busy: true });
      try {
        await ubusClient.confirmChanges();
      } catch (err) {
        // "No data": nothing left to confirm. Either the router's timer beat the
        // click, or an earlier confirmation did arrive.
        if (!hasStatus(err, UBUS_STATUS_NO_DATA)) {
          confirmationLost ||= err instanceof UnreachableError;
          set({ busy: false });
          tell(`Not confirmed yet, the countdown is still running. ${errorMessage(err)}`, 'error');
          return;
        }
        if (!confirmationLost) return finishRollback(RESTORED);
      }
      setPending(null);
      set({ busy: false });
      tell('Change confirmed and kept.');
    },

    revertApply: async () => {
      if (!get().pendingApply || get().busy) return;
      set({ busy: true });
      try {
        await ubusClient.rollbackChanges();
      } catch (err) {
        // "No data" means the timer already restored the old settings. Anything
        // else leaves the change live, so keep the countdown on screen.
        if (!hasStatus(err, UBUS_STATUS_NO_DATA)) {
          set({ busy: false });
          tell('Could not undo it now. The router restores the previous settings when the countdown ends.', 'error');
          return;
        }
      }
      await finishRollback('Change reverted.');
    },

    applyExpired: async () => {
      if (!get().pendingApply || get().busy) return;
      set({ busy: true });
      try {
        // Our countdown can end a moment before the router's.
        await ubusClient.rollbackChanges();
      } catch (err) {
        // Out of reach: the next poll tries again, and until then nobody knows.
        if (!(err instanceof UbusError)) {
          set({ busy: false, error: errorMessage(err) });
          return;
        }
      }
      await finishRollback(confirmationLost
        ? 'The connection dropped while confirming. Check below whether the change was kept.'
        : RESTORED);
    },

    updateWifi: (section, values) => runChange(
      ['wireless'],
      `WiFi network "${values.ssid ?? get().wifiConfig?.[section]?.ssid}" updated`,
      () => ubusClient.setWifiConfig(section, values)
    ),

    toggleGuestWifi: async () => {
      const { guestWifiEnabled, guestWifiSection } = get();
      if (!guestWifiSection) return false;
      return runChange(
        ['wireless'],
        `Guest WiFi turned ${guestWifiEnabled ? 'off' : 'on'}`,
        () => ubusClient.toggleGuestWifi(!guestWifiEnabled, guestWifiSection)
      );
    },

    toggleAdblock: () => {
      const enable = !get().adblockEnabled;
      return runChange(
        ['adblock'],
        `Adblock ${enable ? 'enabled' : 'disabled'}`,
        () => ubusClient.setAdblockEnabled(enable)
      );
    },

    toggleVpn: () => {
      const enable = !get().vpnStatus?.up;
      return runChange(
        ['network'],
        `VPN ${enable ? 'connected' : 'disconnected'}`,
        () => ubusClient.toggleVpn(enable, VPN_INTERFACE),
        // Routing every packet through the tunnel is the change most likely to
        // strand the user, so bring the interface up only after the apply.
        () => ubusClient.setInterfaceUp(enable, VPN_INTERFACE)
      );
    },

    setFlowOffloading: async (enabled) => {
      const { flowOffloadingSection, sqmActive } = get();
      if (!flowOffloadingSection) return false;
      // Turning it off is always allowed; the SQM conflict only argues against
      // turning it on.
      if (enabled && sqmActive) {
        tell('Not enabled: this router runs SQM. Offloaded traffic skips the shaper, which would undo the bufferbloat control SQM provides.', 'error');
        return false;
      }
      return runChange(
        ['firewall'],
        `Fast forwarding turned ${enabled ? 'on' : 'off'}`,
        () => ubusClient.setFlowOffloading(flowOffloadingSection, enabled)
      );
    },

    toggleDeviceInternet: (mac, block) => runChange(
      ['firewall'],
      `${block ? 'Paused' : 'Resumed'} internet for ${deviceName(mac)}`,
      () => ubusClient.toggleDeviceInternet(mac, block)
    ),

    setDeviceBedtime: (mac, bedtime) => runChange(
      ['firewall'],
      `${bedtime ? `Bedtime ${describeBedtime(bedtime)}` : 'Bedtime disabled'} for ${deviceName(mac)}`,
      () => ubusClient.setDeviceBedtime(mac, bedtime)
    ),

    savePerson: (person) => {
      const name = person.name.trim();
      return runChange(
        ['firewall'],
        `${name} saved${person.paused ? ', internet paused' : ''}`,
        () => ubusClient.savePerson({ ...person, name })
      );
    },

    deletePerson: (person) => runChange(
      ['firewall'], `${person.name} removed`, () => ubusClient.deletePerson(person.id)
    ),

    addPortForward: (rule) => runChange(
      ['firewall'],
      `Port forward "${rule.name}" added`,
      () => ubusClient.addPortForward(Date.now().toString(36), rule)
    ),

    setPortForwardEnabled: (section, enabled) => runChange(
      ['firewall'],
      `Port forward "${forwardName(section)}" turned ${enabled ? 'on' : 'off'}`,
      () => ubusClient.setPortForwardEnabled(section, enabled)
    ),

    deletePortForward: (section) => runChange(
      ['firewall'],
      `Port forward "${forwardName(section)}" removed`,
      () => ubusClient.deletePortForward(section)
    ),

    rebootRouter: async () => {
      // The router forgets its rollback timer when it restarts, and would keep
      // a change that nobody confirmed.
      if (get().busy || get().pendingApply) return;
      set({ busy: true });
      try {
        await ubusClient.reboot();
      } catch (err) {
        // It may be gone before it answers.
        if (!(err instanceof UnreachableError)) {
          set({ busy: false });
          tell(errorMessage(err), 'error');
          return;
        }
      }
      latestRead++;
      set({ ...NO_DATA, busy: false });
      tell('The router is restarting. This page reconnects by itself in a minute or two.');
    },

    saveSettingsBackup: () => {
      if (!get().wifiConfig) return;
      set({ settingsBackupAt: saveBackup(get()) });
      tell('Settings snapshot saved.');
    },

    restoreSettingsBackup: async () => {
      const { wifiConfig, vpnStatus, adblockEnabled, guestWifiSection } = get();
      if (!wifiConfig) return false;
      const backup = loadBackup();
      if (typeof backup === 'string') {
        tell(backup, 'error');
        return false;
      }
      const vpnEnabled = !!backup.vpnEnabled;
      const vpnChanged = !!vpnStatus && vpnStatus.up !== vpnEnabled;

      // The whole snapshot is staged and applied as one rollback-protected
      // change, so a bad snapshot cannot strand the user either.
      return runChange(
        ['wireless', 'adblock', 'network'],
        'Settings restored from snapshot',
        async () => {
          for (const [section, { ssid }] of Object.entries(backup.wifi ?? {})) {
            // The snapshot can be from another router.
            if (wifiConfig[section]) await ubusClient.setWifiConfig(section, { ssid });
          }
          // Both must be known: writing it fails where adblock is not installed.
          if (adblockEnabled !== null && typeof backup.adblockEnabled === 'boolean' && backup.adblockEnabled !== adblockEnabled) {
            await ubusClient.setAdblockEnabled(backup.adblockEnabled);
          }
          if (guestWifiSection) await ubusClient.toggleGuestWifi(!!backup.guestWifiEnabled, guestWifiSection);
          if (vpnChanged) await ubusClient.toggleVpn(vpnEnabled, VPN_INTERFACE);
        },
        vpnChanged ? () => ubusClient.setInterfaceUp(vpnEnabled, VPN_INTERFACE) : undefined
      );
    },

    clearNotice: () => set({ notice: null }),

    setTheme: (theme) => {
      localStorage.setItem('theme', theme);
      set({ theme });
    },
  };
});

/** One change at a time: true while one is on its way or waits to be confirmed. */
export const useLocked = () => useStore((s) => s.busy || !!s.pendingApply);
