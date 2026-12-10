import { describe, expect, it } from 'vitest';
import type { GitHubClient } from '../src/server/github';
import {
  ACCOUNT,
  SEARCH_TEXT,
  buildBaseline,
  checksState,
  getMyPulls,
  percentile,
  readChecks,
  reviewRequestedAt,
  searchQueries,
  toMyPull,
  type RawListPull,
} from '../src/server/metrics/mine';

const at = (hours: number) => new Date(Date.UTC(2026, 10, 1) + hours * 3_600_000).toISOString();

function pull(overrides: Partial<RawListPull> = {}): RawListPull {
  return {
    number: 1,
    title: 'A change',
    url: '',
    state: 'OPEN',
    isDraft: false,
    createdAt: at(0),
    updatedAt: at(10),
    mergedAt: null,
    closedAt: null,
    additions: 10,
    deletions: 2,
    reviewDecision: null,
    author: { login: 'ana', avatarUrl: '' },
    repository: { nameWithOwner: 'octo/app', name: 'app', owner: { login: 'octo', avatarUrl: '' } },
    reviews: { nodes: [] },
    reviewRequests: { nodes: [] },
    timelineItems: { nodes: [] },
    commits: { nodes: [] },
    ...overrides,
  };
}

describe('checks', () => {
  it('counts a run that was cancelled and started again by its latest run only', () => {
    const checks = readChecks([
      { name: 'title', conclusion: 'CANCELLED', startedAt: at(0), completedAt: at(0.01) },
      {
        name: 'title',
        conclusion: 'SUCCESS',
        startedAt: at(1),
        completedAt: at(1.01),
        detailsUrl: 'https://github.com/octo/app/runs/2',
      },
      { name: 'tests', conclusion: 'SUCCESS', startedAt: at(1), completedAt: at(1.5) },
    ]);
    expect(checks).toEqual([
      {
        name: 'title',
        conclusion: 'success',
        minutes: expect.closeTo(0.6, 5),
        url: 'https://github.com/octo/app/runs/2',
      },
      { name: 'tests', conclusion: 'success', minutes: 30, url: null },
    ]);
    expect(checksState(checks)).toBe('success');
  });

  it("links a status to its page, and only when that's a web page", () => {
    const [ok, odd] = readChecks([
      { context: 'ci/legacy', state: 'SUCCESS', targetUrl: 'https://ci.example/build/7' },
      { context: 'ci/odd', state: 'SUCCESS', targetUrl: 'javascript:alert(1)' },
    ]);
    expect(ok!.url).toBe('https://ci.example/build/7');
    expect(odd!.url).toBeNull();
  });

  it('fails on any failure, waits while anything runs, and reads commit statuses too', () => {
    expect(
      checksState(
        readChecks([
          { name: 'a', conclusion: 'SUCCESS' },
          { name: 'b', conclusion: 'TIMED_OUT' },
        ]),
      ),
    ).toBe('failure');
    expect(checksState(readChecks([{ name: 'a', conclusion: null, status: 'IN_PROGRESS' }]))).toBe('pending');
    expect(checksState(readChecks([{ context: 'ci/legacy', state: 'ERROR' }]))).toBe('failure');
    expect(checksState(readChecks([{ name: 'a', conclusion: 'SKIPPED' }]))).toBeNull();
  });
});

describe('when your review was asked for', () => {
  const events = [
    { createdAt: at(1), requestedReviewer: { __typename: 'Team' } },
    { createdAt: at(5), requestedReviewer: { __typename: 'User', login: 'someone' } },
  ];

  it('prefers a request that names you', () => {
    const p = pull({
      timelineItems: {
        nodes: [...events, { createdAt: at(3), requestedReviewer: { __typename: 'User', login: 'Me' } }],
      },
    });
    expect(reviewRequestedAt(p, 'me', true)).toBe(at(3));
  });

  it('falls back to a team request, since GitHub counts your teams as you', () => {
    expect(reviewRequestedAt(pull({ timelineItems: { nodes: events } }), 'me', true)).toBe(at(1));
    expect(reviewRequestedAt(pull(), 'me', true)).toBe(at(0));
    expect(reviewRequestedAt(pull({ timelineItems: { nodes: events } }), 'me', false)).toBeNull();
  });
});

describe('repository baseline', () => {
  it('takes medians, ignoring reviews by the author themselves', () => {
    const merged = [
      {
        createdAt: at(0),
        mergedAt: at(10),
        additions: 10,
        deletions: 0,
        author: { login: 'a' },
        reviews: {
          nodes: [
            { submittedAt: at(1), author: { login: 'a' } },
            { submittedAt: at(4), author: { login: 'b' } },
          ],
        },
      },
      {
        createdAt: at(0),
        mergedAt: at(30),
        additions: 100,
        deletions: 50,
        author: { login: 'a' },
        reviews: { nodes: [{ submittedAt: at(2), author: { login: 'c' } }] },
      },
      {
        createdAt: at(0),
        mergedAt: at(20),
        additions: 40,
        deletions: 0,
        author: { login: 'a' },
        reviews: { nodes: [] },
      },
    ];
    expect(buildBaseline(merged)).toEqual({
      firstReviewHours: 3,
      mergeHours: 20,
      size: 40,
      sample: 3,
      sizes: [10, 150, 40],
    });
  });

  it('places a size among the sample', () => {
    expect(percentile(100, [10, 20, 30, 400])).toBe(0.75);
    expect(percentile(5, [])).toBeNull();
  });
});

describe('your pull requests', () => {
  /** A fake GitHub answering each search with the pull requests given for its filter. */
  const github = (byFilter: Record<string, RawListPull[]>, extra: Record<string, unknown> = {}) => {
    const queries = searchQueries('open', undefined, undefined, 'me');
    const asked: string[] = [];
    const gh = {
      graphql: async (_query: string, variables: Record<string, string>) => {
        if (variables.q) {
          asked.push(variables.q);
          // Recognize the tab by its qualifier, which ends every search, with or without words.
          const last = (q: string) => q.split(' ').at(-1);
          const filter = Object.entries(queries).find(
            ([, q]) => q !== null && last(variables.q!) === last(q),
          )![0];
          const nodes = byFilter[filter] ?? [];
          return { search: { issueCount: nodes.length + (filter === 'involved' ? 10 : 0), nodes } };
        }
        return extra;
      },
    } as unknown as GitHubClient;
    return { gh, asked };
  };

  it('lists each pull request once, with every filter it belongs to, newest activity first', async () => {
    const mine = pull({ number: 1, updatedAt: at(5), author: { login: 'me', avatarUrl: '' } });
    const asked = pull({
      number: 2,
      updatedAt: at(9),
      reviewRequests: { nodes: [{ requestedReviewer: { __typename: 'Team' } }] },
      timelineItems: { nodes: [{ createdAt: at(4), requestedReviewer: { __typename: 'Team' } }] },
    });
    const { gh } = github({ authored: [mine], involved: [mine, asked], review: [asked] });
    const result = await getMyPulls(gh, 'me', 'open');

    expect(result.pulls.map((p) => [p.number, p.roles, p.reviewRequestedAt])).toEqual([
      // "Involved" is its own search: GitHub's involves:@me found both.
      [2, ['involved', 'review'], at(4)],
      [1, ['authored', 'involved'], null],
    ]);
    expect(result.counts).toEqual({ all: 2, authored: 1, assigned: 0, involved: 12, review: 1, owned: 0 });
  });

  it('reads a pull request reopened since the closed search looked, without its review requests', () => {
    const closedShape = pull({ number: 4, state: 'OPEN' });
    delete closedShape.timelineItems;
    delete closedShape.reviewRequests;
    expect(toMyPull(closedShape, 'me', ['review']).reviewRequestedAt).toBeNull();
  });

  it("skips a pull request GitHub couldn't give, as an organization's single sign-on does", async () => {
    const mine = pull({ number: 1, author: { login: 'me', avatarUrl: '' } });
    const { gh } = github({ authored: [null as unknown as RawListPull, mine] });
    const result = await getMyPulls(gh, 'me', 'open');
    expect(result.pulls.map((p) => p.number)).toEqual([1]);
  });

  it("keeps one account's repositories when asked, and only takes real account names", () => {
    expect(
      Object.values(searchQueries('open', 'octo-org')).every(
        (q) => q === null || q.includes(' user:octo-org '),
      ),
    ).toBe(true);
    expect(searchQueries('open').authored).not.toContain('user:');
    // An Enterprise Managed User's too, its enterprise's short code after an underscore.
    for (const ok of ['octo', 'Octo-Org', 'a1', 'jdoe_acme', 'x'.repeat(39)])
      expect(ACCOUNT.test(ok), ok).toBe(true);
    for (const bad of [
      '',
      '-octo',
      'octo-',
      'oc--to',
      'jdoe_',
      '_jdoe',
      'a_-b',
      'a b',
      'user:x',
      'a/b',
      'x'.repeat(40),
    ]) {
      expect(ACCOUNT.test(bad), bad).toBe(false);
    }
  });

  it("counts what was said like GitHub's Conversation tab: comments, code comments, written reviews", async () => {
    // Many reviews, few threads: counting by thread doesn't depend on how many reviews there are.
    const commented = pull({
      comments: { totalCount: 2 },
      reviews: {
        nodes: Array.from({ length: 40 }, (_, i) => ({ submittedAt: at(i), author: { login: 'bo' } })),
      },
      reviewThreads: { nodes: [{ comments: { totalCount: 3 } }, { comments: { totalCount: 1 } }] },
      // Two reviews say something; an empty or blank summary doesn't count.
      written: {
        nodes: [{ body: 'Looks good' }, { body: '' }, { body: '  ' }, { body: 'One nit' }, { body: null }],
      },
    });
    const { gh } = github({ involved: [commented, pull({ number: 2 })] });
    const result = await getMyPulls(gh, 'me', 'open');
    expect(result.pulls.map((p) => p.comments)).toEqual([8, 0]);
  });

  it('looks for words on GitHub, only with the searches the open tab needs', async () => {
    expect(searchQueries('closed', 'octo', 'cache bug').authored).toBe(
      'is:pr is:closed archived:false sort:updated-desc user:octo cache bug author:@me',
    );
    for (const ok of ['cache', 'fix login', 'versão', 'v1.2-rc_3'])
      expect(SEARCH_TEXT.test(ok), ok).toBe(true);
    for (const bad of ['user:x', 'a "b"', 'a  b', ' a', 'a OR b:', 'x/y', '-x:y', '(a)']) {
      expect(SEARCH_TEXT.test(bad), bad).toBe(false);
    }

    const { gh, asked } = github({});
    await getMyPulls(gh, 'me', 'open', undefined, { text: 'cache', tab: 'authored' });
    expect(asked).toEqual([expect.stringMatching(/ cache author:@me$/)]);
    asked.length = 0;
    await getMyPulls(gh, 'me', 'open', undefined, { text: 'cache', tab: 'all' });
    expect(asked.map((q) => q.split(' ').at(-1))).toEqual([
      'involves:@me',
      'review-requested:@me',
      '-author:@me',
    ]);
  });

  it('marks open pull requests in conflict with their base branch', async () => {
    const { gh } = github({
      involved: [
        pull({ number: 1, mergeable: 'CONFLICTING' }),
        pull({ number: 2, mergeable: 'MERGEABLE' }),
        pull({ number: 3, mergeable: 'UNKNOWN' }),
        pull({ number: 4, mergeable: 'CONFLICTING', state: 'MERGED' }),
      ],
    });
    const result = await getMyPulls(gh, 'me', 'open');
    expect(Object.fromEntries(result.pulls.map((p) => [p.number, p.conflicts]))).toEqual({
      1: true,
      2: false,
      3: false,
      4: false,
    });
  });

  it('only searches with GitHub qualifiers for you, and reads reviewed ones once closed', () => {
    expect(searchQueries('open').review).toContain('review-requested:@me');
    expect(searchQueries('closed').review).toContain('reviewed-by:@me');
    expect(Object.values(searchQueries('closed')).every((q) => q === null || q.includes('is:closed'))).toBe(
      true,
    );
  });

  it('finds pull requests others opened in your own repositories, unless another account is chosen', async () => {
    expect(searchQueries('open', undefined, undefined, 'me').owned).toBe(
      'is:pr is:open archived:false sort:updated-desc user:me -author:@me',
    );
    expect(searchQueries('open', 'Me', 'cache', 'me').owned).toBe(
      'is:pr is:open archived:false sort:updated-desc user:me cache -author:@me',
    );
    expect(searchQueries('open', 'octo-org', undefined, 'me').owned).toBeNull();

    const contribution = pull({ number: 9, author: { login: 'peyn', avatarUrl: '' } });
    const { gh, asked } = github({ owned: [contribution] });
    const result = await getMyPulls(gh, 'me', 'open');
    expect(result.pulls.map((p) => [p.number, p.roles])).toEqual([[9, ['owned']]]);
    expect(result.counts.owned).toBe(1);

    // With another account chosen, that search doesn't even run.
    asked.length = 0;
    await getMyPulls(gh, 'me', 'open', 'octo-org');
    expect(asked.some((q) => q.includes('-author:@me'))).toBe(false);
  });
});

describe("someone else's pull requests", () => {
  it('asks the same of them as of you, with their name for @me', () => {
    const q = searchQueries('open', undefined, undefined, 'me', 'octocat');
    expect(q.authored).toContain('author:octocat');
    expect(q.assigned).toContain('assignee:octocat');
    expect(q.involved).toContain('involves:octocat');
    expect(q.review).toContain('review-requested:octocat');
    expect(q.owned).toContain('user:octocat');
    expect(q.owned).toContain('-author:octocat');
    expect(Object.values(q).join(' ')).not.toContain('@me');
  });

  it('closed, holds the ones they reviewed', () => {
    expect(searchQueries('closed', undefined, undefined, 'me', 'octocat').review).toContain(
      'reviewed-by:octocat',
    );
  });

  it('leaves their repositories out when another account is chosen', () => {
    expect(searchQueries('open', 'octo-org', undefined, 'me', 'octocat').owned).toBeNull();
  });

  it('times the wait from when their review was asked for, not yours', async () => {
    // Both were asked on it: you first, them later.
    const asked = pull({
      timelineItems: {
        nodes: [
          { createdAt: at(2), requestedReviewer: { __typename: 'User', login: 'me' } },
          { createdAt: at(6), requestedReviewer: { __typename: 'User', login: 'octocat' } },
        ],
      },
    });
    const searched: string[] = [];
    const gh = {
      graphql: async (_query: string, { q }: { q: string }) => {
        searched.push(q);
        const nodes = q.includes('review-requested:octocat') ? [asked] : [];
        return { search: { issueCount: nodes.length, nodes } };
      },
    } as unknown as GitHubClient;
    const result = await getMyPulls(gh, 'me', 'open', undefined, undefined, 'octocat');
    expect(result.pulls.map((p) => [p.roles, p.reviewRequestedAt])).toEqual([[['review'], at(6)]]);
    expect(searched.join(' ')).not.toContain('@me');
  });
});
