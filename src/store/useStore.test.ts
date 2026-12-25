import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_BEDTIME } from '../utils/people';
import { APPLY_TIMEOUT_SECONDS, type ApplyResult } from '../services/UbusSession';
import type { Connection } from './connection';
import { findDefaultsSection, findGuestSection, type RouterData } from './routerData';

class StorageMock {
  private store = new Map<string, string>();
  getItem = (key: string) => this.store.get(key) ?? null;
  setItem = (key: string, value: string) => { this.store.set(key, value); };
  removeItem = (key: string) => { this.store.delete(key); };
  dump = () => JSON.stringify([...this.store]);
}

const MAC = '00:11:22:33:44:55';
const WIFI = {
  default_radio0: { device: 'radio0', ssid: 'EZ-WRT 2.4GHz', key: 'password123', disabled: '0' },
  guest: { device: 'radio0', ssid: 'EZ-Guest-WiFi', key: 'guestpass123', disabled: '1' },
};
const FIREWALL = {
  cfg01e63b: { '.type': 'defaults', input: 'ACCEPT', flow_offloading: '0' },
  redirect0: { '.type': 'redirect', name: 'HTTP' },
};

const makeClient = () => {
  const done = () => vi.fn().mockResolvedValue(undefined);
  return {
    connect: vi.fn(),
    getWifiConfig: vi.fn().mockResolvedValue(WIFI),
    getFirewallRules: vi.fn().mockResolvedValue(FIREWALL),
    getSqmConfig: vi.fn().mockResolvedValue({}),
    getAdblockEnabled: vi.fn().mockResolvedValue(true),
    getSystemStatus: vi.fn().mockResolvedValue({ uptime: 120 }),
    getInterfaceStatus: vi.fn(async (name: string): Promise<object> =>
      name === 'wan' ? { up: true, l3_device: 'eth1' } : { up: false }),
    getNetworkStats: vi.fn().mockResolvedValue({ statistics: { rx_bytes: 0, tx_bytes: 0 } }),
    getDevices: vi.fn().mockResolvedValue([{ mac: MAC, ip: '192.168.1.2', hostname: 'Tablet' }]),
    applyChanges: vi.fn<(configs: string[]) => Promise<ApplyResult>>().mockResolvedValue('rollback'),
    confirmChanges: done(),
    rollbackChanges: done(),
    discardStaged: vi.fn(),
    setWifiConfig: done(),
    toggleGuestWifi: done(),
    setAdblockEnabled: done(),
    setFlowOffloading: done(),
    toggleVpn: done(),
    setInterfaceUp: done(),
    toggleDeviceInternet: done(),
    setDeviceBedtime: done(),
    savePerson: done(),
    deletePerson: done(),
    addPortForward: done(),
    setPortForwardEnabled: done(),
    deletePortForward: done(),
    reboot: done(),
  };
};
type Client = ReturnType<typeof makeClient>;

let client: Client;
let errors: typeof import('../services/errors');

/** The app as it starts, on whatever the storages and the client hold by then. */
const load = async () => {
  vi.resetModules();
  const actual = await vi.importActual<typeof import('../services/UbusClient')>('../services/UbusClient');
  vi.doMock('../services/UbusClient', () => ({ ...actual, ubusClient: client }));
  // From the module instance the store itself uses, or `instanceof` never matches.
  errors = await import('../services/errors');
  return (await import('./useStore')).useStore;
};
type Store = Awaited<ReturnType<typeof load>>;

/** ... and after its first answer from the router. */
const loadConnected = async () => {
  const store = await load();
  await store.getState().fetchData();
  return store;
};

const offline = () => new errors.UnreachableError('gone');
const refused = (code: number) => new errors.UbusError('uci', 'set', code);
const settled = (store: Store) => vi.waitFor(() => expect(store.getState()).toMatchObject({ loading: false, busy: false }));
const notice = (store: Store) => store.getState().notice?.text;

const LOGIN: Connection = { routerIp: '10.0.0.1', routerUser: 'olga', routerPass: 'hunter2', rememberPassword: true };
const PENDING = 'ezwrtPendingApplyV1';
const BACKUP = 'ezwrtSettingsBackupV1';

beforeEach(() => {
  client = makeClient();
  vi.stubGlobal('localStorage', new StorageMock());
  vi.stubGlobal('sessionStorage', new StorageMock());
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('theme', () => {
  it('is light until the user picks another, and stays that way', async () => {
    const store = await load();
    expect(store.getState().theme).toBe('light');
    store.getState().setTheme('dark');
    expect(store.getState().theme).toBe('dark');
    expect((await load()).getState().theme).toBe('dark');
  });
});

describe('connecting', () => {
  it('ships no default password', async () => {
    // A guess would give drive-by login attempts a free first try.
    expect((await load()).getState()).toMatchObject({ routerIp: '192.168.1.1', routerUser: 'root', routerPass: '' });
  });

  it('starts at once with newly entered details, without stray spaces', async () => {
    const store = await load();
    store.getState().connect({ ...LOGIN, routerIp: ' 10.0.0.1 ', routerUser: ' olga ', routerPass: ' hunter2 ' });
    expect(store.getState().loading).toBe(true);
    await settled(store);
    expect(client.connect).toHaveBeenLastCalledWith('http://10.0.0.1/ubus', 'olga', 'hunter2');
    expect(store.getState()).toMatchObject(LOGIN);
    expect(store.getState().wifiConfig).toEqual(WIFI);
  });

  it('sends nothing to an address it cannot trust', async () => {
    const store = await load();
    client.connect.mockClear();
    store.getState().connect({ ...LOGIN, routerIp: 'http://10.0.0.1/evil' });

    expect(store.getState().routerIp).toBe('192.168.1.1');
    expect(store.getState().notice).toMatchObject({ tone: 'error', text: expect.stringMatching(/not a router address/) });
    expect(client.connect).not.toHaveBeenCalled();
    expect(client.getWifiConfig).not.toHaveBeenCalled();
    expect((localStorage as unknown as StorageMock).dump()).toBe('[]');
  });

  it('keeps the password only as long as the user wants', async () => {
    const store = await load();
    const stored = () => [localStorage, sessionStorage].map((storage) => storage.getItem('routerPass'));

    store.getState().connect({ ...LOGIN, rememberPassword: false });
    await settled(store);
    expect(stored()).toEqual([null, 'hunter2']);
    // A reload is not the end of the session.
    expect((await load()).getState()).toMatchObject({ ...LOGIN, rememberPassword: false });

    store.getState().connect(LOGIN);
    await settled(store);
    expect(stored()).toEqual(['hunter2', null]);
    expect((await load()).getState()).toMatchObject(LOGIN);

    store.getState().signOut();
    expect(stored()).toEqual([null, null]);
    expect(store.getState()).toMatchObject({ routerPass: '', wifiConfig: null, devices: [], firewallRules: null });
    expect(client.connect).toHaveBeenLastCalledWith('http://10.0.0.1/ubus', 'olga', '');
    expect((await load()).getState()).toMatchObject({ routerIp: '10.0.0.1', routerUser: 'olga', routerPass: '' });
  });

  it('remembers by default in the phone app, and what an older version saved', async () => {
    expect((await load()).getState().rememberPassword).toBe(false);
    vi.stubGlobal('Capacitor', { isNativePlatform: () => true });
    expect((await load()).getState().rememberPassword).toBe(true);
    vi.stubGlobal('Capacitor', undefined);
    localStorage.setItem('routerPass', 'saved long ago');
    expect((await load()).getState()).toMatchObject({ rememberPassword: true, routerPass: 'saved long ago' });
  });

  it.each([
    ['http://192.168.1.1/ezwrt/', '192.168.1.1', '/ubus'],
    ['https://192.168.1.1/ezwrt/', '192.168.1.1', '/ubus'],
    ['https://192.168.1.1/ezwrt/', 'https://192.168.1.1', '/ubus'],
    ['http://192.168.1.1:8080/ezwrt/', '192.168.1.1:8080', '/ubus'],
    ['http://localhost/', '192.168.1.1', 'http://192.168.1.1/ubus'],
    ['http://localhost/', 'https://192.168.1.1:8443', 'https://192.168.1.1:8443/ubus'],
    // Asked for https: must not fall back to the page's own plain http.
    ['http://192.168.1.1/ezwrt/', 'https://192.168.1.1', 'https://192.168.1.1/ubus'],
    // Another port is another server.
    ['http://127.0.0.1:4173/', '127.0.0.1:3001', 'http://127.0.0.1:3001/ubus'],
  ])('from a page at %s to router %s goes to %s', async (page, address, url) => {
    vi.stubGlobal('location', new URL(page));
    localStorage.setItem('routerIp', address);
    await load();
    expect(client.connect).toHaveBeenCalledWith(url, 'root', '');
  });

  it('suggests the router that serves the app, and nothing that was tampered with', async () => {
    vi.stubGlobal('location', new URL('http://10.0.0.138/ezwrt/'));
    expect((await load()).getState().routerIp).toBe('10.0.0.138');
    localStorage.setItem('routerIp', 'evil.example/x');
    expect((await load()).getState().routerIp).toBe('10.0.0.138');
  });

  it('names a rejected login instead of blaming the connection', async () => {
    const store = await load();
    client.getWifiConfig.mockRejectedValue(new errors.LoginError(6));
    await store.getState().fetchData();
    expect(store.getState().error).toMatch(/username and password/);
  });
});

describe('reading the router', () => {
  it('clears an error once the router responds again, and keeps the dashboard meanwhile', async () => {
    const store = await loadConnected();
    client.getWifiConfig.mockRejectedValueOnce(offline());
    await store.getState().fetchData();
    expect(store.getState().error).toMatch(/^Could not reach the router/);
    expect(store.getState().wifiConfig).toEqual(WIFI);

    await store.getState().fetchData();
    expect(store.getState().error).toBeNull();
  });

  it('works without the optional services', async () => {
    const store = await load();
    const missing = refused(3);
    client.getInterfaceStatus.mockRejectedValue(missing);
    for (const read of ['getAdblockEnabled', 'getDevices', 'getFirewallRules', 'getSqmConfig', 'getSystemStatus'] as const) {
      client[read].mockRejectedValue(missing);
    }
    await store.getState().fetchData();
    expect(store.getState()).toMatchObject({
      error: null, wifiConfig: WIFI, vpnStatus: null, adblockEnabled: null, devices: [],
      firewallRules: null, flowOffloading: null, sqmActive: null, trafficTotal: null,
    });
  });

  it.each(['getAdblockEnabled', 'getDevices', 'getFirewallRules', 'getSqmConfig'] as const)(
    'does not take a dropped connection in %s for "off" or "empty"', async (read) => {
      const store = await loadConnected();
      const { adblockEnabled, devices, firewallRules, sqmActive } = store.getState();
      client[read].mockRejectedValueOnce(offline());
      await store.getState().fetchData();
      expect(store.getState()).toMatchObject({ adblockEnabled, devices, firewallRules, sqmActive });
      expect(store.getState().error).toMatch(/Could not reach/);
    }
  );

  it('shows the spinner only until the first answer, good or bad', async () => {
    const store = await load();
    client.getWifiConfig.mockRejectedValueOnce(offline());
    const poll = store.getState().fetchData();
    expect(store.getState().loading).toBe(true);
    await poll;
    expect(store.getState().loading).toBe(false);

    await store.getState().fetchData();
    const later = store.getState().fetchData();
    expect(store.getState().loading).toBe(false);
    await later;
  });

  it('keeps the same objects when the router reports the same data', async () => {
    client.getWifiConfig.mockImplementation(async () => structuredClone(WIFI));
    client.getFirewallRules.mockImplementation(async () => structuredClone(FIREWALL));
    const store = await loadConnected();
    const { wifiConfig, firewallRules, devices } = store.getState();
    await store.getState().fetchData();
    expect(store.getState().wifiConfig).toBe(wifiConfig);
    expect(store.getState().firewallRules).toBe(firewallRules);
    expect(store.getState().devices).toBe(devices);

    client.getWifiConfig.mockResolvedValue({ ...WIFI, guest: { ...WIFI.guest, ssid: 'Renamed' } });
    await store.getState().fetchData();
    expect(store.getState().wifiConfig!.guest.ssid).toBe('Renamed');
  });

  it('waits for a slow read instead of piling up new ones', async () => {
    const store = await loadConnected();
    const answer = Promise.withResolvers<typeof WIFI>();
    client.getWifiConfig.mockReturnValue(answer.promise);
    const polls = [store.getState().fetchData(), store.getState().fetchData()];
    expect(client.getWifiConfig).toHaveBeenCalledTimes(2);
    answer.resolve(WIFI);
    await Promise.all(polls);
  });

  it('never shows the data of the last router after switching', async () => {
    const store = await loadConnected();
    const answer = Promise.withResolvers<object>();
    client.getWifiConfig.mockReturnValueOnce(answer.promise);
    const old = store.getState().fetchData();
    client.getWifiConfig.mockResolvedValue({ radio: { ssid: 'New router' } });
    store.getState().connect(LOGIN);
    await settled(store);
    answer.resolve({ radio: { ssid: 'Old router' } });
    await old;
    expect(store.getState().wifiConfig).toEqual({ radio: { ssid: 'New router' } });
  });
});

describe('traffic', () => {
  let store: Store;
  const poll = async (megabytes: number, seconds: number) => {
    vi.setSystemTime(Date.now() + seconds * 1000);
    client.getNetworkStats.mockResolvedValue({ statistics: { rx_bytes: megabytes * 1e6, tx_bytes: megabytes * 5e5 } });
    await store.getState().fetchData();
    return store.getState().trafficHistory;
  };

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    store = await load();
    await poll(100, 0);
  });

  it('turns the counters of the WAN device into speeds', async () => {
    expect(store.getState().trafficHistory).toEqual([]);
    expect(store.getState().trafficTotal).toEqual({ down: 1e8, up: 5e7 });
    // 30 MB in 15 seconds.
    expect(await poll(130, 15)).toEqual([{ down: 16, up: 8 }]);
    expect(await poll(130, 10)).toEqual([{ down: 16, up: 8 }, { down: 0, up: 0 }]);
    expect(client.getNetworkStats).toHaveBeenCalledWith('eth1');
    // Looked up once, not on every poll.
    expect(client.getInterfaceStatus.mock.calls.filter(([name]) => name === 'wan')).toHaveLength(1);
  });

  it('keeps the last 20', async () => {
    for (let i = 1; i <= 25; i++) await poll(100 + i * i, 8);
    const { trafficHistory } = store.getState();
    expect(trafficHistory).toHaveLength(20);
    expect(trafficHistory[19].down).toBe(49);
  });

  it('makes no speed out of two reads right after each other', async () => {
    await poll(130, 15);
    expect(await poll(131, 1)).toEqual([{ down: 16, up: 8 }]);
    // ... and does not lose that megabyte either.
    expect((await poll(160, 14)).at(-1)).toEqual({ down: 16, up: 8 });
  });

  it.each([['a restart of the router', 1, 15], ['a break', 200, 600]])('starts over after %s', async (_what, megabytes, seconds) => {
    await poll(130, 15);
    expect(await poll(megabytes, seconds)).toEqual([]);
    expect(await poll(megabytes + 30, 15)).toEqual([{ down: 16, up: 8 }]);
  });

  it('looks for the WAN device again when it is gone', async () => {
    client.getNetworkStats.mockRejectedValueOnce(refused(4));
    await store.getState().fetchData();
    expect(store.getState().trafficTotal).toBeNull();
    client.getInterfaceStatus.mockImplementation(async () => ({ device: 'pppoe-wan' }));
    await poll(1, 15);
    expect(client.getNetworkStats).toHaveBeenLastCalledWith('pppoe-wan');
  });
});

describe('finding sections', () => {
  it('finds the firewall defaults whatever UCI called them', () => {
    expect(findDefaultsSection({ cfg02dd81: { '.type': 'zone' }, cfg9c81ab: { '.type': 'defaults' } })).toBe('cfg9c81ab');
    expect(findDefaultsSection({ cfg02dd81: { '.type': 'zone' } })).toBeNull();
    expect(findDefaultsSection(null)).toBeNull();
  });

  it('finds guest networks that are not named "guest"', () => {
    expect(findGuestSection({ wifinet0: { ssid: 'Home' }, wifinet1: { ssid: 'Home Guest' } })).toBe('wifinet1');
    expect(findGuestSection({ radio0: { band: '2g' }, wifinet0: { ssid: 'Home' } })).toBeNull();
  });
});

describe('fast forwarding', () => {
  const SQM = (enabled: string) => ({ eth1: { '.type': 'queue', enabled } });

  it('is read from the anonymous defaults section', async () => {
    expect((await loadConnected()).getState()).toMatchObject({ flowOffloadingSection: 'cfg01e63b', flowOffloading: false });
  });

  it('stays hidden when the router has no defaults section to write to', async () => {
    client.getFirewallRules.mockResolvedValue({ redirect0: { '.type': 'redirect' } });
    const store = await loadConnected();
    // null is what the component keys off to render nothing at all.
    expect(store.getState()).toMatchObject({ flowOffloading: null, flowOffloadingSection: null });
    await expect(store.getState().setFlowOffloading(true)).resolves.toBe(false);
    expect(client.applyChanges).not.toHaveBeenCalled();
  });

  it('is not switched on while SQM is shaping traffic, only off', async () => {
    client.getSqmConfig.mockResolvedValue(SQM('1'));
    const store = await loadConnected();
    expect(store.getState().sqmActive).toBe(true);
    await expect(store.getState().setFlowOffloading(true)).resolves.toBe(false);
    expect(client.setFlowOffloading).not.toHaveBeenCalled();
    expect(notice(store)).toMatch(/SQM/);

    await store.getState().setFlowOffloading(false);
    expect(client.setFlowOffloading).toHaveBeenCalledWith('cfg01e63b', false);
  });

  it('tells "SQM is off", "not installed" and "not allowed to look" apart', async () => {
    client.getSqmConfig.mockResolvedValue(SQM('0'));
    const store = await loadConnected();
    expect(store.getState().sqmActive).toBe(false);
    client.getSqmConfig.mockRejectedValue(refused(4));
    await store.getState().fetchData();
    expect(store.getState().sqmActive).toBe(false);
    // An install predating the sqm grant must not be told there is no shaping.
    client.getSqmConfig.mockRejectedValue(refused(6));
    await store.getState().fetchData();
    expect(store.getState()).toMatchObject({ sqmActive: null, flowOffloading: false, error: null });
  });
});

describe('changes', () => {
  const forward = { name: 'NAS', proto: 'tcp', src_dport: '8080', dest_ip: '192.168.1.100', dest_port: '80' };
  const emma = { id: 'a', name: 'Emma', macs: [MAC], paused: true, bedtime: DEFAULT_BEDTIME };

  it.each<[string, (state: ReturnType<Store['getState']>) => Promise<boolean>, keyof Client, unknown[], string]>([
    ['Paused internet for Tablet', (s) => s.toggleDeviceInternet(MAC, true), 'toggleDeviceInternet', [MAC, true], 'firewall'],
    ['Resumed internet for Tablet', (s) => s.toggleDeviceInternet(MAC, false), 'toggleDeviceInternet', [MAC, false], 'firewall'],
    ['Bedtime 21:00-07:00', (s) => s.setDeviceBedtime(MAC, DEFAULT_BEDTIME), 'setDeviceBedtime', [MAC, DEFAULT_BEDTIME], 'firewall'],
    ['Bedtime disabled for Tablet', (s) => s.setDeviceBedtime(MAC, null), 'setDeviceBedtime', [MAC, null], 'firewall'],
    ['Emma saved, internet paused', (s) => s.savePerson({ ...emma, name: ' Emma ' }), 'savePerson', [emma], 'firewall'],
    ['Emma removed', (s) => s.deletePerson(emma), 'deletePerson', ['a'], 'firewall'],
    ['Port forward "NAS" added', (s) => s.addPortForward(forward), 'addPortForward', [expect.stringMatching(/^\w+$/), forward], 'firewall'],
    ['Port forward "HTTP" turned off', (s) => s.setPortForwardEnabled('redirect0', false), 'setPortForwardEnabled', ['redirect0', false], 'firewall'],
    ['Port forward "HTTP" removed', (s) => s.deletePortForward('redirect0'), 'deletePortForward', ['redirect0'], 'firewall'],
    ['Fast forwarding turned on', (s) => s.setFlowOffloading(true), 'setFlowOffloading', ['cfg01e63b', true], 'firewall'],
    ['WiFi network "New" updated', (s) => s.updateWifi('guest', { ssid: 'New' }), 'setWifiConfig', ['guest', { ssid: 'New' }], 'wireless'],
    ['WiFi network "EZ-Guest-WiFi" updated', (s) => s.updateWifi('guest', { key: 'newpassword' }), 'setWifiConfig', ['guest', { key: 'newpassword' }], 'wireless'],
    ['Guest WiFi turned on', (s) => s.toggleGuestWifi(), 'toggleGuestWifi', [true, 'guest'], 'wireless'],
    ['Adblock disabled', (s) => s.toggleAdblock(), 'setAdblockEnabled', [false], 'adblock'],
    ['VPN connected', (s) => s.toggleVpn(), 'toggleVpn', [true, 'wg0'], 'network'],
  ])('"%s" is staged in its own config and applied with a countdown', async (summary, act, method, args, config) => {
    const store = await loadConnected();
    const before = Date.now();
    await expect(act(store.getState())).resolves.toBe(true);

    expect(client[method]).toHaveBeenCalledWith(...args);
    expect(client.applyChanges).toHaveBeenCalledWith([config]);
    const { pendingApply, busy } = store.getState();
    expect(busy).toBe(false);
    expect(pendingApply).toMatchObject({ summary: expect.stringContaining(summary), timeout: APPLY_TIMEOUT_SECONDS });
    expect(pendingApply!.expiresAt - before).toBeGreaterThanOrEqual(APPLY_TIMEOUT_SECONDS * 1000);
    // The dashboard shows the new state at once.
    expect(client.getWifiConfig).toHaveBeenCalledTimes(2);
  });

  it('happen one at a time', async () => {
    const store = await loadConnected();
    let finish = () => {};
    client.setAdblockEnabled.mockImplementation(() => new Promise<void>((resolve) => { finish = resolve; }));
    const first = store.getState().toggleAdblock();
    expect(store.getState().busy).toBe(true);
    // Neither a double click, nor a poll that would show it half done.
    await expect(store.getState().toggleAdblock()).resolves.toBe(false);
    await store.getState().fetchData();
    expect(client.getWifiConfig).toHaveBeenCalledTimes(1);
    finish();
    await first;

    // rpcd holds one rollback point; a second change would move it.
    await expect(store.getState().toggleGuestWifi()).resolves.toBe(false);
    expect(client.toggleGuestWifi).not.toHaveBeenCalled();
    expect(notice(store)).toMatch(/Keep or undo/);
  });

  it('are not hidden by a read that began before them', async () => {
    const store = await loadConnected();
    const answer = Promise.withResolvers<boolean>();
    client.getAdblockEnabled.mockReturnValueOnce(answer.promise);
    const old = store.getState().fetchData();
    client.getAdblockEnabled.mockResolvedValue(false);
    await store.getState().toggleAdblock();
    answer.resolve(true);
    await old;
    expect(store.getState().adblockEnabled).toBe(false);
  });

  it('that fail leave nothing staged', async () => {
    const store = await loadConnected();
    client.setAdblockEnabled.mockRejectedValue(refused(6));
    await expect(store.getState().toggleAdblock()).resolves.toBe(false);

    expect(client.applyChanges).not.toHaveBeenCalled();
    expect(client.discardStaged).toHaveBeenCalledTimes(1);
    expect(store.getState()).toMatchObject({ pendingApply: null, busy: false });
    // The names of router objects help nobody, and do not belong in a screenshot.
    expect(store.getState().notice).toEqual({
      tone: 'error',
      text: 'The router rejected the request (permission denied). Try again or restore the previous settings.',
    });
  });

  it('that the client refuses explain why', async () => {
    const store = await loadConnected();
    client.setWifiConfig.mockRejectedValue(new errors.UserError('Too short.'));
    await expect(store.getState().updateWifi('guest', { key: 'x' })).resolves.toBe(false);
    expect(notice(store)).toBe('Too short.');
  });

  it('start no countdown when there was nothing to change, or no way to undo it', async () => {
    const store = await loadConnected();
    client.applyChanges.mockResolvedValue('unchanged');
    await store.getState().toggleAdblock();
    expect(notice(store)).toMatch(/Nothing to change/);
    client.applyChanges.mockResolvedValue('committed');
    await store.getState().toggleAdblock();
    expect(notice(store)).toMatch(/does not support automatic rollback/);
    expect(store.getState().pendingApply).toBeNull();
  });

  it('that cut the connection can still be confirmed', async () => {
    const store = await loadConnected();
    client.applyChanges.mockResolvedValue('unanswered');
    await store.getState().updateWifi('default_radio0', { ssid: 'New' });
    expect(store.getState().pendingApply).not.toBeNull();
    expect(store.getState().notice).toMatchObject({ tone: 'error', text: expect.stringMatching(/connection dropped/) });
  });

  it('bring the VPN up only once they are applied, and stay undoable if that fails', async () => {
    const store = await loadConnected();
    client.setInterfaceUp.mockImplementation(async () => {
      expect(client.applyChanges).toHaveBeenCalled();
      throw refused(6);
    });
    await store.getState().toggleVpn();
    expect(client.setInterfaceUp).toHaveBeenCalledWith(true, 'wg0');
    expect(store.getState().pendingApply).not.toBeNull();
    // The change is live, so its session must survive to confirm it.
    expect(client.discardStaged).not.toHaveBeenCalled();
    expect(store.getState().notice?.tone).toBe('error');
  });

  it('disconnect a VPN that is up', async () => {
    client.getInterfaceStatus.mockResolvedValue({ up: true, uptime: 5, 'ipv4-address': [{ address: '10.0.0.2' }] });
    const store = await loadConnected();
    expect(store.getState().vpnStatus).toEqual({ up: true, ip: '10.0.0.2', uptime: 5 });
    await store.getState().toggleVpn();
    expect(client.toggleVpn).toHaveBeenCalledWith(false, 'wg0');
    expect(client.setInterfaceUp).toHaveBeenCalledWith(false, 'wg0');
  });
});

describe('a change waiting to be confirmed', () => {
  const loadPending = async () => {
    const store = await loadConnected();
    await store.getState().toggleAdblock();
    expect(localStorage.getItem(PENDING)).toContain('expiresAt');
    client.getWifiConfig.mockClear();
    return store;
  };
  const isOver = (store: Store) => {
    expect(store.getState()).toMatchObject({ pendingApply: null, busy: false });
    expect(localStorage.getItem(PENDING)).toBeNull();
  };
  const isStillWaiting = (store: Store) => {
    expect(store.getState()).toMatchObject({ pendingApply: expect.anything(), busy: false });
    expect(localStorage.getItem(PENDING)).not.toBeNull();
  };

  it('is kept when the user confirms', async () => {
    const store = await loadPending();
    await store.getState().confirmApply();
    expect(client.confirmChanges).toHaveBeenCalledTimes(1);
    expect(client.discardStaged).not.toHaveBeenCalled();
    isOver(store);
    expect(notice(store)).toMatch(/kept/);
  });

  it('is undone on request, together with the edit rpcd stages again', async () => {
    const store = await loadPending();
    await store.getState().revertApply();
    expect(client.rollbackChanges).toHaveBeenCalledTimes(1);
    expect(client.discardStaged).toHaveBeenCalledTimes(1);
    isOver(store);
    expect(notice(store)).toBe('Change reverted.');
    expect(client.getWifiConfig).toHaveBeenCalledTimes(1);
  });

  it('is undone when the time runs out', async () => {
    const store = await loadPending();
    client.rollbackChanges.mockRejectedValue(refused(5));
    await store.getState().applyExpired();
    expect(client.discardStaged).toHaveBeenCalledTimes(1);
    isOver(store);
    expect(notice(store)).toMatch(/restored the previous settings/);
  });

  it('is undone even when our clock is ahead of the router', async () => {
    const store = await loadPending();
    await store.getState().applyExpired();
    // Forgetting it instead would leave the router to do it seconds later,
    // possibly in the middle of the next change.
    expect(client.rollbackChanges).toHaveBeenCalledTimes(1);
    isOver(store);
  });

  it('stays open past its time while nobody can ask the router', async () => {
    const store = await loadPending();
    client.rollbackChanges.mockRejectedValue(offline());
    await store.getState().applyExpired();
    isStillWaiting(store);
    expect(store.getState().error).toMatch(/Could not reach/);

    // The next poll settles it.
    store.setState({ pendingApply: { ...store.getState().pendingApply!, expiresAt: Date.now() - 1 } });
    client.rollbackChanges.mockRejectedValue(refused(5));
    await store.getState().fetchData();
    isOver(store);
    expect(store.getState().error).toBeNull();
  });

  it('is not reported as kept when the timer beat the click', async () => {
    const store = await loadPending();
    client.confirmChanges.mockRejectedValue(refused(5));
    await store.getState().confirmApply();
    isOver(store);
    expect(client.discardStaged).toHaveBeenCalledTimes(1);
    expect(notice(store)).toMatch(/restored the previous settings/);
  });

  it('keeps its countdown when the confirmation fails', async () => {
    const store = await loadPending();
    client.confirmChanges.mockRejectedValue(refused(6));
    await store.getState().confirmApply();
    isStillWaiting(store);
    expect(store.getState().notice).toMatchObject({ tone: 'error', text: expect.stringMatching(/Not confirmed yet/) });
  });

  it('counts as kept when only the answer to the confirmation was lost', async () => {
    const store = await loadPending();
    client.confirmChanges.mockRejectedValueOnce(offline());
    await store.getState().confirmApply();
    isStillWaiting(store);
    // Nothing left to confirm: the first one did arrive.
    client.confirmChanges.mockRejectedValueOnce(refused(5));
    await store.getState().confirmApply();
    isOver(store);
    expect(notice(store)).toMatch(/kept/);
    expect(client.discardStaged).not.toHaveBeenCalled();
  });

  it('is not claimed either way when the confirmation got lost and the time ran out', async () => {
    const store = await loadPending();
    client.confirmChanges.mockRejectedValueOnce(offline());
    await store.getState().confirmApply();
    client.rollbackChanges.mockRejectedValue(refused(5));
    await store.getState().applyExpired();
    isOver(store);
    expect(notice(store)).toMatch(/Check below whether the change was kept/);
  });

  it('is not reported as undone when the undo failed', async () => {
    const store = await loadPending();
    client.rollbackChanges.mockRejectedValue(offline());
    await store.getState().revertApply();
    isStillWaiting(store);
    expect(notice(store)).toMatch(/Could not undo/);
  });

  it('counts as undone when the router did it by itself', async () => {
    const store = await loadPending();
    client.rollbackChanges.mockRejectedValue(refused(5));
    await store.getState().revertApply();
    isOver(store);
    expect(notice(store)).toBe('Change reverted.');
  });

  it('survives a reload, unless its time is up', async () => {
    await loadPending();
    expect((await load()).getState().pendingApply?.summary).toBe('Adblock disabled');
    localStorage.setItem(PENDING, JSON.stringify({ summary: 'stale', expiresAt: Date.now() - 1000, timeout: 90 }));
    isOver(await load());
    localStorage.setItem(PENDING, '{broken');
    isOver(await load());
  });
});

describe('restarting the router', () => {
  it('clears the dashboard and says what happens next', async () => {
    const store = await loadConnected();
    await store.getState().rebootRouter();
    expect(client.reboot).toHaveBeenCalledTimes(1);
    expect(store.getState()).toMatchObject({ wifiConfig: null, busy: false });
    expect(notice(store)).toMatch(/restarting/);
  });

  it('counts as done when the router is gone before it answers, not when it refuses', async () => {
    const store = await loadConnected();
    client.reboot.mockRejectedValueOnce(refused(6));
    await store.getState().rebootRouter();
    expect(store.getState().notice?.tone).toBe('error');
    expect(store.getState().wifiConfig).not.toBeNull();
    client.reboot.mockRejectedValueOnce(offline());
    await store.getState().rebootRouter();
    expect(notice(store)).toMatch(/restarting/);
  });

  it('is off the table while a change waits, because the router would forget to undo it', async () => {
    const store = await loadConnected();
    await store.getState().toggleAdblock();
    await store.getState().rebootRouter();
    expect(client.reboot).not.toHaveBeenCalled();
  });
});

describe('settings snapshot', () => {
  const save = (backup: object) => localStorage.setItem(BACKUP, JSON.stringify({
    savedAt: '2026-01-01T00:00:00.000Z', wifi: {}, adblockEnabled: true, guestWifiEnabled: false, vpnEnabled: false, ...backup,
  }));

  it('never holds a WiFi password, nor keeps one from an older version', async () => {
    const store = await loadConnected();
    store.getState().saveSettingsBackup();
    expect(localStorage.getItem(BACKUP)).not.toMatch(/password123|guestpass123/);
    expect(JSON.parse(localStorage.getItem(BACKUP)!).wifi.default_radio0).toEqual({ ssid: 'EZ-WRT 2.4GHz' });
    expect(store.getState().settingsBackupAt).not.toBeNull();

    save({ wifi: { guest: { ssid: 'EZ-Guest-WiFi', key: 'guestpass123' } } });
    await load();
    expect(JSON.parse(localStorage.getItem(BACKUP)!).wifi.guest).toEqual({ ssid: 'EZ-Guest-WiFi' });
  });

  it('puts the names back in one change and leaves passwords alone', async () => {
    const store = await loadConnected();
    save({ wifi: { default_radio0: { ssid: 'Before' }, from_another_router: { ssid: 'Elsewhere' } } });
    await expect(store.getState().restoreSettingsBackup()).resolves.toBe(true);
    expect(client.setWifiConfig.mock.calls).toEqual([['default_radio0', { ssid: 'Before' }]]);
    expect(client.applyChanges.mock.calls).toEqual([[['wireless', 'adblock', 'network']]]);
  });

  it('touches adblock and the VPN only if they differ', async () => {
    const store = await loadConnected();
    save({ adblockEnabled: true, vpnEnabled: false, guestWifiEnabled: true });
    await store.getState().restoreSettingsBackup();
    expect(client.toggleGuestWifi).toHaveBeenCalledWith(true, 'guest');
    expect(client.setAdblockEnabled).not.toHaveBeenCalled();
    expect(client.toggleVpn).not.toHaveBeenCalled();
    expect(client.setInterfaceUp).not.toHaveBeenCalled();

    await store.getState().confirmApply();
    save({ adblockEnabled: false, vpnEnabled: true });
    await store.getState().restoreSettingsBackup();
    expect(client.setAdblockEnabled).toHaveBeenCalledWith(false);
    expect(client.toggleVpn).toHaveBeenCalledWith(true, 'wg0');
    expect(client.setInterfaceUp).toHaveBeenCalledWith(true, 'wg0');
  });

  it.each<[string, Partial<RouterData>, object]>([
    ['not installed here', { adblockEnabled: null }, { adblockEnabled: true }],
    ['not known when it was saved', { adblockEnabled: false }, { adblockEnabled: null }],
  ])('leaves adblock alone when it is %s', async (_what, state, backup) => {
    const store = await loadConnected();
    store.setState(state);
    save(backup);
    await store.getState().restoreSettingsBackup();
    expect(client.setAdblockEnabled).not.toHaveBeenCalled();
  });

  it.each([
    ['is missing', null, /No saved settings/],
    ['is corrupted', '{broken', /corrupted/],
    ['has a WiFi name over two lines', JSON.stringify({ wifi: { default_radio0: { ssid: 'Bad\nSSID' } } }), /invalid WiFi name/],
    ['has an injected section', JSON.stringify({ wifi: { 'bad\nsection': { ssid: 'Valid' } } }), /invalid WiFi name/],
  ])('sends nothing to the router when it %s', async (_what, raw, message) => {
    if (raw) localStorage.setItem(BACKUP, raw);
    const store = await loadConnected();
    await expect(store.getState().restoreSettingsBackup()).resolves.toBe(false);
    expect(notice(store)).toMatch(message);
    expect(client.setWifiConfig).not.toHaveBeenCalled();
    expect(client.applyChanges).not.toHaveBeenCalled();
  });
});
