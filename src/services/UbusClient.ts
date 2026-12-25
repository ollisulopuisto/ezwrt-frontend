import { isValidMacAddress, portForwardProblem, wifiProblem, type PortForward } from '../utils/validation';
import {
  bedtimeProblem, DAYS, macKey, PERSON_NAME_PREFIX, personProblem, type Bedtime, type Person,
} from '../utils/people';
import { UbusError, UserError } from './errors';
import { UbusSession } from './UbusSession';

export type UciSection = Record<string, unknown>;
export type UciValues = Record<string, UciSection>;

/** A section of the wireless config: a radio (with a band) or a network. */
export interface WifiSection {
  ssid?: string;
  key?: string;
  disabled?: number | string;
  device?: string;
  band?: string;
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

/**
 * odhcpd reports a MAC as bare hex and LuCI in capitals. Rules are found by the
 * MAC in their name, so it always has to look the same.
 */
const formatMac = (mac: string) =>
  (/^[0-9a-f]{12}$/i.test(mac) ? mac.match(/../g)!.join(':') : mac).toLowerCase();

const check = (problem: string | null) => {
  if (problem) throw new UserError(problem);
};

const requireMac = (mac: string) =>
  check(isValidMacAddress(mac) ? null : 'This device has no usable MAC address, so the router cannot tell it apart.');

/**
 * What EZ-WRT can read and change on a router. The changes only stage edits:
 * nothing happens until applyChanges(). Each one checks its values before the
 * first request.
 */
export class UbusClient extends UbusSession {
  // A refusal looks like an expired session, so asking again on every poll
  // would mean a new login every time.
  private luciLeases = true;

  connect(url: string, username: string, password: string) {
    super.connect(url, username, password);
    this.luciLeases = true;
  }

  private async readConfig<T = UciSection>(config: string): Promise<Record<string, T>> {
    const reply = await this.call<{ values?: Record<string, T> }>('uci', 'get', { config });
    return reply?.values ?? {};
  }

  getWifiConfig = () => this.readConfig<WifiSection>('wireless');
  getFirewallRules = () => this.readConfig('firewall');

  /**
   * SQM shapes traffic in the kernel; offloaded flows bypass that, so enabling
   * flow offloading on a router running SQM trades bufferbloat control for
   * throughput. Older installs predate `sqm` in the ACL, so a denial here means
   * "cannot tell", not "not configured"; the caller must keep those apart.
   */
  getSqmConfig = () => this.readConfig('sqm');

  /**
   * Reads the switch itself. adblock's process loads its lists and exits, so
   * "is the service running" says no on a router where it is working fine.
   */
  async getAdblockEnabled(): Promise<boolean> {
    return (await this.readConfig('adblock')).global?.adb_enabled === '1';
  }

  async getSystemStatus() {
    return this.call<{ uptime?: number }>('system', 'info');
  }

  async getInterfaceStatus(name: string) {
    return this.call<InterfaceStatus>('network.interface', 'status', { interface: name });
  }

  async getNetworkStats(device: string) {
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
      return (reply?.dhcp_leases ?? []).flatMap(({ macaddr, ipaddr, hostname }) =>
        macaddr ? [{ ip: ipaddr ?? '', mac: formatMac(macaddr), hostname: hostname ?? '' }] : []);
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
      .flatMap(({ leases }) => leases ?? [])
      .map(({ address, mac, hostname }) => ({ ip: address ?? '', mac: formatMac(mac ?? ''), hostname: hostname ?? '' }));
  }

  /** Only the fields given change. */
  async setWifiConfig(section: string, values: { ssid?: string; key?: string }) {
    check(wifiProblem(values));
    await this.stage('set', { config: 'wireless', section, values });
  }

  async toggleGuestWifi(enabled: boolean, section: string) {
    await this.stage('set', { config: 'wireless', section, values: { disabled: enabled ? '0' : '1' } });
  }

  async setAdblockEnabled(enabled: boolean) {
    // adblock 4.x keeps its master switch in `config adblock 'global'`.
    await this.upsert('adblock', 'global', 'adblock', { adb_enabled: enabled ? '1' : '0' });
  }

  /**
   * Software flow offloading only. `flow_offloading_hw` is deliberately not
   * written: hardware offload on mt7621 has a history of wedging the datapath,
   * and it is not something to turn on for someone without them asking.
   */
  async setFlowOffloading(section: string, enabled: boolean) {
    await this.stage('set', { config: 'firewall', section, values: { flow_offloading: enabled ? '1' : '0' } });
  }

  /** `id` only has to be unused: a name may come back, or hold no letters at all. */
  async addPortForward(id: string, rule: PortForward) {
    check(portForwardProblem(rule));
    const { name, proto, src_dport, dest_ip, dest_port } = rule;
    // Port forwards are `redirect` sections; DNAT on a `rule` section is invalid.
    await this.stage('add', {
      config: 'firewall',
      type: 'redirect',
      name: `ezwrt_fwd_${id}`,
      values: { name, proto, src: 'wan', src_dport, dest: 'lan', dest_ip, dest_port, target: 'DNAT', enabled: '1' },
    });
  }

  async setPortForwardEnabled(section: string, enabled: boolean) {
    await this.stage('set', { config: 'firewall', section, values: { enabled: enabled ? '1' : '0' } });
  }

  async deletePortForward(section: string) {
    await this.stage('delete', { config: 'firewall', section });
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
    await this.upsert('firewall', section, 'rule', { ...rule, dest: 'wan', target: 'REJECT', name });
    await this.upsert('firewall', `cut_${section}`, 'rule', {
      ...rule, target: 'NOTRACK', name: `${name} (running connections)`,
    });
  }

  /** Switches off a rule and the one that cuts running connections, if they exist. */
  private async disableBlock(section: string) {
    for (const name of [section, `cut_${section}`]) {
      await this.stageIfPresent('set', { config: 'firewall', section: name, values: { enabled: '0' } });
    }
  }

  private async writeBedtime(key: string, mac: string | string[], name: string, bedtime: Bedtime | null) {
    const section = `bedtime_${key}`;
    const late = `late_${section}`;
    if (!bedtime) {
      await this.disableBlock(section);
      await this.disableBlock(late);
      return;
    }
    const { start, stop, days } = bedtime;
    const nights = DAYS.filter((day) => days.includes(day));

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
      await this.disableBlock(late);
    }
  }

  async toggleDeviceInternet(mac: string, block: boolean) {
    requireMac(mac);
    const section = `block_${macKey(mac)}`;
    await (block ? this.writeBlock(section, mac, `Block ${mac}`, true) : this.disableBlock(section));
  }

  async setDeviceBedtime(mac: string, bedtime: Bedtime | null) {
    requireMac(mac);
    check(bedtimeProblem(bedtime));
    await this.writeBedtime(macKey(mac), mac, `Bedtime ${mac}`, bedtime);
  }

  /** Creates or updates a person, see utils/people.ts for how they are stored. */
  async savePerson(person: Person) {
    check(personProblem(person));
    const { id, name, macs, paused, bedtime } = person;
    await this.writeBlock(`block_person_${id}`, macs, `${PERSON_NAME_PREFIX}${name}`, paused);
    await this.writeBedtime(`person_${id}`, macs, `Bedtime ${name}`, bedtime);
  }

  async deletePerson(id: string) {
    for (const rule of [`block_person_${id}`, `bedtime_person_${id}`, `late_bedtime_person_${id}`]) {
      for (const section of [rule, `cut_${rule}`]) {
        await this.stageIfPresent('delete', { config: 'firewall', section });
      }
    }
  }

  async toggleVpn(enabled: boolean, interfaceName: string) {
    await this.stage('set', { config: 'network', section: interfaceName, values: { disabled: enabled ? '0' : '1' } });
  }

  /** Bring the interface up/down once the config change has been applied. */
  async setInterfaceUp(enabled: boolean, interfaceName: string) {
    await this.call('network.interface', enabled ? 'up' : 'down', { interface: interfaceName });
  }

  async reboot() {
    await this.call('system', 'reboot');
  }
}

export const ubusClient = new UbusClient();
