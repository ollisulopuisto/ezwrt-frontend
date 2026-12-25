import { ubusClient, type Device, type UciValues, type WifiSection } from '../services/UbusClient';
import { hasStatus, UbusError, UBUS_STATUS_NOT_FOUND } from '../services/errors';

/** Mbit/s. */
export interface TrafficRate {
  down: number;
  up: number;
}

/** Everything the dashboard shows that comes from the router. */
export interface RouterData {
  /** null until the router has answered. */
  wifiConfig: Record<string, WifiSection> | null;
  guestWifiSection: string | null;
  guestWifiEnabled: boolean;
  /** null when adblock is not installed, or cannot be read. */
  adblockEnabled: boolean | null;
  uptime: number;
  /** Bytes since the router started. */
  trafficTotal: { down: number; up: number } | null;
  trafficHistory: TrafficRate[];
  firewallRules: UciValues | null;
  /** null when the firewall config has no readable `defaults` section. */
  flowOffloading: boolean | null;
  flowOffloadingSection: string | null;
  /** null means undetermined (e.g. the ACL does not grant reading `sqm`). */
  sqmActive: boolean | null;
  devices: Device[];
  vpnStatus: { up: boolean; ip: string; uptime: number } | null;
}

export const NO_DATA: RouterData = {
  wifiConfig: null,
  guestWifiSection: null,
  guestWifiEnabled: false,
  adblockEnabled: null,
  uptime: 0,
  trafficTotal: null,
  trafficHistory: [],
  firewallRules: null,
  flowOffloading: null,
  flowOffloadingSection: null,
  sqmActive: null,
  devices: [],
  vpnStatus: null,
};

export const VPN_INTERFACE = 'wg0';

const HISTORY_LENGTH = 20;
/** Closer together says more about timing than traffic (a read right after a change). */
const MIN_SAMPLE_MS = 5_000;
/** Longer than this is a pause, not a sample: the app was in the background. */
const MAX_SAMPLE_MS = 60_000;

const isEnabled = (value: unknown) => value === 1 || value === '1' || value === true;

/**
 * Wireless sections are named by the installer/user, not by OpenWrt, so the
 * guest network is located by name instead of assuming a `guest` section.
 */
export const findGuestSection = (values: Record<string, WifiSection>): string | null => {
  if (values.guest) return 'guest';
  const match = Object.entries(values).find(([section, { ssid }]) => /guest/i.test(`${section} ${ssid ?? ''}`));
  return match?.[0] ?? null;
};

/**
 * `config defaults` in /etc/config/firewall is an unnamed section, so UCI gives
 * it a generated name (`cfg01e63b` and the like) that differs per router. It has
 * to be located by type rather than assumed.
 */
export const findDefaultsSection = (values: UciValues | null): string | null =>
  Object.entries(values ?? {}).find(([, section]) => section['.type'] === 'defaults')?.[0] ?? null;

/** Optional data: a missing service must not take the whole dashboard down. */
const optional = async <T>(request: Promise<T>): Promise<T | null> => {
  try {
    return await request;
  } catch (err) {
    // The router refused. No answer at all is a different matter: showing that
    // as "adblock is off" or "no devices" would be wrong.
    if (err instanceof UbusError) return null;
    throw err;
  }
};

/** Reads one router. Remembers what it needs to turn byte counters into speeds. */
export class RouterReader {
  private wanDevice: string | null = null;
  private last: { at: number; down: number; up: number } | null = null;

  async read(history: TrafficRate[]): Promise<RouterData> {
    // All at once, so that they share one request.
    const [wifiConfig, firewallRules, adblockEnabled, system, devices, vpn, sqmActive, trafficTotal] = await Promise.all([
      // The one hard requirement; everything else degrades.
      ubusClient.getWifiConfig(),
      optional(ubusClient.getFirewallRules()),
      optional(ubusClient.getAdblockEnabled()),
      optional(ubusClient.getSystemStatus()),
      optional(ubusClient.getDevices()),
      optional(ubusClient.getInterfaceStatus(VPN_INTERFACE)),
      this.readSqm(),
      this.readTraffic(),
    ]);
    const guestWifiSection = findGuestSection(wifiConfig);
    const flowOffloadingSection = findDefaultsSection(firewallRules);
    return {
      wifiConfig,
      guestWifiSection,
      guestWifiEnabled: !!guestWifiSection && !isEnabled(wifiConfig[guestWifiSection].disabled),
      adblockEnabled,
      uptime: system?.uptime ?? 0,
      trafficTotal,
      trafficHistory: this.addSample(history, trafficTotal),
      firewallRules,
      flowOffloading: flowOffloadingSection
        ? isEnabled(firewallRules![flowOffloadingSection].flow_offloading)
        : null,
      flowOffloadingSection,
      sqmActive,
      devices: devices ?? [],
      vpnStatus: vpn && {
        up: !!vpn.up,
        ip: vpn['ipv4-address']?.[0]?.address ?? 'Not Connected',
        uptime: vpn.uptime ?? 0,
      },
    };
  }

  private async readSqm(): Promise<boolean | null> {
    try {
      const sections = Object.values(await ubusClient.getSqmConfig());
      return sections.some((section) => section['.type'] === 'queue' && isEnabled(section.enabled));
    } catch (err) {
      // No sqm config at all means the package is not installed, so there is no
      // shaping to protect. A denial, from an ACL that predates the grant,
      // leaves us genuinely unable to tell.
      if (hasStatus(err, UBUS_STATUS_NOT_FOUND)) return false;
      if (err instanceof UbusError) return null;
      throw err;
    }
  }

  private async readTraffic(): Promise<RouterData['trafficTotal']> {
    if (!this.wanDevice) {
      const wan = await optional(ubusClient.getInterfaceStatus('wan'));
      this.wanDevice = wan?.l3_device || wan?.device || null;
      if (!this.wanDevice) return null;
    }
    const counters = (await optional(ubusClient.getNetworkStats(this.wanDevice)))?.statistics;
    if (counters) return { down: counters.rx_bytes, up: counters.tx_bytes };
    // The device can change under us, for example with the type of connection.
    this.wanDevice = null;
    return null;
  }

  private addSample(history: TrafficRate[], total: RouterData['trafficTotal']): TrafficRate[] {
    const { last } = this;
    const at = Date.now();
    const elapsed = last ? at - last.at : Infinity;
    if (total && elapsed < MIN_SAMPLE_MS) return history;
    this.last = total && { at, ...total };
    // Counters that went down belong to a router that restarted.
    if (!total || !last || elapsed > MAX_SAMPLE_MS || total.down < last.down || total.up < last.up) return [];
    const mbits = (bytes: number) => (bytes * 8) / (elapsed * 1000);
    return [...history, { down: mbits(total.down - last.down), up: mbits(total.up - last.up) }].slice(-HISTORY_LENGTH);
  }
}
