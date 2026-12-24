import { afterAll, describe, it, expect, beforeEach, vi } from 'vitest';
import { DAYS, DEFAULT_BEDTIME } from '../utils/people';

const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

const respond = (reply: object) => ({
  ok: true,
  status: 200,
  statusText: 'OK',
  json: () => Promise.resolve({ jsonrpc: '2.0', id: 1, ...reply }),
});

/** What uhttpd itself answers for an expired session: an error, not a result. */
const ACCESS_DENIED = { error: { code: -32002, message: 'Access denied' } };

const OK = 0;
const METHOD_NOT_FOUND = 3;
const NOT_FOUND = 4;
const PERMISSION_DENIED = 6;

const LOGIN_OK = [OK, { ubus_rpc_session: 'deadbeef1234' }];

/** Fresh client per test: the exported instance keeps session state. */
const loadClient = async () => {
  vi.resetModules();
  const { ubusClient } = await import('./UbusClient');
  ubusClient.setBaseUrl('http://127.0.0.1:3001/ubus');
  ubusClient.setCredentials('root', 'admin');
  return ubusClient;
};

type Client = Awaited<ReturnType<typeof loadClient>>;

const queue = (...results: unknown[]) => {
  results.forEach((result) => mockFetch.mockResolvedValueOnce(
    respond(Array.isArray(result) ? { result } : result as object)
  ));
};

const bodies = () =>
  mockFetch.mock.calls.map((call) => JSON.parse(call[1].body as string));

/** Requests with the [session, object, method, args] envelope unpacked. */
const requests = () =>
  bodies().map(({ params: [session, object, method, params] }) => ({
    session, method: `${object}.${method}`, params,
  }));

describe('UbusClient', () => {
  beforeEach(() => {
    // mockReset, not mockClear: queued once-responses would otherwise leak
    // into the next test and make its assertions meaningless.
    mockFetch.mockReset();
  });

  afterAll(() => {
    vi.unstubAllGlobals();
  });

  it('should login and get a session ID', async () => {
    const client = await loadClient();
    queue(LOGIN_OK);

    const sessionId = await client.login('root', 'admin');
    expect(sessionId).toBe('deadbeef1234');
  });

  it('should send every request as the one JSON-RPC method uhttpd accepts', async () => {
    const client = await loadClient();
    queue(LOGIN_OK, [OK, {}]);

    await client.getNetworkStats('eth1');

    expect(bodies()).toEqual([
      {
        jsonrpc: '2.0', id: 1, method: 'call',
        params: ['0'.repeat(32), 'session', 'login', { username: 'root', password: 'admin' }],
      },
      {
        jsonrpc: '2.0', id: 1, method: 'call',
        params: ['deadbeef1234', 'network.device', 'status', { name: 'eth1' }],
      },
    ]);
  });

  it('should share one login between calls made at the same time', async () => {
    const client = await loadClient();
    queue(LOGIN_OK, [OK, {}], [OK, {}], [OK, {}]);

    await Promise.all([client.getSystemStatus(), client.getFirewallRules(), client.getDevices()]);

    expect(requests().filter((body) => body.method === 'session.login')).toHaveLength(1);
  });

  it('should retry the login after a failed one', async () => {
    const client = await loadClient();
    queue([PERMISSION_DENIED], LOGIN_OK, [OK, { uptime: 1 }]);

    await expect(client.getSystemStatus()).rejects.toMatchObject({ name: 'LoginError' });
    await expect(client.getSystemStatus()).resolves.toEqual({ uptime: 1 });
  });

  it('should not renew the session when only one config is denied', async () => {
    const client = await loadClient();
    queue(LOGIN_OK, [PERMISSION_DENIED]);

    await expect(client.getSqmConfig()).rejects.toMatchObject({ code: PERMISSION_DENIED });
    expect(requests()).toHaveLength(2);
  });

  it('should give up after renewing the session once', async () => {
    const client = await loadClient();
    queue(LOGIN_OK, ACCESS_DENIED, LOGIN_OK, ACCESS_DENIED);

    await expect(client.getSystemStatus()).rejects.toMatchObject({ code: PERMISSION_DENIED });
    expect(requests()).toHaveLength(4);
  });

  it('should treat a missing ubus object as an unavailable method', async () => {
    const client = await loadClient();
    queue(LOGIN_OK, { error: { code: -32000, message: 'Object not found' } });

    await expect(client.getSqmConfig()).rejects.toMatchObject({ code: METHOD_NOT_FOUND });
  });

  it('should refuse to apply half a change when the session expired mid-way', async () => {
    const client = await loadClient();
    queue(LOGIN_OK, [OK], ACCESS_DENIED, [OK, { ubus_rpc_session: 'second' }], [OK]);

    await client.setWifiConfig('default_radio0', { ssid: 'A' });
    await expect(client.setWifiConfig('default_radio1', { ssid: 'B' })).rejects.toThrow(/session expired/);
  });

  it('should list the leases of dnsmasq through LuCI, with MACs in lower case', async () => {
    const client = await loadClient();
    queue(LOGIN_OK, [OK, { dhcp_leases: [
      { expires: 60, hostname: 'Phone', macaddr: 'AA:BB:CC:00:00:01', ipaddr: '10.0.0.2' },
      { expires: 60, ipaddr: '10.0.0.3' },
    ] }]);

    await expect(client.getDevices()).resolves.toEqual([
      { ip: '10.0.0.2', mac: 'aa:bb:cc:00:00:01', hostname: 'Phone' },
    ]);
    expect(requests()[1].method).toBe('luci-rpc.getDHCPLeases');
  });

  it('should ask LuCI only once on a router where it is not allowed', async () => {
    const client = await loadClient();
    const leases = [OK, { interface: { 'br-lan': { leases: [{ mac: '001122334455', address: '10.0.0.2' }] } } }];
    queue(LOGIN_OK, ACCESS_DENIED, LOGIN_OK, ACCESS_DENIED, leases, leases);

    for (let poll = 0; poll < 2; poll++) {
      expect(await client.getDevices()).toMatchObject([{ mac: '00:11:22:33:44:55' }]);
    }
    expect(requests().slice(-2).map((body) => body.method)).toEqual(['dhcp.ipv4leases', 'dhcp.ipv4leases']);
  });

  it('should read leases from routers whose odhcpd uses the older table name', async () => {
    const client = await loadClient();
    queue(LOGIN_OK, { error: { code: -32000, message: 'Object not found' } }, [OK, { device: { 'br-lan': { leases: [{ mac: '001122334455', address: '10.0.0.2' }] } } }]);

    await expect(client.getDevices()).resolves.toEqual([
      { ip: '10.0.0.2', mac: '00:11:22:33:44:55', hostname: '' },
    ]);
  });

  it('should fetch wifi config', async () => {
    const client = await loadClient();
    queue(LOGIN_OK, [OK, { values: { radio0: { ssid: 'EZ-WRT 2.4GHz' } } }]);

    const config = await client.getWifiConfig();
    expect(config.values.radio0.ssid).toBe('EZ-WRT 2.4GHz');
  });

  it('should reuse the session instead of logging in per call', async () => {
    const client = await loadClient();
    queue(LOGIN_OK, [OK, { uptime: 10 }], [OK, { uptime: 20 }]);

    await client.getSystemStatus();
    await client.getSystemStatus();

    const logins = requests().filter((body) => body.method === 'session.login');
    expect(logins).toHaveLength(1);
    expect(requests()[2].session).toBe('deadbeef1234');
  });

  it('should re-login and retry once when the session has expired', async () => {
    const client = await loadClient();
    queue(LOGIN_OK, ACCESS_DENIED, LOGIN_OK, [OK, { uptime: 42 }]);

    const status = await client.getSystemStatus() as { uptime: number };

    expect(status.uptime).toBe(42);
    expect(requests().filter((body) => body.method === 'session.login')).toHaveLength(2);
  });

  it('should throw on non-2xx HTTP response', async () => {
    const client = await loadClient();
    mockFetch.mockResolvedValueOnce({ ok: false, status: 403, statusText: 'Forbidden' });

    await expect(client.login('root', 'wrong')).rejects.toThrow('HTTP error 403: Forbidden');
  });

  it('should create the section with uci.add when it does not exist yet', async () => {
    const client = await loadClient();
    // set -> not found, add -> ok, for each of the two rules
    queue(LOGIN_OK, [NOT_FOUND], [OK, {}], [NOT_FOUND], [OK, {}]);

    await client.toggleDeviceInternet('00:11:22:33:44:55', true);

    const [, set, add, setCut, addCut] = requests();
    expect(set.method).toBe('uci.set');
    expect(add.method).toBe('uci.add');
    expect(add.params.type).toBe('rule');
    expect(add.params.name).toBe('block_001122334455');
    expect(add.params.values.target).toBe('REJECT');
    expect(setCut.method).toBe('uci.set');
    expect(addCut.params).toMatchObject({ type: 'rule', name: 'cut_block_001122334455' });
  });

  it('should also cut running connections, for the same device and times', async () => {
    const client = await loadClient();
    queue(LOGIN_OK, [OK], [OK], [NOT_FOUND], [NOT_FOUND]);

    await client.setDeviceBedtime('00:11:22:33:44:55', { start: '21:00', stop: '07:00', days: DAYS });

    const [, reject, cut] = requests().map((body) => body.params.values);
    const shared = {
      src: 'lan', src_mac: '00:11:22:33:44:55', proto: 'all',
      start_time: '21:00', stop_time: '07:00', weekdays: 'Mon Tue Wed Thu Fri Sat Sun', enabled: '1',
    };
    expect(reject).toEqual({ ...shared, dest: 'wan', target: 'REJECT', name: 'Bedtime 00:11:22:33:44:55' });
    // Without this rule a running stream survives the pause (tested on fw4).
    expect(cut).toEqual({
      ...shared, target: 'NOTRACK', name: 'Bedtime 00:11:22:33:44:55 (running connections)',
    });
  });

  it('should split a night past midnight when it is not every day', async () => {
    const client = await loadClient();
    queue(LOGIN_OK, [OK], [OK], [OK], [OK]);

    await client.setDeviceBedtime('00:11:22:33:44:55', { start: '21:00', stop: '07:00', days: ['Fri', 'Sun'] });

    expect(requests().slice(1).map(({ params: { section, values } }) =>
      [section, values.start_time, values.stop_time, values.weekdays])).toEqual([
      ['bedtime_001122334455', '21:00', '23:59:59', 'Fri Sun'],
      ['cut_bedtime_001122334455', '21:00', '23:59:59', 'Fri Sun'],
      ['late_bedtime_001122334455', '00:00:00', '07:00', 'Mon Sat'],
      ['cut_late_bedtime_001122334455', '00:00:00', '07:00', 'Mon Sat'],
    ]);
  });

  it('should never write a person without a device, which would block everyone', async () => {
    const client = await loadClient();
    const person = { id: 'a', name: 'Emma', macs: ['00:11:22:33:44:55'], paused: true, bedtime: null };
    for (const wrong of [{ macs: [] }, { macs: ['x'] }, { name: 'a" accept' }, { name: '' }, { id: '../x' }]) {
      await expect(client.savePerson({ ...person, ...wrong })).rejects.toThrow(/needs a name/);
    }
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('should resume a device that was paused before the second rule existed', async () => {
    const client = await loadClient();
    queue(LOGIN_OK, [OK], [NOT_FOUND]);

    await client.toggleDeviceInternet('00:11:22:33:44:55', false);

    // No uci.add: that would leave a stray, incomplete rule behind.
    expect(requests().map((body) => body.method)).toEqual(['session.login', 'uci.set', 'uci.set']);
  });

  it('should re-enable the block rule when pausing a device again', async () => {
    const client = await loadClient();
    queue(LOGIN_OK, [OK, {}], [OK, {}]);

    // The sections already exist and were left disabled by a previous unpause.
    await client.toggleDeviceInternet('00:11:22:33:44:55', true);

    const [, set, setCut] = requests();
    expect(set.params.values.enabled).toBe('1');
    expect(setCut.params.values.enabled).toBe('1');
  });

  it('should stage changes without committing them', async () => {
    const client = await loadClient();
    queue(LOGIN_OK, [OK, {}]);

    await client.setWifiConfig('default_radio0', { ssid: 'New', key: 'secret123' });

    // Committing here would defeat the rollback: rpcd applies what is staged.
    expect(requests().map((body) => body.method)).toEqual(['session.login', 'uci.set']);
  });

  it('should reject invalid WiFi SSID and password in setWifiConfig', async () => {
    const client = await loadClient();

    // Invalid SSID: empty or newline injection
    await expect(
      client.setWifiConfig('default_radio0', { ssid: '', key: 'validpassword' })
    ).rejects.toThrow(/Invalid SSID/);

    await expect(
      client.setWifiConfig('default_radio0', { ssid: 'Bad\nSSID', key: 'validpassword' })
    ).rejects.toThrow(/Invalid SSID/);

    // Invalid password: too short or newline injection
    await expect(
      client.setWifiConfig('default_radio0', { ssid: 'ValidSSID', key: 'short' })
    ).rejects.toThrow(/Invalid WiFi password/);

    await expect(
      client.setWifiConfig('default_radio0', { ssid: 'ValidSSID', key: 'pass\nword123' })
    ).rejects.toThrow(/Invalid WiFi password/);

    // Invalid section name: spaces or control character injection
    await expect(
      client.setWifiConfig('bad section\nname', { ssid: 'ValidSSID', key: 'validpassword' })
    ).rejects.toThrow(/Invalid section name/);

    await expect(
      client.setWifiConfig('sec;reboot', { ssid: 'ValidSSID', key: 'validpassword' })
    ).rejects.toThrow(/Invalid section name/);

    // Ensure no RPC call was made for invalid configurations
    expect(requests()).toHaveLength(0);
  });

  it.each([
    ['router', (c: Client) => c.setBaseUrl('http://10.0.0.9')],
    ['user', (c: Client) => c.setCredentials('admin', 'admin')],
    ['password', (c: Client) => c.setCredentials('root', 'other')],
  ])('should never reuse a session after the %s changes', async (_what, change) => {
    const client = await loadClient();
    queue(LOGIN_OK, [OK, {}], [OK, { ubus_rpc_session: 'second' }], [OK, {}]);
    await client.getSystemStatus();
    // Repeating the same settings, as every poll does, keeps the session.
    client.setBaseUrl('http://127.0.0.1:3001/ubus');
    client.setCredentials('root', 'admin');

    change(client);
    await client.getSystemStatus();

    expect(requests().map((body) => body.session)).toEqual([
      '0'.repeat(32), 'deadbeef1234', '0'.repeat(32), 'second',
    ]);
  });

  it('should turn a bare address into an http URL', async () => {
    const client = await loadClient();
    client.setBaseUrl('192.168.1.1');
    queue(LOGIN_OK, [OK, {}]);
    await client.getSystemStatus();
    expect(mockFetch.mock.calls[0][0]).toBe('http://192.168.1.1/ubus');
  });

  it('should change only the WiFi field it was given', async () => {
    const client = await loadClient();
    queue(LOGIN_OK, [OK], [OK]);
    await client.setWifiConfig('default_radio0', { ssid: 'Only-Name' });
    await client.setWifiConfig('default_radio0', { key: 'only-password' });
    expect(requests().slice(1).map((body) => body.params.values)).toEqual([
      { ssid: 'Only-Name' }, { key: 'only-password' },
    ]);
  });

  it('should not create a section when the edit failed for another reason', async () => {
    const client = await loadClient();
    queue(LOGIN_OK, [PERMISSION_DENIED]);
    await expect(client.toggleDeviceInternet('00:11:22:33:44:55', true))
      .rejects.toMatchObject({ code: PERMISSION_DENIED });
    expect(requests()).toHaveLength(2);
  });

  it('should not bypass the rollback timer when an apply is refused', async () => {
    const client = await loadClient();
    queue(LOGIN_OK, [PERMISSION_DENIED]);
    // Only a router without uci.apply gets the unprotected commit.
    await expect(client.applyChanges(['wireless'])).rejects.toMatchObject({ code: PERMISSION_DENIED });
    expect(requests().map((body) => body.method)).toEqual(['session.login', 'uci.apply']);
  });

  it('should clean up port forward names and values before they become a section', async () => {
    const client = await loadClient();
    queue(LOGIN_OK, [NOT_FOUND], [OK]);
    await client.addFirewallRule({ name: 'My NAS; rm -rf', src_dport: ' 8080 ', dest_ip: ' 192.168.1.5 ', dest_port: 80 });
    const { params } = requests()[2];
    expect(params.name).toBe('ezwrt_fwd_My_NAS__rm__rf');
    expect(params.values).toMatchObject({ src_dport: '8080', dest_ip: '192.168.1.5', dest_port: '80' });
  });

  it('should apply with a rollback timer', async () => {
    const client = await loadClient();
    queue(LOGIN_OK, [OK, {}]);

    const mode = await client.applyChanges(['wireless']);

    expect(mode).toBe('rollback');
    const [, apply] = requests();
    expect(apply.method).toBe('uci.apply');
    expect(apply.params).toMatchObject({ rollback: true, timeout: 90 });
  });

  it('should confirm and roll back through rpcd', async () => {
    const client = await loadClient();
    queue(LOGIN_OK, [OK, {}], [OK, {}]);

    await client.confirmChanges();
    await client.rollbackChanges();

    expect(requests().map((body) => body.method)).toEqual([
      'session.login', 'uci.confirm', 'uci.rollback',
    ]);
  });

  it('should fall back to commit and reload when apply is unsupported', async () => {
    const client = await loadClient();
    // apply -> method not found, then commit + service.event per config
    queue(LOGIN_OK, [METHOD_NOT_FOUND, {}], [OK, {}], [OK, {}]);

    const mode = await client.applyChanges(['wireless']);

    expect(mode).toBe('committed');
    const [, , commit, event] = requests();
    expect(commit.method).toBe('uci.commit');
    expect(event.method).toBe('service.event');
    expect(event.params).toMatchObject({ type: 'config.change', data: { package: 'wireless' } });
  });

  it('should report a missing reload permission instead of failing silently', async () => {
    const client = await loadClient();
    queue(LOGIN_OK, [METHOD_NOT_FOUND, {}], [OK, {}], ACCESS_DENIED, LOGIN_OK, ACCESS_DENIED);

    await expect(client.applyChanges(['wireless']))
      .rejects.toThrow(/did not reload it.*installer/s);
  });

  it('should write the adblock switch to the global section', async () => {
    const client = await loadClient();
    queue(LOGIN_OK, [OK, {}]);

    await client.setAdblockEnabled(false);

    const [, set] = requests();
    expect(set.params.config).toBe('adblock');
    expect(set.params.section).toBe('global');
    expect(set.params.values).toEqual({ adb_enabled: '0' });
  });

  it('should add port forwards as DNAT redirect sections', async () => {
    const client = await loadClient();
    queue(LOGIN_OK, [NOT_FOUND, {}], [OK, {}]);

    await client.addFirewallRule({ name: 'NAS', src_dport: '8080', dest_ip: '192.168.1.100', dest_port: '80' });

    const add = requests()[2];
    expect(add.method).toBe('uci.add');
    expect(add.params.type).toBe('redirect');
    expect(add.params.values.target).toBe('DNAT');
  });

  it('should reject invalid port forward rule inputs', async () => {
    const client = await loadClient();

    await expect(
      client.addFirewallRule({ name: 'Bad', src_dport: '999999', dest_ip: '192.168.1.100', dest_port: '80' })
    ).rejects.toThrow(/Invalid port forwarding rule parameters/);

    await expect(
      client.addFirewallRule({ name: 'Bad', src_dport: '80', dest_ip: 'not.an.ip', dest_port: '80' })
    ).rejects.toThrow(/Invalid port forwarding rule parameters/);
  });

  it('should reject invalid MAC addresses in toggleDeviceInternet', async () => {
    const client = await loadClient();
    await expect(client.toggleDeviceInternet('invalid-mac', true)).rejects.toThrow(/Invalid MAC address/);
    await expect(client.toggleDeviceInternet('00:11:22:33:44', true)).rejects.toThrow(/Invalid MAC address/);
    await expect(client.toggleDeviceInternet('00:11:22:33:44:55; rm -rf /', false)).rejects.toThrow(/Invalid MAC address/);
  });

  it('should reject invalid MAC addresses, times or days in setDeviceBedtime', async () => {
    const client = await loadClient();
    await expect(
      client.setDeviceBedtime('invalid-mac', DEFAULT_BEDTIME)
    ).rejects.toThrow(/Invalid MAC address/);

    await expect(
      client.setDeviceBedtime('00:11:22:33:44:55', { ...DEFAULT_BEDTIME, start: '25:00' })
    ).rejects.toThrow(/Invalid bedtime schedule time format/);

    await expect(
      client.setDeviceBedtime('00:11:22:33:44:55', { ...DEFAULT_BEDTIME, stop: '7:00' })
    ).rejects.toThrow(/Invalid bedtime schedule time format/);

    await expect(
      client.setDeviceBedtime('00:11:22:33:44:55', { ...DEFAULT_BEDTIME, days: [] })
    ).rejects.toThrow(/at least one day/);
  });

  it('should resolve the WAN device from the wan interface', async () => {
    const client = await loadClient();
    queue(LOGIN_OK, [OK, { device: 'eth1', l3_device: 'eth0.2' }]);

    await expect(client.getWanDevice()).resolves.toBe('eth0.2');
  });

  it('should not fall back to hardcoded default credentials when setCredentials was never called', async () => {
    vi.resetModules();
    const { ubusClient } = await import('./UbusClient');
    ubusClient.setBaseUrl('http://127.0.0.1:3001/ubus');
    // Do NOT call setCredentials: simulate a code path that invokes call()
    // without first establishing credentials. The client must not attempt
    // login with hardcoded 'root'/'admin' defaults.
    await expect(ubusClient.call('system', 'info')).rejects.toThrow(/credentials not set/i);

    // No login attempt should have been made with hardcoded defaults.
    const logins = requests().filter((body) => body.method === 'session.login');
    expect(logins).toHaveLength(0);
  });
});
