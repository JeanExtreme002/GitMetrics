import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/server/app';
import { GitHubClient } from '../src/server/github';
import { MAX_TRAFFIC_REPOS, buildPushableRepos, getPushableRepos } from '../src/server/metrics/accounts';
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

  it('lasts a session: signing in again or out lets it go, another account keeps its own', () => {
    const config = new ConfigStore(dir);
    const auth = (login: string) => ({ token: 't', source: 'gh' as const, login, scopes: [], createdAt: '' });
    config.setAuth(auth('octo'));
    config.setHome('octo', 'acme');
    config.setHome('jane', 'jane');
    // Signed in again (any way): asked again.
    config.setAuth(auth('octo'));
    expect(config.homeFor('octo')).toBeNull();
    config.setHome('octo', 'acme');
    // Signed out, or its token refused: the same.
    config.clearAuth();
    expect(config.homeFor('octo')).toBeNull();
    expect(config.homeFor('jane')).toBe('jane');
  });

  it('is said with the sign-in, chosen once, changed after, and refuses what is not an account', async () => {
    const fetchImpl = (async (input: string | URL | Request) => {
      const path = new URL(String(input)).pathname;
      if (path === '/user')
        return Response.json({ login: 'octo', name: 'octo', avatar_url: '', html_url: '', followers: 0 });
      // Your accounts: you, and the acme organization.
      if (path === '/graphql')
        return Response.json({
          data: {
            viewer: {
              login: 'octo',
              avatarUrl: '',
              repositories: { totalCount: 3 },
              organizations: { nodes: [{ login: 'acme', avatarUrl: '', repositories: { totalCount: 5 } }] },
            },
          },
        });
      return Response.json({ message: 'Not Found' }, { status: 404 });
    }) as typeof fetch;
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

    // Not one of yours: refused, as is what isn't an account at all.
    expect((await choose('stranger')).status).toBe(400);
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

describe("an organization's rankings", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'gitmetrics-home-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const setup = (organization: unknown) => {
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = new URL(String(input));
      if (url.pathname === '/user')
        return Response.json({ login: 'octo', name: 'octo', avatar_url: '', html_url: '', followers: 0 });
      if (url.pathname === '/graphql') return Response.json({ data: { organization } });
      return Response.json({ message: 'Not Found' }, { status: 404 });
    }) as typeof fetch;
    const app = createApp({ dataDir: dir, fetchImpl, ghToken: async () => 'gho_cli', collectTraffic: false });
    return (url: string, init: RequestInit = {}) =>
      app.request(url, {
        ...init,
        headers: { host: 'localhost:4280', 'x-gitmetrics': '1', ...init.headers },
      });
  };

  it("ranks its repositories' recent commits", async () => {
    const send = setup({
      repositories: {
        pageInfo: { hasNextPage: false, endCursor: null },
        nodes: [
          {
            name: 'web',
            nameWithOwner: 'acme/web',
            defaultBranchRef: { target: { history: { totalCount: 12 } } },
          },
          {
            name: 'api',
            nameWithOwner: 'acme/api',
            defaultBranchRef: { target: { history: { totalCount: 30 } } },
          },
          // One this sign-in can't read: null beside the rest.
          null,
        ],
      },
    });
    expect((await send('/api/auth/gh', { method: 'POST' })).status).toBe(200);
    const ranking = await (await send('/api/rankings/activity?owner=acme')).json();
    expect(ranking.entries.map((e: { fullName: string; value: number }) => [e.fullName, e.value])).toEqual([
      ['acme/api', 30],
      ['acme/web', 12],
    ]);
  });

  it('says GitHub refused it rather than ranking nothing, and refuses a name that is no account', async () => {
    const send = setup(null);
    expect((await send('/api/auth/gh', { method: 'POST' })).status).toBe(200);
    expect((await send('/api/rankings/activity?owner=acme')).status).toBe(403);
    expect((await send('/api/rankings/activity?owner=not%20an%20account')).status).toBe(400);
  });
});

describe('the repositories read for traffic', () => {
  it('are its originals you can push to, as many as are read', () => {
    const raw = (n: number, push: boolean, fork = false) =>
      ({
        full_name: `acme/r${n}`,
        fork,
        permissions: { push },
        owner: { login: 'acme', avatar_url: '' },
      }) as never;
    const picked = buildPushableRepos([raw(1, true), raw(2, false), raw(3, true, true), raw(4, true)]);
    expect(picked.map((r) => r.fullName)).toEqual(['acme/r1', 'acme/r4']);
  });
});

describe('the home page choice and the session', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'gitmetrics-home-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('is kept while signed in, across a restart, and asked again after signing out or a refused token', async () => {
    let refused = false;
    const fetchImpl = (async (input: string | URL | Request) => {
      const path = new URL(String(input)).pathname;
      if (refused) return Response.json({ message: 'Bad credentials' }, { status: 401 });
      if (path === '/user')
        return Response.json({ login: 'octo', name: 'octo', avatar_url: '', html_url: '', followers: 0 });
      return Response.json({ message: 'Not Found' }, { status: 404 });
    }) as typeof fetch;
    const start = () => {
      const app = createApp({
        dataDir: dir,
        fetchImpl,
        ghToken: async () => 'gho_cli',
        collectTraffic: false,
      });
      return (url: string, init: RequestInit = {}) =>
        app.request(url, {
          ...init,
          headers: {
            host: 'localhost:4280',
            'x-gitmetrics': '1',
            'content-type': 'application/json',
            ...init.headers,
          },
        });
    };
    let send = start();
    const home = async () => (await (await send('/api/auth/status')).json()).home;
    const choose = () => send('/api/home', { method: 'PUT', body: JSON.stringify({ focus: 'octo' }) });

    expect((await send('/api/auth/gh', { method: 'POST' })).status).toBe(200);
    await choose();
    // GitMetrics closed and opened again, still signed in: kept.
    send = start();
    expect(await home()).toBe('octo');

    // Signed out, then in again: asked again.
    await send('/api/auth/logout', { method: 'POST' });
    expect((await send('/api/auth/gh', { method: 'POST' })).status).toBe(200);
    expect(await home()).toBeNull();

    // Its token refused (expired, taken back): signed out, and asked again after signing in.
    await choose();
    refused = true;
    // The first request GitHub refuses signs out.
    expect((await send('/api/owners')).status).toBe(401);
    expect((await (await send('/api/auth/status')).json()).authenticated).toBe(false);
    refused = false;
    expect((await send('/api/auth/gh', { method: 'POST' })).status).toBe(200);
    expect(await home()).toBeNull();
  });
});
