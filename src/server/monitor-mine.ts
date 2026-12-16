import { MINE_KINDS } from '../shared/types.js';
import type { MineKind, MineSettings } from '../shared/types.js';
import { type RawListPull, reviewRequestedAt } from './metrics/mine.js';

/*
 * Your own pull requests, and the ones waiting on your review: told when what they wait on changes
 * (approved, changes asked for, a conflict, checks starting to fail) and when a review asked of you
 * has waited too long. Checked with everything else monitored, every minute, in one light query.
 */

/**
 * Told about what changes on your pull requests until you choose otherwise; not about reviews
 * waiting on you, which is asked for (after two days, unless another wait is chosen).
 */
export const DEFAULT_MINE: MineSettings = {
  kinds: MINE_KINDS.filter((k) => k !== 'review-waiting'),
  reviewDays: 2,
};
/** The waits that can be chosen, in days. */
export const REVIEW_DAYS = [1, 2, 3, 7];

const DAY_MS = 86_400_000;
/** Pull requests read in each search: as many as the pull requests page shows per filter. */
const PER_SEARCH = 30;
/**
 * Pull requests remembered: those read now, and others still remembered from before (outside the
 * latest 30 now, as an older one is until a review brings it back), the most recent first.
 */
const MAX_PULLS = 200;

/** What a pull request of yours waited on the last time: only a change is news. */
export interface PullState {
  decision: string | null;
  /** Null while GitHub hasn't worked it out: only a known "no" turning to "yes" is a new conflict. */
  conflicts: boolean | null;
  checks: 'success' | 'failure' | 'pending' | null;
  /**
   * Whether its checks last passed (false) or failed (true), kept while they run again after a
   * push: only passing turning to failing is news, not each push to one that keeps failing.
   */
  failing?: boolean | null;
  /**
   * The approvals and requests for changes it had, each as who and when: one not among them is new.
   * GitHub's decision alone can't tell, as it's only given where reviews are required.
   */
  reviews?: string[];
}

/** Something that changed on a pull request, before it's a notification. */
export interface MineFound {
  kind: MineKind;
  id: string;
  login: string;
  avatarUrl: string;
  title: string;
  repo: string;
  number: number;
  url: string;
  detail: string | null;
  at: string;
}

/** Yours: what they wait on, their checks and the latest verdict of each reviewer. */
const AUTHORED = `... on PullRequest {
  number title url isDraft createdAt reviewDecision mergeable
  author { login avatarUrl }
  repository { nameWithOwner owner { avatarUrl } }
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
  latestOpinionatedReviews(first: 10) { nodes { state submittedAt url author { login avatarUrl } } }
}`;

/** Asking for your review: only when it was asked, of whom. */
const ASKED = `... on PullRequest {
  number title url createdAt
  author { login avatarUrl }
  repository { nameWithOwner owner { avatarUrl } }
  timelineItems(last: 10, itemTypes: [REVIEW_REQUESTED_EVENT]) {
    nodes { ... on ReviewRequestedEvent { createdAt requestedReviewer { __typename ... on User { login } } } }
  }
}`;

/**
 * Your open pull requests, and those asking for your review: each search only what it uses, so it
 * costs little of the API's hourly budget, shared with every page.
 */
export const MINE_QUERY = `query {
  authored: search(query: "is:pr is:open archived:false author:@me sort:updated-desc", type: ISSUE, first: ${PER_SEARCH}) { nodes { ${AUTHORED} } }
  asked: search(query: "is:pr is:open archived:false review-requested:@me sort:updated-desc", type: ISSUE, first: ${PER_SEARCH}) { nodes { ${ASKED} } }
}`;

export interface RawMinePull {
  number?: number;
  title?: string;
  url?: string;
  isDraft?: boolean;
  createdAt?: string;
  reviewDecision?: string | null;
  mergeable?: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN';
  author?: { login: string; avatarUrl: string } | null;
  repository?: { nameWithOwner: string; owner: { avatarUrl: string } };
  commits?: { nodes: { commit: { statusCheckRollup: { state: string } | null } }[] };
  latestOpinionatedReviews?: {
    nodes: {
      state: string;
      submittedAt: string | null;
      url: string;
      author: { login: string; avatarUrl: string } | null;
    }[];
  };
  timelineItems?: RawListPull['timelineItems'];
}

/** Its checks, as GitHub sums them up for its latest commit. */
const checksOf = (pull: RawMinePull): PullState['checks'] => {
  const state = pull.commits?.nodes[0]?.commit.statusCheckRollup?.state;
  if (!state) return null;
  if (state === 'SUCCESS') return 'success';
  return state === 'FAILURE' || state === 'ERROR' ? 'failure' : 'pending';
};

/** What it waits on now, said shortly: nothing left, ready to merge. */
export function whatIsLeft(state: PullState): string {
  const left = [
    state.conflicts ? 'conflicts' : null,
    state.checks === 'failure' ? 'checks failing' : state.checks === 'pending' ? 'checks running' : null,
    state.decision === 'CHANGES_REQUESTED'
      ? 'changes requested'
      : state.decision === 'REVIEW_REQUIRED'
        ? 'a review'
        : null,
  ].filter(Boolean);
  return left.length ? `still ${left.join(', ')}` : 'ready to merge';
}

/** Its approvals and requests for changes, each reviewer's latest, by others than you. */
const verdicts = (pull: RawMinePull, viewer: string) =>
  (pull.latestOpinionatedReviews?.nodes ?? []).filter(
    (r) =>
      (r.state === 'APPROVED' || r.state === 'CHANGES_REQUESTED') &&
      r.submittedAt &&
      r.author?.login.toLowerCase() !== viewer.toLowerCase(),
  );
const verdictKey = (r: { author: { login: string } | null; submittedAt: string | null }) =>
  `${r.author?.login.toLowerCase() ?? ''}:${r.submittedAt}`;

/**
 * What changed on your pull requests since the last look, and the reviews asked of you that have
 * waited long enough. A pull request seen for the first time is only learnt; the first look of
 * all learns the waiting reviews too, so what waited before isn't told at once.
 */
export function buildFromMine(
  viewer: string,
  raw: { authored: RawMinePull[]; asked: RawMinePull[] },
  known: Record<string, PullState> | undefined,
  settings: MineSettings,
  now: Date,
  /**
   * When your review was asked on each pull request asking it, as last seen: kept once your own
   * request is out of the last events read (others asked after it), rather than falling back.
   */
  remembered: Record<string, string> = {},
): { found: MineFound[]; state: Record<string, PullState>; asked: Record<string, string> } {
  const found: MineFound[] = [];
  const state: Record<string, PullState> = {};
  const at = now.toISOString();
  for (const pull of raw.authored) {
    if (!pull.url || !pull.repository || pull.number == null) continue;
    const was = known?.[pull.url];
    // Unknown while GitHub works it out: as it was, or not known yet.
    const conflicts =
      pull.mergeable === 'CONFLICTING'
        ? true
        : pull.mergeable === 'MERGEABLE'
          ? false
          : (was?.conflicts ?? null);
    const reviews = verdicts(pull, viewer);
    const checks = checksOf(pull);
    // What they last came to, kept through a run: a state kept before this says it by its checks.
    const wasFailing =
      was?.failing !== undefined
        ? was.failing
        : was?.checks === 'failure'
          ? true
          : was?.checks === 'success'
            ? false
            : null;
    const current: PullState = {
      decision: pull.reviewDecision ?? null,
      conflicts,
      checks,
      failing: checks === 'failure' ? true : checks === 'success' ? false : (wasFailing ?? null),
      reviews: reviews.map(verdictKey),
    };
    state[pull.url] = current;
    if (!was || pull.isDraft) continue;
    const base = {
      title: pull.title ?? '',
      repo: pull.repository.nameWithOwner,
      number: pull.number,
      url: pull.url,
    };
    const owner = pull.repository.owner.avatarUrl;
    // Each approval or request for changes not there the last time; none learnt yet (a state kept
    // before reviews were), only learnt.
    for (const review of was.reviews ? reviews : []) {
      if (was.reviews!.includes(verdictKey(review))) continue;
      const kind = review.state === 'APPROVED' ? 'mine-approved' : 'mine-changes';
      found.push({
        ...base,
        kind,
        id: `${kind}:${pull.url}:${verdictKey(review)}`,
        login: review.author?.login ?? '',
        avatarUrl: review.author?.avatarUrl ?? owner,
        url: review.url,
        // An approval says what's left before it can be merged.
        detail: kind === 'mine-approved' ? whatIsLeft(current) : null,
        at: review.submittedAt!,
      });
    }
    if (current.conflicts && was.conflicts === false) {
      found.push({
        ...base,
        kind: 'mine-conflicts',
        id: `mine-conflicts:${pull.url}:${at}`,
        login: '',
        avatarUrl: owner,
        detail: null,
        at,
      });
    }
    if (current.checks === 'failure' && wasFailing === false) {
      found.push({
        ...base,
        kind: 'mine-checks',
        id: `mine-checks:${pull.url}:${at}`,
        login: '',
        avatarUrl: owner,
        detail: null,
        at,
      });
    }
  }
  const wait = settings.reviewDays * DAY_MS;
  const askedAt: Record<string, string> = {};
  for (const pull of raw.asked) {
    if (!pull.url || !pull.repository || pull.number == null || !pull.createdAt) continue;
    // Yours if read; else as last seen; else a team's, or its opening.
    const asked =
      reviewRequestedAt(pull as unknown as RawListPull, viewer, false) ??
      remembered[pull.url] ??
      reviewRequestedAt(pull as unknown as RawListPull, viewer, true);
    if (asked) askedAt[pull.url] = asked;
    if (!asked || now.getTime() - Date.parse(asked) < wait) continue;
    const days = Math.floor((now.getTime() - Date.parse(asked)) / DAY_MS);
    found.push({
      kind: 'review-waiting',
      // Once per request: asked again later, it's told again once that one has waited.
      id: `review-waiting:${pull.url}:${asked}`,
      login: pull.author?.login ?? '',
      avatarUrl: pull.author?.avatarUrl ?? pull.repository.owner.avatarUrl,
      title: pull.title ?? '',
      repo: pull.repository.nameWithOwner,
      number: pull.number,
      url: pull.url,
      detail: `asked ${days === 1 ? 'a day' : `${days} days`} ago`,
      at,
    });
  }
  // Those not read now are still remembered, so one outside the latest 30 is known when it's back.
  for (const [url, kept] of Object.entries(known ?? {})) {
    if (Object.keys(state).length >= MAX_PULLS) break;
    if (!state[url]) state[url] = kept;
  }
  return { found, state, asked: askedAt };
}
