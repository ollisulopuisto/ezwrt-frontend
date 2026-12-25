import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DAYS, DEFAULT_BEDTIME } from '../utils/people';
import { errorMessage } from './errors';
import { UbusClient } from './UbusClient';

const URL = 'http://192.168.1.1/ubus';
const MAC = '00:11:22:33:44:55';

interface Request {
  jsonrpc: string;
  id: number;
  method: string;
  params: [string, string, string, Record<string, unknown> & { values: Record<string, unknown> }];
}

/** What the router answers, in order: a result, an error, or no answer at all. */
let replies: (unknown[] | { error: { code: number; message: string } } | 'offline')[];
const queue = (...next: typeof replies) => { replies.push(...next); };

const mockFetch = vi.fn(async (_url: string, init: RequestInit) => {
  const answer = ({ id }: Request) => {
    const reply = replies.shift();
    if (!reply) throw new Error('The test did not expect this request');
    if (reply === 'offline') throw new TypeError('Failed to fetch');
    return { jsonrpc: '2.0', id, ...(Array.isArray(reply) ? { result: reply } : reply) };
  };
  const body = JSON.parse(init.body as string) as Request | Request[];
  return new Response(JSON.stringify(Array.isArray(body) ? body.map(answer) : answer(body)));
});
vi.stubGlobal('fetch', mockFetch);

const bodies = () => mockFetch.mock.calls.map(([, init]) => JSON.parse(init.body as string) as Request | Request[]);

/** Requests with the [session, object, method, args] envelope unpacked. */
const requests = () => bodies().flat().map(({ params: [session, object, method, params] }) => ({
  session, method: `${object}.${method}`, params,
}));
const methods = () => requests().map(({ method }) => method);
/** The values written, in order. */
const written = () => requests().filter(({ method }) => /uci\.(set|add)/.test(method)).map(({ params }) => params.values);

const OK = 0;
const METHOD_NOT_FOUND = 3;
const NOT_FOUND = 4;
const NO_DATA = 5;
const PERMISSION_DENIED = 6;
const LOGIN = [OK, { ubus_rpc_session: 'first' }];
const SECOND_LOGIN = [OK, { ubus_rpc_session: 'second' }];

/** What uhttpd itself answers for an expired session: an error, not a result. */
const ACCESS_DENIED = { error: { code: -32002, message: 'Access denied' } };
const OBJECT_NOT_FOUND = { error: { code: -32000, message: 'Object not found' } };

let client: UbusClient;

beforeEach(() => {
  mockFetch.mockClear();
  replies = [];
  client = new UbusClient();
  client.connect(URL, 'root', 'admin');
});

describe('requests', () => {
  it('are the one JSON-RPC method that uhttpd accepts', async () => {
    queue(LOGIN, [OK, {}]);
    await client.getNetworkStats('eth1');

    expect(bodies()).toEqual([
      {
        jsonrpc: '2.0', id: 1, method: 'call',
        params: ['0'.repeat(32), 'session', 'login', { username: 'root', password: 'admin' }],
      },
      { jsonrpc: '2.0', id: 1, method: 'call', params: ['first', 'network.device', 'status', { name: 'eth1' }] },
    ]);
  });

  it('never follow a redirect or leave a trace, because they carry the password', async () => {
    queue(LOGIN, [OK, {}]);
    await client.getSystemStatus();
    for (const [url, init] of mockFetch.mock.calls) {
      expect(url).toBe(URL);
      expect(init).toMatchObject({
        redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store',
        signal: expect.any(AbortSignal),
      });
    }
  });

  it('travel together when they are made together', async () => {
    queue(LOGIN, [OK, { uptime: 7 }], [OK, { values: { a: {} } }], [NOT_FOUND]);
    const [status, rules, sqm] = await Promise.allSettled([
      client.getSystemStatus(), client.getFirewallRules(), client.getSqmConfig(),
    ]);

    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(bodies()[1]).toMatchObject([{ id: 1 }, { id: 2 }, { id: 3 }]);
    expect(status).toMatchObject({ value: { uptime: 7 } });
    expect(rules).toMatchObject({ value: { a: {} } });
    // One refusal does not take the others down.
    expect(sqm).toMatchObject({ reason: { code: NOT_FOUND } });
  });

  it('find their own answer by number, whatever the order', async () => {
    queue(LOGIN);
    await Promise.all([client.getSystemStatus(), client.getFirewallRules()].map((call) => call.catch(() => {})));
    mockFetch.mockResolvedValueOnce(new Response(JSON.stringify([
      { id: 2, result: [OK, { values: { b: {} } }] }, { id: 1, result: [OK, { uptime: 9 }] },
    ])));
    await expect(Promise.all([client.getSystemStatus(), client.getFirewallRules()]))
      .resolves.toEqual([{ uptime: 9 }, { b: {} }]);
  });

  it.each([
    ['another web page', () => new Response('<html>')],
    ['a page that is not there', () => new Response('Not Found', { status: 404 })],
    ['JSON that answers nothing', () => new Response('null')],
    ['too few answers', () => new Response('[]')],
  ])('explain %s', async (_what, response) => {
    mockFetch.mockImplementationOnce(async () => response());
    const failure = await client.getSystemStatus().catch((err) => err);
    expect(errorMessage(failure)).toMatch(/not a router that is set up for EZ-WRT/);
  });

  it('say so when nobody answers', async () => {
    queue('offline');
    await expect(client.getSystemStatus()).rejects.toMatchObject({ name: 'UnreachableError' });
  });
});

describe('sessions', () => {
  it('are shared by calls made at the same time, and reused later', async () => {
    queue(LOGIN, [OK, {}], [OK, {}], [OK, {}]);
    await Promise.all([client.getSystemStatus(), client.getFirewallRules()]);
    await client.getSystemStatus();

    expect(methods().filter((method) => method === 'session.login')).toHaveLength(1);
    expect(requests().slice(1).map(({ session }) => session)).toEqual(['first', 'first', 'first']);
  });

  it('are renewed once when they expire', async () => {
    queue(LOGIN, ACCESS_DENIED, SECOND_LOGIN, [OK, { uptime: 42 }]);
    await expect(client.getSystemStatus()).resolves.toEqual({ uptime: 42 });
  });

  it('are not renewed again and again', async () => {
    queue(LOGIN, ACCESS_DENIED, SECOND_LOGIN, ACCESS_DENIED);
    await expect(client.getSystemStatus()).rejects.toMatchObject({ code: PERMISSION_DENIED });
  });

  it('survive a config that the ACL withholds', async () => {
    queue(LOGIN, [PERMISSION_DENIED]);
    await expect(client.getSqmConfig()).rejects.toMatchObject({ code: PERMISSION_DENIED });
    expect(requests()).toHaveLength(2);
  });

  it('are not opened twice with a password that was refused', async () => {
    queue([PERMISSION_DENIED]);
    for (let poll = 0; poll < 3; poll++) {
      const failure = await client.getSystemStatus().catch((err) => err);
      expect(errorMessage(failure)).toMatch(/did not accept that username and password/);
    }
    expect(requests()).toHaveLength(1);

    // Entering it again is another matter.
    client.connect(URL, 'root', 'admin');
    queue(LOGIN, [OK, { uptime: 1 }]);
    await expect(client.getSystemStatus()).resolves.toEqual({ uptime: 1 });
  });

  it.each([['offline' as const], [[NO_DATA]], [[OK, {}]]])('are tried again after %j', async (reply) => {
    queue(reply, LOGIN, [OK, { uptime: 1 }]);
    await expect(client.getSystemStatus()).rejects.toThrow();
    await expect(client.getSystemStatus()).resolves.toEqual({ uptime: 1 });
  });

  it('are never opened with a guessed password', async () => {
    const failure = await new UbusClient().getSystemStatus().catch((err) => err);
    expect(errorMessage(failure)).toMatch(/Enter the username and password/);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('end when the user connects again, whatever changed', async () => {
    queue(LOGIN, [OK, {}], SECOND_LOGIN, [OK, {}]);
    await client.getSystemStatus();
    client.connect('http://10.0.0.9/ubus', 'root', 'admin');
    await client.getSystemStatus();

    expect(requests().map(({ session }) => session)).toEqual(['0'.repeat(32), 'first', '0'.repeat(32), 'second']);
    expect(mockFetch.mock.calls.map(([url]) => url)).toEqual([URL, URL, 'http://10.0.0.9/ubus', 'http://10.0.0.9/ubus']);
  });

  it('never carry a call meant for one router over to the next', async () => {
    queue(LOGIN, [OK, {}]);
    await client.getSystemStatus();
    // One is waiting to be sent, one is waiting for the login of the old router.
    const waiting = client.reboot();
    client.connect('http://10.0.0.9/ubus', 'root', 'other');
    await expect(waiting).rejects.toMatchObject({ name: 'UnreachableError' });

    const login = Promise.withResolvers<Response>();
    mockFetch.mockReturnValueOnce(login.promise);
    const early = client.reboot();
    await vi.waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(3));
    client.connect(URL, 'root', 'admin');
    login.resolve(new Response(JSON.stringify({ id: 1, result: SECOND_LOGIN })));
    await expect(early).rejects.toMatchObject({ name: 'UnreachableError' });

    queue(LOGIN, [OK, {}]);
    await client.getSystemStatus();
    expect(requests().at(-1)).toMatchObject({ session: 'first', method: 'system.info' });
    expect(methods()).not.toContain('system.reboot');
  });
});

describe('reading', () => {
  it('returns the sections of a config, and none for an empty one', async () => {
    queue(LOGIN, [OK, { values: { radio0: { ssid: 'EZ-WRT' } } }], [OK]);
    await expect(client.getWifiConfig()).resolves.toEqual({ radio0: { ssid: 'EZ-WRT' } });
    await expect(client.getFirewallRules()).resolves.toEqual({});
  });

  it('treats a missing ubus object as an unavailable method', async () => {
    queue(LOGIN, OBJECT_NOT_FOUND);
    await expect(client.getSystemStatus()).rejects.toMatchObject({ code: METHOD_NOT_FOUND });
  });

  it('lists the leases of dnsmasq through LuCI, with MACs in lower case', async () => {
    queue(LOGIN, [OK, { dhcp_leases: [
      { expires: 60, hostname: 'Phone', macaddr: 'AA:BB:CC:00:00:01', ipaddr: '10.0.0.2' },
      { expires: 60, ipaddr: '10.0.0.3' },
    ] }]);
    await expect(client.getDevices()).resolves.toEqual([{ ip: '10.0.0.2', mac: 'aa:bb:cc:00:00:01', hostname: 'Phone' }]);
    expect(methods()[1]).toBe('luci-rpc.getDHCPLeases');
  });

  it('asks LuCI only once on a router where it is not allowed', async () => {
    const leases = [OK, { interface: { 'br-lan': { leases: [{ mac: '001122334455', address: '10.0.0.2' }] } } }];
    queue(LOGIN, ACCESS_DENIED, SECOND_LOGIN, ACCESS_DENIED, leases, leases);
    for (let poll = 0; poll < 2; poll++) {
      expect(await client.getDevices()).toMatchObject([{ mac: MAC }]);
    }
    expect(methods().slice(-2)).toEqual(['dhcp.ipv4leases', 'dhcp.ipv4leases']);
  });

  it('does not take a dropped connection for a missing LuCI', async () => {
    queue(LOGIN, 'offline', [OK, { dhcp_leases: [] }]);
    await expect(client.getDevices()).rejects.toMatchObject({ name: 'UnreachableError' });
    await client.getDevices();
    expect(methods().at(-1)).toBe('luci-rpc.getDHCPLeases');
  });

  it('reads leases from routers whose odhcpd uses the older table name', async () => {
    queue(LOGIN, OBJECT_NOT_FOUND, [OK, { device: { 'br-lan': { leases: [{ mac: '001122334455', address: '10.0.0.2' }] } } }]);
    await expect(client.getDevices()).resolves.toEqual([{ ip: '10.0.0.2', mac: MAC, hostname: '' }]);
  });
});

describe('changes', () => {
  it('are staged without being committed', async () => {
    queue(LOGIN, [OK]);
    await client.setWifiConfig('default_radio0', { ssid: 'New', key: 'secret123' });
    // Committing here would defeat the rollback: rpcd applies what is staged.
    expect(methods()).toEqual(['session.login', 'uci.set']);
  });

  it('touch only the WiFi field that was given', async () => {
    queue(LOGIN, [OK], [OK]);
    await client.setWifiConfig('default_radio0', { ssid: 'Only-Name' });
    await client.setWifiConfig('default_radio0', { key: 'only-password' });
    expect(written()).toEqual([{ ssid: 'Only-Name' }, { key: 'only-password' }]);
  });

  it('create a section that does not exist yet', async () => {
    queue(LOGIN, [NOT_FOUND], [OK], [NOT_FOUND], [OK]);
    await client.toggleDeviceInternet(MAC, true);

    expect(methods()).toEqual(['session.login', 'uci.set', 'uci.add', 'uci.set', 'uci.add']);
    expect(requests()[2].params).toMatchObject({ type: 'rule', name: 'block_001122334455', values: { target: 'REJECT' } });
    expect(requests()[4].params).toMatchObject({ type: 'rule', name: 'cut_block_001122334455', values: { target: 'NOTRACK' } });
  });

  it('do not create a section when the edit failed for another reason', async () => {
    queue(LOGIN, [PERMISSION_DENIED]);
    await expect(client.toggleDeviceInternet(MAC, true)).rejects.toMatchObject({ code: PERMISSION_DENIED });
    expect(requests()).toHaveLength(2);
  });

  it('cut running connections too, for the same device and times', async () => {
    queue(LOGIN, [OK], [OK], [NOT_FOUND], [NOT_FOUND]);
    await client.setDeviceBedtime(MAC, { start: '21:00', stop: '07:00', days: DAYS });

    const shared = {
      src: 'lan', src_mac: MAC, proto: 'all',
      start_time: '21:00', stop_time: '07:00', weekdays: 'Mon Tue Wed Thu Fri Sat Sun', enabled: '1',
    };
    expect(written().slice(0, 2)).toEqual([
      { ...shared, dest: 'wan', target: 'REJECT', name: `Bedtime ${MAC}` },
      // Without this rule a running stream survives the pause (tested on fw4).
      { ...shared, target: 'NOTRACK', name: `Bedtime ${MAC} (running connections)` },
    ]);
  });

  it('split a night past midnight when it is not every day', async () => {
    queue(LOGIN, [OK], [OK], [OK], [OK]);
    await client.setDeviceBedtime(MAC, { start: '21:00', stop: '07:00', days: ['Fri', 'Sun'] });

    expect(requests().slice(1).map(({ params: { section, values } }) =>
      [section, values.start_time, values.stop_time, values.weekdays])).toEqual([
      ['bedtime_001122334455', '21:00', '23:59:59', 'Fri Sun'],
      ['cut_bedtime_001122334455', '21:00', '23:59:59', 'Fri Sun'],
      ['late_bedtime_001122334455', '00:00:00', '07:00', 'Mon Sat'],
      ['cut_late_bedtime_001122334455', '00:00:00', '07:00', 'Mon Sat'],
    ]);
  });

  it('switch the rules back on when a device is paused again', async () => {
    queue(LOGIN, [OK], [OK]);
    await client.toggleDeviceInternet(MAC, true);
    expect(written()).toMatchObject([{ enabled: '1' }, { enabled: '1' }]);
  });

  it('resume a device that was paused before the second rule existed', async () => {
    queue(LOGIN, [OK], [NOT_FOUND]);
    await client.toggleDeviceInternet(MAC, false);
    // No uci.add: that would leave a stray, incomplete rule behind.
    expect(methods()).toEqual(['session.login', 'uci.set', 'uci.set']);
  });

  it('add a port forward as a DNAT redirect in a section of its own', async () => {
    queue(LOGIN, [OK]);
    await client.addPortForward('k3x', { name: 'My NAS', proto: 'tcp udp', src_dport: '8080', dest_ip: '192.168.1.5', dest_port: '80' });
    expect(requests()[1]).toMatchObject({
      method: 'uci.add',
      params: {
        config: 'firewall', type: 'redirect', name: 'ezwrt_fwd_k3x',
        values: {
          name: 'My NAS', proto: 'tcp udp', src: 'wan', src_dport: '8080',
          dest: 'lan', dest_ip: '192.168.1.5', dest_port: '80', target: 'DNAT', enabled: '1',
        },
      },
    });
  });

  it('write the adblock switch to the global section', async () => {
    queue(LOGIN, [OK]);
    await client.setAdblockEnabled(false);
    expect(requests()[1].params).toEqual({ config: 'adblock', section: 'global', values: { adb_enabled: '0' } });
  });

  const person = { id: 'a', name: 'Emma', macs: [MAC], paused: true, bedtime: null };
  const forward = { name: 'NAS', proto: 'tcp', src_dport: '80', dest_ip: '192.168.1.5', dest_port: '80' };

  it.each<[string, RegExp, () => Promise<unknown>]>([
    ['an empty WiFi name', /WiFi name/, () => client.setWifiConfig('radio', { ssid: '' })],
    ['a WiFi name over two lines', /WiFi name/, () => client.setWifiConfig('radio', { ssid: 'Bad\nSSID' })],
    ['a short WiFi password', /WiFi password/, () => client.setWifiConfig('radio', { ssid: 'Home', key: 'short' })],
    ['a section with a line break', /section name/, () => client.setWifiConfig('bad section\nname', { ssid: 'Home' })],
    ['a section with a command', /section name/, () => client.setFlowOffloading('sec;reboot', true)],
    ['a section with a path', /section name/, () => client.deletePortForward('../secret')],
    ['a port that does not exist', /port/, () => client.addPortForward('x', { ...forward, src_dport: '999999' })],
    ['an address that is none', /IP/, () => client.addPortForward('x', { ...forward, dest_ip: 'not.an.ip' })],
    ['a MAC that is none', /MAC/, () => client.toggleDeviceInternet('invalid-mac', true)],
    ['a MAC with a command', /MAC/, () => client.toggleDeviceInternet(`${MAC}; rm -rf /`, false)],
    ['a bedtime for no device', /MAC/, () => client.setDeviceBedtime('00:11:22:33:44', DEFAULT_BEDTIME)],
    ['a bedtime at 25:00', /time/, () => client.setDeviceBedtime(MAC, { ...DEFAULT_BEDTIME, start: '25:00' })],
    ['a bedtime until 7:00', /time/, () => client.setDeviceBedtime(MAC, { ...DEFAULT_BEDTIME, stop: '7:00' })],
    ['a bedtime on no day', /day/, () => client.setDeviceBedtime(MAC, { ...DEFAULT_BEDTIME, days: [] })],
    ['a bedtime on a made-up day', /day/, () => client.setDeviceBedtime(MAC, { ...DEFAULT_BEDTIME, days: ['x'] })],
    // A rule without a device would block everyone.
    ['a person without devices', /device/, () => client.savePerson({ ...person, macs: [] })],
    ['a person with a broken device', /device/, () => client.savePerson({ ...person, macs: [MAC, 'x'] })],
    ['a person without a name', /name/, () => client.savePerson({ ...person, name: '' })],
    ['a person who writes firewall rules', /name/, () => client.savePerson({ ...person, name: 'a" accept' })],
    ['a person with a path for an id', /./, () => client.savePerson({ ...person, id: '../x' })],
  ])('never send %s', async (_what, message, change) => {
    queue(LOGIN);
    const failure = await change().catch((err) => err);
    expect(failure).toMatchObject({ name: 'UserError', message: expect.stringMatching(message) });
    expect(requests()).toEqual([]);
  });
});

describe('applying', () => {
  it('starts a rollback timer', async () => {
    queue(LOGIN, [OK]);
    await expect(client.applyChanges(['wireless'])).resolves.toBe('rollback');
    expect(requests()[1]).toMatchObject({ method: 'uci.apply', params: { rollback: true, timeout: 90 } });
  });

  it('confirms and rolls back through rpcd', async () => {
    queue(LOGIN, [OK], [OK]);
    await client.confirmChanges();
    await client.rollbackChanges();
    expect(methods()).toEqual(['session.login', 'uci.confirm', 'uci.rollback']);
  });

  it('refuses half a change when the session expired between the edits', async () => {
    queue(LOGIN, [OK], ACCESS_DENIED, SECOND_LOGIN, [OK]);
    await client.setWifiConfig('default_radio0', { ssid: 'A' });
    await expect(client.setWifiConfig('default_radio1', { ssid: 'B' })).rejects.toThrow(/session expired/);
  });

  it('does not take edits lost with their session for "nothing to change"', async () => {
    queue(LOGIN, [OK], ACCESS_DENIED, SECOND_LOGIN, [NO_DATA]);
    await client.setWifiConfig('default_radio0', { ssid: 'A' });
    await expect(client.applyChanges(['wireless'])).rejects.toThrow(/session expired/);
  });

  it('says when there was nothing to change', async () => {
    queue(LOGIN, [OK], [NO_DATA]);
    await client.setWifiConfig('default_radio0', { ssid: 'Same as before' });
    await expect(client.applyChanges(['wireless'])).resolves.toBe('unchanged');
  });

  it('knows that a dropped connection can mean success', async () => {
    queue(LOGIN, [OK], 'offline');
    await client.setWifiConfig('default_radio0', { ssid: 'New' });
    await expect(client.applyChanges(['wireless'])).resolves.toBe('unanswered');
  });

  it('is never done without a timer because the router refused one', async () => {
    queue(LOGIN, [PERMISSION_DENIED]);
    await expect(client.applyChanges(['wireless'])).rejects.toMatchObject({ code: PERMISSION_DENIED });
    expect(methods()).toEqual(['session.login', 'uci.apply']);
  });

  it('commits and reloads where rpcd has no apply', async () => {
    queue(LOGIN, [METHOD_NOT_FOUND], [OK], [OK]);
    await expect(client.applyChanges(['wireless'])).resolves.toBe('committed');
    expect(requests().slice(2)).toMatchObject([
      { method: 'uci.commit', params: { config: 'wireless' } },
      { method: 'service.event', params: { type: 'config.change', data: { package: 'wireless' } } },
    ]);
  });

  it('reports a missing reload permission instead of failing silently', async () => {
    queue(LOGIN, [METHOD_NOT_FOUND], [OK], ACCESS_DENIED, SECOND_LOGIN, ACCESS_DENIED);
    await expect(client.applyChanges(['wireless'])).rejects.toThrow(/did not reload its wireless settings.*installer/s);
  });

  it('leaves discarded edits behind in their session', async () => {
    queue(LOGIN, [OK], SECOND_LOGIN, [OK], [OK]);
    await client.setWifiConfig('default_radio0', { ssid: 'Discarded' });
    client.discardStaged();
    await client.setWifiConfig('default_radio1', { ssid: 'Kept' });
    await client.applyChanges(['wireless']);
    expect(requests().at(-1)).toMatchObject({ session: 'second', method: 'uci.apply' });
  });
});
