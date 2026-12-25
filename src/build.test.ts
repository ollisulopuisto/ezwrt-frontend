import { build } from 'vite';
import { describe, expect, it } from 'vitest';

/** What a router or phone gets to serve, built as `npm run build` does. */
describe('the built page', async () => {
  const { output } = await build({ logLevel: 'silent', build: { write: false } }) as unknown as {
    output: { fileName: string; source?: string }[];
  };
  const html = String(output.find(({ fileName }) => fileName === 'index.html')!.source).replaceAll('&#39;', "'");
  const policy = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)![1].split('; ');

  it('runs only its own files', () => {
    expect(policy).toEqual(expect.arrayContaining([
      "default-src 'none'", "script-src 'self'", "style-src 'self'", "img-src 'self' data:",
      "connect-src 'self' http: https:", "base-uri 'none'", "form-action 'none'",
    ]));
    expect(policy.join()).not.toMatch(/unsafe|\*/);
    expect(html).not.toMatch(/<script>|<style|style=/);
  });

  it('finds them from /ezwrt/ on the router as well as from / in the apps', () => {
    const links = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((match) => match[1]);
    expect(links.length).toBeGreaterThanOrEqual(3);
    expect(links.filter((link) => !link.startsWith('./'))).toEqual([]);
  });
});
