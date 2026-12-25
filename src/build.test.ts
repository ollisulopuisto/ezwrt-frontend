import { Window } from 'happy-dom';
import { build } from 'vite';
import { describe, expect, it } from 'vitest';

/** What a router or phone gets to serve, built as `npm run build` does. */
describe('the built page', async () => {
  const { output } = await build({ logLevel: 'silent', build: { write: false } }) as unknown as {
    output: { fileName: string; source?: string }[];
  };
  const html = String(output.find(({ fileName }) => fileName === 'index.html')!.source);
  const page = new new Window().DOMParser().parseFromString(html, 'text/html');
  const all = (selector: string) => [...page.querySelectorAll(selector)];

  it('runs only its own files', () => {
    const policy = page.querySelector('meta[http-equiv="Content-Security-Policy"]')!.getAttribute('content')!;
    expect(policy.split('; ')).toEqual(expect.arrayContaining([
      "default-src 'none'", "script-src 'self'", "style-src 'self'", "img-src 'self' data:",
      "connect-src 'self' http: https:", "base-uri 'none'", "form-action 'none'",
    ]));
    expect(policy).not.toMatch(/unsafe|\*/);
  });

  it('holds nothing inline, which that policy would block', () => {
    expect(all('script').length).toBeGreaterThan(0);
    expect(all('script:not([src]), style, [style]')).toEqual([]);
    expect(all('script').map((script) => script.textContent).join('')).toBe('');
  });

  it('finds its files from /ezwrt/ on the router as well as from / in the apps', () => {
    const links = all('[src], [href]').map((element) => element.getAttribute('src') ?? element.getAttribute('href')!);
    expect(links.length).toBeGreaterThanOrEqual(3);
    expect(links.filter((link) => !link.startsWith('./'))).toEqual([]);
  });
});
