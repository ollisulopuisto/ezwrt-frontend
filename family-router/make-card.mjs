// Makes the secrets of one router: a file for its firmware, and the card to print.
//   node family-router/make-card.mjs [output folder] [country, such as FI]
import { randomInt } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import qrcode from 'qrcode-generator';

// Without characters that look alike.
const CAPITALS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const pick = (length, from) => Array.from({ length }, () => from[randomInt(from.length)]).join('');

export const newCard = () => ({
  name: `Setup-${pick(4, CAPITALS)}`,
  password: pick(16, CAPITALS.toLowerCase()),
  code: `${pick(4, CAPITALS)}-${pick(4, CAPITALS)}`,
});

export const cardFile = ({ name, password, code }, country) => `SETUP_NAME='${name}'
SETUP_PASSWORD='${password}'
SETUP_CODE='${code}'
COUNTRY='${country}'
TIMEZONE='EET-2EEST,M3.5.0/3,M10.5.0/4'
ZONENAME='Europe/Helsinki'
`;

export const wifiQr = ({ name, password }) => `WIFI:T:WPA;S:${name};P:${password};;`;

export const cardPage = (card) => {
  const qr = qrcode(0, 'M');
  qr.addData(wifiQr(card));
  qr.make();
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>${card.name}</title>
<style>body{font:14px/1.45 system-ui,sans-serif;margin:0}main{width:128mm;margin:8mm;padding:7mm;border:1px solid #999;border-radius:4mm;box-sizing:border-box}
h1{font-size:20px;margin:0 0 2mm}svg{width:34mm;height:34mm;float:right;margin-left:5mm}b{font:700 15px ui-monospace,monospace}ol{padding-left:5mm}</style>
<main>${qr.createSvgTag({ scalable: true, margin: 2 })}<h1>Set up your Wi-Fi</h1>
<ol><li>Plug in the router and wait two minutes.</li>
<li>Press its <strong>WPS</strong> button once.</li>
<li>Scan the code, or join the Wi-Fi <b>${card.name}</b><br>with the password <b>${card.password}</b></li>
<li>Open <b>http://192.168.70.1</b> if nothing opens by itself.</li>
<li>Type the code <b>${card.code}</b></li></ol>
<p>With a cable: plug it straight into your computer, then press the button.</p>
<p><strong>Keep this card, but not by the router.</strong> Anyone who has it and can press the router's reset button can take the router over. You need it if you ever reset the router.</p></main></html>`;
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [folder = 'cards', country = 'FI'] = process.argv.slice(2);
  if (!/^[A-Z]{2}$/.test(country)) throw new Error('The country is two capital letters, such as FI.');
  const card = newCard();
  const out = join(folder, card.name);
  mkdirSync(join(out, 'files/etc/family'), { recursive: true, mode: 0o700 });
  writeFileSync(join(out, 'files/etc/family/card'), cardFile(card, country), { mode: 0o600, flag: 'wx' });
  writeFileSync(join(out, 'card.html'), cardPage(card), { mode: 0o600, flag: 'wx' });
  console.log(`Made ${out}. Print card.html, then delete the folder once the router is flashed.`);
}
