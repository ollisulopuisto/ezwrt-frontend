import { LANGUAGES, TEXT } from './text.js';

const NOBODY = '0'.repeat(32);
const app = document.getElementById('app');
let session = sessionStorage.getItem('session') ?? NOBODY;
let language = localStorage.getItem('language') ?? navigator.languages.map((l) => l.slice(0, 2)).find((l) => l in TEXT);
if (!(language in TEXT)) language = 'en';
let page = '', timer;

const t = (key, value) => (TEXT[language][key] ?? TEXT.en[key]).replace('{0}', value);

/** Names of devices and networks come from strangers: they only ever become text. */
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter(Boolean));
  return node;
};

const ago = (hours = 0) => new Intl.RelativeTimeFormat(language, { numeric: 'auto' })
  .format(...(hours < 24 ? [-hours, 'hour'] : [-Math.round(hours / 24), 'day']));

class Refused extends Error {}
const ubus = async (object, method, args = {}) => {
  let reply;
  try {
    const answer = await fetch('/ubus', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(15000),
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'call', params: [session, object, method, args] }),
    });
    reply = await answer.json();
  } catch { throw new Refused('offline'); }
  if (reply.error?.code === -32002 || reply.result?.[0] === 6) throw new Refused('denied');
  if (reply.result?.[0] !== 0) throw new Refused('other');
  const data = reply.result[1] ?? {};
  if (data.error) throw new Refused(data.error);
  return data;
};
const router = (method, args) => ubus('family', method, args);

const forget = () => { session = NOBODY; sessionStorage.removeItem('session'); };
const say = (key) => t(`e_${key}` in TEXT.en ? `e_${key}` : 'e_other');

const show = (name, ...content) => {
  clearTimeout(timer);
  const moved = page !== name;
  page = name;
  const choice = el('select', { className: 'lang', ariaLabel: t('language') },
    ...Object.entries(LANGUAGES).map(([value, label]) => el('option', { value, selected: value === language }, label)));
  choice.onchange = () => { language = choice.value; localStorage.setItem('language', language); start(); };
  document.documentElement.lang = language;
  app.replaceChildren(choice, ...content);
  if (moved) { const title = app.querySelector('h1'); title.tabIndex = -1; title.focus(); }
};

const field = (name, label, props = {}) =>
  el('label', {}, label, el('input', { name, required: true, autocomplete: 'off', autocapitalize: 'off', spellcheck: false, ...props }));
const check = (name, label, checked, value = '1') =>
  el('label', { className: 'check' }, el('input', { type: 'checkbox', name, value, checked }), label);

/** A form that shows what went wrong, or `saved`, next to its button. */
const form = (submit, action, ...content) => {
  const message = el('p', { role: 'status' });
  const button = el('button', {}, submit);
  const node = el('form', {}, ...content, message, button);
  node.onsubmit = async (event) => {
    event.preventDefault();
    button.disabled = true; message.textContent = ''; message.className = '';
    try {
      await action(new FormData(node));
      message.textContent = t('saved');
    } catch (error) {
      if (error.message === 'denied' && page === 'home') { forget(); return start(); }
      message.className = 'error'; message.textContent = say(error.message);
    } finally { button.disabled = false; }
  };
  return node;
};

const wait = () => {
  show('wait', el('h1', {}, t('press')), el('p', {}, t('pressText')));
  timer = setTimeout(start, 3000);
};

const setup = () => show('setup', el('h1', {}, t('setup')), form(t('finish'), async (data) => {
  const values = Object.fromEntries(data);
  await router('setup', values);
  show('done', el('h1', {}, t('done')), el('section', {}, el('p', {}, t('join', values.adult)),
    el('p', { className: 'key' }, 'http://192.168.72.1')));
},
field('code', t('code'), { placeholder: 'ABCD-2345', autocapitalize: 'characters' }),
el('h2', {}, t('homeTitle')), el('p', { className: 'mute' }, t('homeText')),
field('home', t('name')), field('home_key', t('wifiPassword'), { minLength: 8, maxLength: 63 }),
el('h2', {}, t('adultTitle')), el('p', { className: 'mute' }, t('adultText')),
field('adult', t('name')), field('adult_key', t('wifiPassword'), { minLength: 8, maxLength: 63 }),
el('h2', {}, t('pageTitle')), el('p', { className: 'mute' }, t('pageText')),
field('password', t('pagePassword'), { type: 'password', autocomplete: 'new-password', minLength: 8, maxLength: 63 })));

const signIn = () => show('sign-in', el('h1', {}, t('signIn')), form(t('signIn'), async (data) => {
  let answer;
  try {
    answer = await ubus('session', 'login', { username: 'parent', password: data.get('password') });
  } catch (error) { throw error.message === 'denied' ? new Refused('login') : error; }
  session = answer.ubus_rpc_session;
  sessionStorage.setItem('session', session);
  await home();
}, field('password', t('password'), { type: 'password', autocomplete: 'current-password' })));

const home = async () => {
  const state = await router('state');
  const { bedtime, guest, devices, ads, update } = state;
  const act = (label, plain, method, args) => {
    const button = el('button', { type: 'button', className: plain ? 'plain' : '' }, label);
    button.onclick = async () => {
      button.disabled = true;
      try { await router(method, args); await home(); } catch (error) {
        if (error.message === 'denied') { forget(); return start(); }
        button.disabled = false; button.after(el('p', { className: 'error', role: 'alert' }, say(error.message)));
      }
    };
    return button;
  };
  const known = new Set(devices.map(({ mac }) => mac.toLowerCase()));
  const all = [
    ...devices.map(({ mac, name }) => [mac.toLowerCase(), name || t('unnamed')]),
    ...state.always_on.filter((mac) => !known.has(mac)).map((mac) => [mac, t('away')]),
  ];
  const adsNow = el('p', { className: 'mute' }, ads.on && t(`ads_${ads.status}`, ads.count.toLocaleString(language)));
  const out = el('button', { type: 'button', className: 'plain' }, t('signOut'));
  out.onclick = async () => {
    try { await ubus('session', 'destroy'); } catch { /* It ends by itself. */ }
    forget(); start();
  };
  show('home', el('h1', {}, state.home),
    el('section', {}, el('h2', {}, t('pause')),
      el('p', { className: 'mute' }, state.pause ? t('paused', Math.ceil(state.pause / 60)) : t('pauseText', state.home)),
      state.pause ? act(t('resume'), false, 'pause', { minutes: 0 }) : el('div', { className: 'two' },
        act(t('minutes', 30), false, 'pause', { minutes: 30 }), act(t('minutes', 60), true, 'pause', { minutes: 60 }))),
    form(t('save'), (data) => router('bedtime', { on: data.has('on'), start: data.get('start'), stop: data.get('stop') }),
      el('h2', {}, t('bedtime')), check('on', t('bedtimeOn'), bedtime.on),
      el('div', { className: 'two' }, field('start', t('from'), { type: 'time', value: bedtime.start || '21:00' }),
        field('stop', t('to'), { type: 'time', value: bedtime.stop || '07:00' }))),
    form(t('save'), (data) => router('always_on', { macs: data.getAll('mac') }),
      el('h2', {}, t('always')), el('p', { className: 'mute' }, t(all.length ? 'alwaysText' : 'none')),
      ...all.map(([mac, name]) => check('mac', `${name} (${mac.slice(-5)})`, state.always_on.includes(mac), mac))),
    form(t('save'), (data) => router('guest', { on: data.has('on') }),
      el('h2', {}, t('guest')), el('p', { className: 'mute' }, t('guestText')), check('on', t('guestOn'), guest.on),
      el('p', { className: 'key' }, guest.name), el('p', { className: 'key' }, guest.password)),
    form(t('save'), async (data) => {
      await router('ads', { on: data.has('on') });
      adsNow.textContent = data.has('on') ? t('ads_loading') : '';
    },
      el('h2', {}, t('ads')), el('p', { className: 'mute' }, t('adsText')), check('on', t('adsOn'), ads.on),
      adsNow),
    el('section', {}, el('h2', {}, t('update')),
      el('p', { className: update.status === 'error' || update.status === 'failed' ? 'error' : 'mute' }, t(`update_${update.status}`, ago(update.hours))),
      update.version && el('p', { className: 'mute' }, t('version', update.version))),
    out);
};

async function start() {
  clearTimeout(timer);
  try {
    if (session !== NOBODY) { try { return await home(); } catch (error) { if (error.message !== 'denied') throw error; forget(); } }
    const info = await router('info');
    if (info.paired) signIn();
    else if (info.window) setup();
    else wait();
  } catch (error) {
    show('offline', el('h1', {}, say(error.message)));
    timer = setTimeout(start, 5000);
  }
}
start();
