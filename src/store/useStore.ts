import { create } from 'zustand';
import {
  ubusClient,
  APPLY_TIMEOUT_SECONDS,
  UbusError,
  UBUS_STATUS_NOT_FOUND,
  UBUS_STATUS_NO_DATA,
  type Device,
  type UciSection,
  type UciValues,
  type WifiSection,
} from '../services/UbusClient';
import {
  isValidRouterEndpoint,
  isValidWifiSsid,
  isValidWifiKey,
  isValidPortForwardRule,
  isValidMacAddress,
  isValidTimeString,
  isValidUciSection,
  isValidPersonName,
  type PortForwardRuleInput,
} from '../utils/validation';
import { describeBedtime, type Bedtime, type Person } from '../utils/people';

/**
 * A change is applied with a rollback timer: if the user cannot confirm it —
 * because the change itself cut their connection — the router restores the
 * previous configuration on its own.
 */
export interface PendingApply {
  summary: string;
  expiresAt: number;
  timeout: number;
}

const PENDING_APPLY_KEY = 'ezwrtPendingApplyV1';

// Survives a reload, so a user who gets disconnected by their own change can
// reconnect and still confirm it before the router reverts.
const readPendingApply = (): PendingApply | null => {
  try {
    const raw = localStorage.getItem(PENDING_APPLY_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PendingApply;
    if (typeof parsed?.expiresAt !== 'number' || parsed.expiresAt <= Date.now()) {
      localStorage.removeItem(PENDING_APPLY_KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
};

const writePendingApply = (pending: PendingApply | null) => {
  if (pending) {
    localStorage.setItem(PENDING_APPLY_KEY, JSON.stringify(pending));
  } else {
    localStorage.removeItem(PENDING_APPLY_KEY);
  }
};

interface SettingsBackup {
  savedAt: string;
  // SSIDs only. WiFi keys are deliberately not stored: localStorage is plain
  // text, and crypto.subtle does not exist on an http:// origin (not a secure
  // context), so there is no honest way to encrypt them here.
  wifi: Record<string, { ssid: string }>;
  adblockEnabled: boolean;
  guestWifiEnabled: boolean;
  vpnEnabled: boolean;
}

const SETTINGS_BACKUP_KEY = 'ezwrtSettingsBackupV1';

// Snapshots written before 26.8.12 stored WiFi keys. Scrub them on load so
// upgrading removes the stored secret instead of only ceasing to add it.
const scrubLegacyBackup = () => {
  try {
    const raw = localStorage.getItem(SETTINGS_BACKUP_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    let hadKeys = false;
    Object.values(parsed?.wifi || {}).forEach((conf) => {
      if (conf && typeof conf === 'object' && 'key' in conf) {
        delete conf.key;
        hadKeys = true;
      }
    });
    if (hadKeys) localStorage.setItem(SETTINGS_BACKUP_KEY, JSON.stringify(parsed));
  } catch {
    // A corrupted snapshot is reported when the user tries to restore it.
  }
};
scrubLegacyBackup();

const readBackupTimestamp = (): string | null => {
  try {
    const raw = localStorage.getItem(SETTINGS_BACKUP_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SettingsBackup>;
    return typeof parsed.savedAt === 'string' ? parsed.savedAt : null;
  } catch {
    return null;
  }
};

/**
 * Wireless sections are named by the installer/user, not by OpenWrt, so the
 * guest network is located by name instead of assuming a `guest` section.
 */
export const findGuestSection = (
  values: Record<string, WifiSection> | null | undefined
): string | null => {
  const entries = Object.entries(values || {});
  const match =
    entries.find(([section]) => section === 'guest') ||
    entries.find(([section, conf]) => /guest/i.test(section) || /guest/i.test(conf?.ssid || ''));
  return match ? match[0] : null;
};

const isEnabled = (value: unknown) => value === 1 || value === '1' || value === true;

/**
 * Security: never surface raw RPC error text to the UI. A UbusError message
 * looks like `RPC error: uci.set (invalid command)` — it names the router
 * object, method, and status code, which is internal implementation detail an
 * attacker could use for reconnaissance. Return a generic message instead.
 * Callers keep `err` for any server-side logging; only the sanitized text goes
 * into UI state where it could be screenshotted.
 */
interface RpcErrorLike {
  name?: unknown;
  code?: unknown;
  message?: unknown;
}

const routerErrorMessage = (err: unknown): string => {
  // Structural check (name + code) so it works across module boundaries where
  // `instanceof UbusError` would fail due to class-instance identity.
  if ((err as RpcErrorLike | null)?.name === 'LoginError') {
    return 'The router did not accept that username and password.';
  }
  const e = err as RpcErrorLike | null | undefined;
  const isRpcError =
    err instanceof UbusError ||
    e?.name === 'UbusError' ||
    (e?.code !== undefined && typeof e?.message === 'string' && /^RPC error:/.test(e.message));
  if (isRpcError) {
    // Keep only the status text (e.g. "permission denied") so failures stay
    // diagnosable; the router object and method names are dropped.
    const status = typeof e?.message === 'string' ? /\(([^()]+)\)$/.exec(e.message)?.[1] : undefined;
    return `The router rejected the request${status ? ` (${status})` : ''}. Try again or restore the previous settings.`;
  }
  // fetch() uses redirect: 'error', so an HTTP-to-HTTPS redirect also lands here.
  return 'Could not reach the router. Check the connection and try again. If the router redirects HTTP to HTTPS, enter an https:// address.';
};

/**
 * `config defaults` in /etc/config/firewall is an unnamed section, so UCI gives
 * it a generated name (`cfg01e63b` and the like) that differs per router. It has
 * to be located by type rather than assumed.
 */
export const findDefaultsSection = (
  values: UciValues | null | undefined
): string | null => {
  const match = Object.entries(values || {}).find(([, conf]) => conf?.['.type'] === 'defaults');
  return match ? match[0] : null;
};

/**
 * True when at least one SQM instance is enabled. `null` means we could not
 * read the sqm config at all — most often an older ACL that predates the grant,
 * which must not be reported as "no shaping configured".
 */
export const readSqmActive = (values: UciValues | null | undefined): boolean =>
  Object.values(values || {}).some(
    (conf: UciSection) => conf?.['.type'] === 'queue' && isEnabled(conf?.enabled)
  );

const bedtimeProblem = (bedtime: Bedtime | null): string | null => {
  if (!bedtime) return null;
  const { start, stop, days } = bedtime;
  if (!isValidTimeString(start) || !isValidTimeString(stop) || start === stop) {
    return `Invalid bedtime: starts "${start}", stops "${stop}". Give two different times.`;
  }
  return days.length ? null : 'Pick at least one day for the bedtime.';
};

/** Optional data: a missing service must not take the whole dashboard down. */
const optional = async <T,>(call: () => Promise<T>, fallback: T): Promise<T> => {
  try {
    return await call();
  } catch {
    return fallback;
  }
};

interface AppState {
  theme: 'light' | 'dark';
  wifiConfig: Record<string, WifiSection> | null;
  guestWifiSection: string | null;
  adblockEnabled: boolean;
  routerIp: string;
  routerUser: string;
  routerPass: string;
  loading: boolean;
  error: string | null;
  uptime: number;
  trafficHistory: { time: string, rx: number, tx: number }[];
  firewallRules: UciValues | null;
  /** null when the firewall config has no readable `defaults` section. */
  flowOffloading: boolean | null;
  flowOffloadingSection: string | null;
  /** null means undetermined (e.g. the ACL does not grant reading `sqm`). */
  sqmActive: boolean | null;
  guestWifiEnabled: boolean;
  devices: Device[];
  vpnStatus: { up: boolean, ip: string, uptime: number } | null;
  settingsBackupAt: string | null;
  settingsMessage: string | null;
  pendingApply: PendingApply | null;

  fetchData: () => Promise<void>;
  confirmApply: () => Promise<void>;
  revertApply: () => Promise<void>;
  applyExpired: () => Promise<void>;
  updateWifi: (section: string, ssid: string, key: string) => Promise<void>;
  toggleAdblock: () => Promise<void>;
  setRouterIp: (ip: string, user: string, pass: string) => void;
  rebootRouter: () => Promise<void>;
  addFirewallRule: (rule: PortForwardRuleInput) => Promise<void>;
  toggleGuestWifi: () => Promise<void>;
  setFlowOffloading: (enabled: boolean) => Promise<void>;
  toggleDeviceInternet: (mac: string, block: boolean) => Promise<void>;
  setDeviceBedtime: (mac: string, bedtime: Bedtime | null) => Promise<void>;
  savePerson: (person: Person) => Promise<void>;
  deletePerson: (person: Person) => Promise<void>;
  toggleVpn: () => Promise<void>;
  saveSettingsBackup: () => void;
  restoreSettingsBackup: () => Promise<void>;
  clearSettingsMessage: () => void;
  setTheme: (theme: 'light' | 'dark') => void;
}

// Resolved once per session; the WAN netdev name varies per device.
let wanDevice: string | null = null;

/**
 * Structural equality for values freshly parsed on every poll. Lets us keep
 * state references stable when the router's data hasn't actually changed, so
 * components subscribed to those fields skip a render that would change nothing.
 */
const isDeepEqual = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (a == null || b == null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keysA = Object.keys(a as object);
  const keysB = Object.keys(b as object);
  if (keysA.length !== keysB.length) return false;
  return keysA.every(
    (key) => isDeepEqual((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key])
  );
};

export const useStore = create<AppState>((set, get) => {
  /**
   * Stage a change, apply it with a rollback timer, and hand the user the
   * confirm/revert decision. Only one change can be in flight: rpcd allows a
   * single pending apply, and stacking changes onto an unconfirmed one would
   * make the rollback point meaningless.
   */
  const runChange = async (
    config: string | string[],
    summary: string,
    mutate: () => Promise<void>,
    afterApply?: () => Promise<void>
  ) => {
    if (get().pendingApply) {
      set({ settingsMessage: 'Confirm or revert the pending change first.' });
      return;
    }

    set({ loading: true });
    let staged = true;
    try {
      await mutate();
      const applied = await ubusClient.applyChanges(
        Array.isArray(config) ? config : [config]
      );
      staged = false;

      if (applied === 'rollback') {
        // Before afterApply: the router's timer is already running, so the user
        // needs the confirm button even if the follow-up step fails.
        const pending: PendingApply = {
          summary,
          expiresAt: Date.now() + APPLY_TIMEOUT_SECONDS * 1000,
          timeout: APPLY_TIMEOUT_SECONDS,
        };
        writePendingApply(pending);
        set({ pendingApply: pending });
      } else {
        set({
          settingsMessage: applied === 'committed'
            ? 'Applied. This router does not support automatic rollback.'
            : 'Nothing to change: the router already has these settings.',
        });
      }

      if (afterApply) await afterApply();
      await get().fetchData();
    } catch (err) {
      if (staged) ubusClient.discardStaged();
      set({ error: routerErrorMessage(err), loading: false });
    }
  };

  return {
    theme: localStorage.getItem('theme') === 'dark' ? 'dark' : 'light',
    wifiConfig: null,
    guestWifiSection: null,
    adblockEnabled: false,
    routerIp: localStorage.getItem('routerIp') || '192.168.1.1',
    routerUser: localStorage.getItem('routerUser') || 'root',
    // Deliberately no default: a guessed password gives drive-by login
    // attempts a free first try. The IP and username stay prefilled because
    // neither is a secret on a stock OpenWrt box.
    routerPass: localStorage.getItem('routerPass') || '',
    loading: false,
    error: null,
    uptime: 0,
    trafficHistory: [],
    firewallRules: null,
    flowOffloading: null,
    flowOffloadingSection: null,
    sqmActive: null,
    guestWifiEnabled: false,
    devices: [],
    vpnStatus: null,
    settingsBackupAt: readBackupTimestamp(),
    settingsMessage: null,
    pendingApply: readPendingApply(),

    fetchData: async () => {
      const { routerIp, routerUser, routerPass, trafficHistory } = get();

      if (import.meta.env.PROD) {
        // When the app is served by the router itself, stay on the same origin so
        // the request needs no CORS exemption (and survives an https front-end).
        // Not when that would quietly turn a requested https into plain http.
        const page = typeof window !== 'undefined' ? window.location : null;
        const https = routerIp.startsWith('https://');
        const host = routerIp.replace('https://', '').split(':')[0];
        const sameOrigin = page?.hostname === host && (!https || page.protocol === 'https:');
        ubusClient.setBaseUrl(sameOrigin ? '/ubus' : `${https ? '' : 'http://'}${routerIp}/ubus`);
      }
      ubusClient.setCredentials(routerUser, routerPass);

      if (!get().wifiConfig) set({ loading: true, error: null });

      try {
        // Wireless config is the one hard requirement; everything else degrades.
        const wifiRes = await ubusClient.getWifiConfig();

        if (wanDevice === null) {
          wanDevice = (await ubusClient.getWanDevice()) || 'wan';
        }

        const [adblockEnabled, systemRes, networkRes, firewallRes, devices, vpnRes] = await Promise.all([
          optional(() => ubusClient.getAdblockEnabled(), false),
          optional(() => ubusClient.getSystemStatus(), null),
          optional(() => ubusClient.getNetworkStats(wanDevice!), null),
          optional(() => ubusClient.getFirewallRules(), null),
          optional(() => ubusClient.getDevices(), []),
          optional(() => ubusClient.getVpnStatus('wg0'), null),
        ]);

        // Kept apart from the batch above: `null` here means "could not read it",
        // which is a different answer from "no shaping configured".
        let sqmValues: UciValues | null = null;
        let sqmReadable = true;
        try {
          sqmValues = (await ubusClient.getSqmConfig())?.values || {};
        } catch (err) {
          // No sqm config at all means the package is not installed, so there is
          // no shaping to protect. Anything else (a denial from an ACL that
          // predates the grant) leaves us genuinely unable to tell.
          if (err instanceof UbusError && err.code === UBUS_STATUS_NOT_FOUND) {
            sqmValues = {};
          } else {
            sqmReadable = false;
          }
        }

        const now = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
        const stats = networkRes?.statistics || { rx_bytes: 0, tx_bytes: 0 };

        const newHistory = [...trafficHistory, {
          time: now,
          rx: Math.floor(stats.rx_bytes / 1024 / 1024),
          tx: Math.floor(stats.tx_bytes / 1024 / 1024)
        }].slice(-20);

        const guestSection = findGuestSection(wifiRes?.values);
        const defaultsSection = findDefaultsSection(firewallRes?.values);

        const next: Record<string, unknown> = {
          wifiConfig: wifiRes?.values || null,
          guestWifiSection: guestSection,
          adblockEnabled,
          uptime: systemRes?.uptime || 0,
          trafficHistory: newHistory,
          firewallRules: firewallRes?.values || null,
          flowOffloadingSection: defaultsSection,
          flowOffloading: defaultsSection
            ? isEnabled(firewallRes?.values?.[defaultsSection]?.flow_offloading)
            : null,
          sqmActive: sqmReadable ? readSqmActive(sqmValues) : null,
          guestWifiEnabled: guestSection ? !isEnabled(wifiRes?.values?.[guestSection]?.disabled) : false,
          devices,
          vpnStatus: vpnRes
            ? {
                up: !!vpnRes.up,
                ip: vpnRes['ipv4-address']?.[0]?.address || 'Not Connected',
                uptime: vpnRes.uptime || 0
              }
            : null,
          loading: false,
          // Clear a previous failure, otherwise the UI stays in the error state
          // after the router comes back.
          error: null,
        };

        // Only commit fields whose value actually changed. Every 15 s poll
        // rebuilds wifiConfig / firewallRules / devices / vpnStatus from fresh
        // uci parses, so a plain set() hands out new object references even
        // when the router's data is identical: WiFiModule, FirewallModule,
        // DeviceModule and VpnModule select those whole objects and re-render
        // on every poll for no reason. Diffing keeps those references stable
        // when nothing changed (those modules skip the render), while uptime
        // and trafficHistory always differ, so StatusModule still renders on
        // every poll as before.
        const current = get();
        const patch: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(next)) {
          if (!isDeepEqual(current[key as keyof AppState], value)) {
            patch[key] = value;
          }
        }
        if (Object.keys(patch).length > 0) {
          set(patch as unknown as AppState);
        }
      } catch (err) {
        set({ error: routerErrorMessage(err), loading: false });
      }
    },

    confirmApply: async () => {
      if (!get().pendingApply) return;
      try {
        await ubusClient.confirmChanges();
        writePendingApply(null);
        set({ pendingApply: null, settingsMessage: 'Change confirmed and kept.' });
      } catch (err) {
        // Nothing left to confirm: the router's timer beat the click.
        if (err instanceof UbusError && err.code === UBUS_STATUS_NO_DATA) {
          await get().applyExpired();
          return;
        }
        // The timer is still running: say so rather than implying it is safe.
        set({ error: routerErrorMessage(err), loading: false });
      }
    },

    revertApply: async () => {
      if (!get().pendingApply) return;
      set({ loading: true });
      try {
        await ubusClient.rollbackChanges();
      } catch (err) {
        // "No data" means the timer already restored the old settings. Anything
        // else leaves the change live, so keep the countdown on screen.
        if (!(err instanceof UbusError && err.code === UBUS_STATUS_NO_DATA)) {
          set({
            loading: false,
            settingsMessage: 'Could not undo it now. The router restores the previous settings when the countdown ends.',
          });
          return;
        }
      }
      ubusClient.discardStaged();
      writePendingApply(null);
      set({ pendingApply: null, settingsMessage: 'Change reverted.' });
      await get().fetchData();
    },

    applyExpired: async () => {
      if (!get().pendingApply) return;
      ubusClient.discardStaged();
      writePendingApply(null);
      set({
        pendingApply: null,
        settingsMessage: 'No confirmation received — the router restored the previous settings.'
      });
      await get().fetchData();
    },

    rebootRouter: async () => {
      if (!window.confirm('Are you sure you want to reboot the router?')) return;
      set({ loading: true });
      try {
        await ubusClient.reboot();
        set({ wifiConfig: null, uptime: 0, trafficHistory: [], loading: false });
        alert('Reboot command sent. The interface will reconnect automatically.');
      } catch (err) {
        set({ error: routerErrorMessage(err), loading: false });
      }
    },

    toggleVpn: async () => {
      const nextState = !get().vpnStatus?.up;
      await runChange(
        'network',
        nextState ? 'VPN connected' : 'VPN disconnected',
        async () => {
          await ubusClient.toggleVpn(nextState, 'wg0');
        },
        // Routing every packet through the tunnel is the change most likely to
        // strand the user, so bring the interface up only after the apply.
        () => ubusClient.setInterfaceUp(nextState, 'wg0')
      );
    },

    toggleDeviceInternet: async (mac: string, block: boolean) => {
      // Validate MAC address format before initiating firewall change
      if (!isValidMacAddress(mac)) {
        set({ error: `Invalid MAC address: "${mac}"` });
        return;
      }
      await runChange(
        'firewall',
        `${block ? 'Paused' : 'Resumed'} internet for ${mac}`,
        () => ubusClient.toggleDeviceInternet(mac, block)
      );
    },

    setDeviceBedtime: async (mac: string, bedtime: Bedtime | null) => {
      if (!isValidMacAddress(mac)) {
        set({ error: `Invalid MAC address: "${mac}"` });
        return;
      }
      const problem = bedtimeProblem(bedtime);
      if (problem) {
        set({ error: problem });
        return;
      }
      await runChange(
        'firewall',
        bedtime ? `Bedtime ${describeBedtime(bedtime)} for ${mac}` : `Bedtime disabled for ${mac}`,
        () => ubusClient.setDeviceBedtime(mac, bedtime)
      );
    },

    savePerson: async (person: Person) => {
      const name = person.name.trim();
      const problem = !isValidPersonName(name)
        ? 'Give the person a name of up to 32 letters, numbers, spaces, dots or dashes.'
        : !person.macs.length || !person.macs.every(isValidMacAddress)
          ? 'Pick at least one device for this person.'
          : bedtimeProblem(person.bedtime);
      if (problem) {
        set({ error: problem });
        return;
      }
      await runChange(
        'firewall',
        `${name} saved${person.paused ? ', internet paused' : ''}`,
        () => ubusClient.savePerson({ ...person, name })
      );
    },

    deletePerson: async (person: Person) => {
      await runChange('firewall', `${person.name} removed`, () => ubusClient.deletePerson(person.id));
    },

    setFlowOffloading: async (enabled: boolean) => {
      const { flowOffloadingSection, sqmActive } = get();
      if (!flowOffloadingSection) {
        set({ settingsMessage: 'No firewall defaults section found on this router.' });
        return;
      }
      // Turning it off is always allowed; the SQM conflict only argues against
      // turning it on.
      if (enabled && sqmActive) {
        set({
          settingsMessage:
            'Not enabled: this router runs SQM. Offloaded traffic skips the shaper, which would undo the bufferbloat control SQM provides.',
        });
        return;
      }
      await runChange(
        'firewall',
        enabled ? 'Fast forwarding turned on' : 'Fast forwarding turned off',
        () => ubusClient.setFlowOffloading(flowOffloadingSection, enabled)
      );
    },

    toggleGuestWifi: async () => {
      const { guestWifiEnabled, guestWifiSection } = get();
      if (!guestWifiSection) {
        set({ settingsMessage: 'No guest network found in the router\'s wireless config.' });
        return;
      }
      await runChange(
        'wireless',
        guestWifiEnabled ? 'Guest WiFi turned off' : 'Guest WiFi turned on',
        () => ubusClient.toggleGuestWifi(!guestWifiEnabled, guestWifiSection)
      );
    },

    addFirewallRule: async (rule: PortForwardRuleInput) => {
      // Validate port forward rule parameters before staging changes
      if (!isValidPortForwardRule(rule)) {
        set({
          error:
            'Invalid port forwarding rule parameters: dest_ip must be a valid IPv4 address, ports must be between 1 and 65535, and rule name cannot exceed 32 characters or contain control characters.',
        });
        return;
      }
      await runChange(
        'firewall',
        `Port forward "${rule.name || 'unnamed'}" added`,
        () => ubusClient.addFirewallRule(rule)
      );
    },

    setRouterIp: (ip: string, user: string, pass: string) => {
      // A trailing space from a phone keyboard turns into a login loop that is
      // miserable to diagnose.
      ip = ip.trim(); user = user.trim(); pass = pass.trim();
      // Security: Validate the router endpoint shape (host or host:port) to prevent
      // malformed URLs, SSRF, scheme injection, or request hijacking.
      if (!isValidRouterEndpoint(ip)) {
        set({ error: `Invalid router endpoint format: "${ip}". Expected host, host:port or https://host.` });
        return;
      }
      localStorage.setItem('routerIp', ip);
      localStorage.setItem('routerUser', user);
      localStorage.setItem('routerPass', pass);
      wanDevice = null;
      set({ routerIp: ip, routerUser: user, routerPass: pass, wifiConfig: null, trafficHistory: [], error: null });
      get().fetchData();
    },

    updateWifi: async (section: string, ssid: string, key: string) => {
      // Validate section, SSID, and WPA passphrase before dispatching changes to the router
      if (!isValidUciSection(section)) {
        set({ error: `Invalid section name: "${section}"` });
        return;
      }
      if (!isValidWifiSsid(ssid)) {
        set({ error: 'Invalid SSID: must be between 1 and 32 bytes and cannot contain newlines or null bytes.' });
        return;
      }
      if (!isValidWifiKey(key)) {
        set({ error: 'Invalid WiFi password: must be 8-63 printable characters or a 64-character hex key.' });
        return;
      }
      await runChange(
        'wireless',
        `WiFi network "${ssid}" updated`,
        () => ubusClient.setWifiConfig(section, { ssid, key })
      );
    },

    toggleAdblock: async () => {
      const nextState = !get().adblockEnabled;
      await runChange(
        'adblock',
        nextState ? 'Adblock enabled' : 'Adblock disabled',
        () => ubusClient.setAdblockEnabled(nextState)
      );
    },

    saveSettingsBackup: () => {
      const { wifiConfig, adblockEnabled, guestWifiEnabled, vpnStatus } = get();
      if (!wifiConfig) {
        set({ error: null, settingsMessage: 'Cannot save: settings have not been loaded. Please connect to the router first.' });
        return;
      }

      const wifi: Record<string, { ssid: string }> = {};
      Object.entries(wifiConfig).forEach(([section, conf]) => {
        if (conf && typeof conf.ssid === 'string' && conf.ssid.length > 0) {
          wifi[section] = { ssid: conf.ssid };
        }
      });

      const backup: SettingsBackup = {
        savedAt: new Date().toISOString(),
        wifi,
        adblockEnabled,
        guestWifiEnabled,
        vpnEnabled: !!vpnStatus?.up
      };

      localStorage.setItem(SETTINGS_BACKUP_KEY, JSON.stringify(backup));
      set({ settingsBackupAt: backup.savedAt, error: null, settingsMessage: 'Settings snapshot saved.' });
    },

    restoreSettingsBackup: async () => {
      const raw = localStorage.getItem(SETTINGS_BACKUP_KEY);
      if (!raw) {
        set({ error: null, settingsMessage: 'No saved settings snapshot found.' });
        return;
      }

      let backup: SettingsBackup;
      try {
        backup = JSON.parse(raw) as SettingsBackup;
      } catch {
        set({ error: null, settingsMessage: 'Saved settings snapshot is corrupted and cannot be restored. Please save a new snapshot.' });
        return;
      }

      // Security: Validate section names and SSIDs in the snapshot before touching router config
      // to prevent malformed wireless options or newline injection from corrupted/tampered storage.
      const wifiEntries = Object.entries(backup.wifi || {});
      const hasInvalidEntry = wifiEntries.some(
        ([section, conf]) => !isValidUciSection(section) || !isValidWifiSsid(conf?.ssid)
      );
      if (hasInvalidEntry) {
        set({ error: null, settingsMessage: 'Saved snapshot contains invalid WiFi SSID configuration and cannot be restored.' });
        return;
      }

      if (!window.confirm('Restore saved settings snapshot to the router? WiFi passwords are not stored in snapshots and will stay as they are.')) return;

      const vpnChanged = !!get().vpnStatus?.up !== !!backup.vpnEnabled;

      // The whole snapshot is staged and applied as one rollback-protected
      // change, so a bad snapshot cannot strand the user either.
      await runChange(
        ['wireless', 'adblock', 'network'],
        'Settings restored from snapshot',
        async () => {
          // Sequential: these writes touch the same configs.
          for (const [section, conf] of Object.entries(backup.wifi || {})) {
            await ubusClient.setWifiConfig(section, { ssid: conf.ssid });
          }

          // Only when it differs: writing it fails where adblock is not installed.
          if (!!backup.adblockEnabled !== get().adblockEnabled) {
            await ubusClient.setAdblockEnabled(!!backup.adblockEnabled);
          }

          const guestSection = get().guestWifiSection;
          if (guestSection) {
            await ubusClient.toggleGuestWifi(!!backup.guestWifiEnabled, guestSection);
          }

          if (vpnChanged) {
            await ubusClient.toggleVpn(!!backup.vpnEnabled, 'wg0');
          }
        },
        vpnChanged ? () => ubusClient.setInterfaceUp(!!backup.vpnEnabled, 'wg0') : undefined
      );
    },

    clearSettingsMessage: () => {
      set({ settingsMessage: null });
    },

    setTheme: (theme: 'light' | 'dark') => {
      localStorage.setItem('theme', theme);
      set({ theme });
    }
  };
});
