import type { DiscussionItem, DiscussionsResponse, PersonCount } from '../../shared/types.js';
import { GitHubError, type GitHubClient } from '../github.js';
import { hoursBetween, lastMonths, median } from '../util.js';
import { monthBounds } from './pulls.js';

/*
 * A repository's Discussions page. GitHub counts what it can exactly and fast (every discussion,
 * the questions answered and not, each month's), and search lists across all of them the open
 * questions waiting longest and the open discussions upvoted most; the rest is measured over the
 * latest discussions, read in full, as GitHub is slow to list them (seconds a hundred).
 */

/** The latest discussions read in full: one page, a few seconds even on a busy repository. */
export const SAMPLE = 100;

/** Discussions in each list: the unanswered questions, and the most upvoted. */
const LISTED = 7;

const COUNTS = `
query ($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    hasDiscussionsEnabled
    all: discussions { totalCount }
    answered: discussions(answered: true) { totalCount }
    unanswered: discussions(answered: false) { totalCount }
  }
}`;

// Its first replies, to find the first by someone other than its author: two, as an author's own
// follow-up first is rare, and each one more slows the whole list.
const LATEST = `
query ($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    discussions(first: ${SAMPLE}, orderBy: { field: CREATED_AT, direction: DESC }) {
      nodes {
        number createdAt isAnswered answerChosenAt
        author { login }
        category { name isAnswerable }
        answer { author { __typename login avatarUrl } }
        comments(first: 2) { nodes { createdAt author { login } } }
      }
    }
  }
}`;

const ITEM = `... on Discussion {
  number title url createdAt upvoteCount isAnswered
  author { login avatarUrl } category { name } comments { totalCount }
}`;

/**
 * Across all its discussions, from search: the open questions with no answer (search's
 * is:unanswered takes only those in categories that take one) waiting longest, how many of them
 * there are, and the open discussions upvoted most (its sort:top).
 */
const lists = (repo: string) => `
query {
  waiting: search(query: ${JSON.stringify(`repo:${repo} is:unanswered is:open sort:created-asc`)}, type: DISCUSSION, first: ${LISTED}) {
    discussionCount
    nodes { ${ITEM} }
  }
  upvoted: search(query: ${JSON.stringify(`repo:${repo} is:open sort:top`)}, type: DISCUSSION, first: ${LISTED}) {
    nodes { ${ITEM} }
  }
}`;

interface RawDiscussion {
  number: number;
  createdAt: string;
  isAnswered: boolean | null;
  answerChosenAt: string | null;
  author: { login: string } | null;
  category: { name: string; isAnswerable: boolean };
  answer: { author: { __typename: string; login: string; avatarUrl: string } | null } | null;
  comments: { nodes: ({ createdAt: string; author: { login: string } | null } | null)[] };
}

interface RawItem {
  number: number;
  title: string;
  url: string;
  createdAt: string;
  upvoteCount: number;
  isAnswered: boolean | null;
  author: { login: string; avatarUrl: string } | null;
  category: { name: string };
  comments: { totalCount: number };
}

/** Each month's discussions opened, and how many of those were answered, from GitHub search. */
export async function getMonthlyDiscussionCounts(
  gh: GitHubClient,
  repo: string,
  months: string[],
): Promise<{ month: string; opened: number; answered: number }[]> {
  const result: { month: string; opened: number; answered: number }[] = [];
  // As many months a query as pull requests' and issues' counts take.
  for (let start = 0; start < months.length; start += 24) {
    const batch = months.slice(start, start + 24);
    const fields = batch.flatMap((month, i) => {
      const [from, to] = monthBounds(month);
      const search = (alias: string, filters: string) =>
        `${alias}${i}: search(query: ${JSON.stringify(`repo:${repo} ${filters}created:${from}..${to}`)}, type: DISCUSSION, first: 0) { discussionCount }`;
      return [search('o', ''), search('a', 'is:answered ')];
    });
    const data = await gh.graphql<Record<string, { discussionCount: number }>>(
      `query {\n  ${fields.join('\n  ')}\n}`,
    );
    batch.forEach((month, i) =>
      result.push({
        month,
        opened: data[`o${i}`]?.discussionCount ?? 0,
        answered: data[`a${i}`]?.discussionCount ?? 0,
      }),
    );
  }
  return result;
}

const toItem = (d: RawItem): DiscussionItem => ({
  number: d.number,
  title: d.title,
  url: d.url,
  author: d.author?.login ?? null,
  avatarUrl: d.author?.avatarUrl ?? null,
  category: d.category.name,
  createdAt: d.createdAt,
  comments: d.comments.totalCount,
  upvotes: d.upvoteCount,
  answered: Boolean(d.isAnswered),
});

/** Who can be listed as answering: accounts with a page, in GitMetrics or as an app on GitHub. */
const LISTABLE = new Set(['User', 'Organization', 'Bot']);

/** What the latest discussions say: their categories, how fast they're replied to and answered, by whom. */
export function buildDiscussions(
  nodes: RawDiscussion[],
): Pick<
  DiscussionsResponse,
  | 'sampleSize'
  | 'categories'
  | 'medianFirstReplyHours'
  | 'replied'
  | 'medianAnswerHours'
  | 'answeredInSample'
  | 'topAnswerers'
> {
  const categories = new Map<string, { name: string; answerable: boolean; count: number }>();
  const firstReplies: number[] = [];
  const answers: number[] = [];
  const answerers = new Map<string, PersonCount>();
  for (const d of nodes) {
    const category = categories.get(d.category.name);
    if (category) category.count++;
    else
      categories.set(d.category.name, {
        name: d.category.name,
        answerable: d.category.isAnswerable,
        count: 1,
      });
    const reply = d.comments.nodes.find((c) => c && c.author?.login !== d.author?.login);
    if (reply) firstReplies.push(Math.max(0, hoursBetween(d.createdAt, reply.createdAt)));
    if (d.isAnswered && d.answerChosenAt)
      answers.push(Math.max(0, hoursBetween(d.createdAt, d.answerChosenAt)));
    // An imported account (a mannequin) or an enterprise's has no page to open: counted among the
    // answers, not listed.
    const who = d.answer?.author;
    if (who && LISTABLE.has(who.__typename)) {
      const key = `${who.__typename}:${who.login}`;
      const found = answerers.get(key) ?? {
        login: who.login,
        avatarUrl: who.avatarUrl,
        count: 0,
        ...(who.__typename === 'Bot' ? { bot: true } : {}),
      };
      answerers.set(key, { ...found, count: found.count + 1 });
    }
  }
  return {
    sampleSize: nodes.length,
    categories: [...categories.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
    medianFirstReplyHours: median(firstReplies),
    replied: firstReplies.length,
    medianAnswerHours: median(answers),
    answeredInSample: answers.length,
    topAnswerers: [...answerers.values()].sort((a, b) => b.count - a.count || a.login.localeCompare(b.login)),
  };
}

type Counts = {
  repository: {
    hasDiscussionsEnabled: boolean;
    all: { totalCount: number };
    answered: { totalCount: number };
    unanswered: { totalCount: number };
  } | null;
};

type Lists = {
  waiting: { discussionCount: number; nodes: (RawItem | null)[] } | null;
  upvoted: { nodes: (RawItem | null)[] } | null;
};

const OFF: DiscussionsResponse = {
  enabled: false,
  total: 0,
  answered: 0,
  unanswered: 0,
  waiting: null,
  monthly: null,
  unansweredOldest: null,
  mostUpvoted: null,
  ...buildDiscussions([]),
};

/**
 * Its discussions. `enabled` is whether the repository says it has Discussions on (REST's
 * has_discussions, read with its details): off, nothing more is asked of GitHub.
 */
export async function getDiscussions(
  gh: GitHubClient,
  owner: string,
  name: string,
  enabled: boolean,
  now: Date = new Date(),
): Promise<DiscussionsResponse> {
  if (!enabled) return OFF;
  const repo = `${owner}/${name}`;
  // All at once: the counts are quick, the list, the lists and the months slower, none needing another.
  const counts = gh.graphql<Counts>(COUNTS, { owner, name });
  const latest = gh.graphql<{ repository: { discussions: { nodes: (RawDiscussion | null)[] } } | null }>(
    LATEST,
    { owner, name },
  );
  // Search can fail (its own limits) without the rest: what it gives is then said to be missing.
  const searched = gh.graphql<Lists>(lists(repo)).catch(() => null);
  const monthly = getMonthlyDiscussionCounts(gh, repo, lastMonths(12, now)).catch(() => null);
  // Not waited on if the counts fail first: their failure then is nobody's to hear.
  latest.catch(() => {});

  const found = (await counts).repository;
  if (!found) throw new GitHubError(404, 'Repository not found.');
  if (!found.hasDiscussionsEnabled) return OFF;
  const nodes = ((await latest).repository?.discussions.nodes ?? []).filter(
    (d): d is RawDiscussion => d !== null,
  );
  const listed = await searched;
  const items = (list: { nodes: (RawItem | null)[] } | null | undefined) =>
    list ? list.nodes.filter((d): d is RawItem => d !== null).map(toItem) : null;
  return {
    enabled: true,
    total: found.all.totalCount,
    answered: found.answered.totalCount,
    unanswered: found.unanswered.totalCount,
    waiting: listed?.waiting?.discussionCount ?? null,
    monthly: await monthly,
    unansweredOldest: items(listed?.waiting),
    // The open ones upvoted at all: search ranks the rest too, with none.
    mostUpvoted: items(listed?.upvoted)?.filter((d) => d.upvotes > 0) ?? null,
    ...buildDiscussions(nodes),
  };
}

/**
 * Whether an answer is whole enough to keep: what search gives (the months, the lists) is there.
 * One without is shown, then read again the next time, not kept for ten minutes.
 */
export function discussionsWorth(answer: unknown): boolean {
  if (typeof answer !== 'object' || answer === null || !('enabled' in answer) || !answer.enabled) return true;
  return (
    'monthly' in answer &&
    answer.monthly !== null &&
    'unansweredOldest' in answer &&
    answer.unansweredOldest !== null &&
    'mostUpvoted' in answer &&
    answer.mostUpvoted !== null
  );
}
