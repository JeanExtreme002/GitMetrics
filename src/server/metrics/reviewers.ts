import type { ReviewerStats, ReviewersResponse } from '../../shared/types.js';
import type { GitHubClient } from '../github.js';
import { mapLimit, median, toDay, toMonth } from '../util.js';
import { isBot } from './mine.js';

/*
 * Who reviews a repository's pull requests, and how: how many they review, how soon they answer a
 * request, how often they approve, and how much they comment. Read from a sample of the pull
 * requests closed over the period, spread across it, so a busy week or one team's sprint doesn't
 * make the whole picture; and each month weighs the same in who reviews the most.
 */

/** The periods offered, in months. */
export const REVIEWER_PERIODS = [3, 6, 12] as const;
export type ReviewerPeriod = (typeof REVIEWER_PERIODS)[number];

/** Windows the period is split into, each read on its own, at the same time as the others. */
const WINDOWS = 13;
/** Pull requests read in each window: about 650 in all, whatever the period. */
const PER_WINDOW = 50;
/**
 * Windows asked at once: each takes GitHub a few seconds. A page's 13 searches are the same 13
 * however many go at once; it's how many a minute that GitHub limits, so this only sets the wait.
 */
const AT_ONCE = 7;
/** Pull requests read when the period's search finds none: the most recent, whenever they were. */
const RECENT = 200;
const RECENT_PAGE = 50;
/** Reviewed pull requests from which a month weighs fully in who reviews the most. */
const FULL_MONTH = 10;
/** Fewer than these in the period, and the most recent are read instead. */
const ENOUGH = 10;

const PULL = `
  number createdAt closedAt
  author { login __typename }
  reviews(first: 30) {
    nodes { author { login avatarUrl __typename } state submittedAt comments { totalCount } }
  }
  # Each one's latest, with its summary: whether an approval said anything is in the last word. Not
  # every review's summary, which a bot's dozens on one pull request make too slow for GitHub.
  latestReviews(first: 30) {
    nodes { author { login avatarUrl __typename } state submittedAt bodyText comments { totalCount } }
  }
  timelineItems(first: 20, itemTypes: [REVIEW_REQUESTED_EVENT, READY_FOR_REVIEW_EVENT]) {
    nodes {
      __typename
      ... on ReviewRequestedEvent { createdAt requestedReviewer { ... on User { login } } }
      ... on ReadyForReviewEvent { createdAt }
    }
  }`;

const WINDOW_QUERY = `
query ($q: String!) {
  search(query: $q, type: ISSUE, first: ${PER_WINDOW}) {
    issueCount
    nodes { ... on PullRequest { ${PULL} } }
  }
}`;

const RECENT_QUERY = `
query ($owner: String!, $name: String!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(first: ${RECENT_PAGE}, after: $cursor, states: [MERGED, CLOSED], orderBy: { field: UPDATED_AT, direction: DESC }) {
      pageInfo { hasNextPage endCursor }
      nodes { ${PULL} }
    }
  }
}`;

export interface RawReviewedPull {
  number: number;
  createdAt: string;
  closedAt: string | null;
  author: { login: string; __typename?: string } | null;
  reviews: {
    nodes: {
      author: { login: string; avatarUrl: string; __typename?: string } | null;
      state: string;
      submittedAt: string | null;
      /** The review's summary, apart from its comments in the code. */
      bodyText?: string;
      comments: { totalCount: number };
    }[];
  };
  /**
   * Each reviewer's latest review: past the first ones read, a busy pull request's reviewers and
   * their last word still count.
   */
  latestReviews?: RawReviewedPull['reviews'];
  timelineItems: {
    nodes: { __typename?: string; createdAt?: string; requestedReviewer?: { login?: string } | null }[];
  };
}

/** The period's windows, newest first, as GitHub's closed:FROM..TO takes them. */
export function reviewerWindows(months: ReviewerPeriod, now = new Date()): string[] {
  const end = now.getTime();
  const start = new Date(now);
  start.setUTCMonth(start.getUTCMonth() - months);
  const size = (end - start.getTime()) / WINDOWS;
  return Array.from({ length: WINDOWS }, (_, i) => {
    const to = new Date(end - i * size);
    const from = new Date(end - (i + 1) * size);
    return `${from.toISOString().slice(0, 19)}Z..${to.toISOString().slice(0, 19)}Z`;
  });
}

/** Reads the period's pull requests, spread across it; or the most recent, if it holds too few. */
export async function getReviewers(
  gh: GitHubClient,
  owner: string,
  name: string,
  months: ReviewerPeriod,
  now = new Date(),
): Promise<ReviewersResponse> {
  const repo = `${owner}/${name}`;
  let closed = 0;
  let missed = 0;
  const windows = reviewerWindows(months, now).map((window, i) => ({ window, i }));
  const pages = await mapLimit(windows, AT_ONCE, async ({ window, i }) => {
    // A busy window holds more than is read of it: every other one is read from its other end, so
    // the sample isn't all from the windows' last days.
    const order = i % 2 ? 'sort:created-asc' : 'sort:created-desc';
    try {
      const data = await gh.graphql<{ search: { issueCount: number; nodes: RawReviewedPull[] } }>(
        WINDOW_QUERY,
        { q: `repo:${repo} is:pr is:closed closed:${window} ${order}` },
      );
      closed += data.search.issueCount;
      return data.search.nodes.filter((pull) => pull && pull.number);
    } catch {
      // One window GitHub couldn't answer in time: the others still make the picture, said so.
      missed++;
      return [];
    }
  });
  // Windows meet at their edges: a pull request closed right on one is read once.
  let pulls = [...new Map(pages.flat().map((pull) => [pull.number, pull])).values()];
  let recent = true;
  // Every window failed: GitHub is down or refusing, which is worth saying rather than "no reviews".
  if (missed === windows.length)
    throw new Error("GitHub couldn't read this repository's pull requests just now.");
  // Too few closed in the period (a quiet repository, or one GitHub's search hasn't indexed): the
  // most recent closed pull requests, whenever they were, told as such.
  if (pulls.length < ENOUGH) {
    const read: RawReviewedPull[] = [];
    let cursor: string | null = null;
    while (read.length < RECENT) {
      const data: {
        repository: {
          pullRequests: {
            pageInfo: { hasNextPage: boolean; endCursor: string | null };
            nodes: RawReviewedPull[];
          };
        } | null;
      } = await gh.graphql(RECENT_QUERY, { owner, name, cursor });
      const page = data.repository?.pullRequests;
      if (!page) break;
      read.push(...page.nodes);
      if (!page.pageInfo.hasNextPage) break;
      cursor = page.pageInfo.endCursor;
    }
    if (read.length > pulls.length) {
      pulls = read;
      recent = false;
    }
  }
  return {
    ...buildReviewers(pulls, {
      closed: recent ? closed : null,
      recent,
      period: recent ? { months, now } : undefined,
    }),
    missed: recent ? missed : 0,
  };
}

const same = (a: string | undefined, b: string | undefined) =>
  Boolean(a && b && a.toLowerCase() === b.toLowerCase());

/**
 * Each reviewer's numbers from the pull requests read: bots and authors reviewing their own left
 * out. What they did on a pull request counts once, however many reviews it took.
 */
export function buildReviewers(
  pulls: RawReviewedPull[],
  {
    closed,
    recent,
    period,
  }: {
    closed: number | null;
    recent: boolean;
    /**
     * The period read, split into as many equal stretches as it has months, so a 6-month one has 6
     * however its calendar months fall; without it, calendar months.
     */
    period?: { months: number; now: Date };
  },
): ReviewersResponse {
  interface Tally {
    login: string;
    avatarUrl: string;
    reviewed: number;
    approved: number;
    comments: number;
    approvedPlain: number;
    waits: number[];
    months: Map<string, number>;
    last: string;
  }
  const people = new Map<string, Tally>();
  /** The stretch of the period a moment falls in; null outside it. */
  const stretch = (at: string): string | null => {
    if (!period) return toMonth(at);
    const start = new Date(period.now);
    start.setUTCMonth(start.getUTCMonth() - period.months);
    const size = (period.now.getTime() - start.getTime()) / period.months;
    const index = Math.floor((period.now.getTime() - Date.parse(at)) / size);
    return index >= 0 && index < period.months ? String(index) : null;
  };
  /** Pull requests first reviewed by someone in each month: what each one's share is of. */
  const monthly = new Map<string, Set<number>>();
  const closedAt: string[] = [];

  for (const pull of pulls) {
    const at = pull.closedAt ?? pull.createdAt;
    closedAt.push(at);
    const byReviewer = new Map<string, RawReviewedPull['reviews']['nodes']>();
    // Everyone's latest and the first reviews, each once: the latest first, as only they carry the
    // summary, so a review in both lists keeps it.
    const seenReviews = new Set<string>();
    const all = [...(pull.latestReviews?.nodes ?? []), ...pull.reviews.nodes].filter((r) => {
      const id = `${r.author?.login ?? ''}:${r.submittedAt ?? ''}:${r.state}`;
      if (seenReviews.has(id)) return false;
      seenReviews.add(id);
      return true;
    });
    for (const review of all) {
      const who = review.author;
      if (!who || !review.submittedAt || review.state === 'PENDING') continue;
      if (isBot(who) || who.login.endsWith('[bot]') || same(who.login, pull.author?.login)) continue;
      const key = who.login.toLowerCase();
      byReviewer.set(key, [...(byReviewer.get(key) ?? []), review]);
    }
    if (!byReviewer.size) continue;

    for (const [key, reviews] of byReviewer) {
      const first = reviews.reduce((a, b) => ((a.submittedAt ?? '') <= (b.submittedAt ?? '') ? a : b));
      const who = first.author!;
      const tally: Tally = people.get(key) ?? {
        login: who.login,
        avatarUrl: who.avatarUrl,
        reviewed: 0,
        approved: 0,
        comments: 0,
        approvedPlain: 0,
        waits: [],
        months: new Map(),
        last: '',
      };
      const approved = reviews.some((r) => r.state === 'APPROVED');
      const changes = reviews.some((r) => r.state === 'CHANGES_REQUESTED');
      // Comments in the code, and each review's written summary, as a comment of its own.
      const summaries = reviews.filter((r) => r.bodyText?.trim()).length;
      const comments = reviews.reduce((sum, r) => sum + r.comments.totalCount, 0) + summaries;
      tally.reviewed++;
      if (approved) tally.approved++;
      tally.comments += comments;
      if (approved && !changes && comments === 0) tally.approvedPlain++;
      // How soon they answered: from being asked; or, when they weren't, from when it was last
      // marked ready for review before it (a draft's days aren't theirs to answer for), or opened.
      const before = pull.timelineItems.nodes.filter((e) => e.createdAt && e.createdAt <= first.submittedAt!);
      const asked = before
        .filter((e) => same(e.requestedReviewer?.login, who.login))
        .map((e) => e.createdAt!)
        .sort()[0];
      const ready = before
        .filter((e) => e.__typename === 'ReadyForReviewEvent')
        .map((e) => e.createdAt!)
        .sort()
        .at(-1);
      const wait =
        (Date.parse(first.submittedAt!) - Date.parse(asked ?? ready ?? pull.createdAt)) / 3_600_000;
      if (wait >= 0) tally.waits.push(wait);
      // Active when they reviewed it, not when it closed; outside the period, not at all.
      const month = stretch(first.submittedAt!);
      if (month) {
        tally.months.set(month, (tally.months.get(month) ?? 0) + 1);
        monthly.set(month, (monthly.get(month) ?? new Set()).add(pull.number));
      }
      const latest = reviews
        .map((r) => r.submittedAt!)
        .sort()
        .at(-1)!;
      if (latest > tally.last) tally.last = latest;
      people.set(key, tally);
    }
  }

  const active = [...monthly.keys()];
  const reviewedIn = (month: string) => monthly.get(month)?.size ?? 0;
  const monthWeight = (month: string) => Math.min(reviewedIn(month), FULL_MONTH);
  const weight = active.reduce((sum, m) => sum + monthWeight(m), 0);
  const reviewers: ReviewerStats[] = [...people.values()].map((t) => ({
    login: t.login,
    avatarUrl: t.avatarUrl,
    reviewed: t.reviewed,
    // Their share of each month's reviewed pull requests, averaged with the months weighing alike
    // past a few pull requests: a sprint's month can't outweigh the rest, and a month of one or two
    // can't crown whoever happened to review them.
    share: weight
      ? active.reduce((sum, m) => sum + monthWeight(m) * ((t.months.get(m) ?? 0) / (reviewedIn(m) || 1)), 0) /
        weight
      : 0,
    activeMonths: t.months.size,
    medianHours: median(t.waits),
    approved: t.approved,
    comments: t.comments,
    approvedPlain: t.approvedPlain,
    lastReviewAt: t.last,
  }));
  reviewers.sort((a, b) => b.share - a.share || b.reviewed - a.reviewed);
  const sorted = closedAt.sort();
  return {
    pulls: pulls.length,
    closed,
    recent,
    from: sorted[0] ? toDay(sorted[0]) : null,
    to: sorted.at(-1) ? toDay(sorted.at(-1)!) : null,
    months: active.length,
    missed: 0,
    lastReviewAt: reviewers.reduce<string | null>(
      (a, r) => (!a || r.lastReviewAt > a ? r.lastReviewAt : a),
      null,
    ),
    reviewers,
  };
}
