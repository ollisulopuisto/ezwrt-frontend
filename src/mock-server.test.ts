import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

import app from '../mock-server/index.cjs';

let server: http.Server;
let port: number;

const postJson = (body: unknown): Promise<{ statusCode: number; body: string }> => {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        method: 'POST',
        port,
        host: '127.0.0.1',
        path: '/ubus',
        headers: { 'Content-Type': 'application/json' },
      },
      (res) => {
        res.setEncoding('utf8');
        let data = '';
        res.on('data', (chunk: string) => {
          data += chunk;
        });
        res.on('end', () => {
          resolve({ statusCode: res.statusCode ?? 0, body: data });
        });
      },
    );
    req.on('error', reject);
    req.write(JSON.stringify(body));
    req.end();
  });
};

describe('mock-server ubus logging', () => {
  beforeEach(async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    server = http.createServer(app);
    port = await new Promise<number>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        resolve((server.address() as AddressInfo).port);
      });
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    return new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) reject(error);
        else resolve();
      });
    });
  });

  const call = (object: string, args: object) =>
    postJson({ jsonrpc: '2.0', id: 1, method: 'call', params: ['0'.repeat(32), object, 'login', args] });

  it('does not interpolate externally-controlled names into the log format string', async () => {
    const log = vi.mocked(console.log);
    // CodeQL: js/tainted-format-string.
    await call('session %s %j', {});

    expect(log).toHaveBeenCalledTimes(1);
    // The format string stays static; the tainted value is a separate argument.
    expect(log.mock.calls[0].slice(0, 2)).toEqual(['[ubus]', 'session %s %j']);
  });

  it('cannot be made to modify Object.prototype', async () => {
    const { result } = JSON.parse((await call('session', { username: 'root', password: 'admin' })).body);
    // Written out: a literal { __proto__ } would set the prototype instead.
    const args = JSON.parse('{"config":"firewall","section":"__proto__","values":{"polluted":"yes"}}');
    const reply = await postJson({
      jsonrpc: '2.0', id: 1, method: 'call', params: [result[1].ubus_rpc_session, 'uci', 'set', args],
    });
    expect(JSON.parse(reply.body).result).toEqual([2]);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('never logs credentials', async () => {
    await call('session', { username: 'root', password: 'hunter2' });
    expect(JSON.stringify(vi.mocked(console.log).mock.calls)).not.toContain('hunter2');
  });
});

describe('index.html security headers', () => {
  it('verifies that index.html specifies a restrictive Content-Security-Policy', () => {
    const htmlPath = path.resolve(__dirname, '../index.html');
    const htmlContent = fs.readFileSync(htmlPath, 'utf8');

    expect(htmlContent).toContain('http-equiv="Content-Security-Policy"');
    expect(htmlContent).toMatch(/default-src\s+'self'/);
    expect(htmlContent).toMatch(/script-src\s+'self'/);
    expect(htmlContent).toMatch(/img-src\s+'self'\s+data:/);
    expect(htmlContent).toMatch(/connect-src\s+'self'\s+http:\s+https:\s+ws:\s+wss:/);
  });
});
