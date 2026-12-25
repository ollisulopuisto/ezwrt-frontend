/**
 * Checks on values before they go to the router. The client applies them ahead
 * of its first request, so an invalid value never leaves half a change behind.
 *
 * `is…` answers yes or no. `…Problem` returns a sentence for the user, or null.
 */

export const isValidIpv4 = (ip: unknown): boolean => {
  if (typeof ip !== 'string') return false;
  const parts = ip.split('.');
  // No leading zeros: some parsers read those as octal.
  return parts.length === 4 && parts.every((part) => /^(0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255);
};

export const isValidPort = (port: unknown): boolean =>
  typeof port === 'string' && /^\d{1,5}$/.test(port) && Number(port) >= 1 && Number(port) <= 65535;

export const isValidMacAddress = (mac: unknown): boolean =>
  typeof mac === 'string' && /^[0-9a-f]{2}([:-][0-9a-f]{2}){5}$/i.test(mac);

/** 24-hour HH:MM. */
export const isValidTimeString = (time: unknown): boolean =>
  typeof time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(time);

/** UCI only allows letters, digits and underscores in a section name. */
export const isValidUciSection = (section: unknown): boolean =>
  typeof section === 'string' && /^\w+$/.test(section);

/** It ends up in the firewall ruleset as a comment, so no quotes and the like. */
export const isValidPersonName = (name: unknown): boolean =>
  typeof name === 'string' && /^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} ._-]{0,31}$/u.test(name);

/** 1 to 32 bytes, as the standard has it, on one line. */
export const isValidWifiSsid = (ssid: unknown): boolean => {
  if (typeof ssid !== 'string' || /[\r\n\0]/.test(ssid)) return false;
  const bytes = new TextEncoder().encode(ssid).length;
  return bytes >= 1 && bytes <= 32;
};

/** A WPA passphrase, or the 64 hex digits of the key itself. */
export const isValidWifiKey = (key: unknown): boolean =>
  typeof key === 'string' && /^([\x20-\x7E]{8,63}|[0-9a-f]{64})$/i.test(key);

/**
 * host or host:port, plain http unless prefixed with https://. Anything else
 * (another scheme, a login, a path) could send the password somewhere other
 * than the address on screen.
 */
export const isValidRouterEndpoint = (endpoint: unknown): boolean => {
  if (typeof endpoint !== 'string') return false;
  const [, host, port] = /^(?:https:\/\/)?([\w.-]+)(?::(.*))?$/.exec(endpoint) ?? [];
  if (!host || (port !== undefined && !isValidPort(port))) return false;
  // RFC 1123, plus the underscores people do use in names on a home network.
  if (host.length > 253 || !host.split('.').every((label) => /^(?!-)[\w-]{1,63}(?<!-)$/.test(label))) return false;
  try {
    // Browsers read 192.168.01.1, 0x7f.1 or 1 as some other address.
    return new URL(`http://${host}`).hostname === host.toLowerCase();
  } catch {
    return false;
  }
};

export interface PortForward {
  name: string;
  /** As in UCI: 'tcp', 'udp' or 'tcp udp'. */
  proto: string;
  src_dport: string;
  dest_ip: string;
  dest_port: string;
}

export const portForwardProblem = ({ name, proto, src_dport, dest_ip, dest_port }: PortForward): string | null => {
  if (typeof name !== 'string' || !/^[^\r\n\0]{1,32}$/.test(name)) return 'Give the rule a name of up to 32 characters.';
  if (!['tcp', 'udp', 'tcp udp'].includes(proto)) return 'Choose TCP, UDP or both.';
  if (!isValidPort(src_dport) || !isValidPort(dest_port)) return 'A port is a number between 1 and 65535.';
  if (!isValidIpv4(dest_ip)) return 'The internal IP must be an address such as 192.168.1.100.';
  return null;
};

export const wifiProblem = ({ ssid, key }: { ssid?: string; key?: string }): string | null => {
  if (ssid !== undefined && !isValidWifiSsid(ssid)) {
    return 'A WiFi name needs 1 to 32 characters. Emoji and accented letters count as more than one.';
  }
  if (key !== undefined && !isValidWifiKey(key)) {
    return 'A WiFi password needs 8 to 63 characters, without accented letters or emoji.';
  }
  return null;
};
