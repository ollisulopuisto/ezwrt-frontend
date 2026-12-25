const express = require('express');
const cors = require('cors');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const app = express();
app.use(cors());
app.use(express.json());

const PORT = Number(process.env.PORT) || 3001;

// Behaviour here is checked against the real rpcd and uhttpd: the contract tests
// in src/services/UbusClient.integration.test.ts run against both this mock and
// test/router/. Change one, and the other says whether a router agrees.

// ubus status codes (see libubus), reported in `result`.
const OK = 0;
const INVALID_ARGUMENT = 2;
const METHOD_NOT_FOUND = 3;
const NOT_FOUND = 4;
const NO_DATA = 5;
const PERMISSION_DENIED = 6;

// uhttpd's own failures, reported in `error`.
const RPC_ERRORS = {
  parse: { code: -32700, message: 'Parse error' },
  method: { code: -32601, message: 'Method not found' },
  object: { code: -32000, message: 'Object not found' },
  access: { code: -32002, message: 'Access denied' }
};

const NULL_SESSION = '0'.repeat(32);
const CREDENTIALS = { username: 'root', password: 'admin' };

// The ACL the installer writes, so the mock cannot grant more than a router.
const installer = fs.readFileSync(path.join(__dirname, '../scripts/openwrt-install.sh'), 'utf8');
const ACL = JSON.parse(installer.match(/<< 'EOF'\n([\s\S]*?)\nEOF/)[1]).ezwrt;
const mayCall = (object, method) =>
  ['read', 'write'].some((scope) => ACL[scope].ubus[object]?.includes(method));

// session id -> { staged: { [config]: sections } }. rpcd keeps uncommitted uci
// edits per session: no other session sees them, and only this one applies them.
const sessions = new Map();

let startTime = Date.now();

// Mirrors /etc/config/* on a router. uci.set only edits existing sections;
// creating one requires uci.add, exactly as rpcd behaves.
const configs = {
  wireless: {
    radio0: { '.type': 'wifi-device', channel: '11', band: '2g' },
    radio1: { '.type': 'wifi-device', channel: '36', band: '5g' },
    default_radio0: { '.type': 'wifi-iface', device: 'radio0', ssid: 'EZ-WRT 2.4GHz', key: 'password123', disabled: '0' },
    default_radio1: { '.type': 'wifi-iface', device: 'radio1', ssid: 'EZ-WRT 5GHz', key: 'password123', disabled: '0' },
    guest: { '.type': 'wifi-iface', device: 'radio0', ssid: 'EZ-Guest-WiFi', key: 'guestpass123', disabled: '1' }
  },
  adblock: {
    global: { '.type': 'adblock', adb_enabled: '1' }
  },
  network: {
    lan: { '.type': 'interface', proto: 'static', ipaddr: '192.168.1.1', device: 'br-lan' },
    wan: { '.type': 'interface', proto: 'dhcp', device: 'eth1' },
    wg0: { '.type': 'interface', proto: 'wireguard', disabled: '1' }
  },
  firewall: {
    // Unnamed `config defaults` section, so UCI names it for you. The generated
    // name differs per router, which is why the client locates it by type.
    cfg01e63b: {
      '.type': 'defaults',
      input: 'ACCEPT',
      output: 'ACCEPT',
      forward: 'REJECT',
      synflood_protect: '1',
      // Off, exactly as a stock OpenWrt install ships it.
      flow_offloading: '0'
    },
    redirect0: {
      '.type': 'redirect',
      name: 'HTTP Redirect',
      src: 'wan',
      src_dport: '80',
      dest: 'lan',
      dest_ip: '192.168.1.100',
      dest_port: '80',
      target: 'DNAT'
    }
  },
  dhcp: {},
  // Present but disabled: a router with the sqm package installed and no queue
  // running. Enabling a queue here is what exercises the offload refusal path.
  sqm: {
    eth1: { '.type': 'queue', interface: 'eth1', enabled: '0', download: '85000', upload: '10000' }
  }
};

const clone = (value) => JSON.parse(JSON.stringify(value));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

let pending = null; // { sid, snapshot, timer } while an apply is unconfirmed
let wgUp = false;
let anonymousCounter = 0;

function endPending(restore) {
  if (restore) {
    // rpcd stages the rejected edit again in the session that applied it.
    const session = sessions.get(pending.sid);
    Object.keys(pending.snapshot).forEach((name) => { session.staged[name] = configs[name]; });
    Object.assign(configs, pending.snapshot);
  }
  clearTimeout(pending.timer);
  pending = null;
}

/** Sections of a config as `session` sees them: its own edits over the live ones. */
const view = (session, config) => session.staged[config] || configs[config];

const describe = (name, section) => ({
  '.anonymous': /^cfg/.test(name), '.name': name, ...section
});

const uci = {
  get(session, { config, section, option }) {
    const pkg = view(session, config);
    if (!pkg) return [NOT_FOUND];
    if (!section) {
      return [OK, { values: Object.fromEntries(Object.entries(pkg).map(([n, s]) => [n, describe(n, s)])) }];
    }
    // rpcd reports a missing section or option as success without a payload.
    if (!pkg[section]) return [OK];
    if (!option) return [OK, { values: describe(section, pkg[section]) }];
    return pkg[section][option] === undefined ? [OK] : [OK, { value: pkg[section][option] }];
  },

  // set only edits sections that exist; creating one takes add.
  set(session, { config, section, values }) {
    if (!section || !values) return [INVALID_ARGUMENT];
    if (!view(session, config)?.[section]) return [NOT_FOUND];
    session.staged[config] ??= clone(configs[config]);
    Object.assign(session.staged[config][section], values);
    return [OK];
  },

  add(session, { config, type, name, values }) {
    if (!type) return [INVALID_ARGUMENT];
    if (!configs[config]) return [NOT_FOUND];
    const section = name || `cfg${String(++anonymousCounter).padStart(6, '0')}`;
    session.staged[config] ??= clone(configs[config]);
    session.staged[config][section] = { '.type': type, ...(values || {}) };
    return [OK, { section }];
  },

  delete(session, { config, section, option }) {
    if (!view(session, config)?.[section]) return [NOT_FOUND];
    session.staged[config] ??= clone(configs[config]);
    if (option) delete session.staged[config][section][option];
    else delete session.staged[config][section];
    return [OK];
  },

  changes(session, { config }) {
    const staged = session.staged[config] || {};
    const live = configs[config] || {};
    const changes = [];
    Object.entries(staged).forEach(([section, values]) => {
      if (!live[section]) changes.push(['add', section, values['.type']]);
      Object.entries(values).forEach(([option, value]) => {
        if (!option.startsWith('.') && live[section]?.[option] !== value) changes.push(['set', section, option, value]);
      });
    });
    Object.keys(live).forEach((section) => {
      if (session.staged[config] && !staged[section]) changes.push(['remove', section]);
    });
    return [OK, { changes }];
  },

  commit(session, { config }) {
    if (!configs[config]) return [NOT_FOUND];
    configs[config] = view(session, config);
    delete session.staged[config];
    return [OK];
  },

  apply(session, { rollback, timeout }, sid) {
    if (pending) return rollback ? [PERMISSION_DENIED] : [OK];
    const changed = Object.keys(session.staged).filter((name) => !same(session.staged[name], configs[name]));
    if (!changed.length) return [NO_DATA];
    if (rollback) {
      const snapshot = Object.fromEntries(changed.map((name) => [name, configs[name]]));
      const timer = setTimeout(() => endPending(true), (timeout || 30) * 1000);
      timer.unref();
      pending = { sid, snapshot, timer };
    }
    changed.forEach((name) => { configs[name] = session.staged[name]; });
    session.staged = {};
    return [OK];
  },

  // Both are refused to every session but the one that applied.
  confirm: (session, args, sid) => settle(sid, false),
  rollback: (session, args, sid) => settle(sid, true)
};

function settle(sid, restore) {
  if (!pending) return [NO_DATA];
  if (pending.sid !== sid) return [PERMISSION_DENIED];
  endPending(restore);
  return [OK];
}

const uptimeSeconds = () => Math.floor((Date.now() - startTime) / 1000);

const services = {
  uci: Object.fromEntries(Object.entries(uci).map(([method, run]) => [method, (args, session, sid) => {
    const scope = ['get', 'changes'].includes(method) ? 'read' : 'write';
    if (args.config && !ACL[scope].uci.includes(args.config)) return [PERMISSION_DENIED];
    // "__proto__" would reach Object.prototype through the plain objects here.
    if ([args.section, args.name, args.option].some((name) => String(name) in Object.prototype)) return [INVALID_ARGUMENT];
    if (!args.config && !['apply', 'confirm', 'rollback'].includes(method)) return [INVALID_ARGUMENT];
    return run(session, args, sid);
  }])),
  service: { event: () => [OK] },
  'network.interface': {
    status({ interface: name }) {
      if (name === 'wan') return [OK, { up: true, device: 'eth1', l3_device: 'eth1', uptime: uptimeSeconds() }];
      if (name !== 'wg0') return [NOT_FOUND];
      return [OK, wgUp
        ? { up: true, l3_device: 'wg0', uptime: 3600, 'ipv4-address': [{ address: '10.0.0.2', mask: 32 }] }
        : { up: false, pending: false, available: true }];
    },
    up({ interface: name }) { if (name === 'wg0') wgUp = true; return [OK]; },
    down({ interface: name }) { if (name === 'wg0') wgUp = false; return [OK]; }
  },
  'network.device': {
    // Only the real WAN device reports stats, so a hardcoded guess fails here.
    status({ name }) {
      if (name !== 'eth1') return [NOT_FOUND];
      // Always rising, now faster, now slower, so that the chart has a shape.
      const t = uptimeSeconds();
      return [OK, { up: true, statistics: {
        rx_bytes: Math.round(5e7 + 1.5e6 * t + 2.5e7 * Math.sin(t / 20)),
        tx_bytes: Math.round(1e7 + 2.5e5 * t + 4e6 * Math.sin(t / 30))
      } }];
    }
  },
  system: {
    info: () => [OK, { uptime: uptimeSeconds(), load: [7864, 5242, 3276] }],
    reboot() { startTime = Date.now(); return [OK]; }
  },
  // rpcd-mod-luci: MACs in capitals, and no hostname when there is none.
  'luci-rpc': {
    getDHCPLeases: () => [OK, { dhcp_leases: [
      { expires: 3600, hostname: 'Dads-iPhone', macaddr: '00:11:22:33:44:55', ipaddr: '192.168.1.121' },
      { expires: 3600, macaddr: 'AA:BB:CC:DD:EE:FF', ipaddr: '192.168.1.142' },
      { expires: 3600, hostname: 'Kids-PlayStation', macaddr: '11:22:33:44:55:66', ipaddr: '192.168.1.189' }
    ] }]
  },
  // odhcpd: bare hex MACs, and the IP is called `address`.
  dhcp: {
    ipv4leases: () => [OK, { interface: { 'br-lan': { leases: [
      { mac: '001122334455', hostname: 'Dads-iPhone', address: '192.168.1.121', valid: 3600 },
      { mac: 'aabbccddeeff', hostname: '', address: '192.168.1.142', valid: 3600 },
      { mac: '112233445566', hostname: 'Kids-PlayStation', address: '192.168.1.189', valid: 3600 }
    ] } } }]
  }
};

function login({ username, password }) {
  if (username !== CREDENTIALS.username || password !== CREDENTIALS.password) return [PERMISSION_DENIED];
  // As rpcd does: while an apply is unconfirmed, a login gets that session back,
  // which is how a reloaded page can still confirm.
  if (pending) return [OK, { ubus_rpc_session: pending.sid, timeout: 300, expires: 300 }];
  const sid = crypto.randomBytes(16).toString('hex');
  sessions.set(sid, { staged: {} });
  return [OK, { ubus_rpc_session: sid, timeout: 300, expires: 300 }];
}

/** Answers one JSON-RPC request. */
function answer(request) {
  const { jsonrpc, method, params, id } = request || {};
  const fail = (error) => ({ jsonrpc: '2.0', id: id ?? null, error });
  if (jsonrpc !== '2.0' || typeof method !== 'string') return fail(RPC_ERRORS.parse);
  // uhttpd also has `list`; the app never uses it.
  if (method !== 'call') return fail(RPC_ERRORS.method);

  const [sid, object, action, args] = Array.isArray(params) ? params : [];
  if (![sid, object, action].every((part) => typeof part === 'string') || !args || typeof args !== 'object') {
    return fail(RPC_ERRORS.parse);
  }

  // Never log credentials, even here: dev terminals end up in screenshots.
  // Names from the request are separate arguments, never part of the format
  // string (CodeQL: js/tainted-format-string).
  console.log('[ubus]', object, action, object === 'session' ? '***' : args);

  const reply = (result) => ({ jsonrpc: '2.0', id, result });
  if (object === 'session' && action === 'login') return reply(login(args));
  if (!Object.hasOwn(services, object)) return fail(RPC_ERRORS.object);

  const session = sid === NULL_SESSION ? undefined : sessions.get(sid);
  if (!session || !mayCall(object, action)) return fail(RPC_ERRORS.access);
  const handler = Object.hasOwn(services[object], action) ? services[object][action] : null;
  return reply(handler ? handler(args, session, sid) : [METHOD_NOT_FOUND]);
}

// uhttpd takes one request or an array of them, and answers in kind.
app.post('/ubus', ({ body }, res) => {
  res.json(Array.isArray(body) ? body.map(answer) : answer(body));
});

// Loopback by default: this thing accepts config writes with fixed fake
// credentials and wide-open CORS, so it has no business being reachable from
// the LAN unless someone explicitly asks (HOST=0.0.0.0 for phone testing).
const HOST = process.env.HOST || '127.0.0.1';

// Export the app so tests (and other entry points) can drive it without
// binding a port. Only listen when run directly.
if (require.main === module) {
  app.listen(PORT, HOST, () => {
    console.log(`EZ-WRT Mock Server running on http://${HOST}:${PORT}`);
  });
}

module.exports = app;
