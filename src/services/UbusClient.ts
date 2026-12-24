import {
  isValidPortForwardRule,
  isValidMacAddress,
  isValidTimeString,
  isValidWifiSsid,
  isValidWifiKey,
  isValidUciSection,
  isValidPersonName,
  type PortForwardRuleInput,
} from '../utils/validation';
import { DAYS, PERSON_NAME_PREFIX, type Bedtime, type Person } from '../utils/people';

/**
 * Wire format of uhttpd-mod-ubus: every request is a JSON-RPC `call` whose
 * params are [session, object, method, args]. ubus-level results arrive in
 * `result` as [status, payload?]; failures in uhttpd itself (dead session,
 * method missing from the ACL, unknown object) arrive in `error` instead.
 * test/router/ runs the real daemons to keep this honest.
 */
export interface UbusResponse<T> {
  jsonrpc: string;
  id: number;
  result?: [number, T?];
  error?: { code: number; message: string };
}

const RPC_OBJECT_NOT_FOUND = -32000;
const RPC_ACCESS_DENIED = -32002;

/** The session rpcd grants to anyone; all it may do is log in. */
const NULL_SESSION = '0'.repeat(32);

export type UciSection = Record<string, unknown>;
export type UciValues = Record<string, UciSection>;

export interface WifiSection {
  ssid: string;
  key: string;
  disabled: number | string;
  device?: string;
}

export interface Device {
  ip: string;
  mac: string;
  hostname: string;
}

export interface InterfaceStatus {
  up?: boolean;
  device?: string;
  l3_device?: string;
  uptime?: number;
  'ipv4-address'?: { address: string }[];
}

/** `unchanged`: the router already had these values, so no timer is running. */
export type ApplyResult = 'rollback' | 'committed' | 'unchanged';

// Subset of the ubus status codes we act on.
export const UBUS_STATUS_OK = 0;
export const UBUS_STATUS_METHOD_NOT_FOUND = 3;
export const UBUS_STATUS_NOT_FOUND = 4;
export const UBUS_STATUS_NO_DATA = 5;
export const UBUS_STATUS_PERMISSION_DENIED = 6;
export const UBUS_STATUS_UNKNOWN = 9;

// Matches LuCI's default apply-rollback window.
export const APPLY_TIMEOUT_SECONDS = 90;

const STATUS_TEXT: Record<number, string> = {
  1: 'invalid command',
  2: 'invalid argument',
  3: 'method not found',
  4: 'not found',
  5: 'no data',
  6: 'permission denied',
  7: 'timeout',
  8: 'not supported',
  9: 'unknown error',
  10: 'connection failed',
};

export class UbusError extends Error {
  code: number;

  constructor(object: string, method: string, code: number) {
    super(`RPC error: ${object}.${method} (${STATUS_TEXT[code] || `code ${code}`})`);
    this.name = 'UbusError';
    this.code = code;
  }
}

export class LoginError extends Error {
  constructor(code: number) {
    super(`Login failed (${STATUS_TEXT[code] || `code ${code}`}). Check credentials and rpcd permissions.`);
    this.name = 'LoginError';
  }
}

/**
 * odhcpd reports a MAC as bare hex and LuCI in capitals. Rules are found by the
 * MAC in their name, so it always has to look the same.
 */
const formatMac = (mac: string) =>
  (/^[0-9a-f]{12}$/i.test(mac) ? mac.match(/../g)!.join(':') : mac).toLowerCase();

class UbusClient {
  private baseUrl: string = '/ubus';
  private sessionId: string | null = null;
  private loginInFlight: Promise<string> | null = null;
  // rpcd keeps staged edits per session, so an apply only sees them if it runs
  // in the session that made them.
  private stagedIn: string | null = null;
  // A refusal looks like an expired session, so asking again on every poll
  // would mean a new login every time.
  private luciLeases = true;
  // Credentials have no hardcoded defaults: an empty username/password means
  // setCredentials() was never called, and any authenticated call must reject
  // rather than fall back to a guessed password such as 'root'/'admin'.
  private username: string = '';
  private password: string = '';

  setBaseUrl(url: string) {
    let next = url.endsWith('/ubus') ? url : `${url}/ubus`;
    // Relative URLs go through the dev proxy; anything else needs a scheme.
    if (!next.startsWith('http') && !next.startsWith('/')) {
      next = `http://${next}`;
    }
    if (next !== this.baseUrl) {
      this.sessionId = null;
      this.luciLeases = true;
    }
    this.baseUrl = next;
  }

  // Credentials are kept so an expired session can be renewed transparently.
  setCredentials(username: string, password: string) {
    if (username !== this.username || password !== this.password) {
      this.sessionId = null;
    }
    this.username = username;
    this.password = password;
  }

  private async rpc<T>(
    session: string, object: string, method: string, args: object
  ): Promise<UbusResponse<T>> {
    const response = await fetch(this.baseUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'call',
        params: [session, object, method, args],
      }),
      // Security: the body carries the router password (login) or the ubus
      // session token (every other call). The Fetch default follows redirects,
      // and a 307/308 redirect replays the same method and body at the
      // Location origin — so a redirecting or spoofed endpoint could harvest
      // those credentials. This client talks to one fixed /ubus endpoint and
      // has no legitimate redirect, so fail closed instead of following.
      redirect: 'error',
    });
    if (!response.ok) {
      throw new Error(`HTTP error ${response.status}: ${response.statusText}`);
    }
    return response.json();
  }

  async login(username: string, password: string): Promise<string> {
    if (!username || !password) {
      throw new Error('Credentials not set: call setCredentials() before making authenticated requests.');
    }
    this.username = username;
    this.password = password;

    const { result } = await this.rpc<{ ubus_rpc_session: string }>(
      NULL_SESSION, 'session', 'login', { username, password }
    );
    const [code, payload] = result ?? [UBUS_STATUS_UNKNOWN];
    if (code !== UBUS_STATUS_OK || !payload?.ubus_rpc_session) throw new LoginError(code);

    this.sessionId = payload.ubus_rpc_session;
    return this.sessionId;
  }

  /** A poll fires several calls at once; they must share one login, not race. */
  private async openSession(): Promise<string> {
    if (this.sessionId) return this.sessionId;
    this.loginInFlight ??= this.login(this.username, this.password).finally(() => {
      this.loginInFlight = null;
    });
    return this.loginInFlight;
  }

  /** One call in one specific session, with no renewal. */
  private async invoke<T>(
    session: string, object: string, method: string, args: object
  ): Promise<{ code: number; payload: T; denied: boolean }> {
    const { result, error } = await this.rpc<T>(session, object, method, args);
    if (error) {
      const denied = error.code === RPC_ACCESS_DENIED;
      const code = denied
        ? UBUS_STATUS_PERMISSION_DENIED
        : error.code === RPC_OBJECT_NOT_FOUND ? UBUS_STATUS_METHOD_NOT_FOUND : UBUS_STATUS_UNKNOWN;
      return { code, payload: undefined as T, denied };
    }
    const [code, payload] = result ?? [UBUS_STATUS_UNKNOWN];
    return { code, payload: payload as T, denied: false };
  }

  async call<T>(object: string, method: string, args: object = {}): Promise<T> {
    // openSession rejects when setCredentials() was never called, rather than
    // falling back to hardcoded default credentials.
    let session = await this.openSession();
    let reply = await this.invoke<T>(session, object, method, args);

    // uhttpd answers an expired session with "access denied"; renew once before
    // giving up so polling survives session timeouts. A status of 6 is different:
    // the session is fine and the ACL withholds that config, so renewing would
    // only throw away whatever the session has staged.
    if (reply.denied) {
      if (this.sessionId === session) this.sessionId = null;
      session = await this.openSession();
      reply = await this.invoke<T>(session, object, method, args);
    }

    if (reply.code !== UBUS_STATUS_OK) throw new UbusError(object, method, reply.code);
    return reply.payload;
  }

  private async stage(method: 'set' | 'add' | 'delete', args: object) {
    await this.call('uci', method, args);
    // The earlier edits stayed behind in the old session; applying now would
    // put half a change on the router.
    if (this.stagedIn && this.stagedIn !== this.sessionId) {
      throw new Error('The router session expired while saving. Nothing was applied.');
    }
    this.stagedIn = this.sessionId;
  }

  /**
   * Abandon whatever the session has staged, by abandoning the session. Needed
   * after a change that failed half-way, and after every rollback: rpcd restores
   * the config but stages the rejected edit again, so reads would still show it
   * and the next change would quietly apply it as well.
   */
  discardStaged() {
    this.sessionId = null;
    this.stagedIn = null;
  }

  /**
   * uci.set only updates options on an existing section, so a section that
   * EZ-WRT owns has to be created with uci.add first.
   */
  private async uciUpsert(config: string, section: string, type: string, values: object) {
    try {
      await this.stage('set', { config, section, values });
    } catch (err) {
      const missing = err instanceof UbusError && err.code === UBUS_STATUS_NOT_FOUND;
      if (!missing) throw err;
      await this.stage('add', { config, type, name: section, values });
    }
  }

  /**
   * Apply staged changes with a rollback timer: rpcd commits them, reloads the
   * affected services, and restores the previous config unless confirmChanges()
   * arrives within `timeout` seconds. This is what protects a user who locks
   * themselves out with the very change they just made.
   *
   * Changes must NOT be committed beforehand — rpcd applies what is still
   * staged in the session.
   */
  async applyChanges(
    configs: string[],
    timeout: number = APPLY_TIMEOUT_SECONDS
  ): Promise<ApplyResult> {
    try {
      await this.call('uci', 'apply', { rollback: true, timeout });
      this.stagedIn = null;
      return 'rollback';
    } catch (err) {
      // "No data" means this session has nothing staged. That is fine when the
      // new values equal the old ones, but not when the edits were staged in a
      // session that has since expired.
      if (err instanceof UbusError && err.code === UBUS_STATUS_NO_DATA && this.stagedIn === this.sessionId) {
        this.stagedIn = null;
        return 'unchanged';
      }
      // rpcd without apply support: commit directly, without the safety net.
      if (err instanceof UbusError && err.code === UBUS_STATUS_METHOD_NOT_FOUND) {
        for (const config of configs) {
          await this.commitAndReload(config);
        }
        this.stagedIn = null;
        return 'committed';
      }
      throw err;
    }
  }

  /**
   * Keep the applied changes and cancel the rollback timer.
   *
   * rpcd takes this only from the session that applied. That still works after
   * a page reload: while an apply is pending, logging in returns that session.
   */
  async confirmChanges() {
    await this.call('uci', 'confirm');
  }

  /** Restore the previous config immediately instead of waiting out the timer. */
  async rollbackChanges() {
    await this.call('uci', 'rollback');
  }

  /**
   * Fallback for routers whose rpcd has no uci.apply. Committing writes
   * /etc/config but changes nothing until the owning service reloads, which
   * procd does on a config.change event.
   */
  private async commitAndReload(config: string) {
    await this.call('uci', 'commit', { config });
    try {
      await this.call('service', 'event', {
        type: 'config.change',
        data: { package: config },
      });
    } catch (err) {
      throw new Error(
        `Saved ${config}, but the router did not reload it (${(err as Error).message}). ` +
        'Re-run the EZ-WRT installer to update the rpcd ACL.',
        { cause: err }
      );
    }
  }

  async getWifiConfig() {
    return this.call<{ values: Record<string, WifiSection> }>('uci', 'get', { config: 'wireless' });
  }

  async setWifiConfig(section: string, values: { ssid?: string; key?: string }) {
    // Validate UCI section name, WiFi SSID, and key before sending to UCI to prevent injection or corruption
    if (!isValidUciSection(section)) {
      throw new Error(`Invalid section name: "${section}"`);
    }
    if (values?.ssid !== undefined && !isValidWifiSsid(values.ssid)) {
      throw new Error('Invalid SSID: must be between 1 and 32 bytes and cannot contain newlines or null bytes.');
    }
    if (values?.key !== undefined && !isValidWifiKey(values.key)) {
      throw new Error('Invalid WiFi password: must be 8-63 printable characters or a 64-character hex key.');
    }
    await this.stage('set', { config: 'wireless', section, values });
  }

  /**
   * Reads the switch itself. adblock's process loads its lists and exits, so
   * "is the service running" says no on a router where it is working fine.
   */
  async getAdblockEnabled(): Promise<boolean> {
    const config = await this.call<{ values?: UciValues }>('uci', 'get', { config: 'adblock' });
    return config?.values?.global?.adb_enabled === '1';
  }

  async setAdblockEnabled(enabled: boolean) {
    // adblock 4.x keeps its master switch in `config adblock 'global'`.
    await this.uciUpsert('adblock', 'global', 'adblock', {
      adb_enabled: enabled ? '1' : '0',
    });
  }

  async getSystemStatus() {
    return this.call<{ uptime?: number }>('system', 'info');
  }

  async getInterfaceStatus(interfaceName: string) {
    return this.call<InterfaceStatus>('network.interface', 'status', { interface: interfaceName });
  }

  /** Resolve the actual WAN netdev instead of guessing at a device name. */
  async getWanDevice(): Promise<string | null> {
    try {
      const status = await this.getInterfaceStatus('wan');
      return status?.l3_device || status?.device || null;
    } catch {
      return null;
    }
  }

  async getNetworkStats(device: string = 'wan') {
    return this.call<{ statistics?: { rx_bytes: number; tx_bytes: number } }>(
      'network.device', 'status', { name: device }
    );
  }

  /**
   * Stock OpenWrt hands out IPv4 addresses with dnsmasq, which has no ubus list
   * of them. LuCI's rpcd module knows the leases of both dnsmasq and odhcpd.
   */
  async getDevices(): Promise<Device[]> {
    if (!this.luciLeases) return this.getOdhcpdDevices();
    try {
      const reply = await this.call<{ dhcp_leases?: { macaddr?: string; ipaddr?: string; hostname?: string }[] }>(
        'luci-rpc', 'getDHCPLeases', { family: 4 }
      );
      return (reply?.dhcp_leases ?? [])
        .filter((lease) => lease.macaddr)
        .map((lease) => ({ ip: lease.ipaddr ?? '', mac: formatMac(lease.macaddr!), hostname: lease.hostname ?? '' }));
    } catch (err) {
      if (!(err instanceof UbusError)) throw err;
      // Not installed, or an older ACL: only odhcpd can answer.
      this.luciLeases = false;
      return this.getOdhcpdDevices();
    }
  }

  private async getOdhcpdDevices(): Promise<Device[]> {
    type Leases = Record<string, { leases?: { mac?: string; address?: string; hostname?: string }[] }>;
    // Older odhcpd releases call the outer table `device`.
    const reply = await this.call<{ interface?: Leases; device?: Leases }>('dhcp', 'ipv4leases');
    return Object.values(reply?.interface ?? reply?.device ?? {})
      .flatMap((iface) => iface.leases ?? [])
      .map((lease) => ({
        ip: lease.address ?? '',
        mac: formatMac(lease.mac ?? ''),
        hostname: lease.hostname ?? '',
      }));
  }

  async getFirewallRules() {
    return this.call<{ values?: UciValues }>('uci', 'get', { config: 'firewall' });
  }

  /**
   * SQM shapes traffic in the kernel; offloaded flows bypass that, so enabling
   * flow offloading on a router running SQM trades bufferbloat control for
   * throughput. Older installs predate `sqm` in the ACL, so a denial here means
   * "cannot tell", not "not configured" — the caller must keep those apart.
   */
  async getSqmConfig() {
    return this.call<{ values?: UciValues }>('uci', 'get', { config: 'sqm' });
  }

  /**
   * Software flow offloading only. `flow_offloading_hw` is deliberately not
   * written: hardware offload on mt7621 has a history of wedging the datapath,
   * and it is not something to turn on for someone without them asking.
   */
  async setFlowOffloading(section: string, enabled: boolean) {
    await this.stage('set', {
      config: 'firewall',
      section,
      values: { flow_offloading: enabled ? '1' : '0' },
    });
  }

  async addFirewallRule(values: PortForwardRuleInput) {
    // Port forwards are `redirect` sections; DNAT on a `rule` section is invalid.
    // Validate destination IP and port values before committing firewall rules to UCI.
    if (!isValidPortForwardRule(values)) {
      throw new Error('Invalid port forwarding rule parameters: dest_ip must be a valid IPv4 address, and ports must be between 1 and 65535');
    }
    const suffix = String(values.name || 'forward').replace(/[^A-Za-z0-9_]/g, '_').slice(0, 24);
    const section = `ezwrt_fwd_${suffix}`;
    await this.uciUpsert('firewall', section, 'redirect', {
      ...values,
      src_dport: String(values.src_dport).trim(),
      dest_ip: String(values.dest_ip).trim(),
      dest_port: String(values.dest_port).trim(),
      target: 'DNAT',
      enabled: '1',
    });
  }

  /**
   * Block devices with two firewall rules. fw4 accepts packets of established
   * connections before it looks at any REJECT rule, so that rule alone only
   * stops new ones and a running video plays on. NOTRACK takes the devices'
   * packets out of connection tracking, so they reach the REJECT too. It also
   * works for a bedtime, which starts without a firewall reload.
   */
  private async writeBlock(section: string, mac: string | string[], name: string, enabled: boolean, times: object = {}) {
    const rule = { src: 'lan', src_mac: mac, proto: 'all', ...times, enabled: enabled ? '1' : '0' };
    await this.uciUpsert('firewall', section, 'rule', { ...rule, dest: 'wan', target: 'REJECT', name });
    await this.uciUpsert('firewall', `cut_${section}`, 'rule', {
      ...rule, target: 'NOTRACK', name: `${name} (running connections)`,
    });
  }

  /** Switches rules off, whichever of them exist. */
  private async disableRules(...sections: string[]) {
    for (const section of sections) {
      try {
        await this.stage('set', { config: 'firewall', section, values: { enabled: '0' } });
      } catch (err) {
        if (!(err instanceof UbusError && err.code === UBUS_STATUS_NOT_FOUND)) throw err;
      }
    }
  }

  private async writeBedtime(key: string, mac: string | string[], name: string, bedtime: Bedtime | null) {
    const section = `bedtime_${key}`;
    const late = `late_${section}`;
    if (!bedtime) {
      await this.disableRules(section, `cut_${section}`, late, `cut_${late}`);
      return;
    }
    const { start, stop, days } = bedtime;
    if (!isValidTimeString(start) || !isValidTimeString(stop) || start === stop) {
      throw new Error(`Invalid bedtime schedule time format: starts "${start}", stops "${stop}" (must be two different times, HH:MM)`);
    }
    const nights = DAYS.filter((day) => days.includes(day));
    if (!nights.length) throw new Error('A bedtime needs at least one day');

    // The firewall checks the day at the moment of the packet, so Friday night
    // to 07:00 needs a second rule for Saturday morning.
    const split = start > stop && nights.length < DAYS.length;
    await this.writeBlock(section, mac, name, true, {
      start_time: start, stop_time: split ? '23:59:59' : stop, weekdays: nights.join(' '),
    });
    if (split) {
      const mornings = DAYS.filter((_, i) => nights.includes(DAYS[(i + 6) % 7]));
      await this.writeBlock(late, mac, `${name} (after midnight)`, true, {
        start_time: '00:00:00', stop_time: stop, weekdays: mornings.join(' '),
      });
    } else {
      await this.disableRules(late, `cut_${late}`);
    }
  }

  async toggleDeviceInternet(mac: string, block: boolean) {
    if (!isValidMacAddress(mac)) {
      throw new Error(`Invalid MAC address: "${mac}"`);
    }
    const section = `block_${mac.replace(/:/g, '')}`;
    await (block
      ? this.writeBlock(section, mac, `Block ${mac}`, true)
      : this.disableRules(section, `cut_${section}`));
  }

  async setDeviceBedtime(mac: string, bedtime: Bedtime | null) {
    if (!isValidMacAddress(mac)) {
      throw new Error(`Invalid MAC address: "${mac}"`);
    }
    await this.writeBedtime(mac.replace(/:/g, ''), mac, `Bedtime ${mac}`, bedtime);
  }

  /** Creates or updates a person, see utils/people.ts for how they are stored. */
  async savePerson({ id, name, macs, paused, bedtime }: Person) {
    // A rule without a MAC address would block everyone.
    if (!isValidUciSection(id) || !isValidPersonName(name) || !macs.length || !macs.every(isValidMacAddress)) {
      throw new Error('A person needs a name and at least one device');
    }
    await this.writeBlock(`block_person_${id}`, macs, `${PERSON_NAME_PREFIX}${name}`, paused);
    await this.writeBedtime(`person_${id}`, macs, `Bedtime ${name}`, bedtime);
  }

  async deletePerson(id: string) {
    for (const section of [`block_person_${id}`, `bedtime_person_${id}`, `late_bedtime_person_${id}`]) {
      for (const name of [section, `cut_${section}`]) {
        try {
          await this.stage('delete', { config: 'firewall', section: name });
        } catch (err) {
          if (!(err instanceof UbusError && err.code === UBUS_STATUS_NOT_FOUND)) throw err;
        }
      }
    }
  }

  async toggleGuestWifi(enabled: boolean, section: string = 'guest') {
    await this.stage('set', {
      config: 'wireless',
      section,
      values: { disabled: enabled ? '0' : '1' },
    });
  }

  async reboot() {
    return this.call('system', 'reboot');
  }

  async getVpnStatus(interfaceName: string = 'wg0') {
    return this.getInterfaceStatus(interfaceName);
  }

  async toggleVpn(enabled: boolean, interfaceName: string = 'wg0') {
    await this.stage('set', {
      config: 'network',
      section: interfaceName,
      values: { disabled: enabled ? '0' : '1' },
    });
  }

  /** Bring the interface up/down once the config change has been applied. */
  async setInterfaceUp(enabled: boolean, interfaceName: string = 'wg0') {
    await this.call('network.interface', enabled ? 'up' : 'down', { interface: interfaceName });
  }
}

export const ubusClient = new UbusClient();
