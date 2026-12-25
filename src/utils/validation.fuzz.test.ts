import { describe, it, expect } from 'vitest';
import { ubusUrl } from '../store/connection';
import { isValidRouterEndpoint } from './validation';

/**
 * The address decides where the router password goes. Whatever gets through
 * must lead to exactly the host and port that were typed, and nowhere else.
 */

const seededRandom = (seed: number) => () => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
};

const PIECES = [
  '192', '168', '1', '0', '0x7f', '01', '999', 'router', 'openwrt', 'lan', 'xn--', 'a_b', '-', 'ö',
  '.', '.', '.', '.', ':', ':80', ':3001', '/', '//', '\\', '@', '?', '#', '%2e', ' ', '\t', '\r\n', '\0',
  'https://', 'http://', 'javascript:', '[::1]',
];

describe('isValidRouterEndpoint fuzz', () => {
  it.each([1, 42, 999])('only lets through what leads to the typed host, seed %i', (seed) => {
    const random = seededRandom(seed);
    let accepted = 0;
    for (let i = 0; i < 20000; i++) {
      const input = Array.from({ length: 1 + Math.floor(random() * 6) }, () => PIECES[Math.floor(random() * PIECES.length)]).join('');
      if (!isValidRouterEndpoint(input)) continue;
      accepted++;
      const scheme = input.startsWith('https://') ? 'https:' : 'http:';
      const url = new URL(ubusUrl(input));
      expect(url.href, input).toBe(new URL(`${scheme}//${input.replace('https://', '')}/ubus`).href);
      expect(url.protocol, input).toBe(scheme);
      expect(url.hostname, input).toBe(input.replace('https://', '').split(':')[0]);
      expect(url.username + url.password + url.search + url.hash, input).toBe('');
    }
    expect(accepted).toBeGreaterThan(100);
  });
});
