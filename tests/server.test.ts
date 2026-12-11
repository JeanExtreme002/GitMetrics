import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/server/app';
import { GitHubClient, GitHubError, optional, parseLastPage } from '../src/server/github';
import { ConfigStore, MemoryCache, STALE_FOR } from '../src/server/store';

type Handler = (url: URL, init?: RequestInit) => Response | undefined;

function fakeFetch(handler: Handler): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    return handler(url, init) ?? new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
  }) as typeof fetch;
}

const json = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), {
    status: 200,
    ...init,
    headers: { 'content-type': 'application/json', ...init.headers },
  });

const USER = {
  login: 'octocat',
  name: 'The Octocat',
  avatar_url: '',
  html_url: 'https://github.com/octocat',
  followers: 1,
  following: 2,
  public_repos: 3,
  created_at: '2011-01-25T18:44:36Z',
};

describe('GitHubClient', () => {
  it('parses the last page from a Link header', () => {
    expect(
      parseLastPage(
        '<https://api.github.com/x?page=2>; rel="next", <https://api.github.com/x?page=7>; rel="last"',
      ),
    ).toBe(7);
    expect(parseLastPage(null)).toBe(1);
  });

  it('paginates in parallel and tracks the rate limit', async () => {
    const gh = new GitHubClient(
      't',
      fakeFetch((url) => {
        const page = Number(url.searchParams.get('page') ?? 1);
        return json([page], {
          headers: {
            link: '<https://api.github.com/items?page=3>; rel="last"',
            'x-ratelimit-limit': '5000',
            'x-ratelimit-remaining': '4999',
            'x-ratelimit-reset': '1700000000',
          },
        });
      }),
    );
    expect(await gh.paginate('/items')).toEqual([1, 2, 3]);
    expect(gh.rateLimit?.remaining).toBe(4999);
  });

  it("keeps GraphQL's budget apart from REST's", async () => {
    const headers = (resource: string, remaining: string) => ({
      'x-ratelimit-limit': '5000',
      'x-ratelimit-remaining': remaining,
      'x-ratelimit-reset': '1700000000',
      'x-ratelimit-resource': resource,
    });
    const gh = new GitHubClient(
      't',
      fakeFetch((url) =>
        url.pathname === '/graphql'
          ? json({ data: { ok: true } }, { headers: headers('graphql', '120') })
          : url.pathname.startsWith('/search/')
            ? json([], { headers: headers('search', '9') })
            : json([], { headers: headers('core', '4000') }),
      ),
    );
    await gh.get('/items');
    await gh.graphql('query { ok }');
    // Another resource's budget (search's) changes neither.
    await gh.get('/search/issues');
    expect(gh.rateLimit?.remaining).toBe(4000);
    expect(gh.graphqlRateLimit?.remaining).toBe(120);
  });

  it('retries statistics until GitHub has computed them', async () => {
    let calls = 0;
    const gh = new GitHubClient(
      't',
      fakeFetch(() => (++calls < 3 ? new Response(null, { status: 202 }) : json([1]))),
      undefined,
      0,
    );
    expect(await gh.stats('/stats')).toEqual([1]);
    expect(calls).toBe(3);
  });

  it('returns null when statistics never become ready', async () => {
    const gh = new GitHubClient(
      't',
      fakeFetch(() => new Response(null, { status: 202 })),
      undefined,
      0,
    );
    expect(await gh.stats('/stats', 2)).toBeNull();
  });

  it('turns failures into GitHubError and lets optional() absorb 404s', async () => {
    const gh = new GitHubClient(
      't',
      fakeFetch(() => undefined),
    );
    await expect(gh.get('/missing')).rejects.toBeInstanceOf(GitHubError);
    expect(await optional(gh.get('/missing'), 'fallback')).toBe('fallback');
  });
});

describe('MemoryCache', () => {
  it('does not keep failures, so the next request tries again', async () => {
    const cache = new MemoryCache();
    let calls = 0;
    const load = async () => {
      calls++;
      if (calls === 1) throw new Error('GitHub is down');
      return 'ok';
    };
    await expect(cache.wrap('k', 60_000, load)).rejects.toThrow('GitHub is down');
    await expect(cache.wrap('k', 60_000, load)).resolves.toBe('ok');
    expect(calls).toBe(2);
  });

  it('reuses an answer while it is new enough', async () => {
    const cache = new MemoryCache();
    let n = 0;
    const load = async () => ++n;
    expect(await cache.wrap('k', 1000, load)).toBe(1);
    expect(await cache.wrap('k', 1000, load)).toBe(1);
    expect(n).toBe(1);
  });

  describe('past its time', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it('shows the old answer at once and reads a newer one behind it, for the next time', async () => {
      const cache = new MemoryCache();
      let n = 0;
      // GitHub takes a moment to answer.
      const load = () => new Promise<number>((resolve) => setTimeout(() => resolve(++n), 100));
      const first = cache.wrap('k', 1000, load);
      await vi.advanceTimersByTimeAsync(100);
      expect(await first).toBe(1);
      vi.advanceTimersByTime(1500);
      // Old, but shown at once: the newer one is read behind it.
      expect(await cache.wrap('k', 1000, load)).toBe(1);
      // Asked again while it's read: still the old one, and read only once.
      expect(await cache.wrap('k', 1000, load)).toBe(1);
      await vi.advanceTimersByTimeAsync(100);
      expect(n).toBe(2);
      expect(await cache.wrap('k', 1000, load)).toBe(2);
      expect(n).toBe(2);
    });

    it('keeps the old answer when the newer one fails, and tries again the next time', async () => {
      const cache = new MemoryCache();
      let fail = false;
      let n = 0;
      const load = async () => {
        n++;
        if (fail) throw new Error('GitHub is down');
        return n;
      };
      expect(await cache.wrap('k', 1000, load)).toBe(1);
      vi.advanceTimersByTime(1500);
      fail = true;
      expect(await cache.wrap('k', 1000, load)).toBe(1);
      await vi.runAllTimersAsync();
      fail = false;
      expect(await cache.wrap('k', 1000, load)).toBe(1);
      await vi.runAllTimersAsync();
      expect(await cache.wrap('k', 1000, load)).toBe(3);
    });

    it("waits for a new one when old answers aren't wanted", async () => {
      const cache = new MemoryCache();
      let n = 0;
      const load = async () => ++n;
      expect(await cache.wrap('k', 1000, load, { stale: false })).toBe(1);
      vi.advanceTimersByTime(1500);
      expect(await cache.wrap('k', 1000, load, { stale: false })).toBe(2);
    });

    it('tells of a newer answer that failed behind the old one', async () => {
      const failed: unknown[] = [];
      const cache = new MemoryCache((error) => failed.push(error));
      let n = 0;
      const load = async () => {
        if (n++) throw new Error('Bad credentials');
        return n;
      };
      expect(await cache.wrap('k', 1000, load)).toBe(1);
      vi.advanceTimersByTime(1500);
      expect(await cache.wrap('k', 1000, load)).toBe(1);
      await vi.runAllTimersAsync();
      expect(failed).toHaveLength(1);
    });

    it("never builds an answer on an old one: what it's made of is read anew", async () => {
      const cache = new MemoryCache();
      let stars = 0;
      const inner = () => cache.wrap('meta', 2000, async () => stars);
      const outer = () => cache.wrap('page', 5000, async () => `stars: ${await inner()}`);
      expect(await outer()).toBe('stars: 0');
      stars = 1;
      // Both past their time, the meta still young enough to be shown on its own.
      vi.advanceTimersByTime(5500);
      expect(await outer()).toBe('stars: 0');
      await vi.runAllTimersAsync();
      // The page was read again on a new meta, not on the old one.
      expect(await outer()).toBe('stars: 1');
    });

    it('waits on the newer one already on its way when the old one is too old to show', async () => {
      const cache = new MemoryCache();
      let n = 0;
      const load = () => new Promise<number>((resolve) => setTimeout(() => resolve(++n), 100));
      const first = cache.wrap('k', 1000, load);
      await vi.advanceTimersByTimeAsync(100);
      expect(await first).toBe(1);
      vi.advanceTimersByTime(1500);
      expect(await cache.wrap('k', 1000, load)).toBe(1);
      // A newer one is on its way: past the time an old one may be shown, or with none wanted, that one.
      vi.advanceTimersByTime(1000 * STALE_FOR);
      const late = cache.wrap('k', 1000, load);
      const strict = cache.wrap('k', 1000, load, { stale: false });
      await vi.advanceTimersByTimeAsync(100);
      expect([await late, await strict]).toEqual([2, 2]);
      expect(n).toBe(2);
    });

    it(`waits for a new one once it's ${STALE_FOR} times past its time`, async () => {
      const cache = new MemoryCache();
      let n = 0;
      const load = async () => ++n;
      expect(await cache.wrap('k', 1000, load)).toBe(1);
      vi.advanceTimersByTime(1000 * STALE_FOR + 1);
      expect(await cache.wrap('k', 1000, load)).toBe(2);
    });

    it("never puts an answer that isn't worth keeping in place of a full one", async () => {
      const cache = new MemoryCache();
      const answers = [
        { pending: false, v: 1 },
        { pending: true, v: 2 },
      ];
      let n = 0;
      const load = async () => answers[Math.min(n++, 1)]!;
      const worth = (a: { pending: boolean }) => !a.pending;
      expect((await cache.wrap('k', 1000, load, { worth })).v).toBe(1);
      vi.advanceTimersByTime(1500);
      expect((await cache.wrap('k', 1000, load, { worth })).v).toBe(1);
      await vi.runAllTimersAsync();
      // The half-done one was read, and left out: the full one is still shown.
      expect((await cache.wrap('k', 1000, load, { worth })).v).toBe(1);
    });
  });

  it("doesn't keep an answer that isn't worth keeping", async () => {
    const cache = new MemoryCache();
    let n = 0;
    const load = async () => ({ pending: true, n: ++n });
    const worth = (a: { pending: boolean }) => !a.pending;
    expect((await cache.wrap('k', 60_000, load, { worth })).n).toBe(1);
    await Promise.resolve();
    expect((await cache.wrap('k', 60_000, load, { worth })).n).toBe(2);
  });
});

describe('local server', () => {
  let dir: string;
  const github: Handler = (url) => {
    if (url.pathname === '/user') return json(USER, { headers: { 'x-oauth-scopes': 'repo, read:user' } });
    if (url.pathname === '/user/repos') {
      return json([
        {
          id: 1,
          name: 'hello',
          full_name: 'octocat/hello',
          owner: { login: 'octocat', avatar_url: '' },
          description: null,
          private: false,
          fork: false,
          archived: false,
          stargazers_count: 3,
          forks_count: 1,
          watchers_count: 3,
          open_issues_count: 0,
          language: 'Go',
          pushed_at: null,
          created_at: '2020-01-01T00:00:00Z',
          html_url: '',
          default_branch: 'main',
          license: null,
          homepage: null,
          size: 1,
        },
      ]);
    }
    if (url.pathname.endsWith('/releases')) return json([]);
    if (url.pathname === '/repos/octocat/hello') {
      return json({
        id: 1,
        name: 'hello',
        full_name: 'octocat/hello',
        owner: { login: 'octocat', avatar_url: '' },
        description: null,
        private: false,
        fork: false,
        archived: false,
        stargazers_count: 3,
        forks_count: 1,
        watchers_count: 3,
        open_issues_count: 0,
        language: 'Go',
        pushed_at: null,
        created_at: '2020-01-01T00:00:00Z',
        html_url: '',
        default_branch: 'main',
        license: null,
        homepage: null,
        size: 1,
      });
    }
    if (url.pathname.endsWith('/community/profile')) {
      return json({ health_percentage: 100, files: { readme: {}, issue_template: null } });
    }
    if (url.pathname === '/graphql') {
      return json({
        data: {
          repository: {
            pullRequests: { totalCount: 0 },
            issues: { totalCount: 0 },
            releases: { totalCount: 0 },
            isSecurityPolicyEnabled: true,
            defaultBranchRef: null,
          },
        },
      });
    }
    if (url.pathname.endsWith('/contents/.github/ISSUE_TEMPLATE')) {
      return json([{ name: 'bug_report.yml' }]);
    }
    if (url.pathname === '/rate_limit') {
      return json({
        resources: {
          core: { limit: 5000, remaining: 4321, reset: budgetReset },
          ...(graphqlBudget ? { graphql: graphqlBudget } : {}),
        },
      });
    }
    return undefined;
  };

  /** What GitHub's /rate_limit says: its hour's end, and GraphQL's budget when it gives one. */
  let budgetReset = 1_700_000_000;
  let graphqlBudget: { limit: number; remaining: number; reset: number } | undefined;

  const request = (app: ReturnType<typeof createApp>, url: string, init: RequestInit = {}) =>
    app.request(url, { ...init, headers: { host: 'localhost:4280', ...init.headers } });

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'gitmetrics-'));
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const make = (ghToken: string | null = null) =>
    createApp({ dataDir: dir, fetchImpl: fakeFetch(github), ghToken: async () => ghToken });

  it('tells the web app about an update found when the CLI started', async () => {
    const update = { current: '1.2.0', latest: '1.3.0', available: true, command: 'npm install -g x' };
    const withUpdate = createApp({ dataDir: dir, fetchImpl: fakeFetch(github), update });
    expect(await (await request(withUpdate, '/api/update')).json()).toEqual({ ...update, restart: false });
    // Not checked (a checkout, or the check turned off): nothing to offer.
    expect(await (await request(make(), '/api/update')).json()).toMatchObject({ available: false });
  });

  it('hears of an update found while it runs, and restarts into it on request', async () => {
    const headers = { 'x-gitmetrics': '1' };
    let update = {
      current: '1.2.0',
      latest: '1.2.0',
      available: false,
      command: 'npx @gitmetrics/app@latest',
    };
    const restarts: string[] = [];
    const app = createApp({
      dataDir: dir,
      fetchImpl: fakeFetch(github),
      update: () => update,
      restart: async () => {
        restarts.push(update.latest);
        return true;
      },
    });
    expect(await (await request(app, '/api/update')).json()).toMatchObject({
      available: false,
      restart: false,
    });
    // Nothing newer yet: nothing to restart into.
    expect((await request(app, '/api/update/restart', { method: 'POST', headers })).status).toBe(400);

    // Found an hour later, while running.
    update = { ...update, latest: '1.3.0', available: true };
    expect(await (await request(app, '/api/update')).json()).toMatchObject({
      latest: '1.3.0',
      restart: true,
    });
    // Only with the app's own header, as every write.
    expect((await request(app, '/api/update/restart', { method: 'POST' })).status).toBe(403);
    const res = await request(app, '/api/update/restart', { method: 'POST', headers });
    expect(await res.json()).toEqual({ ok: true, version: '1.3.0' });
    expect(restarts).toEqual(['1.3.0']);
  });

  it('quits when signed out too, for a newer version to take its place, but only with its header', async () => {
    let quit = false;
    const app = createApp({ dataDir: dir, fetchImpl: fakeFetch(github), quit: () => (quit = true) });
    expect((await request(app, '/api/quit', { method: 'POST' })).status).toBe(403);
    expect(
      (await request(app, '/api/quit', { method: 'POST', headers: { 'x-gitmetrics': '1' } })).status,
    ).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(quit).toBe(true);
  });

  it('offers no restart when installed with npm, or when the new one can not start', async () => {
    const headers = { 'x-gitmetrics': '1' };
    const installed = { current: '1.2.0', latest: '1.3.0', available: true, command: 'npm install -g x' };
    let started = 0;
    const global = createApp({
      dataDir: dir,
      fetchImpl: fakeFetch(github),
      update: installed,
      restart: async () => {
        started++;
        return true;
      },
    });
    expect(await (await request(global, '/api/update')).json()).toMatchObject({ restart: false });
    // Asked anyway: as the card says, nothing is started.
    expect((await request(global, '/api/update/restart', { method: 'POST', headers })).status).toBe(400);
    expect(started).toBe(0);

    const viaNpx = { ...installed, command: 'npx @gitmetrics/app@latest' };
    const failing = createApp({
      dataDir: dir,
      fetchImpl: fakeFetch(github),
      update: viaNpx,
      restart: async () => false,
    });
    expect((await request(failing, '/api/update/restart', { method: 'POST', headers })).status).toBe(500);
  });

  it('rejects requests that are not addressed to localhost', async () => {
    const res = await make().request('/api/auth/status', { headers: { host: 'evil.example' } });
    expect(res.status).toBe(403);
  });

  it('requires the custom header on writes', async () => {
    const res = await request(make(), '/api/auth/logout', { method: 'POST' });
    expect(res.status).toBe(403);
  });

  it('keeps data routes behind sign-in', async () => {
    expect((await request(make(), '/api/repos')).status).toBe(401);
  });

  it('signs in with a token, stores it privately and serves data', async () => {
    const app = make('gho_cli');
    const status = await (await request(app, '/api/auth/status')).json();
    expect(status).toMatchObject({ authenticated: false, methods: { gh: true } });

    const signIn = await request(app, '/api/auth/token', {
      method: 'POST',
      headers: { 'x-gitmetrics': '1', 'content-type': 'application/json' },
      body: JSON.stringify({ token: 'ghp_test' }),
    });
    expect(signIn.status).toBe(200);
    expect(new ConfigStore(dir).auth).toMatchObject({ token: 'ghp_test', login: 'octocat', source: 'token' });
    if (process.platform !== 'win32') {
      expect(statSync(path.join(dir, 'config.json')).mode & 0o777).toBe(0o600);
    }

    const repos = await (await request(app, '/api/repos')).json();
    expect(repos.repos[0].fullName).toBe('octocat/hello');

    const releases = await (await request(app, '/api/repos/octocat/hello/releases')).json();
    expect(releases.total).toBe(0);

    expect((await request(app, '/api/repos/octocat/hello/nope')).status).toBe(404);
  });

  it('counts issue template folders and the security policy', async () => {
    const app = make();
    await request(app, '/api/auth/token', {
      method: 'POST',
      headers: { 'x-gitmetrics': '1', 'content-type': 'application/json' },
      body: JSON.stringify({ token: 'ghp_test' }),
    });
    const overview = await (await request(app, '/api/repos/octocat/hello/overview')).json();
    const files = Object.fromEntries(
      overview.health.files.map((f: { name: string; present: boolean }) => [f.name, f.present]),
    );
    expect(files).toMatchObject({
      README: true,
      'Issue templates': true,
      'Security policy': true,
      'Contributing guide': false,
    });
  });

  it('reports the API budget even before the first GitHub call', async () => {
    const app = make();
    await request(app, '/api/auth/token', {
      method: 'POST',
      headers: { 'x-gitmetrics': '1', 'content-type': 'application/json' },
      body: JSON.stringify({ token: 'ghp_test' }),
    });
    expect(await (await request(app, '/api/rate-limit')).json()).toMatchObject({
      limit: 5000,
      remaining: 4321,
    });
    expect((await request(app, '/api/repos/oct%20cat/hello/stars')).status).toBe(400);
  });

  it("reports GraphQL's budget beside REST's, read again once either's hour is over", async () => {
    const app = make();
    await request(app, '/api/auth/token', {
      method: 'POST',
      headers: { 'x-gitmetrics': '1', 'content-type': 'application/json' },
      body: JSON.stringify({ token: 'ghp_test' }),
    });
    const hour = Math.floor(Date.now() / 1000) + 3600;
    budgetReset = hour;
    // GitHub giving no GraphQL budget: none reported, rather than a guess.
    graphqlBudget = undefined;
    expect((await (await request(app, '/api/rate-limit')).json()).graphql).toBeNull();
    // REST's still known for the hour, GraphQL's not: read again, and both reported.
    graphqlBudget = { limit: 5000, remaining: 812, reset: hour };
    const both = await (await request(app, '/api/rate-limit')).json();
    expect(both).toMatchObject({ remaining: 4321, graphql: { limit: 5000, remaining: 812 } });
    // Both known for the hour: not read again, GitHub's answers keep them up to date.
    graphqlBudget = { limit: 5000, remaining: 1, reset: hour };
    expect((await (await request(app, '/api/rate-limit')).json()).graphql.remaining).toBe(812);
    budgetReset = 1_700_000_000;
    graphqlBudget = undefined;
  });

  it('saves favorites and signs out', async () => {
    const app = make('gho_cli');
    const headers = { 'x-gitmetrics': '1', 'content-type': 'application/json' };
    await request(app, '/api/auth/gh', { method: 'POST', headers });
    const saved = await request(app, '/api/favorites', {
      method: 'PUT',
      headers,
      body: JSON.stringify({ favorites: ['octocat/hello', 'octocat/hello', 'bad', 3] }),
    });
    expect(await saved.json()).toEqual({ favorites: ['octocat/hello'] });

    await request(app, '/api/auth/logout', { method: 'POST', headers });
    expect(new ConfigStore(dir).auth).toBeUndefined();
  });

  it('signs out when GitHub rejects the token behind an old answer', async () => {
    const headers = { 'x-gitmetrics': '1' };
    let revoked = false;
    const app = createApp({
      dataDir: dir,
      ghToken: async () => 'gho_cli',
      fetchImpl: fakeFetch((url, init) =>
        revoked && url.pathname !== '/user'
          ? json({ message: 'Bad credentials' }, { status: 401 })
          : github(url, init),
      ),
    });
    await request(app, '/api/auth/gh', { method: 'POST', headers });
    expect((await request(app, '/api/repos')).status).toBe(200);
    revoked = true;
    const now = Date.now();
    const later = vi.spyOn(Date, 'now').mockReturnValue(now + 15 * 60_000);
    try {
      // Past its time: the old list is still shown, and a newer one is read behind it.
      expect((await request(app, '/api/repos')).status).toBe(200);
      await vi.waitFor(() => expect(new ConfigStore(dir).auth).toBeUndefined());
    } finally {
      later.mockRestore();
    }
  });

  it('signs out when GitHub rejects the stored token', async () => {
    const headers = { 'x-gitmetrics': '1' };
    let revoked = false;
    const app = createApp({
      dataDir: dir,
      ghToken: async () => 'gho_cli',
      fetchImpl: fakeFetch((url, init) =>
        revoked && url.pathname !== '/user'
          ? json({ message: 'Bad credentials' }, { status: 401 })
          : github(url, init),
      ),
    });
    await request(app, '/api/auth/gh', { method: 'POST', headers });
    revoked = true;
    // Asked of GitHub afresh: nothing cached has an answer for it.
    expect((await request(app, '/api/pulls?state=closed')).status).toBe(401);
    expect(new ConfigStore(dir).auth).toBeUndefined();
  });

  it("doesn't sign out a new sign-in when a request made with the last token is refused late", async () => {
    const headers = { 'x-gitmetrics': '1' };
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const token = (init?: RequestInit) => new Headers(init?.headers).get('authorization');
    const app = createApp({
      dataDir: dir,
      ghToken: async () => 'gho_old',
      fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(String(input));
        // The old token's list of repositories answers late, refused.
        if (url.pathname === '/user/repos' && token(init) === 'Bearer gho_old') {
          await held;
          return json({ message: 'Bad credentials' }, { status: 401 });
        }
        return fakeFetch(github)(input, init);
      }) as typeof fetch,
    });
    await request(app, '/api/auth/gh', { method: 'POST', headers });
    const late = request(app, '/api/repos');
    await new Promise((resolve) => setTimeout(resolve, 20));
    await request(app, '/api/auth/token', {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ token: 'ghp_new' }),
    });
    release();
    expect((await late).status).toBe(401);
    expect(new ConfigStore(dir).auth?.token).toBe('ghp_new');
  });

  it("doesn't sign out a new sign-in when checking the last token is refused late", async () => {
    const headers = { 'x-gitmetrics': '1' };
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    let revoked = false;
    const token = (init?: RequestInit) => new Headers(init?.headers).get('authorization');
    const app = createApp({
      dataDir: dir,
      ghToken: async () => 'gho_old',
      fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(String(input));
        // The old token, checked once it was revoked, is refused late.
        if (revoked && url.pathname === '/user' && token(init) === 'Bearer gho_old') {
          await held;
          return json({ message: 'Bad credentials' }, { status: 401 });
        }
        return fakeFetch(github)(input, init);
      }) as typeof fetch,
    });
    await request(app, '/api/auth/gh', { method: 'POST', headers });
    revoked = true;
    await request(app, '/api/cache/clear', { method: 'POST', headers });
    const late = request(app, '/api/auth/status');
    await new Promise((resolve) => setTimeout(resolve, 20));
    await request(app, '/api/auth/token', {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ token: 'ghp_new' }),
    });
    release();
    expect((await late).status).toBe(401);
    expect(new ConfigStore(dir).auth?.token).toBe('ghp_new');
  });

  it('reports a GitHub rate limit as 429', async () => {
    const app = createApp({
      dataDir: dir,
      ghToken: async () => 'gho_cli',
      fetchImpl: fakeFetch((url, init) =>
        url.pathname === '/user/repos'
          ? json({ message: 'API rate limit exceeded for user.' }, { status: 403 })
          : github(url, init),
      ),
    });
    await request(app, '/api/auth/gh', { method: 'POST', headers: { 'x-gitmetrics': '1' } });
    const res = await request(app, '/api/repos');
    expect(res.status).toBe(429);
    expect(new ConfigStore(dir).auth).toBeDefined();
  });

  describe('web app files', () => {
    const serve = () => {
      const web = path.join(dir, 'web');
      mkdirSync(path.join(web, 'assets'), { recursive: true });
      writeFileSync(path.join(web, 'index.html'), '<!doctype html>app');
      writeFileSync(path.join(web, 'assets', 'app.js'), 'console.log(1)');
      // Next to the web folder, with a name that starts the same way.
      mkdirSync(path.join(dir, 'web-private'));
      writeFileSync(path.join(dir, 'web-private', 'secret.txt'), 'secret');
      writeFileSync(path.join(dir, 'config.json'), '{"token":"secret"}');
      return createApp({ dataDir: path.join(dir, 'data'), webDir: web, ghToken: async () => null });
    };

    it('serves built files, caching only the hashed assets for long', async () => {
      const res = await request(serve(), '/assets/app.js');
      expect(res.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
      expect(res.headers.get('cache-control')).toContain('immutable');
      expect(await res.text()).toBe('console.log(1)');
    });

    it('answers client-side routes with the app', async () => {
      const res = await request(serve(), '/r/octocat/hello/stars');
      expect(res.headers.get('cache-control')).toBe('no-cache');
      expect(await res.text()).toBe('<!doctype html>app');
    });

    it('never serves files outside the web folder', async () => {
      const app = serve();
      for (const attempt of [
        '/..%2Fconfig.json',
        '/..%2Fweb-private%2Fsecret.txt',
        '/%2E%2E/config.json',
        '/%E0%A4%A',
      ]) {
        const res = await request(app, attempt);
        expect(res.status, attempt).toBe(200);
        expect(await res.text(), attempt).toBe('<!doctype html>app');
      }
    });
  });
});
