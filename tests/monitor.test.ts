import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/server/app';
import { GitHubClient } from '../src/server/github';
import { DEFAULT_MINE } from '../src/server/monitor-mine';
import {
  MonitorStore,
  buildFromEvents,
  buildFromSearch,
  checkMonitored,
  monitorQuery,
  newNotifications,
  searchFor,
} from '../src/server/monitor';
import type { Watched } from '../src/shared/types';

const SINCE = '2026-03-01T12:00:00.000Z';
const AFTER = '2026-03-01T12:05:00Z';
const BEFORE = '2026-03-01T11:00:00Z';

const watched = (overrides: Partial<Watched> = {}): Watched => ({
  login: 'jane',
  avatarUrl: 'https://avatars/jane',
  scope: { kind: 'all' },
  kinds: ['pr-opened'],
  since: SINCE,
  ...overrides,
});

const pull = (overrides: Record<string, unknown> = {}) => ({
  __typename: 'PullRequest',
  title: 'Add search',
  number: 7,
  url: 'https://github.com/octo/app/pull/7',
  createdAt: AFTER,
  mergedAt: null,
  closedAt: null,
  repository: { nameWithOwner: 'octo/app' },
  author: { login: 'jane' },
  mergedBy: null,
  reviews: { nodes: [] },
  comments: { nodes: [] },
  timelineItems: { nodes: [] },
  ...overrides,
});

describe('the searches', () => {
  it('asks for each kind since the start, where they are watched, newest first', () => {
    expect(searchFor('pr-opened', 'jane', SINCE, { kind: 'all' })).toBe(
      'is:pr author:jane created:>=2026-03-01T12:00:00Z sort:updated-desc',
    );
    expect(searchFor('issue-closed', 'jane', SINCE, { kind: 'repo', name: 'octo/app' })).toBe(
      'is:issue involves:jane closed:>=2026-03-01T12:00:00Z repo:octo/app sort:updated-desc',
    );
  });

  it('puts every search in one query, each under its own alias', () => {
    const { query, variables } = monitorQuery([
      { q: 'a', kind: 'pr-opened' },
      { q: 'b', kind: 'pr-merged' },
    ]);
    expect(variables).toEqual({ q0: 'a', q1: 'b' });
    expect(query).toContain('s0: search(query: $q0');
    expect(query).toContain('s1: search(query: $q1');
    expect(query).toContain('$q0: String!, $q1: String!');
    // Commits are read only for pushes, which need them.
    expect(query).not.toContain('commits(last');
    expect(monitorQuery([{ q: 'a', kind: 'pr-pushed' }]).query).toContain('commits(last: 20)');
  });
});

describe('what a search found', () => {
  it('counts what the person did, not what others did to things they are in', () => {
    const items = [
      pull({ mergedAt: AFTER, mergedBy: { login: 'Jane' } }),
      pull({
        number: 8,
        url: 'https://github.com/octo/app/pull/8',
        mergedAt: AFTER,
        mergedBy: { login: 'bo' },
      }),
    ];
    const found = buildFromSearch('pr-merged', 'jane', items);
    expect(found.map((f) => f.number)).toEqual([7]);
  });

  it('passes over a null result GitHub leaves beside the rest', () => {
    expect(buildFromSearch('pr-opened', 'jane', [null, pull()])).toHaveLength(1);
  });

  it('closed by them, from who closed it', () => {
    const items = [
      pull({ timelineItems: { nodes: [{ actor: { login: 'jane' }, createdAt: AFTER }] } }),
      pull({ number: 8, timelineItems: { nodes: [{ actor: { login: 'bo' }, createdAt: AFTER }] } }),
    ];
    expect(buildFromSearch('pr-closed', 'jane', items).map((f) => f.number)).toEqual([7]);
  });

  it('each review they submitted, with its verdict, and not one still pending', () => {
    const reviews = {
      nodes: [
        { author: { login: 'jane' }, state: 'APPROVED', submittedAt: AFTER, url: 'https://r/1' },
        { author: { login: 'jane' }, state: 'PENDING', submittedAt: AFTER, url: 'https://r/2' },
        { author: { login: 'bo' }, state: 'APPROVED', submittedAt: AFTER, url: 'https://r/3' },
      ],
    };
    const found = buildFromSearch('pr-reviewed', 'jane', [pull({ reviews })]);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ url: 'https://r/1', detail: 'approved', kind: 'pr-reviewed' });
  });

  it('their commits to their pull requests since the last look, one by one, made before they were pushed too', () => {
    const commit = (oid: string, login: string | null, committedDate: string, messageHeadline = oid) => ({
      commit: { oid, messageHeadline, committedDate, author: { user: login ? { login } : null } },
    });
    const commits = {
      nodes: [
        commit('old', 'jane', '2026-02-20T12:00:00Z'),
        // Made an hour before the last look, pushed since.
        commit('late', 'jane', BEFORE, 'Fix the bell'),
        commit('a1', 'jane', AFTER, 'Add the bell'),
        commit('b2', 'bo', AFTER),
        commit('c3', null, AFTER),
      ],
    };
    const found = buildFromSearch('pr-pushed', 'jane', [pull({ commits })], SINCE);
    expect(found).toEqual([
      expect.objectContaining({ detail: 'Fix the bell', at: BEFORE }),
      expect.objectContaining({
        kind: 'pr-pushed',
        detail: 'Add the bell',
        url: 'https://github.com/octo/app/pull/7/commits/a1',
        at: AFTER,
      }),
    ]);
  });

  it('their comments only', () => {
    const comments = {
      nodes: [
        { author: { login: 'jane' }, createdAt: AFTER, url: 'https://c/1' },
        { author: null, createdAt: AFTER, url: 'https://c/2' },
      ],
    };
    const found = buildFromSearch('issue-commented', 'jane', [pull({ __typename: 'Issue', comments })]);
    expect(found.map((f) => f.url)).toEqual(['https://c/1']);
  });
});

describe('older reviews and comments on a pull request or issue updated again', () => {
  // Found once more when someone else updates it; past what's remembered as told, they'd be told again.
  const reviews = {
    nodes: [
      { author: { login: 'jane' }, state: 'APPROVED', submittedAt: BEFORE, url: 'https://r/old' },
      { author: { login: 'jane' }, state: 'COMMENTED', submittedAt: AFTER, url: 'https://r/new' },
    ],
  };
  const comments = {
    nodes: [
      { author: { login: 'jane' }, createdAt: BEFORE, url: 'https://c/old' },
      { author: { login: 'jane' }, createdAt: AFTER, url: 'https://c/new' },
    ],
  };

  it('are left out: only those since the last look count', () => {
    const urls = (kind: 'pr-reviewed' | 'pr-commented' | 'issue-commented') =>
      buildFromSearch(kind, 'jane', [pull({ reviews, comments })], SINCE).map((f) => f.url);
    expect(urls('pr-reviewed')).toEqual(['https://r/new']);
    expect(urls('pr-commented')).toEqual(['https://c/new']);
    expect(urls('issue-commented')).toEqual(['https://c/new']);
  });
});

describe('what their public events say', () => {
  const event = (type: string, payload: Record<string, unknown>, repo = 'octo/app') => ({
    type,
    created_at: AFTER,
    repo: { name: repo },
    payload,
  });

  it('new branches and tags, and published releases, where they are watched', () => {
    const events = [
      event('CreateEvent', { ref: 'v1.0', ref_type: 'tag' }),
      event('CreateEvent', { ref: null, ref_type: 'repository' }),
      event('ReleaseEvent', {
        action: 'published',
        release: { name: '', tag_name: 'v1.0', html_url: 'https://rel' },
      }),
      event('CreateEvent', { ref: 'main', ref_type: 'branch' }, 'other/thing'),
      event('PushEvent', { ref: 'refs/heads/main', head: 'abc' }),
    ];
    const found = buildFromEvents('jane', events, { kind: 'account', name: 'octo' });
    expect(found.map((f) => f.kind)).toEqual(['created-ref', 'released']);
    expect(found[0]).toMatchObject({ title: 'v1.0', detail: 'tag' });
    expect(found[1]).toMatchObject({ title: 'v1.0', url: 'https://rel' });
  });
});

describe('turning findings into notifications', () => {
  const commit = (oid: string, at: string, number = 7) => ({
    login: 'jane',
    kind: 'pr-pushed' as const,
    title: 'Add search',
    repo: 'octo/app',
    number,
    url: `https://github.com/octo/app/pull/${number}/commits/${oid}`,
    detail: `Commit ${oid}`,
    at,
  });
  const pushing = watched({ kinds: ['pr-pushed'] });

  it('new commits to a pull request as one push, each counted once across checks', () => {
    const seen = new Set<string>();
    const first = newNotifications(pushing, [commit('a', AFTER)], seen);
    expect(first.notifications).toEqual([expect.objectContaining({ detail: 'Commit a' })]);

    // The next check looks back past the last: the first commit again, and two new ones.
    const later = '2026-03-01T12:07:00Z';
    const next = newNotifications(
      pushing,
      [commit('a', AFTER), commit('b', '2026-03-01T12:06:00Z'), commit('c', later)],
      new Set(first.seen),
    );
    expect(next.notifications).toEqual([
      expect.objectContaining({ detail: '2 commits', at: later, url: expect.stringContaining('/c') }),
    ]);
  });

  it('pushes to different pull requests told apart', () => {
    const { notifications } = newNotifications(
      pushing,
      [commit('a', AFTER, 7), commit('b', AFTER, 8)],
      new Set(),
    );
    expect(notifications.map((n) => n.number).sort()).toEqual([7, 8]);
  });

  const event = (kind: 'created-ref' | 'released', n = 0) => ({
    login: 'jane',
    kind,
    title: `v1.${n}`,
    repo: 'octo/app',
    number: null,
    url: `https://github.com/octo/app/${kind === 'released' ? 'releases/tag' : 'tree'}/v1.${n}`,
    detail: kind === 'released' ? `v1.${n}` : 'tag',
    at: AFTER,
  });

  it.each(['created-ref', 'released'] as const)(
    "remembers a %s it told of while it's still in the feed, however much else was told since",
    (kind) => {
      const person = watched({ kinds: [kind, 'pr-commented'] });
      const first = newNotifications(person, [event(kind)], new Set());
      expect(first.notifications).toHaveLength(1);
      // Hundreds of comments told afterwards, in repositories whose events aren't public.
      const comments = Array.from({ length: 500 }, (_, i) => ({
        ...event(kind),
        kind: 'pr-commented' as const,
        title: 'Add search',
        number: 7,
        url: `https://github.com/octo/private/pull/7#issuecomment-${i}`,
        detail: null,
      }));
      const later = newNotifications(person, comments, new Set(first.seen));
      // A new public event changes the feed, and the old one comes back with it.
      expect(newNotifications(person, [event(kind)], new Set(later.seen)).notifications).toEqual([]);
    },
  );

  it('keeps remembering what the feed still shows, even as late events keep arriving', () => {
    const person = watched({ kinds: ['created-ref'] });
    let seen = newNotifications(person, [event('created-ref')], new Set()).seen;
    // Each read brings the old tag again, and a few events GitHub showed late.
    for (let read = 1; read <= 100; read++) {
      const late = Array.from({ length: 3 }, (_, i) => event('created-ref', read * 10 + i));
      const result = newNotifications(person, [event('created-ref'), ...late], new Set(seen));
      expect(result.notifications).toHaveLength(3);
      seen = result.seen;
    }
  });

  const found = (overrides = {}) => ({
    login: 'jane',
    kind: 'pr-opened' as const,
    title: 'Add search',
    repo: 'octo/app',
    number: 7,
    url: 'https://github.com/octo/app/pull/7',
    detail: null,
    at: AFTER,
    ...overrides,
  });

  it('only kinds asked for, only since monitoring began, and each once', () => {
    const seen = new Set<string>();
    const first = newNotifications(
      watched(),
      [found(), found({ at: BEFORE, url: 'https://old' }), found({ kind: 'pr-merged' })],
      seen,
    );
    expect(first.notifications.map((n) => n.url)).toEqual(['https://github.com/octo/app/pull/7']);
    expect(first.notifications[0]).toMatchObject({ read: false, avatarUrl: 'https://avatars/jane' });
    expect(newNotifications(watched(), [found()], new Set(first.seen)).notifications).toEqual([]);
  });
});

describe('a kind turned on for someone already monitored', () => {
  it('counts from when it was turned on, not from when monitoring began', () => {
    const later = '2026-03-05T00:00:00.000Z';
    const person = watched({ kinds: ['pr-opened', 'released'], kindsSince: { released: later } });
    const found = [
      {
        login: 'jane',
        kind: 'released' as const,
        title: 'v1',
        repo: 'octo/app',
        number: null,
        url: 'https://r/1',
        detail: 'v1',
        at: '2026-03-02T00:00:00Z',
      },
      {
        login: 'jane',
        kind: 'released' as const,
        title: 'v2',
        repo: 'octo/app',
        number: null,
        url: 'https://r/2',
        detail: 'v2',
        at: '2026-03-06T00:00:00Z',
      },
      {
        login: 'jane',
        kind: 'pr-opened' as const,
        title: 'Add search',
        repo: 'octo/app',
        number: 7,
        url: 'https://p/7',
        detail: null,
        at: AFTER,
      },
    ];
    const { notifications } = newNotifications(person, found, new Set());
    expect(notifications.map((n) => n.title).sort()).toEqual(['Add search', 'v2']);
  });
});

describe('the store', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'gitmetrics-monitor-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('keeps when monitoring began while only the kinds change, and starts over when where does', () => {
    const store = new MonitorStore(dir, 'octo');
    const person = {
      login: 'jane',
      avatarUrl: 'https://a',
      scope: { kind: 'all' as const },
      kinds: ['pr-opened' as const],
    };
    store.watch(person, new Date(SINCE));
    store.watch({ ...person, kinds: ['pr-merged'] }, new Date('2026-03-02T00:00:00Z'));
    // Monitoring's start is kept; merges, turned on now, count from now.
    expect(store.view().watched).toEqual([
      {
        ...person,
        kinds: ['pr-merged'],
        since: SINCE,
        kindsSince: { 'pr-merged': '2026-03-02T00:00:00.000Z' },
      },
    ]);
    store.watch({ ...person, scope: { kind: 'account', name: 'octo' } }, new Date('2026-03-03T00:00:00Z'));
    expect(store.view().watched[0]?.since).toBe('2026-03-03T00:00:00.000Z');
  });

  it('lets go of a kind no longer offered', () => {
    const store = new MonitorStore(dir, 'octo');
    const kept = watched({ kinds: ['pr-opened', 'pushed' as never] });
    store.write({ ...store.read(), watched: [kept] });
    expect(store.view().watched[0]?.kinds).toEqual(['pr-opened']);
  });

  it('stops with no kinds, and forgets what it knew of them', () => {
    const store = new MonitorStore(dir, 'octo');
    store.watch({ login: 'Jane', avatarUrl: 'https://a', scope: { kind: 'all' }, kinds: ['created-ref'] });
    store.write({ ...store.read(), seen: { jane: ['x'] }, etags: { jane: 'e' }, checkedAt: { jane: SINCE } });
    store.watch({ login: 'jane', avatarUrl: 'https://a', scope: { kind: 'all' }, kinds: [] });
    expect(store.read()).toMatchObject({ watched: [], seen: {}, etags: {}, checkedAt: {} });
  });
});

describe('checking everyone monitored', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'gitmetrics-monitor-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function fakeGitHub() {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchImpl = (async (input: string | URL | Request, init: RequestInit = {}) => {
      const url = String(input);
      calls.push({ url, init });
      if (url.endsWith('/graphql')) {
        return Response.json({ data: { s0: { nodes: [pull()] }, s1: { nodes: [] } } });
      }
      if (url.includes('/users/jane/events/public')) {
        const etag = (init.headers as Record<string, string>)['If-None-Match'];
        if (etag === '"v1"') return new Response(null, { status: 304 });
        return Response.json(
          [
            {
              type: 'CreateEvent',
              created_at: AFTER,
              repo: { name: 'octo/app' },
              payload: { ref: 'feature', ref_type: 'branch' },
            },
          ],
          { headers: { etag: '"v1"' } },
        );
      }
      return Response.json({ message: 'Not Found' }, { status: 404 });
    }) as typeof fetch;
    return { fetchImpl, calls };
  }

  it('one query for every search, events with their ETag, and each thing told once', async () => {
    const store = new MonitorStore(dir, 'octo');
    // Only the people here: your own pull requests are checked apart.
    store.setMine({ kinds: [], reviewDays: 2 });
    store.write({
      ...store.read(),
      watched: [watched({ kinds: ['pr-opened', 'pr-merged', 'created-ref'] })],
    });
    const github = fakeGitHub();
    const gh = new GitHubClient('token', github.fetchImpl);

    await checkMonitored(gh, store, new Date('2026-03-01T12:10:00Z'));
    const view = store.view();
    expect(view.notifications.map((n) => n.kind).sort()).toEqual(['created-ref', 'pr-opened']);
    expect(view.unread).toBe(2);
    expect(github.calls.filter((c) => c.url.endsWith('/graphql'))).toHaveLength(1);

    // A minute later: the same search answer and an unchanged feed bring nothing new.
    await checkMonitored(gh, store, new Date('2026-03-01T12:11:00Z'));
    expect(store.view().notifications).toHaveLength(2);
    const eventCalls = github.calls.filter((c) => c.url.includes('/events/public'));
    expect((eventCalls[1]?.init.headers as Record<string, string>)['If-None-Match']).toBe('"v1"');
  });

  it('a search GitHub failed beside the others leaves its person unchecked, to be asked again', async () => {
    const store = new MonitorStore(dir, 'octo');
    // Only the people here: your own pull requests are checked apart.
    store.setMine({ kinds: [], reviewDays: 2 });
    store.write({ ...store.read(), watched: [watched({ kinds: ['pr-opened', 'pr-merged'] })] });
    const partly = (async () =>
      Response.json({
        data: { s0: { nodes: [pull()] }, s1: null },
        errors: [{ message: 'Something went wrong' }],
      })) as typeof fetch;
    await checkMonitored(new GitHubClient('token', partly), store);
    // What did come is told; but the window stays open for the one that failed.
    expect(store.view().notifications).toHaveLength(1);
    expect(store.read().checkedAt).toEqual({});
  });

  it('asks in parts GitHub can answer in time; a part that fails leaves only its people unchecked', async () => {
    const store = new MonitorStore(dir, 'octo');
    // Only the people here: your own pull requests are checked apart.
    store.setMine({ kinds: [], reviewDays: 2 });
    // Four kinds each: three people fill a part of 12 searches, and the fourth has one of their own.
    const kinds = ['pr-opened', 'pr-pushed', 'pr-merged', 'pr-reviewed'] as const;
    const people = ['ana', 'bo', 'cy', 'di'].map((login) => watched({ login, kinds: [...kinds] }));
    store.write({ ...store.read(), watched: people });
    let queries = 0;
    const fetchImpl = (async (_: unknown, init: RequestInit = {}) => {
      queries++;
      const { variables } = JSON.parse(String(init.body)) as { variables: Record<string, string> };
      if (Object.values(variables).some((q) => q.includes('author:di '))) {
        return Response.json({ message: 'Bad Gateway' }, { status: 502 });
      }
      const data = Object.fromEntries(
        Object.keys(variables).map((k) => [k.replace('q', 's'), { nodes: [] }]),
      );
      return Response.json({ data });
    }) as typeof fetch;
    await checkMonitored(new GitHubClient('token', fetchImpl), store, new Date(AFTER));
    expect(queries).toBe(2);
    expect(Object.keys(store.read().checkedAt).sort()).toEqual(['ana', 'bo', 'cy']);
  });

  it('lets go of what was found for someone changed or stopped during the check', async () => {
    const store = new MonitorStore(dir, 'octo');
    // Only the people here: your own pull requests are checked apart.
    store.setMine({ kinds: [], reviewDays: 2 });
    store.write({ ...store.read(), watched: [watched()] });
    const changing = (async () => {
      // Where they're monitored changes while GitHub answers.
      store.watch({ ...watched(), scope: { kind: 'account', name: 'acme' } }, new Date(SINCE));
      return Response.json({ data: { s0: { nodes: [pull()] } } });
    }) as typeof fetch;
    await checkMonitored(new GitHubClient('token', changing), store);
    expect(store.view().notifications).toEqual([]);
    expect(store.read().checkedAt).toEqual({});
  });

  it('marks no one checked when GitHub fails, so the next check looks back as far', async () => {
    const store = new MonitorStore(dir, 'octo');
    // Only the people here: your own pull requests are checked apart.
    store.setMine({ kinds: [], reviewDays: 2 });
    store.write({ ...store.read(), watched: [watched()] });
    const failing = (async () => Response.json({ message: 'Boom' }, { status: 502 })) as typeof fetch;
    await checkMonitored(new GitHubClient('token', failing), store);
    expect(store.read().checkedAt).toEqual({});
  });
});

describe('the monitoring routes', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'gitmetrics-monitor-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  /** Signed in through a fake GitHub CLI session, as the other route tests are. */
  const setup = async (viewer = 'octo') => {
    const fetchImpl = (async (input: string | URL | Request) =>
      new URL(String(input)).pathname === '/user'
        ? Response.json({ login: viewer, name: viewer, avatar_url: '', html_url: '', followers: 0 })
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
    return send;
  };

  it('starts, changes, reads and stops monitoring someone', async () => {
    const send = await setup();
    const put = (body: unknown) => send('/api/monitor/jane', { method: 'PUT', body: JSON.stringify(body) });
    const choice = {
      avatarUrl: 'https://avatars/jane',
      in: 'octo',
      kinds: ['pr-opened', 'pr-opened', 'pr-pushed'],
    };

    const started = await (await put(choice)).json();
    expect(started.watched).toEqual([
      expect.objectContaining({
        login: 'jane',
        scope: { kind: 'account', name: 'octo' },
        kinds: ['pr-opened', 'pr-pushed'],
      }),
    ]);
    expect((await (await send('/api/monitor')).json()).watched).toHaveLength(1);

    const stopped = await (await send('/api/monitor/jane', { method: 'DELETE' })).json();
    expect(stopped).toEqual({ watched: [], repos: [], mine: DEFAULT_MINE, notifications: [], unread: 0 });
  });

  it("keeps each account's own: another signed in sees none of it", async () => {
    const asOcto = await setup('octo');
    const choice = { avatarUrl: 'https://avatars/jane', in: '', kinds: ['pr-opened'] };
    await asOcto('/api/monitor/jane', { method: 'PUT', body: JSON.stringify(choice) });

    const asBo = await setup('bo');
    expect(await (await asBo('/api/monitor')).json()).toEqual({
      watched: [],
      repos: [],
      mine: DEFAULT_MINE,
      notifications: [],
      unread: 0,
    });
    expect(new MonitorStore(dir, 'octo').view().watched).toHaveLength(1);
  });

  it('refuses what it cannot monitor', async () => {
    const send = await setup();
    const put = (login: string, body: unknown) =>
      send(`/api/monitor/${login}`, { method: 'PUT', body: JSON.stringify(body) });
    const good = { avatarUrl: 'https://avatars/jane', in: '', kinds: ['pr-opened'] };
    expect((await put('jane', good)).status).toBe(200);
    expect((await put('-bad-', good)).status).toBe(400);
    expect((await put('jane', { ...good, kinds: ['everything'] })).status).toBe(400);
    expect((await put('jane', { ...good, in: 'a/b/c' })).status).toBe(400);
    expect((await put('jane', { ...good, avatarUrl: 'javascript:alert(1)' })).status).toBe(400);
  });

  it('marks everything read, and clears it', async () => {
    const store = new MonitorStore(dir, 'octo');
    const send = await setup();
    const notification = {
      id: '1',
      login: 'jane',
      avatarUrl: 'https://a',
      kind: 'pr-opened' as const,
      title: 'Add search',
      repo: 'octo/app',
      number: 7,
      url: 'https://github.com/octo/app/pull/7',
      detail: null,
      at: AFTER,
      read: false,
    };
    store.write({ ...store.read(), notifications: [notification] });
    expect((await (await send('/api/monitor/read', { method: 'POST' })).json()).unread).toBe(0);
    expect((await (await send('/api/monitor/clear', { method: 'POST' })).json()).notifications).toEqual([]);

    // Only what the list showed: one found since it was last read stays new, and isn't cleared.
    const late = { ...notification, id: '2', title: 'Fix search' };
    store.write({ ...store.read(), notifications: [late, notification] });
    const shown = async (path: string) =>
      (await (await send(path, { method: 'POST', body: JSON.stringify({ ids: ['1'] }) })).json()) as {
        notifications: { id: string; read: boolean }[];
      };
    const read = await shown('/api/monitor/read');
    expect(read.notifications.map((n) => [n.id, n.read])).toEqual([
      ['2', false],
      ['1', true],
    ]);
    const cleared = await shown('/api/monitor/clear');
    expect(cleared.notifications.map((n) => n.id)).toEqual(['2']);

    // Anything but a list of ids changes nothing, rather than everything.
    for (const path of ['/api/monitor/read', '/api/monitor/clear']) {
      for (const body of [JSON.stringify({ ids: [1] }), '{"ids":', 'null', '[]', '"x"']) {
        expect((await send(path, { method: 'POST', body })).status, `${path} ${body}`).toBe(400);
      }
    }
    expect(store.view().notifications.map((n) => [n.id, n.read])).toEqual([['2', false]]);
  });
});
