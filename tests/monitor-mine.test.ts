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
    ...overrides,
  },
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
  });
});

describe('your pull requests', () => {
  const approved = pull({
    reviewDecision: 'APPROVED',
    latestOpinionatedReviews: {
      nodes: [
        {
          state: 'APPROVED',
          submittedAt: ago(0.01),
          url: 'https://r/1',
          author: { login: 'ana', avatarUrl: 'https://a/ana' },
        },
      ],
    },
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
    expect(state).toEqual(was({ decision: 'APPROVED' }));
  });

  it('approved: by whom, and what is left', () => {
    const { found } = buildFromMine('me', { authored: [approved], asked: [] }, was(), DEFAULT_MINE, NOW);
    expect(found).toEqual([
      expect.objectContaining({
        kind: 'mine-approved',
        login: 'ana',
        avatarUrl: 'https://a/ana',
        url: 'https://r/1',
        detail: 'ready to merge',
      }),
    ]);
    // Still approved the next time: nothing new.
    expect(
      buildFromMine(
        'me',
        { authored: [approved], asked: [] },
        was({ decision: 'APPROVED' }),
        DEFAULT_MINE,
        NOW,
      ).found,
    ).toEqual([]);
  });

  it('changes requested, a conflict and checks starting to fail', () => {
    const broken = pull({
      reviewDecision: 'CHANGES_REQUESTED',
      mergeable: 'CONFLICTING',
      commits: { nodes: [{ commit: { statusCheckRollup: { state: 'FAILURE' } } }] },
    });
    const { found } = buildFromMine('me', { authored: [broken], asked: [] }, was(), DEFAULT_MINE, NOW);
    expect(found.map((f) => f.kind)).toEqual(['mine-changes', 'mine-conflicts', 'mine-checks']);
    // Already so the last time: not told again.
    const same = was({ decision: 'CHANGES_REQUESTED', conflicts: true, checks: 'failure' });
    expect(buildFromMine('me', { authored: [broken], asked: [] }, same, DEFAULT_MINE, NOW).found).toEqual([]);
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
    let decision = 'REVIEW_REQUIRED';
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
        data: { authored: { nodes: [pull({ reviewDecision: decision })] }, asked: { nodes: [waiting] } },
      });
    }) as typeof fetch;
    const gh = new GitHubClient('token', fetchImpl);
    const store = new MonitorStore(dir, 'octo');

    // The review already waiting is learnt, not told, as is the pull request.
    await checkMonitored(gh, store, NOW);
    expect(store.view().notifications).toEqual([]);

    decision = 'CHANGES_REQUESTED';
    await checkMonitored(gh, store, new Date(NOW.getTime() + 60_000));
    await checkMonitored(gh, store, new Date(NOW.getTime() + 120_000));
    expect(store.view().notifications.map((n) => n.kind)).toEqual(['mine-changes']);

    store.setMine({ kinds: [], reviewDays: 2 });
    const before = calls;
    await checkMonitored(gh, store, new Date(NOW.getTime() + 180_000));
    expect(calls).toBe(before);

    // Approved while it was all off: turned on again, that's learnt, not told as news.
    decision = 'APPROVED';
    store.setMine(DEFAULT_MINE);
    await checkMonitored(gh, store, new Date(NOW.getTime() + 240_000));
    await checkMonitored(gh, store, new Date(NOW.getTime() + 300_000));
    expect(store.view().notifications.map((n) => n.kind)).toEqual(['mine-changes']);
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
