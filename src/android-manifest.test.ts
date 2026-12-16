import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// The app stores the router password in WebView localStorage
// (src/store/useStore.ts: routerPass). Android backup / device transfer
// must not copy that storage off the device.
const manifestPath = path.join(
  process.cwd(),
  'android/app/src/main/AndroidManifest.xml',
);
const rulesPath = path.join(
  process.cwd(),
  'android/app/src/main/res/xml/data_extraction_rules.xml',
);

describe('AndroidManifest backup posture', () => {
  it('disables Android backup', () => {
    const manifest = fs.readFileSync(manifestPath, 'utf8');
    expect(manifest).toContain('android:allowBackup="false"');
    expect(manifest).not.toContain('android:allowBackup="true"');
  });

  it('references data extraction rules excluding all domains', () => {
    const manifest = fs.readFileSync(manifestPath, 'utf8');
    expect(manifest).toContain(
      'android:dataExtractionRules="@xml/data_extraction_rules"',
    );
    const rules = fs.readFileSync(rulesPath, 'utf8');
    for (const section of ['cloud-backup', 'device-transfer']) {
      const match = rules.match(
        new RegExp(`<${section}>([\\s\\S]*?)</${section}>`),
      );
      expect(match, section).not.toBeNull();
      for (const domain of [
        'root',
        'file',
        'database',
        'sharedpref',
        'external',
      ]) {
        expect(match?.[1]).toContain(`<exclude domain="${domain}" path="."/>`);
      }
    }
  });
});
