// The life of a family router on real OpenWrt: sh family-router/test/openwrt/run.sh
// Each test goes on where the one before it stopped.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { after, before, it } from 'node:test';
import { startRouter } from './vm.mjs';

const { DISK, RELEASES, PORT = '9999' } = process.env;
const NOBODY = '0'.repeat(32);
const SETUP = {
  code: 'ABCD-2345', home: "Mökki's \"2\"", home_key: 'old password', adult: 'Aikuiset', adult_key: 'grown-ups only', password: 'page password',
};
let router, boot, spoil = false, asked = [];

const files = new Map(readdirSync(RELEASES).map((name) => [`/${name}`, readFileSync(join(RELEASES, name))]));
files.set('/wildcard/light-onlydomains.txt', '# Test\nads.example.com\n');
const web = createServer((request, response) => {
  asked.push(request.url);
  const file = files.get(request.url);
  if (!file) return response.writeHead(404).end();
  // One changed letter in the note.
  response.end(spoil && request.url.endsWith('.json') ? file.toString().replace('"size":', '"Size":') : file);
});

const ubus = async (session, object, method, args = {}) => {
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'call', params: [session, object, method, args] });
  const reply = await router.sh(`cat >/tmp/body <<'END'\n${body}\nEND\nuclient-fetch -q -O - --post-file=/tmp/body http://127.0.0.1/ubus`);
  const { error, result } = JSON.parse(reply);
  return error ? { denied: error.code } : { status: result[0], ...result[1] };
};
const setup = () => ubus(NOBODY, 'family', 'setup', SETUP);
const press = () => router.sh('ACTION=released; . /etc/rc.button/wps');
const login = async () => (await ubus(NOBODY, 'session', 'login', { username: 'parent', password: SETUP.password })).ubus_rpc_session;
const networks = async () => (await router.sh("iwinfo | sed -n 's/.*ESSID: \"\\(.*\\)\"$/\\1/p' | sort -u")).split('\n').filter(Boolean);
const blocked = async (name) => /NXDOMAIN/.test(await router.sh(`nslookup ${name} 127.0.0.1`));

before(async () => {
  await new Promise((done) => { web.listen(8099, '127.0.0.1', done); });
  router = startRouter(DISK, PORT);
  boot = await router.booted();
});
after(() => { router.off(); web.close(); });

it('is closed when it first starts', async () => {
  assert.deepEqual(await networks(), []);
  assert.equal((await setup()).error, 'closed');
  assert.match(await router.sh('grep ^root: /etc/shadow'), /^root:!/);
  assert.equal(await router.sh('pidof dropbear'), '');
assert.doesNotMatch(await router.sh('fw4 check 2>&1 | grep -v "is disabled, ignoring"'), /\[!\]|error/i);
});

it('finds radios that appear late', async () => {
  await router.until(async () => (await router.sh("uci show wireless | grep -c '=wifi-iface'")) === '8', 30, 'the networks');
  assert.equal(await router.sh("uci show wireless | grep -c \"disabled='1'\""), '8');
  assert.match(await router.sh("logread | sed -n '/init complete/,$p'"), /mac80211_hwsim: initializing/); // Late indeed.
});

it('sends out the setup Wi-Fi after the button', async () => {
  await press();
  await router.until(async () => (await networks()).join() === 'Setup-TEST', 60, 'the setup Wi-Fi');
});

it('sends out the family’s own Wi-Fi after setup', async () => {
  assert.deepEqual(await setup(), { status: 0, ok: true });
  await router.until(async () => (await networks()).join() === [SETUP.adult, SETUP.home].join(), 60, 'both networks');
});

it('blocks ads by itself, until a parent says no', async () => {
  let session = await login();
  const state = () => ubus(session, 'family', 'state');
  const { ads } = await router.until(async () => { const s = await state(); return s.ads.status === 'ok' && s; }, 120, 'the list');
  assert.equal(ads.on, true);
  assert.ok(ads.count >= 1);
  assert.equal(await blocked('ads.example.com'), true);
  assert.equal(await blocked('router'), false);
  assert.match(await router.sh('nft list ruleset'), /redirect to :53 comment "!fw4: dns_lan"/);

  assert.equal((await ubus(session, 'family', 'ads', { on: false })).ok, true);
  await router.until(async () => !(await router.sh('grep -r ads.example.com /tmp/dnsmasq*.d || true')), 60, 'no more blocking');
  await router.until(async () => !(await router.sh('nft list ruleset')).includes('dns_lan'), 30, 'no more leading back');
  await ubus(session, 'family', 'ads', { on: true });
  await router.until(async () => (await state()).ads.status === 'ok', 120, 'blocking again');
});

it('refuses an update that the seller did not sign', async () => {
  spoil = true;
  await router.sh('/usr/libexec/family-update night', 120);
  spoil = false;
  assert.match(await router.sh('cat /tmp/family/update'), /^error /);
  assert.equal(await router.sh('cat /usr/share/family-router/version'), '1');
});

it('installs an update by itself and keeps everything', async () => {
  asked = [];
  // As cron starts it. The router restarts during this.
  assert.match(await router.sh('cat /etc/crontabs/root'), /^\d+ [34] \* \* \* \/usr\/libexec\/family-update night$/m);
  await router.sh('/usr/libexec/family-update night >/dev/null 2>&1 </dev/null &', 10);
  boot = await router.booted(boot);
  assert.equal(await router.sh('cat /usr/share/family-router/version'), '2');
  assert.deepEqual(asked.slice(0, 3).map((url) => url.replace(/.*(\.json|\.sig|\.gz)$/, '$1')), ['.json', '.sig', '.gz']);

  await router.until(async () => (await networks()).join() === [SETUP.adult, SETUP.home].join(), 90, 'both networks');
  assert.equal((await setup()).error, 'paired');
  const session = await login();
  assert.match(session, /^[0-9a-f]{32}$/);
  const state = await router.until(async () => { const s = await ubus(session, 'family', 'state'); return s.ads.status === 'ok' && s; }, 120, 'the list');
  assert.equal(state.update.version, '2');
  assert.equal(await blocked('router'), false);
  assert.match(await router.sh('grep ^root: /etc/shadow; pidof dropbear'), /^root:!.*$/);
  assert.equal((await ubus(session, 'uci', 'get', { config: 'wireless' })).denied, -32002);
});

it('has nothing more to install', async () => {
  await router.sh('/usr/libexec/family-update night', 120);
  assert.match(await router.sh('cat /tmp/family/update'), /^ok /);
});

it('forgets the family after a reset, but not the card', async () => {
  const card = await router.sh('cat /etc/family/card');
  await router.sh('sh -c "ACTION=released SEEN=6 . /etc/rc.button/reset" >/dev/null 2>&1 </dev/null &', 10);
  boot = await router.booted(boot);
  assert.equal(await router.sh('cat /usr/share/family-router/version'), '2');
  assert.equal(await router.sh('cat /etc/family/card'), card);
  assert.match(await router.sh('ls -l /etc/family/card'), /^-rw-------/);
  assert.equal(await router.sh('ls /sysupgrade.tgz 2>/dev/null'), '');
  assert.equal(await router.sh('grep -c ^parent: /etc/passwd /etc/shadow | grep -v ":0$"'), '');
  assert.equal(await router.sh(`grep -rl '${SETUP.home_key}\\|${SETUP.adult_key}' /etc /overlay/upper 2>/dev/null`), '');
  assert.match(await router.sh('grep ^root: /etc/shadow'), /^root:!/);
  assert.deepEqual(await networks(), []);
  assert.equal((await setup()).error, 'closed');
});

it('can be set up again with the same card', async () => {
  await press();
  assert.equal((await setup()).ok, true);
  await router.until(async () => (await networks()).join() === [SETUP.adult, SETUP.home].join(), 60, 'both networks');
});
