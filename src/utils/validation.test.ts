import { describe, it, expect } from 'vitest';
import {
  isValidIpv4,
  isValidMacAddress,
  isValidPersonName,
  isValidPort,
  isValidRouterEndpoint,
  isValidTimeString,
  isValidUciSection,
  isValidWifiKey,
  isValidWifiSsid,
  portForwardProblem,
  wifiProblem,
} from './validation';

const HEX_64 = '0123456789abcdef'.repeat(4);

describe.each([
  ['isValidIpv4', isValidIpv4, {
    accepts: ['192.168.1.1', '10.0.0.1', '172.16.254.1', '0.0.0.0', '255.255.255.255'],
    rejects: [
      '256.0.0.1', '192.168.1', '192.168.1.1.1', '192.168.1.-1', '192.168.01.1', '192.168.1.a',
      '192.168.1.1; rm -rf /', '192.168.1.1\n', ' 192.168.1.1', '',
    ],
  }],
  ['isValidPort', isValidPort, {
    accepts: ['1', '80', '8080', '65535'],
    rejects: ['0', '65536', '-1', '80.5', '1e3', 'http', '80; reboot', '80\n', ' 22', '', 80],
  }],
  ['isValidMacAddress', isValidMacAddress, {
    accepts: ['00:11:22:33:44:55', 'a1:b2:c3:d4:e5:f6', 'A1:B2:C3:D4:E5:F6', '00-11-22-33-44-55'],
    rejects: [
      '00:11:22:33:44', '00:11:22:33:44:55:66', '00:11:22:33:44:gg', '001122334455',
      '00:11:22:33:44:55\n', '00:11:22:33:44:55; reboot', '',
    ],
  }],
  ['isValidTimeString', isValidTimeString, {
    accepts: ['00:00', '07:30', '21:00', '23:59'],
    rejects: ['24:00', '12:60', '7:00', '21:0', '12:00:00', 'abc', '21:00; reboot', '21:00\n', ''],
  }],
  ['isValidUciSection', isValidUciSection, {
    accepts: ['default_radio0', 'radio0', 'guest', 'cfg01e63b', 'ezwrt_fwd_nas', 'section123', '_config'],
    rejects: [
      '', 'default radio0', 'default_radio0\n', 'section;rm', 'sec.tion', 'sec-tion', '../secret', 'sec\0tion',
    ],
  }],
  ['isValidPersonName', isValidPersonName, {
    accepts: ['Emma', 'Emma Ö.', '李雷', 'Kid_2', 'a'.repeat(32)],
    rejects: ['', ' Emma', '-Emma', 'a" accept', "O'Brien", 'Emma\n', '{}', 'a'.repeat(33)],
  }],
  ['isValidWifiSsid', isValidWifiSsid, {
    accepts: ['MyHomeWiFi', 'A', 'a'.repeat(32), 'WiFi 2.4G-Guest', 'ö'.repeat(16)],
    // The limit is 32 bytes, and each ö takes two.
    rejects: ['', 'a'.repeat(33), 'ö'.repeat(17), 'MyNetwork\n', 'My\r\nNetwork', 'My\0Network'],
  }],
  ['isValidWifiKey', isValidWifiKey, {
    accepts: ['password123', '12345678', 'a'.repeat(63), 'Pass with spaces !@#$%^&*()_+', HEX_64, HEX_64.toUpperCase()],
    rejects: [
      'short', 'a'.repeat(65), 'z'.repeat(64), 'password123\n', 'password\r12345', 'password\x00123', 'salasänä123', '',
    ],
  }],
  ['isValidRouterEndpoint', isValidRouterEndpoint, {
    accepts: [
      '192.168.1.1', '127.0.0.1:3001', '10.0.0.1:80', '192.168.1.1:65535', 'openwrt.lan', 'Router.local',
      'my-router.lan:8080', 'my_router', 'localhost:3001', 'gateway',
      // So that the password need not cross the network in the clear.
      'https://192.168.1.1', 'https://router.lan:8443',
    ],
    rejects: [
      'http://192.168.1.1', 'https://', 'https://https://router.local', 'javascript:alert(1)', 'file:///etc/passwd',
      'https://router.local/', '192.168.1.1/ubus', '192.168.1.1/../admin', '192.168.1.1\\escape',
      '192.168.1.1?query=1', '192.168.1.1#fragment', 'admin:pass@192.168.1.1', 'https://admin:pass@router.local',
      '192.168.1.1:0', '192.168.1.1:65536', '192.168.1.1:abc', '192.168.1.1:', '192.168.1.1:80:80',
      '192.168. 1.1', '192.168.1.1\n', '192.168.1.1\t', ' ', '', '-router', 'router.', 'a..b', 'a'.repeat(64),
      // A browser refuses these, or takes them for another address.
      '999.999.999.999', '192.168.01.1', '192.168.1', '1', '0x7f.1', 'router.1',
    ],
  }],
])('%s', (_name, isValid, { accepts, rejects }) => {
  it.each(accepts)('accepts %j', (value) => expect(isValid(value)).toBe(true));
  it.each([...rejects, null, undefined, {}])('rejects %j', (value) => expect(isValid(value)).toBe(false));
});

describe('portForwardProblem', () => {
  const NAS = { name: 'NAS', proto: 'tcp', src_dport: '8080', dest_ip: '192.168.1.100', dest_port: '80' };

  it.each([{}, { proto: 'udp' }, { proto: 'tcp udp' }, { name: 'My NAS; "quoted"' }, { name: 'ä'.repeat(32) }])(
    'has nothing against %j', (change) => expect(portForwardProblem({ ...NAS, ...change })).toBeNull()
  );

  it.each([
    [{ name: '' }, /name/], [{ name: 'Bad\nName' }, /name/], [{ name: 'Bad\0Name' }, /name/], [{ name: 'a'.repeat(33) }, /name/],
    [{ proto: 'icmp' }, /TCP/],
    [{ src_dport: 'web' }, /port/], [{ src_dport: '99999' }, /port/], [{ dest_port: '0' }, /port/],
    [{ dest_ip: '999.999.999.999' }, /IP/], [{ dest_ip: 'nas.lan' }, /IP/],
  ])('explains what is wrong with %j', (change, message) => {
    expect(portForwardProblem({ ...NAS, ...change })).toMatch(message);
  });
});

describe('wifiProblem', () => {
  it('checks only the fields that change', () => {
    expect(wifiProblem({})).toBeNull();
    expect(wifiProblem({ ssid: 'Home' })).toBeNull();
    expect(wifiProblem({ key: 'password123' })).toBeNull();
    expect(wifiProblem({ ssid: '' })).toMatch(/name/);
    expect(wifiProblem({ ssid: 'Home', key: 'short' })).toMatch(/password/);
  });
});
