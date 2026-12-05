import { describe, expect, it } from 'vitest';
import { type RawReviewedPull, buildReviewers, reviewerWindows } from '../src/server/metrics/reviewers';

const review = (
  login: string,
  state: string,
  submittedAt: string,
  comments = 0,
  bot = false,
  bodyText = '',
) => ({
  author: { login, avatarUrl: `https://avatars/${login}`, __typename: bot ? 'Bot' : 'User' },
  state,
  submittedAt,
  bodyText,
  comments: { totalCount: comments },
});

const pull = (
  number: number,
  closedAt: string,
  reviews: ReturnType<typeof review>[],
  { author = 'jane', createdAt = closedAt, asked = [] as [string, string][], ready = [] as string[] } = {},
): RawReviewedPull => ({
  number,
  createdAt,
  closedAt,
  author: { login: author, __typename: 'User' },
  reviews: { nodes: reviews },
  timelineItems: {
    nodes: [
      ...asked.map(([login, at]) => ({
        __typename: 'ReviewRequestedEvent',
        createdAt: at,
        requestedReviewer: { login },
      })),
      ...ready.map((at) => ({ __typename: 'ReadyForReviewEvent', createdAt: at })),
    ],
  },
});

const build = (pulls: RawReviewedPull[]) => buildReviewers(pulls, { closed: pulls.length, recent: true });
const of = (result: ReturnType<typeof build>, login: string) =>
  result.reviewers.find((r) => r.login === login);

describe('who reviews a repository', () => {
  it('counts each pull request once per reviewer, leaving out bots and self-reviews', () => {
    const result = build([
      pull(1, '2026-03-02T10:00:00Z', [
        review('ana', 'COMMENTED', '2026-03-01T10:00:00Z', 2),
        review('ana', 'APPROVED', '2026-03-01T12:00:00Z'),
        review('jane', 'APPROVED', '2026-03-01T13:00:00Z'),
        review('copilot', 'COMMENTED', '2026-03-01T09:00:00Z', 5, true),
        review('bo', 'PENDING', '2026-03-01T09:00:00Z'),
      ]),
    ]);
    expect(result.reviewers.map((r) => r.login)).toEqual(['ana']);
    expect(of(result, 'ana')).toMatchObject({ reviewed: 1, approved: 1, comments: 2, approvedPlain: 0 });
  });

  it('times the answer from being asked, or from the opening when not asked', () => {
    const result = build([
      pull(1, '2026-03-05T00:00:00Z', [review('ana', 'APPROVED', '2026-03-01T14:00:00Z')], {
        createdAt: '2026-03-01T00:00:00Z',
        asked: [['ana', '2026-03-01T10:00:00Z']],
      }),
      pull(2, '2026-03-05T00:00:00Z', [review('ana', 'APPROVED', '2026-03-02T06:00:00Z')], {
        createdAt: '2026-03-02T00:00:00Z',
      }),
    ]);
    // 4 hours after being asked, and 6 after the opening: the median is 5.
    expect(of(result, 'ana')?.medianHours).toBe(5);
  });

  it("a draft's days don't count against a reviewer who wasn't asked", () => {
    const result = build([
      // Opened as a draft on the 1st, ready on the 5th at 10:00, reviewed at 12:00: 2 hours.
      pull(1, '2026-03-06T00:00:00Z', [review('ana', 'APPROVED', '2026-03-05T12:00:00Z')], {
        createdAt: '2026-03-01T00:00:00Z',
        ready: ['2026-03-05T10:00:00Z'],
      }),
    ]);
    expect(of(result, 'ana')?.medianHours).toBe(2);
  });

  it('counts every comment they fill a pull request with, and tells approving without a word', () => {
    const result = build([
      pull(1, '2026-03-01T00:00:00Z', [review('ana', 'APPROVED', '2026-03-01T00:00:00Z')]),
      pull(2, '2026-03-02T00:00:00Z', [
        review('ana', 'CHANGES_REQUESTED', '2026-03-02T00:00:00Z', 6),
        review('ana', 'COMMENTED', '2026-03-02T05:00:00Z', 3),
      ]),
      pull(3, '2026-03-03T00:00:00Z', [review('ana', 'APPROVED', '2026-03-03T00:00:00Z', 1)]),
    ]);
    expect(of(result, 'ana')).toMatchObject({ reviewed: 3, approved: 2, comments: 10, approvedPlain: 1 });
  });

  it("a busy month doesn't outweigh the rest, nor a month of one crown its reviewer", () => {
    const busy = Array.from({ length: 60 }, (_, i) =>
      pull(100 + i, '2026-01-15T00:00:00Z', [review('sprinter', 'APPROVED', '2026-01-15T00:00:00Z')]),
    );
    const steady = ['2026-02', '2026-03', '2026-04', '2026-05'].flatMap((month, m) =>
      Array.from({ length: 10 }, (_, i) =>
        pull(200 + m * 10 + i, `${month}-10T00:00:00Z`, [
          review('steady', 'APPROVED', `${month}-10T00:00:00Z`),
        ]),
      ),
    );
    const lone = pull(300, '2026-06-10T00:00:00Z', [review('once', 'APPROVED', '2026-06-10T00:00:00Z')]);
    const result = build([...busy, ...steady, lone]);
    // The sprinter reviewed the most, but in one month; the steady reviewer, in four of six.
    expect(of(result, 'sprinter')?.reviewed).toBeGreaterThan(of(result, 'steady')!.reviewed);
    expect(result.reviewers.map((r) => r.login)).toEqual(['steady', 'sprinter', 'once']);
    expect(of(result, 'steady')?.activeMonths).toBe(4);
    // A whole month alone, but of one pull request: it weighs less than the sprinter's busy one.
    expect(of(result, 'once')!.share).toBeLessThan(of(result, 'sprinter')!.share);
    expect(result.months).toBe(6);
  });

  it('says what was read: how many, from when to when, and the latest review', () => {
    const result = buildReviewers(
      [
        pull(1, '2024-02-01T00:00:00Z', [review('ana', 'APPROVED', '2024-01-31T00:00:00Z')]),
        pull(2, '2024-05-01T00:00:00Z', []),
      ],
      { closed: null, recent: false },
    );
    expect(result).toMatchObject({
      pulls: 2,
      closed: null,
      recent: false,
      from: '2024-02-01',
      to: '2024-05-01',
      lastReviewAt: '2024-01-31T00:00:00Z',
    });
  });
});

describe('a busy pull request', () => {
  it('still counts a reviewer past the first reviews read, and their last word, once', () => {
    const early = Array.from({ length: 30 }, (_, i) =>
      review('bo', 'COMMENTED', `2026-03-01T00:${String(i).padStart(2, '0')}:00Z`),
    );
    const late = review('ana', 'APPROVED', '2026-03-02T00:00:00Z');
    const busy = {
      ...pull(1, '2026-03-03T00:00:00Z', early),
      latestReviews: { nodes: [early.at(-1)!, late] },
    };
    const result = build([busy]);
    expect(of(result, 'ana')).toMatchObject({ reviewed: 1, approved: 1 });
    // bo's latest review is among the first ones too: counted once.
    expect(of(result, 'bo')).toMatchObject({ reviewed: 1 });
  });
});

describe('a written summary', () => {
  it('is kept when the same review comes in both lists, as GitHub sends them', () => {
    // The first reviews come without their summaries; everyone's latest, with them.
    const { bodyText: _summary, ...bare } = review('ana', 'APPROVED', '2026-03-01T00:00:00Z');
    void _summary;
    const latest = review(
      'ana',
      'APPROVED',
      '2026-03-01T00:00:00Z',
      0,
      false,
      'Ship it once the cache is warm.',
    );
    const both = {
      ...pull(1, '2026-03-02T00:00:00Z', [bare as ReturnType<typeof review>]),
      latestReviews: { nodes: [latest] },
    };
    expect(of(build([both]), 'ana')).toMatchObject({ reviewed: 1, comments: 1, approvedPlain: 0 });
  });

  it('counts as a comment, so an approval with one is not an approval without a word', () => {
    const result = build([
      pull(1, '2026-03-01T00:00:00Z', [
        review('ana', 'APPROVED', '2026-03-01T00:00:00Z', 0, false, 'Looks good, but watch the cache.'),
      ]),
      pull(2, '2026-03-02T00:00:00Z', [review('ana', 'APPROVED', '2026-03-02T00:00:00Z', 0, false, '  ')]),
    ]);
    expect(of(result, 'ana')).toMatchObject({ approved: 2, comments: 1, approvedPlain: 1 });
  });
});

describe('the months of a period', () => {
  it('are when they reviewed, not when the pull request closed; outside the period, not at all', () => {
    const now = new Date('2026-07-15T00:00:00Z');
    const pulls = [
      // Both reviewed in the same stretch, closed months apart.
      pull(1, '2026-07-01T00:00:00Z', [review('ana', 'APPROVED', '2026-02-01T00:00:00Z')]),
      pull(2, '2026-03-20T00:00:00Z', [review('ana', 'APPROVED', '2026-02-02T00:00:00Z')]),
      // Reviewed before the period began.
      pull(3, '2026-02-10T00:00:00Z', [review('bo', 'APPROVED', '2025-12-01T00:00:00Z')]),
    ];
    const result = buildReviewers(pulls, { closed: 3, recent: true, period: { months: 6, now } });
    expect(of(result, 'ana')?.activeMonths).toBe(1);
    expect(of(result, 'bo')?.activeMonths).toBe(0);
    expect(result.months).toBe(1);
  });

  it('are equal stretches of it, however its calendar months fall', () => {
    const now = new Date('2026-07-15T00:00:00Z');
    const pulls = ['2026-07-14', '2026-06-01', '2026-02-01', '2026-01-16'].map((day, i) =>
      pull(i + 1, `${day}T00:00:00Z`, [review('ana', 'APPROVED', `${day}T00:00:00Z`)]),
    );
    const result = buildReviewers(pulls, { closed: 4, recent: true, period: { months: 6, now } });
    // Four calendar months, but three of the period's six stretches: Jan 16 and Feb 1 share its last.
    expect(result.months).toBe(3);
    expect(of(result, 'ana')?.activeMonths).toBe(3);
  });
});

describe('the windows a period is read in', () => {
  it('splits it into equal windows, newest first, as closed:FROM..TO', () => {
    const windows = reviewerWindows(6, new Date('2026-07-01T00:00:00Z'));
    expect(windows).toHaveLength(13);
    expect(windows[0]).toMatch(/^2026-06-\d\dT.*Z\.\.2026-07-01T00:00:00Z$/);
    expect(windows.at(-1)).toMatch(/^2026-01-01T00:00:00Z\.\./);
  });
});
