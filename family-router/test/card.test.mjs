import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { it } from 'node:test';
import { cardFile, cardPage, newCard, wifiQr } from '../make-card.mjs';

it('makes a different, typeable card every time', () => {
  const cards = Array.from({ length: 500 }, newCard);
  for (const card of cards) {
    assert.match(card.name, /^Setup-[A-HJKMNP-Z2-9]{4}$/);
    assert.match(card.password, /^[a-hjkmnp-z2-9]{16}$/);
    assert.match(card.code, /^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/);
  }
  assert.equal(new Set(cards.map(({ password }) => password)).size, 500);
});

it('gives the router what is printed on the card', () => {
  const card = newCard();
  const read = execFileSync('sh', ['-c', `${cardFile(card, 'FI')}\nprintf '%s|' "$SETUP_NAME" "$SETUP_PASSWORD" "$SETUP_CODE" "$COUNTRY"`], { encoding: 'utf8' });
  assert.equal(read, `${card.name}|${card.password}|${card.code}|FI|`);
  for (const value of Object.values(card)) assert.ok(cardPage(card).includes(value));
  assert.equal(wifiQr(card), `WIFI:T:WPA;S:${card.name};P:${card.password};;`);
});
