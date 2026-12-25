import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { fork, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ubusClient, UbusClient } from './UbusClient';
import { RouterReader } from '../store/routerData';
import { DEFAULT_BEDTIME, readBedtime, readPeople } from '../utils/people';

/**
 * The contract between the client and a router.
 *
 * Runs against the mock server by default. With ROUTER_URL set it runs, same
 * assertions, against the real rpcd and uhttpd from test/router/. A mock that
 * was written to agree with the client proves nothing by itself: it once let a
 * client that could not log in to any router pass every test.
 */

const PORT = 3199;
const EXTERNAL = process.env.ROUTER_URL;
const URL = EXTERNAL ?? `http://127.0.0.1:${PORT}/ubus`;
const NULL_SESSION = '0'.repeat(32);
const MAC = '00:11:22:33:44:55';

let server: ChildProcess | undefined;

const post = async (body: unknown) =>
  (await fetch(URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })).json();

const raw = (session: string, object: string, method: string, args: object) =>
  post({ jsonrpc: '2.0', id: 1, method: 'call', params: [session, object, method, args] });

/** A client with its own session, like a second browser or a reloaded page. */
const connect = async (password = 'admin') => {
  const client = new UbusClient();
  client.connect(URL, 'root', password);
  return client;
};
type Client = UbusClient;

const values = async (client: Client, config: string) =>
  (await client.call<{ values: Record<string, Record<string, unknown>> }>('uci', 'get', { config })).values;

const applyAndConfirm = async (client: Client) => {
  const mode = await client.applyChanges([]);
  if (mode === 'rollback') await client.confirmChanges();
  return mode;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe(`router contract (${EXTERNAL ? 'real rpcd and uhttpd' : 'mock server'})`, () => {
  let client: Client;

  beforeAll(async () => {
    if (!EXTERNAL) {
      server = fork(fileURLToPath(new globalThis.URL('../../mock-server/index.cjs', import.meta.url)), [], {
        env: { ...process.env, PORT: String(PORT) },
        stdio: 'ignore',
      });
    }
    for (let attempt = 0; ; attempt++) {
      try {
        await post({});
        return;
      } catch (err) {
        if (attempt === 50) throw err;
        await sleep(100);
      }
    }
  }, 20000);

  afterAll(() => {
    server?.kill();
  });

  beforeEach(async () => {
    client = await connect();
  });

  describe('protocol', () => {
    it('only accepts the JSON-RPC method "call"', async () => {
      const reply = await post({
        jsonrpc: '2.0', id: 1, method: 'session.login', params: { username: 'root', password: 'admin' },
      });
      expect(reply.error.code).toBe(-32601);
      expect(reply.result).toBeUndefined();
    });

    it('reports a dead session, an ungranted method and an unknown object as errors', async () => {
      await client.getSystemStatus();
      const session = (client as unknown as { sessionId: string }).sessionId;
      expect((await raw('f'.repeat(32), 'uci', 'get', { config: 'wireless' })).error.code).toBe(-32002);
      expect((await raw(session, 'uci', 'state', {})).error.code).toBe(-32002);
      expect((await raw(session, 'nosuch', 'get', {})).error.code).toBe(-32000);
    });

    it('refuses everything but login without a session', async () => {
      expect((await raw(NULL_SESSION, 'uci', 'get', { config: 'wireless' })).error.code).toBe(-32002);
    });
  });

  describe('sessions', () => {
    it('logs in with the right password and not with a wrong one', async () => {
      await expect(client.getSystemStatus()).resolves.toHaveProperty('uptime');
      await expect((await connect('wrong')).getSystemStatus()).rejects.toMatchObject({ name: 'LoginError' });
    });

    it('renews an expired session', async () => {
      await client.getSystemStatus();
      (client as unknown as { sessionId: string }).sessionId = 'f'.repeat(32);
      await expect(client.getSystemStatus()).resolves.toHaveProperty('uptime');
    });

    it('denies reading the network config, so WireGuard keys stay private', async () => {
      await expect(values(client, 'network')).rejects.toMatchObject({ code: 6 });
    });

    it('keeps staged edits when a read is denied', async () => {
      await client.setWifiConfig('default_radio0', { ssid: `Staged-${Date.now()}` });
      await expect(values(client, 'network')).rejects.toMatchObject({ code: 6 });
      expect(await applyAndConfirm(client)).toBe('rollback');
    });
  });

  describe('reads', () => {
    it('lists devices with an IP and a MAC the firewall accepts', async () => {
      const devices = await client.getDevices();
      expect(devices[0]).toEqual({ ip: '192.168.1.121', mac: MAC, hostname: 'Dads-iPhone' });
      expect(devices[1]).toMatchObject({ mac: 'aa:bb:cc:dd:ee:ff', hostname: '' });
    });

    it('resolves the WAN device rather than guessing', async () => {
      const { l3_device: device } = await client.getInterfaceStatus('wan');
      expect(device).toBe('eth1');
      expect((await client.getNetworkStats(device!)).statistics!.rx_bytes).toBeGreaterThan(0);
      await expect(client.getNetworkStats('wan0')).rejects.toThrow(/not found/);
    });

    it('finds the anonymous firewall defaults section and the SQM queue by type', async () => {
      const types = async (config: string) => Object.values(await values(client, config)).map((s) => s['.type']);
      expect(await types('firewall')).toContain('defaults');
      expect(await types('sqm')).toContain('queue');
    });
  });

  it('answers everything the dashboard shows in one request', async () => {
    ubusClient.connect(URL, 'root', 'admin');
    const reader = new RouterReader();
    await reader.read([]);
    const fetched = vi.spyOn(globalThis, 'fetch');
    try {
      const data = await reader.read([]);
      expect(fetched).toHaveBeenCalledTimes(1);
      expect(data).toMatchObject({
        wifiConfig: { radio0: { band: '2g' } }, guestWifiSection: 'guest', flowOffloading: expect.any(Boolean),
        adblockEnabled: expect.any(Boolean), sqmActive: false, vpnStatus: { up: false },
        trafficTotal: { down: expect.any(Number), up: expect.any(Number) },
      });
      expect(data.devices.length).toBeGreaterThanOrEqual(2);
      expect(data.uptime).toBeGreaterThanOrEqual(0);
    } finally {
      fetched.mockRestore();
    }
  });

  describe('changes', () => {
    it('writes flow_offloading and leaves the rest of the section alone', async () => {
      const section = Object.entries(await values(client, 'firewall')).find(([, s]) => s['.type'] === 'defaults')![0];
      const before = (await values(client, 'firewall'))[section];
      const enable = before.flow_offloading !== '1';

      await client.setFlowOffloading(section, enable);
      expect(await applyAndConfirm(client)).toBe('rollback');

      expect((await values(client, 'firewall'))[section]).toEqual({ ...before, flow_offloading: enable ? '1' : '0' });
    });

    it('pauses, resumes and pauses a device again', async () => {
      for (const block of [true, false, true]) {
        await client.toggleDeviceInternet(MAC, block);
        await applyAndConfirm(client);
        const rule = { '.type': 'rule', src_mac: MAC, enabled: block ? '1' : '0' };
        expect(await values(await connect(), 'firewall')).toMatchObject({
          block_001122334455: { ...rule, target: 'REJECT' },
          cut_block_001122334455: { ...rule, target: 'NOTRACK' },
        });
      }
    });

    it('stores, moves and removes a bedtime', async () => {
      const read = async () => readBedtime(await values(await connect(), 'firewall'), '001122334455');
      const weekend = { start: '22:00', stop: '08:00', days: ['Fri', 'Sat'] };
      for (const bedtime of [DEFAULT_BEDTIME, weekend, DEFAULT_BEDTIME, null]) {
        await client.setDeviceBedtime(MAC, bedtime);
        await applyAndConfirm(client);
        expect(await read()).toEqual(bedtime);
      }
    });

    it('keeps a person in the firewall rules, and removes every trace', async () => {
      const read = async () => readPeople(await values(await connect(), 'firewall'));
      const emma = {
        id: 'emma1', name: 'Emma Ö.', macs: [MAC, 'aa:bb:cc:dd:ee:ff'], paused: false,
        bedtime: { start: '21:30', stop: '06:45', days: ['Sun', 'Mon'].reverse() },
      };
      for (const person of [emma, { ...emma, paused: true }, { ...emma, macs: [MAC], bedtime: null }]) {
        await client.savePerson(person);
        await applyAndConfirm(client);
        expect(await read()).toEqual([person]);
      }
      await client.deletePerson(emma.id);
      await applyAndConfirm(client);
      expect(Object.keys(await values(await connect(), 'firewall')).filter((name) => name.includes('emma1'))).toEqual([]);
    });

    it('adds, switches off and removes a port forward', async () => {
      const id = Date.now().toString(36);
      const section = `ezwrt_fwd_${id}`;
      const rule = { name: 'My NAS', proto: 'tcp udp', src_dport: '8080', dest_ip: '192.168.1.100', dest_port: '80' };
      const read = async () => (await values(await connect(), 'firewall'))[section];

      await client.addPortForward(id, rule);
      await applyAndConfirm(client);
      expect(await read()).toMatchObject({ '.type': 'redirect', target: 'DNAT', src: 'wan', dest: 'lan', enabled: '1', ...rule });

      await client.setPortForwardEnabled(section, false);
      await applyAndConfirm(client);
      expect(await read()).toMatchObject({ enabled: '0', ...rule });

      await client.deletePortForward(section);
      await applyAndConfirm(client);
      expect(await read()).toBeUndefined();
    });

    it('reads adblock back as it was switched', async () => {
      for (const enabled of [false, true]) {
        await client.setAdblockEnabled(enabled);
        await applyAndConfirm(client);
        expect(await (await connect()).getAdblockEnabled()).toBe(enabled);
      }
    });

    it('toggles the guest network', async () => {
      for (const enabled of [true, false]) {
        await client.toggleGuestWifi(enabled, 'guest');
        await applyAndConfirm(client);
        expect((await values(client, 'wireless')).guest.disabled).toBe(enabled ? '0' : '1');
      }
    });

    it('switches the VPN although it may not read the network config', async () => {
      await client.toggleVpn(true, 'wg0');
      expect(await applyAndConfirm(client)).toBe('rollback');
      await client.setInterfaceUp(true, 'wg0');
      expect(await client.getInterfaceStatus('wg0')).toMatchObject({ up: true });

      await client.toggleVpn(false, 'wg0');
      expect(await applyAndConfirm(client)).toBe('rollback');
      await client.setInterfaceUp(false, 'wg0');
      expect(await client.getInterfaceStatus('wg0')).toMatchObject({ up: false });
    });

    it('says so when there is nothing to change', async () => {
      const { ssid } = (await values(client, 'wireless')).guest as { ssid: string };
      await client.setWifiConfig('guest', { ssid });
      expect(await applyAndConfirm(client)).toBe('unchanged');
    });

    it('fails when the staged edits were lost with their session', async () => {
      await client.setWifiConfig('guest', { ssid: `Lost-${Date.now()}` });
      (client as unknown as { sessionId: string }).sessionId = 'f'.repeat(32);
      await expect(client.applyChanges(['wireless'])).rejects.toThrow(/session expired/);
    });

    it('does not carry a discarded edit into the next change', async () => {
      const before = (await values(client, 'wireless')).guest.ssid;
      await client.setWifiConfig('guest', { ssid: 'Discarded' });
      client.discardStaged();
      await client.setWifiConfig('default_radio1', { ssid: `Kept-${Date.now()}` });
      await applyAndConfirm(client);
      expect((await values(client, 'wireless')).guest.ssid).toBe(before);
    });
  });

  describe('safe apply', () => {
    const ssid = async () => (await values(await connect(), 'wireless')).default_radio0.ssid;

    it('reverts an unconfirmed change when the timer runs out', async () => {
      const before = await ssid();
      await client.setWifiConfig('default_radio0', { ssid: 'Locked-Me-Out' });
      expect(await client.applyChanges(['wireless'], 1)).toBe('rollback');
      expect(await ssid()).toBe('Locked-Me-Out');

      await sleep(1500);

      expect(await ssid()).toBe(before);
      // Too late to confirm, and the router says so.
      await expect(client.confirmChanges()).rejects.toMatchObject({ code: 5 });
    });

    it('lets a reloaded page confirm', async () => {
      const wanted = `Deliberate-${Date.now()}`;
      await client.setWifiConfig('default_radio0', { ssid: wanted });
      await client.applyChanges(['wireless'], 2);

      await (await connect()).confirmChanges();

      await sleep(2500);
      expect(await ssid()).toBe(wanted);
    });

    it('undoes a change at once, also from a reloaded page', async () => {
      const before = await ssid();
      await client.setWifiConfig('default_radio0', { ssid: 'Regretted' });
      await client.applyChanges(['wireless']);
      expect(await ssid()).toBe('Regretted');

      await (await connect()).rollbackChanges();
      expect(await ssid()).toBe(before);
    });

    it.each(['undo', 'timeout'])('does not bring a rejected edit back after %s', async (how) => {
      const before = await ssid();
      const live = async () => (await values(client, 'wireless')).default_radio0.ssid;
      await client.setWifiConfig('default_radio0', { ssid: 'Rejected' });
      await client.applyChanges(['wireless'], 1);
      if (how === 'undo') await client.rollbackChanges();
      else await sleep(1500);

      // The trap: rpcd has staged the edit again in this session.
      expect(await live()).toBe('Rejected');

      client.discardStaged();
      expect(await live()).toBe(before);
      await client.setWifiConfig('default_radio1', { ssid: `Unrelated-${Date.now()}` });
      await applyAndConfirm(client);
      expect(await ssid()).toBe(before);
    });

    it('does not let another open session confirm or apply over it', async () => {
      const other = await connect();
      await other.setWifiConfig('default_radio0', { ssid: 'Second' });

      await client.setWifiConfig('default_radio0', { ssid: `First-${Date.now()}` });
      await client.applyChanges(['wireless']);

      await expect(other.confirmChanges()).rejects.toMatchObject({ code: 6 });
      await expect(other.applyChanges(['wireless'])).rejects.toMatchObject({ code: 6 });
      await client.rollbackChanges();
    });
  });

  it('answers a cross-origin preflight, as the phone app needs', async () => {
    const res = await fetch(URL, {
      method: 'OPTIONS',
      headers: {
        Origin: 'http://localhost',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'content-type',
      },
    });
    expect(['*', 'http://localhost']).toContain(res.headers.get('access-control-allow-origin'));
    expect(res.headers.get('access-control-allow-headers')).toMatch(/content-type/i);
  });
});
