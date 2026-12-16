import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/server/app';
import { ConfigStore } from '../src/server/store';

describe('whose work the home page is about', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'gitmetrics-home-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('is kept per account, none until chosen', () => {
    const config = new ConfigStore(dir);
    expect(config.homeFor('Octo')).toBeNull();
    config.setHome('Octo', 'acme');
    config.setHome('jane', 'jane');
    expect(config.homeFor('octo')).toBe('acme');
    expect(config.homeFor('JANE')).toBe('jane');
  });

  it('is said with the sign-in, chosen once, changed after, and refuses what is not an account', async () => {
    const fetchImpl = (async (input: string | URL | Request) =>
      new URL(String(input)).pathname === '/user'
        ? Response.json({ login: 'octo', name: 'octo', avatar_url: '', html_url: '', followers: 0 })
        : Response.json({ message: 'Not Found' }, { status: 404 })) as typeof fetch;
    const app = createApp({ dataDir: dir, fetchImpl, ghToken: async () => 'gho_cli', collectTraffic: false });
    const send = (url: string, init: RequestInit = {}) =>
      app.request(url, {
        ...init,
        headers: {
          host: 'localhost:4280',
          'x-gitmetrics': '1',
          'content-type': 'application/json',
          ...init.headers,
        },
      });
    expect((await send('/api/auth/gh', { method: 'POST' })).status).toBe(200);
    const status = async () => (await (await send('/api/auth/status')).json()).home;
    const choose = (focus: unknown) => send('/api/home', { method: 'PUT', body: JSON.stringify({ focus }) });

    // Not chosen yet: the first screen asks.
    expect(await status()).toBeNull();
    expect((await choose('acme')).status).toBe(200);
    expect(await status()).toBe('acme');
    expect((await choose('octo')).status).toBe(200);
    expect(await status()).toBe('octo');

    expect((await choose('not an account')).status).toBe(400);
    expect((await choose(7)).status).toBe(400);
    expect(await status()).toBe('octo');
  });
});
