import type { DiscussionItem, DiscussionsResponse, PersonCount } from '../../shared/types.js';
import { GitHubError, type GitHubClient } from '../github.js';
import { hoursBetween, lastMonths, median } from '../util.js';
import { monthBounds } from './pulls.js';

/*
 * A repository's Discussions page. GitHub counts what it can exactly and fast (every discussion,
 * the questions answered and not, each month's); the rest is measured over the latest discussions,
 * read in full, as GitHub is slow to list them (seconds a hundred).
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
        number title url createdAt closed upvoteCount isAnswered answerChosenAt
        author { login avatarUrl }
        category { name isAnswerable }
        answer { author { __typename login avatarUrl } }
        comments(first: 2) { totalCount nodes { createdAt author { login } } }
      }
    }
  }
}`;

interface RawDiscussion {
  number: number;
  title: string;
  url: string;
  createdAt: string;
  closed: boolean;
  upvoteCount: number;
  isAnswered: boolean | null;
  answerChosenAt: string | null;
  author: { login: string; avatarUrl: string } | null;
  category: { name: string; isAnswerable: boolean };
  answer: { author: { __typename: string; login: string; avatarUrl: string } | null } | null;
  comments: { totalCount: number; nodes: ({ createdAt: string; author: { login: string } | null } | null)[] };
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

const toItem = (d: RawDiscussion): DiscussionItem => ({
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

/** What the latest discussions say: their categories, how fast they're answered, by whom. */
export function buildDiscussions(
  nodes: RawDiscussion[],
): Omit<DiscussionsResponse, 'enabled' | 'total' | 'answered' | 'unanswered' | 'monthly'> {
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
    const who = d.answer?.author;
    if (who) {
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
    medianAnswerHours: median(answers),
    topAnswerers: [...answerers.values()].sort((a, b) => b.count - a.count || a.login.localeCompare(b.login)),
    unansweredOldest: nodes
      .filter((d) => d.category.isAnswerable && !d.isAnswered && !d.closed)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .slice(0, LISTED)
      .map(toItem),
    mostUpvoted: nodes
      .filter((d) => d.upvoteCount > 0)
      .sort((a, b) => b.upvoteCount - a.upvoteCount || b.createdAt.localeCompare(a.createdAt))
      .slice(0, LISTED)
      .map(toItem),
  };
}

export async function getDiscussions(
  gh: GitHubClient,
  owner: string,
  name: string,
  now: Date = new Date(),
): Promise<DiscussionsResponse> {
  type Counts = {
    repository: {
      hasDiscussionsEnabled: boolean;
      all: { totalCount: number };
      answered: { totalCount: number };
      unanswered: { totalCount: number };
    } | null;
  };
  // All three at once: the counts are quick, the list and the months slower, none needing another.
  const counts = gh.graphql<Counts>(COUNTS, { owner, name });
  const latest = gh.graphql<{ repository: { discussions: { nodes: (RawDiscussion | null)[] } } | null }>(
    LATEST,
    {
      owner,
      name,
    },
  );
  // Search can fail (its own limits) without the rest: the chart then says so.
  const monthly = getMonthlyDiscussionCounts(gh, `${owner}/${name}`, lastMonths(12, now)).catch(() => null);
  // Not waited on if the counts fail first: their failure then is nobody's to hear.
  latest.catch(() => {});

  const repo = (await counts).repository;
  if (!repo) throw new GitHubError(404, 'Repository not found.');
  if (!repo.hasDiscussionsEnabled) {
    return {
      enabled: false,
      total: 0,
      answered: 0,
      unanswered: 0,
      monthly: null,
      ...buildDiscussions([]),
    };
  }
  const nodes = ((await latest).repository?.discussions.nodes ?? []).filter(
    (d): d is RawDiscussion => d !== null,
  );
  return {
    enabled: true,
    total: repo.all.totalCount,
    answered: repo.answered.totalCount,
    unanswered: repo.unanswered.totalCount,
    monthly: await monthly,
    ...buildDiscussions(nodes),
  };
}
