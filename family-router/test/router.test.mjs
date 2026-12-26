// The family router's own software on real rpcd and uhttpd: sh family-router/test/run.sh
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { after, before, beforeEach, describe, it } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

const NAME = `family-router-${process.pid}`;
const NOBODY = '0'.repeat(32);
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
const sh = (command, ...env) => docker('exec', ...env.flatMap((e) => ['-e', e]), NAME, 'sh', '-c', command);
const uci = (path) => sh(`uci -q get ${path} || true`);
const press = (...env) => sh('ACTION=released; . /etc/rc.button/wps', ...env);
const now = () => sh('cut -d. -f1 /proc/uptime');

let url;
const ubus = async (session, object, method, args = {}) => {
  const reply = await (await fetch(`${url}/ubus`, {
    method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'call', params: [session, object, method, args] }),
  })).json();
  return reply.error ? { denied: reply.error.code } : { status: reply.result[0], ...reply.result[1] };
};
const family = (method, args, session = NOBODY) => ubus(session, 'family', method, args);
const login = async (password, username = 'parent') => (await ubus(NOBODY, 'session', 'login', { username, password }));

const boot = async () => {
  try { docker('rm', '-f', NAME); } catch { /* Not there yet. */ }
  docker('run', '-d', '--name', NAME, '-p', '127.0.0.1::80', 'family-router', 'sh', '/start.sh');
  url = `http://${docker('port', NAME, '80')}`;
  for (let i = 0; i < 100; i++) {
    try { await fetch(url); return; } catch { await sleep(100); }
  }
  throw new Error(docker('logs', NAME));
};
after(() => { docker('rm', '-f', NAME); });

const SETUP = {
  code: 'ABCD-2345', home: "Mökki's $(reboot) `x` \"2\"", home_key: "old 'pass' $HOME \\ word",
  adult: 'Aikuiset', adult_key: 'grown-ups only', password: 'page "pass" $1',
};

describe('before setup', () => {
  before(boot);
  beforeEach(() => { sh('rm -f /tmp/fdb /tmp/other-router'); });

  it('offers no Wi-Fi, no root login and no way in from Home', () => {
    const wifi = sh("uci show wireless | grep '=wifi-iface'").split('\n');
    assert.equal(wifi.length, 8);
    for (const line of wifi) assert.equal(uci(`${line.split('=')[0]}.disabled`), '1', line);
    assert.equal(uci('rpcd.@login[0]'), '');
    assert.equal(uci('firewall.@zone[0].input'), 'REJECT');
    assert.equal(uci('firewall.setup_cable.enabled'), '0');
    assert.equal(uci('dropbear.@dropbear[0].enable'), '0');
    assert.match(sh('grep ^root: /etc/shadow'), /^root:[!*]/);
  });

  it('refuses the right code until the button is pressed', async () => {
    assert.deepEqual(await family('info'), { status: 0, paired: false, window: 0 });
    assert.equal((await family('setup', SETUP)).error, 'closed');
  });

  it('opens the setup Wi-Fi with the button, and closes it by itself', async () => {
    press('WINDOW=2');
    assert.equal(uci('wireless.family_setup_radio0.disabled'), '0');
    assert.equal(uci('wireless.family_home_radio0.disabled'), '1');
    assert.ok((await family('info')).window > 0);
    await sleep(3500);
    assert.equal(uci('wireless.family_setup_radio0.disabled'), '1');
    assert.equal((await family('setup', SETUP)).error, 'closed');
  });

  it('keeps the window open when the button is pressed again', async () => {
    press('WINDOW=2');
    press();
    await sleep(3500);
    assert.equal(uci('wireless.family_setup_radio0.disabled'), '0');
    assert.ok((await family('info')).window > 500);
  });

  it('allows a cable only to one computer and to no other router', () => {
    const own = '02:00:00:00:00:01 dev lan1 master br-lan permanent\n';
    const press1 = (fdb) => { sh(`printf '${own}${fdb}' >/tmp/fdb`); press(); return uci('firewall.setup_cable.enabled'); };
    assert.equal(press1(''), '0');
    assert.equal(press1('aa:00:00:00:00:01 dev lan1 master br-lan\n'), '1');
    assert.equal(press1('aa:00:00:00:00:01 dev lan1 master br-lan\nbb:00:00:00:00:01 dev lan1 master br-lan\n'), '0');
    sh('touch /tmp/other-router');
    assert.equal(press1('aa:00:00:00:00:01 dev lan1 master br-lan\n'), '0');
  });

  it('refuses settings that would not work or that mix up the networks', async () => {
    press();
    for (const [change, error] of [
      [{ home: '' }, 'name'], [{ home: 'x'.repeat(33) }, 'name'], [{ home: 'ö'.repeat(17) }, 'name'], [{ adult: 'a\nb' }, 'name'],
      [{ home_key: 'short' }, 'wifi_password'], [{ adult_key: 'päässsanaa' }, 'wifi_password'], [{ home_key: 'x'.repeat(64) }, 'wifi_password'],
      [{ adult: SETUP.home }, 'same'], [{ adult_key: SETUP.home_key }, 'same'], [{ password: SETUP.adult_key }, 'same'],
      [{ password: 'a\nlonger one' }, 'password'],
    ]) assert.equal((await family('setup', { ...SETUP, ...change })).error, error, JSON.stringify(change));
    assert.equal((await family('info')).paired, false);
  });

  it('closes after five wrong codes, even when they arrive together', async () => {
    press();
    const answers = await Promise.all(Array.from({ length: 5 }, (_, i) => family('setup', { ...SETUP, code: `ABCD-234${i + 6}` })));
    assert.deepEqual(answers.map(({ error }) => error).sort(), ['code', 'code', 'code', 'code', 'tries']);
    assert.equal((await family('setup', SETUP)).error, 'closed');
    assert.equal(uci('wireless.family_setup_radio0.disabled'), '1');
  });

  it('leads every address to the setup page', async () => {
    // Phones ask for such an address to see if a Wi-Fi wants them to open a page.
    assert.match(await (await fetch(`${url}/hotspot-detect.html`)).text(), /<main id="app"/);
  });

  it('gives strangers nothing else', async () => {
    for (const method of ['state', 'pause', 'bedtime', 'guest', 'always_on']) {
      assert.equal((await family(method, {})).denied, -32002, method);
    }
    assert.equal((await ubus(NOBODY, 'uci', 'get', { config: 'wireless' })).denied, -32002);
  });
});

describe('setup', () => {
  before(boot);

  it('turns the card into two networks and one login', async () => {
    press();
    assert.deepEqual(await family('setup', { ...SETUP, code: ' abcd2345 ' }), { status: 0, ok: true });
    for (const radio of ['radio0', 'radio1']) {
      const at = (network, option) => uci(`wireless.family_${network}_${radio}.${option}`);
      assert.deepEqual(['ssid', 'key', 'network', 'disabled'].map((o) => at('home', o)), [SETUP.home, SETUP.home_key, 'lan', '0']);
      assert.deepEqual(['ssid', 'key', 'network', 'disabled'].map((o) => at('adult', o)), [SETUP.adult, SETUP.adult_key, 'adult', '0']);
      assert.equal(at('setup', 'disabled'), '1');
      assert.equal(at('guest', 'disabled'), '1');
      assert.match(at('guest', 'key'), /^[a-z2-9]{12}$/);
    }
    assert.equal(uci('dhcp.@dnsmasq[0].address'), '');
    assert.equal(uci('firewall.setup_cable.enabled'), '0');
    assert.equal(uci('firewall.@zone[0].input'), 'REJECT');
    await sleep(2500);
    assert.match(sh('cat /tmp/reloads'), /reload\nreload/);
  });

  it('works only once', async () => {
    assert.deepEqual(await family('info'), { status: 0, paired: true });
    assert.equal((await family('setup', SETUP)).error, 'paired');
  });

  it('knows the password, and nobody else', async () => {
    assert.equal((await login('wrong password')).status, 6);
    assert.equal((await login('')).status, 6);
    assert.equal((await login('', 'root')).status, 6);
    assert.match((await login(SETUP.password)).ubus_rpc_session, /^[0-9a-f]{32}$/);
  });
});

describe('a parent', () => {
  let session;
  const call = (method, args) => family(method, args, session);
  const rule = (name) => ['enabled', 'src_mac', 'start_time', 'stop_time'].map((o) => uci(`firewall.${name}.${o}`));
  before(async () => {
    await boot();
    press();
    await family('setup', SETUP);
    session = (await login(SETUP.password)).ubus_rpc_session;
  });

  it('cannot reach anything but the family features', async () => {
    for (const [object, method, args] of [
      ['uci', 'get', { config: 'wireless' }], ['uci', 'set', { config: 'firewall', section: 'x', values: {} }],
      ['uci', 'apply', {}], ['session', 'grant', { ubus_rpc_session: session, scope: 'ubus', objects: [['*', '*']] }],
    ]) assert.equal((await ubus(session, object, method, args)).denied, -32002, `${object} ${method}`);
  });

  it('sees Home devices, whatever they call themselves', async () => {
    sh(`printf '%s\\n' '1 AA:00:00:00:00:01 192.168.71.20 <b>"TV"</b> *' '1 aa:00:00:00:00:02 192.168.71.21 * *' '1 aa:00:00:00:00:03 192.168.72.20 Mum *' >/tmp/dhcp.leases`);
    const state = await call('state');
    assert.deepEqual(state.devices, [{ mac: 'AA:00:00:00:00:01', name: '<b>"TV"</b>' }, { mac: 'aa:00:00:00:00:02', name: '' }]);
    assert.equal(state.home, SETUP.home);
    assert.deepEqual(state.bedtime, { on: false, start: '', stop: '' });
  });

  it('pauses Home until it is resumed', async () => {
    assert.equal((await call('pause', { minutes: 30 })).ok, true);
    for (const name of ['home_pause', 'cut_home_pause']) assert.equal(rule(name)[0], '1');
    const { pause } = await call('state');
    assert.ok(pause > 1790 && pause <= 1800, String(pause));
    await call('pause', { minutes: 0 });
    assert.equal(rule('home_pause')[0], '0');
    assert.equal((await call('state')).pause, 0);
    assert.equal((await call('pause', { minutes: -5 })).error, 'minutes');
  });

  it('gets the internet back when a pause runs out', () => {
    press();
    assert.equal(rule('home_pause')[0], '1');
    const end = Number(now()) - 1;
    sh(`echo ${end} >/tmp/family/pause; /usr/libexec/family-router pause_expire 5`);
    assert.equal(rule('home_pause')[0], '1', 'an older timer must not end it');
    sh(`/usr/libexec/family-router pause_expire ${end}`);
    assert.equal(rule('home_pause')[0], '0');
  });

  it('pauses and resumes with the button', () => {
    press();
    assert.equal(rule('home_pause')[0], '1');
    press();
    assert.equal(rule('home_pause')[0], '0');
    assert.equal(uci('wireless.family_setup_radio0.disabled'), '1');
  });

  it('ends a pause at a restart, but keeps the bedtime', async () => {
    await call('bedtime', { on: true, start: '21:00', stop: '07:00' });
    press();
    sh('/usr/libexec/family-router boot');
    assert.equal(rule('home_pause')[0], '0');
    assert.equal(rule('home_bedtime')[0], '1');
  });

  it('sets a bedtime that leaves out what stays on', async () => {
    assert.equal((await call('always_on', { macs: ['AA:00:00:00:00:01', 'aa:00:00:00:00:02'] })).ok, true);
    assert.equal((await call('bedtime', { on: true, start: '20:30', stop: '06:45' })).ok, true);
    const except = '!aa:00:00:00:00:01 !aa:00:00:00:00:02';
    for (const name of ['home_bedtime', 'cut_home_bedtime']) assert.deepEqual(rule(name), ['1', except, '20:30', '06:45']);
    assert.equal(rule('home_pause')[1], except);
    assert.deepEqual((await call('state')).always_on, ['aa:00:00:00:00:01', 'aa:00:00:00:00:02']);
    await call('always_on', { macs: [] });
    assert.equal(rule('home_bedtime')[1], '');
    await call('bedtime', { on: false, start: '20:30', stop: '06:45' });
    assert.equal(rule('home_bedtime')[0], '0');
  });

  it('cannot save nonsense', async () => {
    for (const [start, stop] of [['24:00', '07:00'], ['21:00', '21:00'], ['', '07:00'], ['9:00', '10:00']]) {
      assert.equal((await call('bedtime', { on: true, start, stop })).error, 'time');
    }
    for (const mac of ['x', 'aa:00:00:00:00:01 bb', '!aa:00:00:00:00:01', 'aa:00:00:00:00:01\nbb']) {
      assert.equal((await call('always_on', { macs: [mac] })).error, 'mac', mac);
    }
  });

  it('switches the guest Wi-Fi', async () => {
    await call('guest', { on: true });
    const { guest } = await call('state');
    assert.equal(guest.on, true);
    assert.equal(guest.name, 'Aikuiset Guest');
    assert.equal(uci('wireless.family_guest_radio1.disabled'), '0');
    await call('guest', { on: false });
    assert.equal(uci('wireless.family_guest_radio1.disabled'), '1');
  });
});
