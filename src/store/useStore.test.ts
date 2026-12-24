import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_BEDTIME } from '../utils/people';

class LocalStorageMock {
  private store = new Map<string, string>();

  getItem(key: string) {
    return this.store.get(key) ?? null;
  }

  setItem(key: string, value: string) {
    this.store.set(key, value);
  }

  removeItem(key: string) {
    this.store.delete(key);
  }

  clear() {
    this.store.clear();
  }
}

const WIFI = {
  values: {
    default_radio0: { device: 'radio0', ssid: 'EZ-WRT 2.4GHz', key: 'password123', disabled: '0' },
    guest: { device: 'radio0', ssid: 'EZ-Guest-WiFi', key: 'guestpass123', disabled: '1' },
  },
};

const makeClient = () => ({
  setBaseUrl: vi.fn(),
  setCredentials: vi.fn(),
  login: vi.fn().mockResolvedValue('session'),
  getWifiConfig: vi.fn().mockResolvedValue(WIFI),
  getWanDevice: vi.fn().mockResolvedValue('eth1'),
  getAdblockEnabled: vi.fn().mockResolvedValue(true),
  getSystemStatus: vi.fn().mockResolvedValue({ uptime: 120 }),
  getNetworkStats: vi.fn().mockResolvedValue({ statistics: { rx_bytes: 0, tx_bytes: 0 } }),
  getFirewallRules: vi.fn().mockResolvedValue({ values: {} }),
  getSqmConfig: vi.fn().mockResolvedValue({ values: {} }),
  setFlowOffloading: vi.fn().mockResolvedValue(undefined),
  getDevices: vi.fn().mockResolvedValue([]),
  getVpnStatus: vi.fn().mockResolvedValue({ up: false, uptime: 0 }),
  toggleGuestWifi: vi.fn().mockResolvedValue(undefined),
  setAdblockEnabled: vi.fn().mockResolvedValue(undefined),
  setWifiConfig: vi.fn().mockResolvedValue(undefined),
  applyChanges: vi.fn().mockResolvedValue('rollback'),
  confirmChanges: vi.fn().mockResolvedValue(undefined),
  rollbackChanges: vi.fn().mockResolvedValue(undefined),
  discardStaged: vi.fn(),
  toggleVpn: vi.fn().mockResolvedValue(undefined),
  setInterfaceUp: vi.fn().mockResolvedValue(undefined),
  toggleDeviceInternet: vi.fn().mockResolvedValue(undefined),
  setDeviceBedtime: vi.fn().mockResolvedValue(undefined),
  savePerson: vi.fn().mockResolvedValue(undefined),
  deletePerson: vi.fn().mockResolvedValue(undefined),
  addFirewallRule: vi.fn().mockResolvedValue(undefined),
  reboot: vi.fn().mockResolvedValue(undefined),
});

type Client = ReturnType<typeof makeClient>;

const loadStore = async (client: Client) => {
  vi.resetModules();
  // The error class and status codes come from the real module: the store does
  // `instanceof UbusError`, which silently breaks against a hand-rolled stand-in.
  const actual = await vi.importActual<typeof import('../services/UbusClient')>(
    '../services/UbusClient'
  );
  // Spread the real module and override only the client: naming exports by hand
  // means a later-added one silently arrives as `undefined`, which is how an
  // `instanceof` check or a constant can break without the test noticing.
  vi.doMock('../services/UbusClient', () => ({
    ...actual,
    ubusClient: client,
    APPLY_TIMEOUT_SECONDS: 90,
  }));
  return import('./useStore');
};

describe('useStore theme', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal('localStorage', new LocalStorageMock());
  });

  it('defaults to light theme and persists updates', async () => {
    const { useStore } = await import('./useStore');

    expect(useStore.getState().theme).toBe('light');

    useStore.getState().setTheme('dark');

    expect(useStore.getState().theme).toBe('dark');
    expect(localStorage.getItem('theme')).toBe('dark');
  });

  it('initializes theme from localStorage', async () => {
    localStorage.setItem('theme', 'dark');

    const { useStore } = await import('./useStore');

    expect(useStore.getState().theme).toBe('dark');
  });
});

describe('useStore fetchData', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal('localStorage', new LocalStorageMock());
  });

  it('clears a previous error once the router responds again', async () => {
    const client = makeClient();
    const { useStore } = await loadStore(client);

    await useStore.getState().fetchData();
    expect(useStore.getState().error).toBeNull();

    client.getWifiConfig.mockRejectedValueOnce(new Error('Network unreachable'));
    await useStore.getState().fetchData();
    // Raw error text is never surfaced: only a sanitized message reaches the UI.
    expect(useStore.getState().error).toBe('Could not reach the router. Check the connection and try again. If the router redirects HTTP to HTTPS, enter an https:// address.');
    // Data from before the failure is kept so the dashboard can stay up.
    expect(useStore.getState().wifiConfig).not.toBeNull();

    await useStore.getState().fetchData();
    expect(useStore.getState().error).toBeNull();
  });

  it('keeps working when optional services are unavailable', async () => {
    const client = makeClient();
    client.getVpnStatus.mockRejectedValue(new Error('Not found'));
    client.getAdblockEnabled.mockRejectedValue(new Error('Not found'));
    const { useStore } = await loadStore(client);

    await useStore.getState().fetchData();

    expect(useStore.getState().error).toBeNull();
    expect(useStore.getState().vpnStatus).toBeNull();
    expect(useStore.getState().adblockEnabled).toBe(false);
    expect(useStore.getState().uptime).toBe(120);
  });

  it('detects the guest network and toggles that section', async () => {
    const client = makeClient();
    const { useStore } = await loadStore(client);

    await useStore.getState().fetchData();

    expect(useStore.getState().guestWifiSection).toBe('guest');
    expect(useStore.getState().guestWifiEnabled).toBe(false);

    await useStore.getState().toggleGuestWifi();
    expect(client.toggleGuestWifi).toHaveBeenCalledWith(true, 'guest');
  });

  it('resolves the WAN device instead of assuming one', async () => {
    const client = makeClient();
    client.getWanDevice.mockResolvedValue('eth0.2');
    const { useStore } = await loadStore(client);

    await useStore.getState().fetchData();

    expect(client.getNetworkStats).toHaveBeenCalledWith('eth0.2');
  });
});

describe('credentials', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', new LocalStorageMock());
  });

  it('ships no default password', async () => {
    const { useStore } = await loadStore(makeClient());
    // The IP and username are not secrets on a stock box; the password is the
    // credential, and guessing one for the user hands drive-by login attempts
    // a free first try.
    expect(useStore.getState().routerPass).toBe('');
    expect(useStore.getState().routerIp).toBe('192.168.1.1');
    expect(useStore.getState().routerUser).toBe('root');
  });

  it('trims connection inputs on save', async () => {
    const { useStore } = await loadStore(makeClient());
    useStore.getState().setRouterIp(' 10.0.0.1 ', ' root ', ' hunter2 ');
    expect(useStore.getState().routerIp).toBe('10.0.0.1');
    expect(useStore.getState().routerUser).toBe('root');
    expect(useStore.getState().routerPass).toBe('hunter2');
    expect(localStorage.getItem('routerPass')).toBe('hunter2');
  });

  it('rejects invalid router endpoints and sets error', async () => {
    const client = makeClient();
    const { useStore } = await loadStore(client);
    useStore.getState().setRouterIp('http://192.168.1.1', 'root', 'hunter2');

    // routerIp must not be updated to the invalid value
    expect(useStore.getState().routerIp).toBe('192.168.1.1');
    expect(useStore.getState().error).toMatch(/Invalid router endpoint format/);
    expect(client.getWifiConfig).not.toHaveBeenCalled();
    expect(localStorage.getItem('routerPass')).toBeNull();
  });
});

describe('settings snapshot', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', new LocalStorageMock());
  });

  it('never stores WiFi keys', async () => {
    const client = makeClient();
    const { useStore } = await loadStore(client);
    await useStore.getState().fetchData();

    useStore.getState().saveSettingsBackup();

    const raw = localStorage.getItem('ezwrtSettingsBackupV1')!;
    expect(raw).not.toContain('password123');
    expect(raw).not.toContain('guestpass123');
    expect(JSON.parse(raw).wifi.default_radio0.ssid).toBe('EZ-WRT 2.4GHz');
  });

  it('scrubs keys out of a snapshot saved by an older version', async () => {
    localStorage.setItem('ezwrtSettingsBackupV1', JSON.stringify({
      savedAt: '2026-01-01T00:00:00.000Z',
      wifi: { guest: { ssid: 'EZ-Guest-WiFi', key: 'guestpass123' } },
      adblockEnabled: true, guestWifiEnabled: false, vpnEnabled: false,
    }));

    await loadStore(makeClient());

    // Upgrading must remove the stored secret, not merely stop adding it.
    const raw = localStorage.getItem('ezwrtSettingsBackupV1')!;
    expect(raw).not.toContain('guestpass123');
    expect(JSON.parse(raw).wifi.guest.ssid).toBe('EZ-Guest-WiFi');
  });

  it('restores SSIDs and leaves keys alone', async () => {
    const client = makeClient();
    vi.stubGlobal('window', { confirm: vi.fn(() => true) });
    const { useStore } = await loadStore(client);
    await useStore.getState().fetchData();
    useStore.getState().saveSettingsBackup();

    await useStore.getState().restoreSettingsBackup();

    expect(client.setWifiConfig).toHaveBeenCalledWith('default_radio0', { ssid: 'EZ-WRT 2.4GHz' });
    for (const call of client.setWifiConfig.mock.calls) {
      expect(call[1]).not.toHaveProperty('key');
    }
  });

  it('restores adblock, guest WiFi and VPN, touching adblock and VPN only if they differ', async () => {
    const restore = async (saved: { adblockEnabled: boolean; vpnEnabled: boolean }) => {
      const client = makeClient();
      vi.stubGlobal('window', { confirm: vi.fn(() => true) });
      localStorage.clear();
      localStorage.setItem('ezwrtSettingsBackupV1', JSON.stringify({
        savedAt: '2026-01-01T00:00:00.000Z', wifi: {}, guestWifiEnabled: true, ...saved,
      }));
      const { useStore } = await loadStore(client);
      await useStore.getState().fetchData();
      await useStore.getState().restoreSettingsBackup();
      expect(client.applyChanges).toHaveBeenCalledWith(['wireless', 'adblock', 'network']);
      expect(client.toggleGuestWifi).toHaveBeenCalledWith(true, 'guest');
      return client;
    };

    // The router reports adblock on and the VPN down.
    const same = await restore({ adblockEnabled: true, vpnEnabled: false });
    expect(same.setAdblockEnabled).not.toHaveBeenCalled();
    expect(same.toggleVpn).not.toHaveBeenCalled();
    expect(same.setInterfaceUp).not.toHaveBeenCalled();

    const different = await restore({ adblockEnabled: false, vpnEnabled: true });
    expect(different.setAdblockEnabled).toHaveBeenCalledWith(false);
    expect(different.toggleVpn).toHaveBeenCalledWith(true, 'wg0');
    expect(different.setInterfaceUp).toHaveBeenCalledWith(true, 'wg0');
  });

  it('rejects restoring a snapshot with an invalid or injected SSID', async () => {
    const client = makeClient();
    vi.stubGlobal('window', { confirm: vi.fn(() => true) });
    localStorage.setItem('ezwrtSettingsBackupV1', JSON.stringify({
      savedAt: '2026-01-01T00:00:00.000Z',
      wifi: { default_radio0: { ssid: 'Bad\nSSID' } },
      adblockEnabled: true, guestWifiEnabled: false, vpnEnabled: false,
    }));

    const { useStore } = await loadStore(client);
    await useStore.getState().restoreSettingsBackup();

    expect(client.setWifiConfig).not.toHaveBeenCalled();
    expect(client.applyChanges).not.toHaveBeenCalled();
    expect(useStore.getState().settingsMessage).toMatch(/invalid WiFi SSID configuration/i);
  });

  it('rejects restoring a snapshot with an invalid or injected section key', async () => {
    const client = makeClient();
    vi.stubGlobal('window', { confirm: vi.fn(() => true) });
    localStorage.setItem('ezwrtSettingsBackupV1', JSON.stringify({
      savedAt: '2026-01-01T00:00:00.000Z',
      wifi: { 'bad\nsection': { ssid: 'ValidSSID' } },
      adblockEnabled: true, guestWifiEnabled: false, vpnEnabled: false,
    }));

    const { useStore } = await loadStore(client);
    await useStore.getState().restoreSettingsBackup();

    expect(client.setWifiConfig).not.toHaveBeenCalled();
    expect(client.applyChanges).not.toHaveBeenCalled();
    expect(useStore.getState().settingsMessage).toMatch(/invalid WiFi SSID configuration/i);
  });
});

describe('flow offloading', () => {
  const FIREWALL_OFFLOAD_OFF = {
    values: {
      cfg01e63b: { '.type': 'defaults', input: 'ACCEPT', flow_offloading: '0' },
      redirect0: { '.type': 'redirect', name: 'HTTP' },
    },
  };

  beforeEach(() => {
    vi.stubGlobal('localStorage', new LocalStorageMock());
  });

  it('locates the anonymous defaults section and reads the current state', async () => {
    const client = makeClient();
    client.getFirewallRules.mockResolvedValue(FIREWALL_OFFLOAD_OFF);
    const { useStore } = await loadStore(client);

    await useStore.getState().fetchData();

    expect(useStore.getState().flowOffloadingSection).toBe('cfg01e63b');
    expect(useStore.getState().flowOffloading).toBe(false);
  });

  it('stays hidden when the router has no defaults section to write to', async () => {
    const client = makeClient();
    client.getFirewallRules.mockResolvedValue({ values: { redirect0: { '.type': 'redirect' } } });
    const { useStore } = await loadStore(client);

    await useStore.getState().fetchData();

    // null is what the component keys off to render nothing at all.
    expect(useStore.getState().flowOffloading).toBeNull();
    expect(useStore.getState().flowOffloadingSection).toBeNull();
  });

  it('enables offloading through the rollback-protected apply path', async () => {
    const client = makeClient();
    client.getFirewallRules.mockResolvedValue(FIREWALL_OFFLOAD_OFF);
    const { useStore } = await loadStore(client);

    await useStore.getState().fetchData();
    await useStore.getState().setFlowOffloading(true);

    expect(client.setFlowOffloading).toHaveBeenCalledWith('cfg01e63b', true);
    expect(client.applyChanges).toHaveBeenCalledWith(['firewall']);
    // Same safety net as every other change, not a special case.
    expect(useStore.getState().pendingApply).not.toBeNull();
  });

  it('refuses to enable it when SQM is shaping traffic', async () => {
    const client = makeClient();
    client.getFirewallRules.mockResolvedValue(FIREWALL_OFFLOAD_OFF);
    client.getSqmConfig.mockResolvedValue({
      values: { eth1: { '.type': 'queue', enabled: '1' } },
    });
    const { useStore } = await loadStore(client);

    await useStore.getState().fetchData();
    expect(useStore.getState().sqmActive).toBe(true);

    await useStore.getState().setFlowOffloading(true);

    expect(client.setFlowOffloading).not.toHaveBeenCalled();
    expect(useStore.getState().settingsMessage).toMatch(/SQM/);
  });

  it('still allows turning it off while SQM is on', async () => {
    const client = makeClient();
    client.getFirewallRules.mockResolvedValue({
      values: { cfg01e63b: { '.type': 'defaults', flow_offloading: '1' } },
    });
    client.getSqmConfig.mockResolvedValue({
      values: { eth1: { '.type': 'queue', enabled: '1' } },
    });
    const { useStore } = await loadStore(client);

    await useStore.getState().fetchData();
    await useStore.getState().setFlowOffloading(false);

    expect(client.setFlowOffloading).toHaveBeenCalledWith('cfg01e63b', false);
  });

  it('treats a disabled SQM queue as no shaping', async () => {
    const client = makeClient();
    client.getFirewallRules.mockResolvedValue(FIREWALL_OFFLOAD_OFF);
    client.getSqmConfig.mockResolvedValue({
      values: { eth1: { '.type': 'queue', enabled: '0' } },
    });
    const { useStore } = await loadStore(client);

    await useStore.getState().fetchData();

    expect(useStore.getState().sqmActive).toBe(false);
  });

  it('reads a missing sqm config as "not installed", not as "unknown"', async () => {
    const client = makeClient();
    const { useStore } = await loadStore(client);
    // Must come from the module instance the store itself loaded: a separate
    // importActual returns a distinct class, and `instanceof` then never matches.
    const { UbusError, UBUS_STATUS_NOT_FOUND } = await import('../services/UbusClient');
    client.getFirewallRules.mockResolvedValue(FIREWALL_OFFLOAD_OFF);
    client.getSqmConfig.mockRejectedValue(
      new UbusError('uci', 'get', UBUS_STATUS_NOT_FOUND)
    );

    await useStore.getState().fetchData();

    expect(useStore.getState().sqmActive).toBe(false);
  });

  it('reports "unknown" when the ACL will not let it read sqm', async () => {
    const client = makeClient();
    const { useStore } = await loadStore(client);
    const { UbusError, UBUS_STATUS_PERMISSION_DENIED } = await import('../services/UbusClient');
    client.getFirewallRules.mockResolvedValue(FIREWALL_OFFLOAD_OFF);
    client.getSqmConfig.mockRejectedValue(
      new UbusError('uci', 'get', UBUS_STATUS_PERMISSION_DENIED)
    );

    await useStore.getState().fetchData();

    // An install predating the sqm grant must not be told there is no shaping.
    expect(useStore.getState().sqmActive).toBeNull();
    // ...and the offer still stands, with the caveat shown in the UI.
    expect(useStore.getState().flowOffloading).toBe(false);
  });

  it('does not block the dashboard when sqm cannot be read', async () => {
    const client = makeClient();
    client.getFirewallRules.mockResolvedValue(FIREWALL_OFFLOAD_OFF);
    client.getSqmConfig.mockRejectedValue(new Error('boom'));
    const { useStore } = await loadStore(client);

    await useStore.getState().fetchData();

    expect(useStore.getState().error).toBeNull();
    expect(useStore.getState().wifiConfig).not.toBeNull();
  });
});

describe('findDefaultsSection', () => {
  it('finds the defaults section whatever UCI called it', async () => {
    const { findDefaultsSection } = await loadStore(makeClient());
    expect(
      findDefaultsSection({
        cfg02dd81: { '.type': 'zone', name: 'lan' },
        cfg9c81ab: { '.type': 'defaults', input: 'ACCEPT' },
      })
    ).toBe('cfg9c81ab');
    expect(findDefaultsSection({ cfg02dd81: { '.type': 'zone' } })).toBeNull();
    expect(findDefaultsSection(null)).toBeNull();
  });
});

describe('findGuestSection', () => {
  it('finds guest networks that are not named "guest"', async () => {
    vi.stubGlobal('localStorage', new LocalStorageMock());
    const { findGuestSection } = await import('./useStore');

    expect(findGuestSection({
      wifinet0: { ssid: 'Home', key: '', disabled: 0 },
      wifinet1: { ssid: 'Home Guest', key: '', disabled: 1 },
    })).toBe('wifinet1');

    expect(findGuestSection({ wifinet0: { ssid: 'Home', key: '', disabled: 0 } })).toBeNull();
  });
});

describe('apply with rollback', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal('localStorage', new LocalStorageMock());
  });

  it('applies with a rollback timer and waits for confirmation', async () => {
    const client = makeClient();
    const { useStore } = await loadStore(client);
    await useStore.getState().fetchData();

    await useStore.getState().toggleAdblock();

    expect(client.applyChanges).toHaveBeenCalledWith(['adblock']);
    const pending = useStore.getState().pendingApply;
    expect(pending).not.toBeNull();
    expect(pending!.summary).toMatch(/Adblock/);
    expect(pending!.expiresAt).toBeGreaterThan(Date.now());
    // Persisted so a disconnected user can still confirm after reconnecting.
    expect(localStorage.getItem('ezwrtPendingApplyV1')).toContain('expiresAt');
  });

  it('keeps the change when the user confirms', async () => {
    const client = makeClient();
    const { useStore } = await loadStore(client);
    await useStore.getState().fetchData();
    await useStore.getState().toggleAdblock();

    await useStore.getState().confirmApply();

    expect(client.confirmChanges).toHaveBeenCalled();
    expect(client.discardStaged).not.toHaveBeenCalled();
    expect(useStore.getState().pendingApply).toBeNull();
    expect(localStorage.getItem('ezwrtPendingApplyV1')).toBeNull();
  });

  it('reverts on request', async () => {
    const client = makeClient();
    const { useStore } = await loadStore(client);
    await useStore.getState().fetchData();
    await useStore.getState().toggleAdblock();

    await useStore.getState().revertApply();

    expect(client.rollbackChanges).toHaveBeenCalled();
    // rpcd stages the rejected edit again; keeping the session would re-apply it.
    expect(client.discardStaged).toHaveBeenCalledTimes(1);
    expect(useStore.getState().pendingApply).toBeNull();
    expect(useStore.getState().settingsMessage).toMatch(/reverted/i);
  });

  it('reports the router-side rollback when the timer runs out', async () => {
    const client = makeClient();
    const { useStore } = await loadStore(client);
    await useStore.getState().fetchData();
    await useStore.getState().toggleAdblock();

    await useStore.getState().applyExpired();

    expect(client.discardStaged).toHaveBeenCalledTimes(1);
    expect(useStore.getState().pendingApply).toBeNull();
    expect(useStore.getState().settingsMessage).toMatch(/restored the previous settings/i);
  });

  it('refuses to stack a second change onto an unconfirmed one', async () => {
    const client = makeClient();
    const { useStore } = await loadStore(client);
    await useStore.getState().fetchData();
    await useStore.getState().toggleAdblock();

    await useStore.getState().toggleGuestWifi();

    expect(client.toggleGuestWifi).not.toHaveBeenCalled();
    expect(useStore.getState().settingsMessage).toMatch(/Confirm or revert/i);
  });

  it('never leaks internal RPC details into the displayed error', async () => {
    const client = makeClient();
    // UbusError names the router object, method and status code — it must not
    // reach the UI where it could be screenshotted for reconnaissance.
    const { UbusError, UBUS_STATUS_NOT_FOUND } = await import('../services/UbusClient');
    client.applyChanges.mockRejectedValueOnce(
      new UbusError('uci', 'set', UBUS_STATUS_NOT_FOUND)
    );
    const { useStore } = await loadStore(client);
    await useStore.getState().toggleAdblock();

    const error = useStore.getState().error;
    expect(error).toBe('The router rejected the request (not found). Try again or restore the previous settings.');
    expect(error).not.toMatch(/RPC error/);
    expect(error).not.toMatch(/uci\.set/);
    expect(error).not.toMatch(/NOT_FOUND/);
  });

  it('says so when the router cannot roll back', async () => {
    const client = makeClient();
    client.applyChanges.mockResolvedValue('committed');
    const { useStore } = await loadStore(client);
    await useStore.getState().fetchData();

    await useStore.getState().toggleAdblock();

    expect(useStore.getState().pendingApply).toBeNull();
    expect(useStore.getState().settingsMessage).toMatch(/does not support automatic rollback/i);
  });

  it('restores a persisted pending apply after a reload', async () => {
    vi.stubGlobal('localStorage', new LocalStorageMock());
    localStorage.setItem('ezwrtPendingApplyV1', JSON.stringify({
      summary: 'WiFi network "Home" updated',
      expiresAt: Date.now() + 60000,
      timeout: 90,
    }));

    const { useStore } = await loadStore(makeClient());

    expect(useStore.getState().pendingApply?.summary).toMatch(/WiFi network/);
  });

  it('drops a pending apply whose timer already expired', async () => {
    vi.stubGlobal('localStorage', new LocalStorageMock());
    localStorage.setItem('ezwrtPendingApplyV1', JSON.stringify({
      summary: 'stale',
      expiresAt: Date.now() - 1000,
      timeout: 90,
    }));

    const { useStore } = await loadStore(makeClient());

    expect(useStore.getState().pendingApply).toBeNull();
  });

  it('rejects updateWifi with invalid SSID and does not call ubusClient', async () => {
    const client = makeClient();
    const { useStore } = await loadStore(client);

    await useStore.getState().updateWifi('default_radio0', '', 'validpassword123');

    expect(client.setWifiConfig).not.toHaveBeenCalled();
    expect(useStore.getState().error).toMatch(/Invalid SSID/i);

    // Test newline injection in SSID
    await useStore.getState().updateWifi('default_radio0', 'Bad\nSSID', 'validpassword123');
    expect(client.setWifiConfig).not.toHaveBeenCalled();
    expect(useStore.getState().error).toMatch(/Invalid SSID/i);
  });

  it('rejects updateWifi with invalid WiFi password and does not call ubusClient', async () => {
    const client = makeClient();
    const { useStore } = await loadStore(client);

    // Too short (< 8 chars)
    await useStore.getState().updateWifi('default_radio0', 'ValidSSID', 'short');

    expect(client.setWifiConfig).not.toHaveBeenCalled();
    expect(useStore.getState().error).toMatch(/Invalid WiFi password/i);

    // Newline injection
    await useStore.getState().updateWifi('default_radio0', 'ValidSSID', 'password\n123');
    expect(client.setWifiConfig).not.toHaveBeenCalled();
    expect(useStore.getState().error).toMatch(/Invalid WiFi password/i);
  });

  it('allows updateWifi with valid credentials', async () => {
    const client = makeClient();
    const { useStore } = await loadStore(client);

    await useStore.getState().updateWifi('default_radio0', 'MyNewWiFi', 'strongpassphrase');

    expect(client.setWifiConfig).toHaveBeenCalledWith('default_radio0', {
      ssid: 'MyNewWiFi',
      key: 'strongpassphrase',
    });
    expect(client.applyChanges).toHaveBeenCalledWith(['wireless']);
  });

  it('rejects addFirewallRule with invalid parameters without calling ubusClient', async () => {
    const client = makeClient();
    const { useStore } = await loadStore(client);

    await useStore.getState().addFirewallRule({
      name: 'NAS\nInjection',
      src_dport: '8080',
      dest_ip: '192.168.1.100',
      dest_port: '80',
    });

    expect(client.applyChanges).not.toHaveBeenCalled();
    expect(useStore.getState().error).toMatch(/Invalid port forwarding rule parameters/i);

    // Invalid port
    await useStore.getState().addFirewallRule({
      name: 'NAS',
      src_dport: '99999',
      dest_ip: '192.168.1.100',
      dest_port: '80',
    });

    expect(client.applyChanges).not.toHaveBeenCalled();
    expect(useStore.getState().error).toMatch(/Invalid port forwarding rule parameters/i);
  });

  it('rejects toggleDeviceInternet with invalid MAC without calling ubusClient', async () => {
    const client = makeClient();
    const { useStore } = await loadStore(client);

    await useStore.getState().toggleDeviceInternet('invalid-mac', true);

    expect(client.applyChanges).not.toHaveBeenCalled();
    expect(useStore.getState().error).toMatch(/Invalid MAC address/i);
  });

  it('rejects setDeviceBedtime with invalid MAC or times without calling ubusClient', async () => {
    const client = makeClient();
    const { useStore } = await loadStore(client);

    await useStore.getState().setDeviceBedtime('invalid-mac', DEFAULT_BEDTIME);
    expect(client.applyChanges).not.toHaveBeenCalled();
    expect(useStore.getState().error).toMatch(/Invalid MAC address/i);

    await useStore.getState().setDeviceBedtime('00:11:22:33:44:55', { ...DEFAULT_BEDTIME, start: '25:00' });
    expect(client.applyChanges).not.toHaveBeenCalled();
    expect(useStore.getState().error).toMatch(/Invalid bedtime/);
  });

  it('explains what is missing instead of saving an incomplete person', async () => {
    const client = makeClient();
    const { useStore } = await loadStore(client);
    const person = { id: 'a', name: 'Emma', macs: ['00:11:22:33:44:55'], paused: false, bedtime: null };
    for (const [wrong, message] of [
      [{ name: ' ' }, /name/], [{ macs: [] }, /at least one device/],
      [{ bedtime: { ...DEFAULT_BEDTIME, days: [] } }, /at least one day/],
    ] as const) {
      await useStore.getState().savePerson({ ...person, ...wrong } as typeof person);
      expect(useStore.getState().error).toMatch(message);
    }
    expect(client.savePerson).not.toHaveBeenCalled();
  });

  it('rejects updateWifi with an invalid section name without calling ubusClient', async () => {
    const client = makeClient();
    const { useStore } = await loadStore(client);

    await useStore.getState().updateWifi('bad\nsection', 'ValidSSID', 'validpassword');
    expect(client.applyChanges).not.toHaveBeenCalled();
    expect(client.setWifiConfig).not.toHaveBeenCalled();
    expect(useStore.getState().error).toMatch(/Invalid section name/i);
  });
});

describe('router actions', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', new LocalStorageMock());
  });

  const MAC = '00:11:22:33:44:55';

  it('stages each change in its own config with the values the user chose', async () => {
    const forward = { name: 'NAS', src_dport: '8080', dest_ip: '192.168.1.100', dest_port: '80' };
    const emma = { id: 'a', name: 'Emma', macs: [MAC], paused: true, bedtime: DEFAULT_BEDTIME };
    type Store = Awaited<ReturnType<typeof loadStore>>['useStore'];
    const cases: [(store: Store) => Promise<void>, keyof Client, unknown[], string][] = [
      [(s) => s.getState().toggleDeviceInternet(MAC, true), 'toggleDeviceInternet', [MAC, true], 'firewall'],
      [(s) => s.getState().setDeviceBedtime(MAC, DEFAULT_BEDTIME), 'setDeviceBedtime', [MAC, DEFAULT_BEDTIME], 'firewall'],
      [(s) => s.getState().savePerson({ ...emma, name: ' Emma ' }), 'savePerson', [emma], 'firewall'],
      [(s) => s.getState().deletePerson(emma), 'deletePerson', ['a'], 'firewall'],
      [(s) => s.getState().addFirewallRule(forward), 'addFirewallRule', [forward], 'firewall'],
      [(s) => s.getState().toggleVpn(), 'toggleVpn', [true, 'wg0'], 'network'],
      [(s) => s.getState().toggleAdblock(), 'setAdblockEnabled', [false], 'adblock'],
    ];
    for (const [act, method, args, config] of cases) {
      const client = makeClient();
      const { useStore } = await loadStore(client);
      localStorage.removeItem('ezwrtPendingApplyV1');
      useStore.setState({ pendingApply: null });
      await useStore.getState().fetchData();

      await act(useStore);

      expect(client[method], method).toHaveBeenCalledWith(...args);
      expect(client.applyChanges, method).toHaveBeenCalledWith([config]);
      expect(useStore.getState().pendingApply, method).not.toBeNull();
    }
  });

  it('brings the VPN interface up only after the change is applied', async () => {
    const client = makeClient();
    const { useStore } = await loadStore(client);

    await useStore.getState().toggleVpn();

    expect(client.setInterfaceUp).toHaveBeenCalledWith(true, 'wg0');
    expect(client.setInterfaceUp.mock.invocationCallOrder[0])
      .toBeGreaterThan(client.applyChanges.mock.invocationCallOrder[0]);
  });

  it('disconnects a VPN that is up', async () => {
    const client = makeClient();
    client.getVpnStatus.mockResolvedValue({ up: true, uptime: 5, 'ipv4-address': [{ address: '10.0.0.2' }] });
    const { useStore } = await loadStore(client);
    await useStore.getState().fetchData();
    expect(useStore.getState().vpnStatus).toEqual({ up: true, ip: '10.0.0.2', uptime: 5 });

    await useStore.getState().toggleVpn();

    expect(client.toggleVpn).toHaveBeenCalledWith(false, 'wg0');
    expect(client.setInterfaceUp).toHaveBeenCalledWith(false, 'wg0');
  });

  it('still offers confirm and undo when the step after the apply fails', async () => {
    const client = makeClient();
    client.setInterfaceUp.mockRejectedValue(new Error('boom'));
    const { useStore } = await loadStore(client);

    await useStore.getState().toggleVpn();

    expect(useStore.getState().pendingApply).not.toBeNull();
    // The change is live, so its session must survive to confirm it.
    expect(client.discardStaged).not.toHaveBeenCalled();
  });

  it('reboots only after the user agrees', async () => {
    const client = makeClient();
    const confirm = vi.fn(() => false);
    vi.stubGlobal('window', { confirm });
    vi.stubGlobal('alert', vi.fn());
    const { useStore } = await loadStore(client);

    await useStore.getState().rebootRouter();
    expect(client.reboot).not.toHaveBeenCalled();

    confirm.mockReturnValue(true);
    await useStore.getState().rebootRouter();
    expect(client.reboot).toHaveBeenCalledTimes(1);
  });

  it('discards staged edits when a change fails before it is applied', async () => {
    const client = makeClient();
    client.setAdblockEnabled.mockRejectedValue(new Error('boom'));
    const { useStore } = await loadStore(client);

    await useStore.getState().toggleAdblock();

    expect(client.applyChanges).not.toHaveBeenCalled();
    expect(client.discardStaged).toHaveBeenCalledTimes(1);
    expect(useStore.getState().pendingApply).toBeNull();
    expect(useStore.getState().error).not.toBeNull();
  });

  it('starts no countdown when there was nothing to change', async () => {
    const client = makeClient();
    client.applyChanges.mockResolvedValue('unchanged');
    const { useStore } = await loadStore(client);

    await useStore.getState().toggleAdblock();

    expect(useStore.getState().pendingApply).toBeNull();
    expect(useStore.getState().settingsMessage).toMatch(/Nothing to change/);
  });

  it('names a rejected login instead of blaming the connection', async () => {
    const client = makeClient();
    const { useStore } = await loadStore(client);
    const { LoginError } = await import('../services/UbusClient');
    client.getWifiConfig.mockRejectedValue(new LoginError(6));

    await useStore.getState().fetchData();

    expect(useStore.getState().error).toMatch(/username and password/);
  });
});

describe('settling an apply when the router disagrees', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', new LocalStorageMock());
  });

  const pendingStore = async (client: Client) => {
    const { useStore } = await loadStore(client);
    await useStore.getState().toggleAdblock();
    const { UbusError } = await import('../services/UbusClient');
    return { useStore, UbusError };
  };

  it('keeps the countdown when the confirm fails', async () => {
    const client = makeClient();
    const { useStore } = await pendingStore(client);
    client.confirmChanges.mockRejectedValue(new Error('offline'));

    await useStore.getState().confirmApply();

    expect(useStore.getState().pendingApply).not.toBeNull();
    expect(useStore.getState().error).not.toBeNull();
  });

  it('does not claim a change was kept when the timer beat the confirm', async () => {
    const client = makeClient();
    const { useStore, UbusError } = await pendingStore(client);
    client.confirmChanges.mockRejectedValue(new UbusError('uci', 'confirm', 5));

    await useStore.getState().confirmApply();

    expect(useStore.getState().pendingApply).toBeNull();
    expect(useStore.getState().settingsMessage).toMatch(/restored the previous settings/);
  });

  it('does not claim a change was reverted when the undo failed', async () => {
    const client = makeClient();
    const { useStore } = await pendingStore(client);
    client.rollbackChanges.mockRejectedValue(new Error('offline'));

    await useStore.getState().revertApply();

    expect(useStore.getState().pendingApply).not.toBeNull();
    expect(useStore.getState().settingsMessage).toMatch(/Could not undo/);
  });

  it('accepts an undo the router already did by itself', async () => {
    const client = makeClient();
    const { useStore, UbusError } = await pendingStore(client);
    client.rollbackChanges.mockRejectedValue(new UbusError('uci', 'rollback', 5));

    await useStore.getState().revertApply();

    expect(useStore.getState().pendingApply).toBeNull();
    expect(useStore.getState().settingsMessage).toBe('Change reverted.');
  });
});

describe('polling', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', new LocalStorageMock());
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('records traffic in MB and keeps the last 20 samples', async () => {
    const client = makeClient();
    const { useStore } = await loadStore(client);
    for (let i = 1; i <= 25; i++) {
      client.getNetworkStats.mockResolvedValue({ statistics: { rx_bytes: i * 1048576, tx_bytes: i * 2097152 } });
      await useStore.getState().fetchData();
    }
    const history = useStore.getState().trafficHistory;
    expect(history).toHaveLength(20);
    expect(history[0]).toMatchObject({ rx: 6, tx: 12 });
    expect(history[19]).toMatchObject({ rx: 25, tx: 50 });
    // Resolved once, not on every poll.
    expect(client.getWanDevice).toHaveBeenCalledTimes(1);
  });

  it('keeps the same objects when the router reports the same data', async () => {
    const client = makeClient();
    client.getWifiConfig.mockImplementation(async () => structuredClone(WIFI));
    const { useStore } = await loadStore(client);
    await useStore.getState().fetchData();
    const { wifiConfig } = useStore.getState();
    await useStore.getState().fetchData();
    expect(useStore.getState().wifiConfig).toBe(wifiConfig);

    const changed = structuredClone(WIFI);
    changed.values.guest.ssid = 'Renamed';
    client.getWifiConfig.mockResolvedValue(changed);
    await useStore.getState().fetchData();
    expect(useStore.getState().wifiConfig!.guest.ssid).toBe('Renamed');
  });

  it('stops the spinner on failure as well as on success', async () => {
    const client = makeClient();
    const { useStore } = await loadStore(client);
    client.getWifiConfig.mockRejectedValueOnce(new Error('offline'));
    const poll = useStore.getState().fetchData();
    expect(useStore.getState().loading).toBe(true);
    await poll;
    expect(useStore.getState().loading).toBe(false);

    client.applyChanges.mockRejectedValueOnce(new Error('offline'));
    await useStore.getState().toggleAdblock();
    expect(useStore.getState().loading).toBe(false);
  });

  it.each([
    ['http:', '192.168.1.1', '192.168.1.1', '/ubus'],
    ['https:', '192.168.1.1', '192.168.1.1', '/ubus'],
    ['https:', '192.168.1.1', 'https://192.168.1.1', '/ubus'],
    ['http:', 'localhost', '192.168.1.1', 'http://192.168.1.1/ubus'],
    ['http:', 'localhost', 'https://192.168.1.1:8443', 'https://192.168.1.1:8443/ubus'],
    // Asked for https: must not fall back to the page's own plain http.
    ['http:', '192.168.1.1', 'https://192.168.1.1', 'https://192.168.1.1/ubus'],
  ])('in production, an %s page on %s reaches router %s at %s', async (protocol, hostname, ip, url) => {
    vi.stubEnv('PROD', true);
    vi.stubGlobal('window', { location: { protocol, hostname } });
    localStorage.setItem('routerIp', ip);
    const client = makeClient();
    const { useStore } = await loadStore(client);
    await useStore.getState().fetchData();
    expect(client.setBaseUrl).toHaveBeenCalledWith(url);
  });

  it('connects at once with newly entered details, and remembers them', async () => {
    const client = makeClient();
    const { useStore } = await loadStore(client);
    useStore.getState().setRouterIp('10.0.0.1', 'olga', 'hunter2');
    expect(client.setCredentials).toHaveBeenCalledWith('olga', 'hunter2');
    expect(client.getWifiConfig).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('routerIp')).toBe('10.0.0.1');
    expect(localStorage.getItem('routerUser')).toBe('olga');
  });
});

describe('refusals', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', new LocalStorageMock());
  });

  it('changes nothing when the user declines a restore', async () => {
    const client = makeClient();
    vi.stubGlobal('window', { confirm: vi.fn(() => false) });
    const { useStore } = await loadStore(client);
    await useStore.getState().fetchData();
    useStore.getState().saveSettingsBackup();
    await useStore.getState().restoreSettingsBackup();
    expect(client.setWifiConfig).not.toHaveBeenCalled();
    expect(client.applyChanges).not.toHaveBeenCalled();
  });

  it('explains a missing or corrupted snapshot', async () => {
    const { useStore } = await loadStore(makeClient());
    useStore.getState().saveSettingsBackup();
    expect(useStore.getState().settingsMessage).toMatch(/Cannot save/);
    await useStore.getState().restoreSettingsBackup();
    expect(useStore.getState().settingsMessage).toMatch(/No saved settings/);
    localStorage.setItem('ezwrtSettingsBackupV1', '{broken');
    await useStore.getState().restoreSettingsBackup();
    expect(useStore.getState().settingsMessage).toMatch(/corrupted/);
  });

  it('starts despite unreadable saved state', async () => {
    localStorage.setItem('ezwrtSettingsBackupV1', '{broken');
    localStorage.setItem('ezwrtPendingApplyV1', '{broken');
    const { useStore } = await loadStore(makeClient());
    expect(useStore.getState().pendingApply).toBeNull();
    expect(useStore.getState().settingsBackupAt).toBeNull();
  });

  it('says so when there is no guest network or firewall section to change', async () => {
    const client = makeClient();
    const { useStore } = await loadStore(client);
    await useStore.getState().toggleGuestWifi();
    expect(useStore.getState().settingsMessage).toMatch(/No guest network/);
    await useStore.getState().setFlowOffloading(true);
    expect(useStore.getState().settingsMessage).toMatch(/No firewall defaults/);
    expect(client.applyChanges).not.toHaveBeenCalled();
  });

  it.each(['revertApply', 'applyExpired'] as const)('forgets the countdown after %s, also across a reload', async (settle) => {
    const { useStore } = await loadStore(makeClient());
    await useStore.getState().toggleAdblock();
    expect(localStorage.getItem('ezwrtPendingApplyV1')).not.toBeNull();
    await useStore.getState()[settle]();
    expect(localStorage.getItem('ezwrtPendingApplyV1')).toBeNull();
  });
});
