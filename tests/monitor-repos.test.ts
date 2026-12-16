import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/server/app';
import { GitHubClient } from '../src/server/github';
import { MonitorStore, checkMonitored, newRepoNotifications } from '../src/server/monitor';
import {
  buildFromRepo,
  buildFromRuns,
  buildFromStars,
  PER_WINDOW,
  STARS_READ,
  newReferrers,
  repoQuery,
  repoSearches,
  starBurst,
  viewsBursts,
} from '../src/server/monitor-repos';
import type { RepoState } from '../src/server/monitor-repos';
import type { WatchedRepo } from '../src/shared/types';

const SINCE = '2026-03-01T12:00:00.000Z';
const NOW = new Date('2026-03-10T12:00:00Z');
const DAY = 86_400_000;
const ago = (days: number) => new Date(NOW.getTime() - days * DAY).toISOString();

const watched = (overrides: Partial<WatchedRepo> = {}): WatchedRepo => ({
  repo: 'octo/app',
  avatarUrl: 'https://avatars/octo',
  kinds: ['new-star'],
  labels: [],
  since: SINCE,
  ...overrides,
});

describe('new stars', () => {
  const edge = (login: string, starredAt: string) => ({
    starredAt,
    node: { login, avatarUrl: `https://a/${login}` },
  });

  it('each one, by who gave it, told once per person', () => {
    const raw = {
      stargazerCount: 12,
      stargazers: { edges: [edge('ana', ago(0.01)), edge('bo', ago(0.02))] },
    };
    expect(buildFromStars(watched(), raw, NOW)).toEqual([
      expect.objectContaining({
        kind: 'new-star',
        login: 'ana',
        id: 'new-star:octo/app:ana',
        avatarUrl: 'https://a/ana',
      }),
      expect.objectContaining({ kind: 'new-star', login: 'bo', id: 'new-star:octo/app:bo' }),
    ]);
  });

  it('every star read new: there may be more, and it says so', () => {
    const w = watched({ since: ago(30) });
    const edges = Array.from({ length: STARS_READ }, (_, i) => edge(`p${i}`, ago(1 - i / 1000)));
    const found = buildFromStars(w, { stargazerCount: 5000, stargazers: { edges } }, NOW);
    expect(newRepoNotifications(w, found, new Set()).notifications).toEqual([
      expect.objectContaining({ kind: 'new-star', detail: 'and 99+ others' }),
    ]);
  });

  it('only those since monitoring began; a few one by one, many as one with how many others', () => {
    const w = watched({ since: ago(1) });
    const found = (logins: string[]) =>
      buildFromStars(
        w,
        {
          stargazerCount: 100,
          stargazers: { edges: [edge('old', ago(2)), ...logins.map((l, i) => edge(l, ago(0.5 - i / 100)))] },
        },
        NOW,
      );

    const few = newRepoNotifications(w, found(['ana', 'bo']), new Set());
    expect(few.notifications.map((n) => n.login)).toEqual(['ana', 'bo']);

    // Those two already told; five more at once come as one, the latest named.
    const many = newRepoNotifications(
      w,
      found(['ana', 'bo', 'cy', 'di', 'ed', 'fa', 'gu']),
      new Set(few.seen),
    );
    expect(many.notifications).toEqual([
      expect.objectContaining({
        kind: 'new-star',
        login: 'gu',
        detail: 'and 4 others',
        url: 'https://github.com/octo/app/stargazers',
      }),
    ]);
    expect(newRepoNotifications(w, found(['ana', 'gu']), new Set(many.seen)).notifications).toEqual([]);
  });
});

describe('a burst of stars', () => {
  it('many more in the last day than it usually gets a day', () => {
    // Two a day for ten days, then 30 in the last day.
    const before = Array.from({ length: 20 }, (_, i) => ago(1.5 + i / 2));
    const today = Array.from({ length: 30 }, (_, i) => ago(i / 40));
    const burst = starBurst([...before, ...today], 500, '2020-01-01T00:00:00Z', NOW);
    expect(burst).toEqual({ count: 30, more: false, usual: expect.closeTo(2, 0) });
  });

  it('not a busy repository on an ordinary day, nor a handful of stars', () => {
    const steady = Array.from({ length: 100 }, (_, i) => ago(i / 20));
    expect(starBurst(steady, 50_000, '2015-01-01T00:00:00Z', NOW)).toBeNull();
    expect(starBurst([ago(0.1), ago(0.2), ago(0.3)], 3, ago(30), NOW)).toBeNull();
  });

  it('a hundred or more in a day, against all its stars when those read are all from today', () => {
    const today = Array.from({ length: 100 }, (_, i) => ago(i / 200));
    expect(starBurst(today, 400, ago(1000), NOW)).toEqual({
      count: 100,
      more: true,
      usual: expect.any(Number),
    });
  });

  it('told once a day, with what is usual', () => {
    const today = Array.from({ length: 30 }, (_, i) => ago(i / 40));
    const raw = {
      stargazerCount: 60,
      createdAt: ago(300),
      stargazers: { edges: today.map((starredAt) => ({ starredAt })) },
    };
    const found = buildFromStars(watched({ kinds: ['stars-burst'] }), raw, NOW);
    expect(found).toEqual([
      expect.objectContaining({
        kind: 'stars-burst',
        id: 'stars-burst:octo/app:2026-03-10',
        title: '30 stars in a day',
        detail: 'usually less than one a day',
      }),
    ]);
  });
});

describe('traffic', () => {
  const days = (counts: number[]) =>
    counts.map((count, i) => ({ timestamp: `2026-03-${String(i + 1).padStart(2, '0')}T00:00:00Z`, count }));

  it('a burst of views is a recent day against the median of the days before it', () => {
    expect(viewsBursts(days([20, 25, 18, 400, 22, 19, 21, 24, 260]))).toEqual([
      { day: '2026-03-09', count: 260, usual: 21.5 },
    ]);
    expect(viewsBursts(days([20, 25, 18, 22, 19, 21, 24, 40]))).toEqual([]);
    // Too few days before it to say what's usual.
    expect(viewsBursts(days([2, 3, 500]))).toEqual([]);
  });

  it('the day that ended between two reads is weighed whole, though today has begun', () => {
    // Yesterday ended at 120, read at 40 an hour before midnight; today has only just begun.
    expect(viewsBursts(days([20, 25, 18, 22, 19, 21, 24, 120, 3]))).toEqual([
      { day: '2026-03-08', count: 120, usual: 21 },
    ]);
  });

  it('a site seen with few views at first is told once it has enough', () => {
    const first = newReferrers([], [{ referrer: 'small.example', count: 3 }]);
    expect(first).toEqual({ fresh: [], known: [] });
    expect(newReferrers(first.known, [{ referrer: 'small.example', count: 500 }]).fresh).toEqual([
      { referrer: 'small.example', count: 500 },
    ]);
  });

  it('a site is new only once known sites were learnt, and only with enough views', () => {
    const first = newReferrers(undefined, [{ referrer: 'google.com', count: 300 }]);
    expect(first).toEqual({ fresh: [], known: ['google.com'] });
    const next = newReferrers(first.known, [
      { referrer: 'Google.com', count: 320 },
      { referrer: 'news.ycombinator.com', count: 1200 },
      { referrer: 'tiny.example', count: 3 },
    ]);
    expect(next.fresh).toEqual([{ referrer: 'news.ycombinator.com', count: 1200 }]);
    // A site with too few views isn't learnt: it's told once it has enough.
    expect(next.known).toEqual(['Google.com', 'news.ycombinator.com']);
  });
});

describe('what comes into a repository', () => {
  it('asks for pull requests and issues only when wanted, issues by any of the labels', () => {
    expect(repoSearches(watched(), SINCE)).toEqual({});
    expect(
      repoSearches(
        watched({ kinds: ['first-contribution', 'repo-issue'], labels: ['bug', 'good first'] }),
        SINCE,
      ),
    ).toEqual({
      pulls: 'is:pr repo:octo/app created:>=2026-03-01T12:00:00Z sort:created-asc',
      issues:
        'is:issue repo:octo/app updated:>=2026-03-01T12:00:00Z label:"bug","good first" sort:updated-asc',
    });
  });

  it('puts several repositories in one query, each asking only for what its kinds need', () => {
    const { query, variables } = repoQuery([
      { watched: watched({ kinds: ['actions-failed'] }), since: SINCE },
      { watched: watched({ repo: 'octo/web', kinds: ['repo-release', 'first-contribution'] }), since: SINCE },
    ]);
    expect(variables).toMatchObject({
      o0: 'octo',
      n0: 'app',
      o1: 'octo',
      n1: 'web',
      p1q: expect.stringContaining('repo:octo/web'),
    });
    expect(query).toContain(
      'r0: repository(owner: $o0, name: $n0) { nameWithOwner stargazerCount createdAt defaultBranchRef { name } }',
    );
    expect(query).toContain('releases(first: 10');
    expect(query).not.toContain('p0:');
    expect(query).toContain('p1: search(query: $p1q');
  });

  it('with labels, an issue counts from when one was put on, not from when it was opened', () => {
    const issue = (n: number, labelledAt: string | null) => ({
      title: `Issue ${n}`,
      number: n,
      url: `https://i/${n}`,
      createdAt: ago(20),
      updatedAt: ago(0.01),
      author: { login: 'cy', avatarUrl: '' },
      labels: { nodes: [{ name: 'bug' }] },
      timelineItems: { nodes: labelledAt ? [{ createdAt: labelledAt, label: { name: 'Bug' } }] : [] },
    });
    const window = { labels: ['bug'], since: ago(0.1) };
    // Opened weeks ago, labelled now: told. Labelled weeks ago and only commented on now: not.
    const found = buildFromRepo(
      { repo: null, pulls: [], issues: [issue(1, ago(0.02)), issue(2, ago(19))] },
      window,
    );
    expect(found.map((f) => [f.title, f.at])).toEqual([['Issue 1', ago(0.02)]]);
    expect(found[0]).toMatchObject({ id: 'repo-issue:https://i/1', detail: 'bug' });
  });

  it('first-time contributors only, published releases only, and issues with their labels', () => {
    const found = buildFromRepo({
      repo: {
        releases: {
          nodes: [
            {
              name: 'Spring',
              tagName: 'v2.0',
              url: 'https://r/2',
              publishedAt: SINCE,
              isDraft: false,
              author: null,
            },
            {
              name: null,
              tagName: 'v2.1',
              url: 'https://r/3',
              publishedAt: null,
              isDraft: true,
              author: null,
            },
          ],
        },
      },
      pulls: [
        {
          title: 'Fix typo',
          number: 3,
          url: 'https://p/3',
          createdAt: SINCE,
          authorAssociation: 'FIRST_TIME_CONTRIBUTOR',
          author: { login: 'ana', avatarUrl: 'https://a/ana' },
        },
        {
          title: 'Refactor',
          number: 4,
          url: 'https://p/4',
          createdAt: SINCE,
          authorAssociation: 'MEMBER',
          author: { login: 'bo', avatarUrl: '' },
        },
      ],
      issues: [
        {
          title: 'Crash',
          number: 9,
          url: 'https://i/9',
          createdAt: SINCE,
          author: { login: 'cy', avatarUrl: '' },
          labels: { nodes: [{ name: 'bug' }] },
        },
      ],
    });
    expect(found.map((f) => [f.kind, f.title, f.detail])).toEqual([
      ['repo-release', 'Spring', 'v2.0'],
      ['first-contribution', 'Fix typo', null],
      ['repo-issue', 'Crash', 'bug'],
    ]);
  });

  describe('a workflow failing', () => {
    const run = (id: number, workflow: number, conclusion: string) => ({
      id,
      name: `Workflow ${workflow}`,
      html_url: `https://runs/${id}`,
      workflow_id: workflow,
      conclusion,
      head_branch: 'main',
      created_at: SINCE,
      updated_at: SINCE,
      head_commit: { message: 'Bump\n\nmore' },
    });

    it('is only learnt the first time, from its latest run', () => {
      const first = buildFromRuns([run(3, 1, 'failure'), run(2, 1, 'success')], undefined);
      expect(first.found).toEqual([]);
      expect(first.workflows).toEqual({ '1': { run: 3, attempt: 1, failing: true } });
    });

    it('told when one known not to be failing fails, once, however many failed runs follow', () => {
      const known = { '1': { run: 2, failing: false }, '2': { run: 1, failing: false } };
      // Newest first: workflow 1 failed twice after its success; workflow 2 broke on its latest run.
      const { found, workflows } = buildFromRuns(
        [
          run(5, 1, 'failure'),
          run(4, 2, 'failure'),
          run(3, 1, 'failure'),
          run(2, 1, 'success'),
          run(1, 2, 'success'),
        ],
        known,
      );
      expect(found.map((f) => f.url)).toEqual(['https://runs/3', 'https://runs/4']);
      expect(found[1]).toMatchObject({ title: 'Workflow 2', detail: 'main · Bump' });
      expect(workflows).toEqual({
        '1': { run: 5, attempt: 1, failing: true },
        '2': { run: 4, attempt: 1, failing: true },
      });
    });

    it('a long failure is not told again as the window of runs read moves on', () => {
      // Failing for a long while: each check reads the latest few, none of them a success.
      let known = buildFromRuns([run(10, 1, 'failure'), run(9, 1, 'failure')], undefined).workflows;
      for (const latest of [11, 12, 13]) {
        const next = buildFromRuns([run(latest, 1, 'failure'), run(latest - 1, 1, 'failure')], known);
        expect(next.found).toEqual([]);
        known = next.workflows;
      }
      // Fixed, then broken again: told again.
      known = buildFromRuns([run(14, 1, 'success')], known).workflows;
      expect(buildFromRuns([run(15, 1, 'failure'), run(14, 1, 'success')], known).found).toHaveLength(1);
    });

    it('a run run again counts: passing on its new attempt, its next failure is told', () => {
      const again = (id: number, attempt: number, conclusion: string) => ({
        ...run(id, 1, conclusion),
        run_attempt: attempt,
      });
      let known = buildFromRuns([again(5, 1, 'failure')], undefined).workflows;
      // The same run, run again, passes: it's no longer failing.
      known = buildFromRuns([again(5, 2, 'success')], known).workflows;
      expect(known).toEqual({ '1': { run: 5, attempt: 2, failing: false } });
      // Read again unchanged: nothing.
      expect(buildFromRuns([again(5, 2, 'success')], known).found).toEqual([]);
      // Its next failure is told.
      expect(buildFromRuns([again(6, 1, 'failure'), again(5, 2, 'success')], known).found).toHaveLength(1);
    });

    it('timing out or failing to start is failing too', () => {
      for (const conclusion of ['timed_out', 'startup_failure']) {
        const told = buildFromRuns([run(2, 1, conclusion)], { '1': { run: 1, failing: false } });
        expect(told.found).toHaveLength(1);
      }
      expect(
        buildFromRuns([run(2, 1, 'action_required')], { '1': { run: 1, failing: false } }).found,
      ).toEqual([]);
    });

    it('failing again on a later attempt, after one that passed, is told again', () => {
      const again = (attempt: number, conclusion: string) => ({
        ...run(5, 1, conclusion),
        run_attempt: attempt,
      });
      const w = watched({ kinds: ['actions-failed'] });
      const seen = new Set<string>();
      let known: RepoState['workflows'] = { '1': { run: 4, attempt: 1, failing: false } };
      const told: number[] = [];
      for (const [attempt, conclusion] of [
        [1, 'failure'],
        [2, 'success'],
        [3, 'failure'],
      ] as const) {
        const next = buildFromRuns([again(attempt, conclusion)], known);
        told.push(newRepoNotifications(w, next.found, seen).notifications.length);
        known = next.workflows;
      }
      expect(told).toEqual([1, 0, 1]);
    });

    it('a run run again counts from when its attempt started, not when the run was made', () => {
      const again = { ...run(5, 1, 'failure'), run_attempt: 2, run_started_at: '2026-03-09T00:00:00Z' };
      const { found } = buildFromRuns([again], { '1': { run: 5, attempt: 1, failing: false } });
      expect(found[0]?.at).toBe('2026-03-09T00:00:00Z');
    });

    it('a cancelled run neither breaks nor fixes it', () => {
      const known = { '1': { run: 1, failing: false } };
      const next = buildFromRuns([run(3, 1, 'failure'), run(2, 1, 'cancelled')], known);
      expect(next.found).toHaveLength(1);
      expect(buildFromRuns([run(2, 1, 'cancelled')], { '1': { run: 1, failing: true } }).workflows).toEqual({
        '1': { run: 2, attempt: 1, failing: true },
      });
    });
  });

  it('what you did yourself is left out: your own issues, releases and stars', () => {
    const w = watched({ kinds: ['repo-issue', 'repo-release', 'new-star', 'actions-failed'] });
    const by = (kind: 'repo-issue' | 'repo-release' | 'new-star' | 'actions-failed', login: string) => ({
      kind,
      login,
      title: kind,
      number: null,
      url: `https://x/${kind}/${login}`,
      detail: null,
      at: '2026-03-02T00:00:00Z',
    });
    const found = [
      by('repo-issue', 'Octo'),
      by('repo-release', 'octo'),
      by('new-star', 'OCTO'),
      by('repo-issue', 'ana'),
      by('actions-failed', 'octo'),
    ];
    const told = newRepoNotifications(w, found, new Set(), 'octo').notifications;
    // Others' issues are told, and a workflow failing still is, whoever pushed.
    expect(told.map((n) => `${n.kind}:${n.login}`).sort()).toEqual(['actions-failed:octo', 'repo-issue:ana']);
  });

  it('notifications only of kinds asked for, since monitoring began, each once', () => {
    const w = watched({ kinds: ['repo-release'] });
    const found = [
      {
        kind: 'repo-release' as const,
        login: '',
        title: 'v1',
        number: null,
        url: 'https://r/1',
        detail: null,
        at: '2026-03-02T00:00:00Z',
      },
      {
        kind: 'repo-release' as const,
        login: '',
        title: 'v0',
        number: null,
        url: 'https://r/0',
        detail: null,
        at: '2026-02-01T00:00:00Z',
      },
      {
        kind: 'repo-issue' as const,
        login: 'cy',
        title: 'Crash',
        number: 9,
        url: 'https://i/9',
        detail: null,
        at: '2026-03-02T00:00:00Z',
      },
    ];
    const first = newRepoNotifications(w, found, new Set());
    expect(first.notifications).toEqual([
      expect.objectContaining({
        kind: 'repo-release',
        title: 'v1',
        repo: 'octo/app',
        avatarUrl: 'https://avatars/octo',
      }),
    ]);
    expect(newRepoNotifications(w, found, new Set(first.seen)).notifications).toEqual([]);
  });
});

describe('checking every repository monitored', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'gitmetrics-monitor-repos-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('stars, releases, runs and traffic, each told once, and traffic read once an hour', async () => {
    // A star from before monitoring began; another comes in before the second check.
    const stargazers = [
      { starredAt: '2026-03-01T00:00:00Z', node: { login: 'old', avatarUrl: 'https://a/old' } },
    ];
    const calls: string[] = [];
    const fetchImpl = (async (input: string | URL | Request, init: RequestInit = {}) => {
      const url = String(input);
      calls.push(url);
      if (url.endsWith('/graphql')) {
        return Response.json({
          data: {
            r0: {
              stargazerCount: stargazers.length,
              createdAt: '2020-01-01T00:00:00Z',
              stargazers: { edges: stargazers },
              defaultBranchRef: { name: 'main' },
              releases: {
                nodes: [
                  {
                    name: null,
                    tagName: 'v3',
                    url: 'https://r/3',
                    publishedAt: '2026-03-10T11:59:00Z',
                    isDraft: false,
                    author: { login: 'ana', avatarUrl: 'https://a/ana' },
                  },
                ],
              },
            },
          },
        });
      }
      if (url.includes('/actions/runs')) {
        if ((init.headers as Record<string, string>)['If-None-Match'] === '"runs"')
          return new Response(null, { status: 304 });
        return Response.json(
          {
            workflow_runs: [
              {
                name: 'CI',
                id: 1,
                html_url: 'https://runs/1',
                workflow_id: 1,
                conclusion: 'failure',
                head_branch: 'main',
                created_at: '2026-03-10T11:58:00Z',
                updated_at: '2026-03-10T11:59:00Z',
              },
            ],
          },
          { headers: { etag: '"runs"' } },
        );
      }
      if (url.includes('/traffic/popular/referrers'))
        return Response.json([{ referrer: 'google.com', count: 40 }]);
      return Response.json({ message: 'Not Found' }, { status: 404 });
    }) as typeof fetch;
    const gh = new GitHubClient('token', fetchImpl);
    const store = new MonitorStore(dir, 'octo');
    store.watchRepo(
      {
        repo: 'octo/app',
        avatarUrl: 'https://avatars/octo',
        kinds: ['new-star', 'repo-release', 'actions-failed', 'new-referrer'],
        labels: [],
      },
      new Date('2026-03-10T11:00:00Z'),
    );

    await checkMonitored(gh, store, NOW);
    // The first look learns the sites and the workflow, already failing; the release is news, the old star isn't.
    expect(
      store
        .view()
        .notifications.map((n) => n.kind)
        .sort(),
    ).toEqual(['repo-release']);

    stargazers.push({
      starredAt: '2026-03-10T12:00:30Z',
      node: { login: 'ana', avatarUrl: 'https://a/ana' },
    });
    await checkMonitored(gh, store, new Date(NOW.getTime() + 60_000));
    const view = store.view();
    expect(view.notifications.map((n) => n.kind).sort()).toEqual(['new-star', 'repo-release']);
    expect(view.notifications.find((n) => n.kind === 'new-star')).toMatchObject({
      login: 'ana',
      avatarUrl: 'https://a/ana',
    });
    // Traffic once in the hour; runs asked again with their ETag.
    expect(calls.filter((c) => c.includes('/traffic/'))).toHaveLength(1);
    expect(calls.filter((c) => c.includes('/actions/runs'))).toHaveLength(2);
  });
});

describe('a kind turned off and on again', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'gitmetrics-monitor-repos-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('learns afresh: the sites that came while it was off are not told at once', async () => {
    let referrers = [{ referrer: 'google.com', count: 40 }];
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith('/graphql'))
        return Response.json({ data: { r0: { stargazerCount: 1, createdAt: SINCE } } });
      if (url.includes('/traffic/popular/referrers')) return Response.json(referrers);
      return Response.json({ message: 'Not Found' }, { status: 404 });
    }) as typeof fetch;
    const gh = new GitHubClient('token', fetchImpl);
    const store = new MonitorStore(dir, 'octo');
    store.setMine({ kinds: [], reviewDays: 2 });
    const choice = (kinds: WatchedRepo['kinds']) => ({
      repo: 'octo/app',
      avatarUrl: 'https://avatars/octo',
      kinds,
      labels: [],
    });
    const hour = 60 * 60_000;
    store.watchRepo(choice(['new-referrer']), NOW);
    await checkMonitored(gh, store, NOW);

    // Off for a while, as sites come and go.
    store.watchRepo(choice(['repo-release']));
    await checkMonitored(gh, store, new Date(NOW.getTime() + hour));
    expect(store.read().repoState['repo:octo/app']?.referrers).toBeUndefined();
    referrers = [...referrers, { referrer: 'news.example', count: 900 }];

    // On again: what's there now is learnt, not told.
    store.watchRepo(choice(['repo-release', 'new-referrer']));
    await checkMonitored(gh, store, new Date(NOW.getTime() + 2 * hour));
    expect(store.view().notifications).toEqual([]);
  });
});

describe('a kind turned on after monitoring began', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'gitmetrics-monitor-repos-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('counts from when it was turned on: an older release is not told, a later one is', () => {
    const store = new MonitorStore(dir, 'octo');
    const choice = (kinds: WatchedRepo['kinds']) => ({
      repo: 'octo/app',
      avatarUrl: 'https://avatars/octo',
      kinds,
      labels: [],
    });
    store.watchRepo(choice(['new-star']), new Date('2026-03-01T00:00:00Z'));
    store.watchRepo(choice(['new-star', 'repo-release']), new Date('2026-03-20T00:00:00Z'));
    const w = store.read().repos[0]!;
    expect(w.since).toBe('2026-03-01T00:00:00.000Z');
    expect(w.kindsSince).toEqual({ 'repo-release': '2026-03-20T00:00:00.000Z' });
    const release = (at: string) => ({
      kind: 'repo-release' as const,
      login: '',
      title: at,
      number: null,
      url: `https://r/${at}`,
      detail: null,
      at,
    });
    const star = {
      kind: 'new-star' as const,
      id: 'new-star:octo/app:ana',
      login: 'ana',
      title: '',
      number: null,
      url: 'https://github.com/ana',
      detail: null,
      at: '2026-03-10T00:00:00Z',
    };
    const told = newRepoNotifications(
      w,
      [release('2026-03-10T00:00:00Z'), release('2026-03-21T00:00:00Z'), star],
      new Set(),
    );
    // The star counts from the start; the release only from when releases were turned on.
    expect(told.notifications.map((n) => (n.kind === 'new-star' ? 'star' : n.title)).sort()).toEqual([
      '2026-03-21T00:00:00Z',
      'star',
    ]);
    // Kept as it changes again; let go of once the kind is off.
    store.watchRepo(choice(['new-star', 'repo-release', 'repo-issue']), new Date('2026-03-25T00:00:00Z'));
    expect(store.read().repos[0]!.kindsSince).toEqual({
      'repo-release': '2026-03-20T00:00:00.000Z',
      'repo-issue': '2026-03-25T00:00:00.000Z',
    });
    store.watchRepo(choice(['new-star']), new Date('2026-03-26T00:00:00Z'));
    expect(store.read().repos[0]!.kindsSince).toBeUndefined();
  });

  it('renamed or moved, it is known by its new name, with all it knew, so its searches find it', async () => {
    const queries: string[] = [];
    const fetchImpl = (async (_: unknown, init: RequestInit = {}) => {
      const { variables } = JSON.parse(String(init.body)) as { variables: Record<string, string> };
      queries.push(variables.p0q ?? '');
      return Response.json({
        data: { r0: { nameWithOwner: 'acme/app', stargazerCount: 1, createdAt: SINCE }, p0: { nodes: [] } },
      });
    }) as typeof fetch;
    const store = new MonitorStore(dir, 'octo');
    store.setMine({ kinds: [], reviewDays: 2 });
    store.watchRepo(
      { repo: 'octo/app', avatarUrl: 'https://avatars/octo', kinds: ['first-contribution'], labels: [] },
      NOW,
    );
    store.write({
      ...store.read(),
      seen: { 'repo:octo/app': ['told'] },
      checkedAt: { 'repo:octo/app': NOW.toISOString() },
    });
    const gh = new GitHubClient('token', fetchImpl);

    await checkMonitored(gh, store, new Date(NOW.getTime() + 60_000));
    const after = store.read();
    expect(after.repos.map((r) => r.repo)).toEqual(['acme/app']);
    expect(after.seen).toEqual({ 'repo:acme/app': ['told'] });
    // Not marked checked by the old name's empty search: the window is read again by the new one.
    expect(after.checkedAt).toEqual({ 'repo:acme/app': NOW.toISOString() });

    await checkMonitored(gh, store, new Date(NOW.getTime() + 120_000));
    expect(queries[1]).toContain('repo:acme/app');
    expect(store.read().checkedAt['repo:acme/app']).toBe(new Date(NOW.getTime() + 120_000).toISOString());
  });

  it('a busy window is read whole, a page at a time, oldest first', async () => {
    const asked: string[] = [];
    // The first page is full: fifty pull requests, a minute apart, from the start.
    const page = Array.from({ length: PER_WINDOW }, (_, i) => ({
      title: `PR ${i}`,
      number: i,
      url: `https://p/${i}`,
      createdAt: new Date(NOW.getTime() + i * 60_000).toISOString(),
      authorAssociation: 'MEMBER',
      author: { login: 'bot', avatarUrl: '' },
    }));
    const fetchImpl = (async (_: unknown, init: RequestInit = {}) => {
      const { variables } = JSON.parse(String(init.body)) as { variables: Record<string, string> };
      asked.push(variables.p0q ?? '');
      return Response.json({
        data: { r0: { stargazerCount: 1, createdAt: SINCE }, p0: { nodes: asked.length === 1 ? page : [] } },
      });
    }) as typeof fetch;
    const store = new MonitorStore(dir, 'octo');
    store.setMine({ kinds: [], reviewDays: 2 });
    store.watchRepo(
      { repo: 'octo/app', avatarUrl: 'https://avatars/octo', kinds: ['first-contribution'], labels: [] },
      NOW,
    );
    const gh = new GitHubClient('token', fetchImpl);
    await checkMonitored(gh, store, new Date(NOW.getTime() + 2 * 60 * 60_000));
    // Read as far as the page's last, not up to now: the next search starts from there.
    await checkMonitored(gh, store, new Date(NOW.getTime() + 2 * 60 * 60_000 + 60_000));
    expect(asked[0]).toContain('sort:created-asc');
    expect(asked[1]).toContain(`created:>=${page.at(-1)!.createdAt.slice(0, 19)}Z`);
  });

  it('an empty repository, with no default branch, is still marked checked', async () => {
    const fetchImpl = (async () =>
      Response.json({
        data: { r0: { stargazerCount: 0, createdAt: SINCE, defaultBranchRef: null } },
      })) as typeof fetch;
    const store = new MonitorStore(dir, 'octo');
    store.setMine({ kinds: [], reviewDays: 2 });
    store.watchRepo(
      { repo: 'octo/app', avatarUrl: 'https://avatars/octo', kinds: ['actions-failed'], labels: [] },
      NOW,
    );
    await checkMonitored(new GitHubClient('token', fetchImpl), store, NOW);
    expect(store.read().checkedAt['repo:octo/app']).toBe(NOW.toISOString());
  });

  it('null results GitHub leaves beside the rest are passed over, the rest still read', async () => {
    const fetchImpl = (async () =>
      Response.json({
        data: {
          r0: { stargazerCount: 1, createdAt: SINCE, releases: { nodes: [null] } },
          p0: {
            nodes: [
              null,
              {
                title: 'Fix',
                number: 3,
                url: 'https://p/3',
                createdAt: new Date(NOW.getTime() + 1000).toISOString(),
                authorAssociation: 'FIRST_TIME_CONTRIBUTOR',
                author: { login: 'ana', avatarUrl: '' },
              },
            ],
          },
        },
      })) as typeof fetch;
    const store = new MonitorStore(dir, 'octo');
    store.setMine({ kinds: [], reviewDays: 2 });
    store.watchRepo(
      {
        repo: 'octo/app',
        avatarUrl: 'https://avatars/octo',
        kinds: ['first-contribution', 'repo-release'],
        labels: [],
      },
      NOW,
    );
    await checkMonitored(new GitHubClient('token', fetchImpl), store, new Date(NOW.getTime() + 60_000));
    expect(store.view().notifications.map((n) => n.kind)).toEqual(['first-contribution']);
    expect(store.read().checkedAt['repo:octo/app']).toBeDefined();
  });

  it("runs it can't read (no access to Actions) don't hold new pull requests and issues back", async () => {
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith('/graphql'))
        return Response.json({
          data: {
            r0: { stargazerCount: 1, createdAt: SINCE, defaultBranchRef: { name: 'main' } },
            p0: { nodes: [] },
          },
        });
      return Response.json({ message: 'Resource not accessible by personal access token' }, { status: 403 });
    }) as typeof fetch;
    const store = new MonitorStore(dir, 'octo');
    store.setMine({ kinds: [], reviewDays: 2 });
    store.watchRepo(
      {
        repo: 'octo/app',
        avatarUrl: 'https://avatars/octo',
        kinds: ['first-contribution', 'actions-failed'],
        labels: [],
      },
      NOW,
    );
    await checkMonitored(new GitHubClient('token', fetchImpl), store, NOW);
    expect(store.read().checkedAt['repo:octo/app']).toBe(NOW.toISOString());
  });

  it('a page full of results, one of them null, still counts as full', async () => {
    const page = [
      null,
      ...Array.from({ length: PER_WINDOW - 1 }, (_, i) => ({
        title: `PR ${i}`,
        number: i,
        url: `https://p/${i}`,
        createdAt: new Date(NOW.getTime() + i * 60_000).toISOString(),
        authorAssociation: 'MEMBER',
        author: { login: 'bot', avatarUrl: '' },
      })),
    ];
    const fetchImpl = (async () =>
      Response.json({
        data: { r0: { stargazerCount: 1, createdAt: SINCE }, p0: { nodes: page } },
      })) as typeof fetch;
    const store = new MonitorStore(dir, 'octo');
    store.setMine({ kinds: [], reviewDays: 2 });
    store.watchRepo(
      { repo: 'octo/app', avatarUrl: 'https://avatars/octo', kinds: ['first-contribution'], labels: [] },
      NOW,
    );
    const at = new Date(NOW.getTime() + 2 * 60 * 60_000);
    await checkMonitored(new GitHubClient('token', fetchImpl), store, at);
    // Read as far as its last, not up to now.
    expect(Date.parse(store.read().checkedAt['repo:octo/app']!)).toBeLessThan(at.getTime());
  });

  it('renamed, what was told stays told: its stars are not told again under the new name', async () => {
    let name = 'octo/app';
    const stargazers = [
      { starredAt: new Date(NOW.getTime() + 1000).toISOString(), node: { login: 'ana', avatarUrl: '' } },
    ];
    const fetchImpl = (async () =>
      Response.json({
        data: {
          r0: { nameWithOwner: name, stargazerCount: 1, createdAt: SINCE, stargazers: { edges: stargazers } },
        },
      })) as typeof fetch;
    const gh = new GitHubClient('token', fetchImpl);
    const store = new MonitorStore(dir, 'octo');
    store.setMine({ kinds: [], reviewDays: 2 });
    store.watchRepo(
      { repo: 'octo/app', avatarUrl: 'https://avatars/octo', kinds: ['new-star'], labels: [] },
      NOW,
    );
    await checkMonitored(gh, store, new Date(NOW.getTime() + 60_000));
    expect(store.view().notifications).toHaveLength(1);
    name = 'acme/App2';
    await checkMonitored(gh, store, new Date(NOW.getTime() + 120_000));
    await checkMonitored(gh, store, new Date(NOW.getTime() + 180_000));
    expect(store.read().repos.map((r) => r.repo)).toEqual(['acme/App2']);
    expect(store.view().notifications).toHaveLength(1);
    expect(store.read().seen['repo:acme/app2']).toContain('new-star:acme/app2:ana');
  });

  it('a search GitHub failed leaves the repository unchecked, so its window is read again', async () => {
    const fetchImpl = (async () =>
      Response.json({
        data: { r0: { stargazerCount: 1, createdAt: SINCE }, p0: null },
        errors: [{ message: 'Something went wrong' }],
      })) as typeof fetch;
    const store = new MonitorStore(dir, 'octo');
    store.setMine({ kinds: [], reviewDays: 2 });
    store.watchRepo(
      { repo: 'octo/app', avatarUrl: 'https://avatars/octo', kinds: ['first-contribution'], labels: [] },
      NOW,
    );
    await checkMonitored(new GitHubClient('token', fetchImpl), store, NOW);
    expect(store.read().checkedAt['repo:octo/app']).toBeUndefined();
  });
});

describe('the repository monitoring routes', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'gitmetrics-monitor-repos-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('starts, changes and stops monitoring a repository, and refuses what it cannot monitor', async () => {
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
    const put = (body: unknown, repo = 'octo/app') =>
      send(`/api/monitor/repo/${repo}`, { method: 'PUT', body: JSON.stringify(body) });

    const started = await (
      await put({
        avatarUrl: 'https://avatars/octo',
        kinds: ['new-star', 'repo-issue'],
        labels: [' bug ', 'bug'],
      })
    ).json();
    expect(started.repos).toEqual([
      expect.objectContaining({
        repo: 'octo/app',
        kinds: ['new-star', 'repo-issue'],
        labels: ['bug'],
      }),
    ]);
    expect(started.watched).toEqual([]);

    const changed = await (await put({ avatarUrl: 'https://avatars/octo', kinds: ['repo-release'] })).json();
    expect(changed.repos).toEqual([
      expect.objectContaining({ kinds: ['repo-release'], since: started.repos[0].since }),
    ]);

    expect((await put({ avatarUrl: 'https://avatars/octo', kinds: ['pr-opened'] })).status).toBe(400);
    expect((await put({ avatarUrl: 'http://avatars/octo', kinds: ['repo-release'] })).status).toBe(400);
    expect(
      (await put({ avatarUrl: 'https://avatars/octo', kinds: ['repo-release'], labels: [''] })).status,
    ).toBe(400);
    // A quote would end the label's quotes in the search, and let it look elsewhere.
    expect(
      (
        await put({
          avatarUrl: 'https://avatars/octo',
          kinds: ['repo-issue'],
          labels: ['x" repo:other/repo'],
        })
      ).status,
    ).toBe(400);

    const stopped = await (await send('/api/monitor/repo/octo/app', { method: 'DELETE' })).json();
    expect(stopped.repos).toEqual([]);
  });
});
