import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/server/app';
import { GitHubClient } from '../src/server/github';
import { MAX_TRAFFIC_REPOS, getPushableRepos } from '../src/server/metrics/accounts';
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

describe("an organization's traffic ranking", () => {
  it('reads only its original repositories you can push to, and not hundreds', async () => {
    const repo = (n: number, push: boolean, fork = false) => ({
      id: n,
      name: `r${n}`,
      full_name: `acme/r${n}`,
      owner: { login: 'acme', avatar_url: '' },
      description: null,
      private: false,
      fork,
      archived: false,
      stargazers_count: 0,
      forks_count: 0,
      watchers_count: 0,
      open_issues_count: 0,
      language: null,
      pushed_at: null,
      created_at: '2020-01-01T00:00:00Z',
      html_url: '',
      default_branch: 'main',
      license: null,
      homepage: null,
      size: 0,
      permissions: { push },
    });
    const all = [
      repo(1, true),
      repo(2, false),
      repo(3, true, true),
      ...Array.from({ length: 150 }, (_, i) => repo(10 + i, true)),
    ];
    const fetchImpl = (async () => Response.json(all)) as typeof fetch;
    const repos = await getPushableRepos(new GitHubClient('token', fetchImpl), 'acme');
    expect(repos[0]?.fullName).toBe('acme/r1');
    expect(repos.some((r) => r.fullName === 'acme/r2' || r.fullName === 'acme/r3')).toBe(false);
    expect(repos).toHaveLength(MAX_TRAFFIC_REPOS);
  });
});
