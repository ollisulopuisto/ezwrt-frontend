// Part of build-image.sh: copies the update image and writes the note that
// routers of this model look for (see files/usr/libexec/family-update).
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const note = ({ profile, board, version, released, bytes }) => {
  const boards = board ? [board] : profile.supported_devices;
  const image = profile.images.find(({ type, filesystem }) => type === 'sysupgrade' && filesystem !== 'initramfs')
    ?? profile.images.find(({ type, filesystem }) => type === 'combined' && filesystem === 'squashfs');
  if (!boards?.length || !image) throw new Error('This profile has no image that a running router can install.');
  const data = bytes(image.name);
  const name = `${version}-${image.name}`;
  // OpenWrt lists the name that the router itself uses first.
  return {
    file: `${boards[0].replace(/[^A-Za-z0-9-]/g, '_')}.json`, image: name, data,
    json: { board: boards[0], version, released, image: name, size: data.length, sha256: createHash('sha256').update(data).digest('hex') },
  };
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [from, to] = process.argv.slice(2);
  const { VERSION, BOARD, PROFILE, RELEASED } = process.env;
  const { profiles } = JSON.parse(readFileSync(join(from, 'profiles.json'), 'utf8'));
  const made = note({
    profile: profiles[PROFILE], board: BOARD, version: Number(VERSION), released: Number(RELEASED || Math.floor(Date.now() / 1000)),
    bytes: (name) => readFileSync(join(from, name)),
  });
  // Only what this script made before: the previous version.
  for (const old of readdirSync(to)) if (/^\d+-openwrt-.*|\.json(\.sig)?$/.test(old)) rmSync(join(to, old));
  writeFileSync(join(to, made.image), made.data);
  writeFileSync(join(to, made.file), `${JSON.stringify(made.json)}\n`);
}
