import fs from 'node:fs';
import { describe, expect, it } from 'vitest';

// The guides repeat the installer's ACL for manual setup. An outdated copy once
// granted read access to the network config, and with it the WireGuard keys.
const read = (file: string) => fs.readFileSync(file, 'utf8');
const installed = JSON.parse(read('scripts/openwrt-install.sh').match(/<< 'EOF'\n([\s\S]*?)\nEOF/)![1]);

describe('rpcd ACL', () => {
  it.each(['README.md', 'README_OPENWRT.md', 'USAGE.md'])('is the same in %s as in the installer', (file) => {
    const block = [...read(file).matchAll(/```json\n([\s\S]*?)\n\s*```/g)].map((m) => m[1]).find((b) => b.includes('"ezwrt"'))!;
    expect(JSON.parse(block)).toEqual(installed);
  });

  it('lets the app write the network config but not read it', () => {
    expect(installed.ezwrt.write.uci).toContain('network');
    expect(installed.ezwrt.read.uci).not.toContain('network');
  });
});
