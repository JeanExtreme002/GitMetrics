import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/server/app';
import { GitHubClient } from '../src/server/github';
import { MonitorStore, checkMonitored } from '../src/server/monitor';
import {
  DEFAULT_MINE,
  type PullState,
  type RawMinePull,
  buildFromMine,
  whatIsLeft,
} from '../src/server/monitor-mine';

const NOW = new Date('2026-03-10T12:00:00Z');
const DAY = 86_400_000;
/** A minute: how often the monitor looks. */
const EVERY = 60_000;
const ago = (days: number) => new Date(NOW.getTime() - days * DAY).toISOString();

const pull = (overrides: Partial<RawMinePull> = {}): RawMinePull => ({
  number: 7,
  title: 'Add search',
  url: 'https://github.com/octo/app/pull/7',
  isDraft: false,
  createdAt: ago(5),
  reviewDecision: 'REVIEW_REQUIRED',
  mergeable: 'MERGEABLE',
  author: { login: 'me', avatarUrl: 'https://a/me' },
  repository: { nameWithOwner: 'octo/app', owner: { avatarUrl: 'https://a/octo' } },
  commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] },
  latestOpinionatedReviews: { nodes: [] },
  timelineItems: { nodes: [] },
  ...overrides,
});

const was = (overrides: Partial<PullState> = {}): Record<string, PullState> => ({
  'https://github.com/octo/app/pull/7': {
    decision: 'REVIEW_REQUIRED',
    conflicts: false,
    checks: 'success',
    failing: false,
    reviews: [],
    ...overrides,
  },
});

/** A review on it: an approval or a request for changes, by someone, at a moment. */
const review = (state: 'APPROVED' | 'CHANGES_REQUESTED', login: string, at: string) => ({
  state,
  submittedAt: at,
  url: `https://r/${login}`,
  author: { login, avatarUrl: `https://a/${login}` },
});

describe('what is left before it can be merged', () => {
  it('ready to merge, or what still stands in the way', () => {
    expect(whatIsLeft({ decision: 'APPROVED', conflicts: false, checks: 'success' })).toBe('ready to merge');
    expect(whatIsLeft({ decision: 'APPROVED', conflicts: true, checks: 'failure' })).toBe(
      'still conflicts, checks failing',
    );
    expect(whatIsLeft({ decision: 'APPROVED', conflicts: false, checks: 'pending' })).toBe(
      'still checks running',
    );
    // Where reviews aren't required, GitHub gives no decision: nothing left on that side.
    expect(whatIsLeft({ decision: null, conflicts: false, checks: 'success' })).toBe('ready to merge');
  });
});

describe('your pull requests', () => {
  const at = ago(0.01);
  const approved = pull({
    reviewDecision: 'APPROVED',
    latestOpinionatedReviews: { nodes: [review('APPROVED', 'ana', at)] },
  });

  it('only learnt the first time it is seen', () => {
    const { found, state } = buildFromMine(
      'me',
      { authored: [approved], asked: [] },
      undefined,
      DEFAULT_MINE,
      NOW,
    );
    expect(found).toEqual([]);
    expect(state).toEqual(was({ decision: 'APPROVED', reviews: [`ana:${at}`] }));
  });

  it('approved: by whom, and what is left; not again the next time', () => {
    const { found, state } = buildFromMine(
      'me',
      { authored: [approved], asked: [] },
      was(),
      DEFAULT_MINE,
      NOW,
    );
    expect(found).toEqual([
      expect.objectContaining({
        kind: 'mine-approved',
        login: 'ana',
        avatarUrl: 'https://a/ana',
        url: 'https://r/ana',
        detail: 'ready to merge',
      }),
    ]);
    expect(buildFromMine('me', { authored: [approved], asked: [] }, state, DEFAULT_MINE, NOW).found).toEqual(
      [],
    );
  });

  it('approved where reviews are not required, so GitHub gives no decision', () => {
    const open = pull({
      reviewDecision: null,
      latestOpinionatedReviews: { nodes: [review('APPROVED', 'ana', at)] },
    });
    const { found } = buildFromMine(
      'me',
      { authored: [open], asked: [] },
      was({ decision: null }),
      DEFAULT_MINE,
      NOW,
    );
    expect(found).toEqual([
      expect.objectContaining({ kind: 'mine-approved', login: 'ana', detail: 'ready to merge' }),
    ]);
  });

  it('a second approval, or the same reviewer approving again, is told; your own review is not', () => {
    const before = was({ reviews: [`ana:${ago(1)}`] });
    const again = pull({
      latestOpinionatedReviews: {
        nodes: [review('APPROVED', 'ana', at), review('APPROVED', 'bo', at), review('APPROVED', 'me', at)],
      },
    });
    const { found } = buildFromMine('me', { authored: [again], asked: [] }, before, DEFAULT_MINE, NOW);
    expect(found.map((f) => f.login)).toEqual(['ana', 'bo']);
  });

  it('changes requested, a conflict and checks starting to fail', () => {
    const broken = pull({
      reviewDecision: 'CHANGES_REQUESTED',
      mergeable: 'CONFLICTING',
      commits: { nodes: [{ commit: { statusCheckRollup: { state: 'FAILURE' } } }] },
      latestOpinionatedReviews: { nodes: [review('CHANGES_REQUESTED', 'bo', at)] },
    });
    const { found, state } = buildFromMine('me', { authored: [broken], asked: [] }, was(), DEFAULT_MINE, NOW);
    expect(found.map((f) => f.kind)).toEqual(['mine-changes', 'mine-conflicts', 'mine-checks']);
    // Already so the last time: not told again.
    expect(buildFromMine('me', { authored: [broken], asked: [] }, state, DEFAULT_MINE, NOW).found).toEqual(
      [],
    );
  });

  it('a state kept before reviews were only learns them', () => {
    const older = {
      'https://github.com/octo/app/pull/7': {
        decision: 'APPROVED',
        conflicts: false,
        checks: 'success' as const,
      },
    };
    expect(buildFromMine('me', { authored: [approved], asked: [] }, older, DEFAULT_MINE, NOW).found).toEqual(
      [],
    );
  });

  it('checks that keep failing are told once, not on every push that sets them running again', () => {
    const at = (state: string) =>
      pull({ commits: { nodes: [{ commit: { statusCheckRollup: { state } } }] } });
    let known = was({ checks: 'failure', failing: true });
    for (const state of ['PENDING', 'FAILURE', 'PENDING', 'FAILURE']) {
      const next = buildFromMine('me', { authored: [at(state)], asked: [] }, known, DEFAULT_MINE, NOW);
      expect(next.found).toEqual([]);
      known = next.state;
    }
    // Passing again, then failing after a push: told.
    for (const [state, told] of [
      ['SUCCESS', 0],
      ['PENDING', 0],
      ['FAILURE', 1],
    ] as const) {
      const next = buildFromMine('me', { authored: [at(state)], asked: [] }, known, DEFAULT_MINE, NOW);
      expect(next.found).toHaveLength(told);
      known = next.state;
    }
  });

  it('one outside the latest 30 is still known, so a review that brings it back is told', () => {
    const elsewhere = {
      ...was(),
      'https://github.com/octo/app/pull/1': was()['https://github.com/octo/app/pull/7']!,
    };
    // Read now: only #1; #7 is outside the window, and kept.
    const now = buildFromMine(
      'me',
      { authored: [pull({ url: 'https://github.com/octo/app/pull/1', number: 1 })], asked: [] },
      elsewhere,
      DEFAULT_MINE,
      NOW,
    );
    expect(Object.keys(now.state).sort()).toEqual([
      'https://github.com/octo/app/pull/1',
      'https://github.com/octo/app/pull/7',
    ]);
    const back = buildFromMine('me', { authored: [approved], asked: [] }, now.state, DEFAULT_MINE, NOW);
    expect(back.found.map((f) => f.kind)).toEqual(['mine-approved']);
  });

  it('a conflict found once GitHub works it out is not news: it may have been there all along', () => {
    const first = buildFromMine(
      'me',
      { authored: [pull({ mergeable: 'UNKNOWN' })], asked: [] },
      undefined,
      DEFAULT_MINE,
      NOW,
    );
    expect(first.state).toEqual(was({ conflicts: null }));
    const next = buildFromMine(
      'me',
      { authored: [pull({ mergeable: 'CONFLICTING' })], asked: [] },
      first.state,
      DEFAULT_MINE,
      NOW,
    );
    expect(next.found).toEqual([]);
    expect(next.state).toEqual(was({ conflicts: true }));
  });

  it('a conflict GitHub is still working out stays as it was; drafts are only learnt', () => {
    const unknown = pull({ mergeable: 'UNKNOWN' });
    expect(
      buildFromMine('me', { authored: [unknown], asked: [] }, was({ conflicts: true }), DEFAULT_MINE, NOW)
        .state,
    ).toEqual(was({ conflicts: true }));
    const draft = pull({ isDraft: true, mergeable: 'CONFLICTING' });
    expect(buildFromMine('me', { authored: [draft], asked: [] }, was(), DEFAULT_MINE, NOW).found).toEqual([]);
  });
});

describe('reviews asked of you', () => {
  const asked = (daysAgo: number) =>
    pull({
      author: { login: 'bo', avatarUrl: 'https://a/bo' },
      timelineItems: {
        nodes: [{ createdAt: ago(daysAgo), requestedReviewer: { __typename: 'User', login: 'me' } }],
      },
    });

  it('your request, once seen, is kept when others asked after it push it out of what is read', () => {
    const mine = asked(3);
    const first = buildFromMine('me', { authored: [], asked: [mine] }, {}, DEFAULT_MINE, NOW);
    expect(first.asked).toEqual({ 'https://github.com/octo/app/pull/7': ago(3) });
    // A bot asked ten others since: your request is no longer among the events read.
    const crowded = pull({
      author: { login: 'bo', avatarUrl: 'https://a/bo' },
      timelineItems: {
        nodes: Array.from({ length: 10 }, () => ({
          createdAt: ago(1),
          requestedReviewer: { __typename: 'User', login: 'bot' },
        })),
      },
    });
    const next = buildFromMine('me', { authored: [], asked: [crowded] }, {}, DEFAULT_MINE, NOW, first.asked);
    expect(next.found.map((f) => [f.id, f.detail])).toEqual([[first.found[0]!.id, 'asked 3 days ago']]);
  });

  it('told once it has waited the days chosen, once per request', () => {
    expect(buildFromMine('me', { authored: [], asked: [asked(1)] }, {}, DEFAULT_MINE, NOW).found).toEqual([]);
    const { found } = buildFromMine('me', { authored: [], asked: [asked(3)] }, {}, DEFAULT_MINE, NOW);
    expect(found).toEqual([
      expect.objectContaining({
        kind: 'review-waiting',
        login: 'bo',
        detail: 'asked 3 days ago',
        id: `review-waiting:https://github.com/octo/app/pull/7:${ago(3)}`,
      }),
    ]);
    expect(
      buildFromMine('me', { authored: [], asked: [asked(1)] }, {}, { ...DEFAULT_MINE, reviewDays: 1 }, NOW)
        .found,
    ).toHaveLength(1);
  });
});

describe('checking your pull requests', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'gitmetrics-monitor-mine-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('the first look learns; a change after is told once; nothing is asked when all is off', async () => {
    let reviews: ReturnType<typeof review>[] = [];
    let calls = 0;
    const waiting = pull({
      url: 'https://github.com/octo/app/pull/9',
      number: 9,
      author: { login: 'bo', avatarUrl: 'https://a/bo' },
      timelineItems: {
        nodes: [{ createdAt: ago(4), requestedReviewer: { __typename: 'User', login: 'octo' } }],
      },
    });
    const fetchImpl = (async () => {
      calls++;
      return Response.json({
        data: {
          authored: { nodes: [pull({ latestOpinionatedReviews: { nodes: reviews } })] },
          asked: { nodes: [waiting] },
        },
      });
    }) as typeof fetch;
    const gh = new GitHubClient('token', fetchImpl);
    const store = new MonitorStore(dir, 'octo');

    // The review already waiting is learnt, not told, as is the pull request.
    await checkMonitored(gh, store, NOW);
    expect(store.view().notifications).toEqual([]);

    reviews = [review('CHANGES_REQUESTED', 'bo', ago(0.001))];
    await checkMonitored(gh, store, new Date(NOW.getTime() + 1 * EVERY));
    await checkMonitored(gh, store, new Date(NOW.getTime() + 2 * EVERY));
    expect(store.view().notifications.map((n) => n.kind)).toEqual(['mine-changes']);

    store.setMine({ kinds: [], reviewDays: 2 });
    const before = calls;
    await checkMonitored(gh, store, new Date(NOW.getTime() + 3 * EVERY));
    expect(calls).toBe(before);

    // Approved while it was all off: turned on again, that's learnt, not told as news.
    reviews = [review('APPROVED', 'bo', ago(0.0005))];
    store.setMine(DEFAULT_MINE);
    await checkMonitored(gh, store, new Date(NOW.getTime() + 4 * EVERY));
    await checkMonitored(gh, store, new Date(NOW.getTime() + 5 * EVERY));
    expect(store.view().notifications.map((n) => n.kind)).toEqual(['mine-changes']);
  });

  it('turning on waiting reviews later tells only those that come to wait from then on', async () => {
    let asked = [
      pull({
        url: 'https://github.com/octo/app/pull/9',
        number: 9,
        timelineItems: {
          nodes: [{ createdAt: ago(4), requestedReviewer: { __typename: 'User', login: 'octo' } }],
        },
      }),
    ];
    const fetchImpl = (async () =>
      Response.json({ data: { authored: { nodes: [] }, asked: { nodes: asked } } })) as typeof fetch;
    const gh = new GitHubClient('token', fetchImpl);
    const store = new MonitorStore(dir, 'octo');
    // Off, as at first: two checks, the second no longer the very first look.
    await checkMonitored(gh, store, NOW);
    await checkMonitored(gh, store, new Date(NOW.getTime() + 1 * EVERY));

    store.setMine({ ...DEFAULT_MINE, kinds: [...DEFAULT_MINE.kinds, 'review-waiting'] });
    await checkMonitored(gh, store, new Date(NOW.getTime() + 2 * EVERY));
    // The one waiting all along isn't told at once.
    expect(store.view().notifications).toEqual([]);

    // One asked of you later, once it has waited, is.
    asked = [
      ...asked,
      pull({
        url: 'https://github.com/octo/app/pull/10',
        number: 10,
        timelineItems: {
          nodes: [{ createdAt: ago(3), requestedReviewer: { __typename: 'User', login: 'octo' } }],
        },
      }),
    ];
    await checkMonitored(gh, store, new Date(NOW.getTime() + 3 * EVERY));
    expect(store.view().notifications.map((n) => n.number)).toEqual([10]);
  });

  it('a shorter wait chosen learns the reviews that now count, rather than telling them at once', async () => {
    const request = (n: number, days: number) =>
      pull({
        url: `https://github.com/octo/app/pull/${n}`,
        number: n,
        timelineItems: {
          nodes: [{ createdAt: ago(days), requestedReviewer: { __typename: 'User', login: 'octo' } }],
        },
      });
    let asked = [request(9, 3)];
    const fetchImpl = (async () =>
      Response.json({ data: { authored: { nodes: [] }, asked: { nodes: asked } } })) as typeof fetch;
    const gh = new GitHubClient('token', fetchImpl);
    const store = new MonitorStore(dir, 'octo');
    store.setMine({ ...DEFAULT_MINE, kinds: [...DEFAULT_MINE.kinds, 'review-waiting'], reviewDays: 7 });
    await checkMonitored(gh, store, NOW);
    await checkMonitored(gh, store, new Date(NOW.getTime() + 1 * EVERY));

    // From a week to a day: #9, three days in, now counts, but it was waiting already.
    store.setMine({ ...DEFAULT_MINE, kinds: [...DEFAULT_MINE.kinds, 'review-waiting'], reviewDays: 1 });
    await checkMonitored(gh, store, new Date(NOW.getTime() + 2 * EVERY));
    expect(store.view().notifications).toEqual([]);

    // One that comes to wait a day after that is told.
    asked = [...asked, request(11, 1.5)];
    await checkMonitored(gh, store, new Date(NOW.getTime() + 3 * EVERY));
    expect(store.view().notifications.map((n) => n.number)).toEqual([11]);
  });
});

describe('reading your pull requests', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'gitmetrics-monitor-mine-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('past null results GitHub leaves beside the rest', async () => {
    const fetchImpl = (async () =>
      // An organization the token isn't authorized for: its pull requests come back null.
      Response.json({
        data: { authored: { nodes: [null, pull()] }, asked: { nodes: [null] } },
      })) as typeof fetch;
    const store = new MonitorStore(dir, 'octo');
    await checkMonitored(new GitHubClient('token', fetchImpl), store, NOW);
    expect(Object.keys(store.read().mineState ?? {})).toEqual(['https://github.com/octo/app/pull/7']);
  });
});

describe('the route for your pull requests', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'gitmetrics-monitor-mine-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('keeps what you choose, and refuses what it cannot keep', async () => {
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
    expect((await (await send('/api/monitor')).json()).mine).toEqual(DEFAULT_MINE);
    // Reviews waiting on you only once asked for.
    expect(DEFAULT_MINE.kinds).toEqual(['mine-approved', 'mine-changes', 'mine-conflicts', 'mine-checks']);

    const put = (body: unknown) =>
      send('/api/monitor/settings/pulls', { method: 'PUT', body: JSON.stringify(body) });
    const saved = await (await put({ kinds: ['mine-approved', 'mine-approved'], reviewDays: 7 })).json();
    expect(saved.mine).toEqual({ kinds: ['mine-approved'], reviewDays: 7 });
    expect((await put({ kinds: ['pr-opened'], reviewDays: 2 })).status).toBe(400);
    expect((await put({ kinds: [], reviewDays: 5 })).status).toBe(400);
  });
});
