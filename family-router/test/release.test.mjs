import assert from 'node:assert/strict';
import { test } from 'node:test';
import { note } from '../release-note.mjs';

const images = [
  { type: 'factory', filesystem: 'squashfs', name: 'factory.bin' },
  { type: 'sysupgrade', filesystem: 'squashfs', name: 'sysupgrade.bin' },
];
const release = { version: 26122608, released: 1, bytes: () => Buffer.from('abc') };

test('the note names the image that a running router can install', () => {
  const made = note({ ...release, profile: { supported_devices: ['tplink,archer-c7-v2', 'archer-c7-v2'], images } });
  assert.equal(made.file, 'tplink_archer-c7-v2.json');
  assert.deepEqual(made.json, {
    board: 'tplink,archer-c7-v2', version: 26122608, released: 1, image: '26122608-sysupgrade.bin', size: 3,
    sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  });
});

test('a model without such an image is refused', () => {
  assert.throws(() => note({ ...release, profile: { supported_devices: ['x'], images: images.slice(0, 1) } }));
});
