import type { RankingEntry, RankingResponse, RepoSummary } from '../../shared/types.js';
import { appRestricted, type GitHubClient, GitHubError, type GraphQLIssue, optional } from '../github.js';
import type { TrafficStore } from '../store.js';
import { daysAgo, mapLimit } from '../util.js';
import { toDays } from './traffic.js';

export const ACTIVITY_WINDOW_DAYS = 90;
export const TRAFFIC_WINDOW_DAYS = 14;

const ACTIVITY_QUERY = `
query ($cursor: String, $since: GitTimestamp!) {
  viewer {
    repositories(first: 100, after: $cursor, ownerAffiliations: OWNER, isFork: false, orderBy: { field: PUSHED_AT, direction: DESC }) {
      pageInfo { hasNextPage endCursor }
      nodes {
        name
        nameWithOwner
        defaultBranchRef { target { ... on Commit { history(since: $since) { totalCount } } } }
      }
    }
  }
}`;

/** The same for an organization's repositories, for a home page about it. */
const ORG_ACTIVITY_QUERY = `
query ($cursor: String, $since: GitTimestamp!, $org: String!) {
  organization(login: $org) {
    repositories(first: 100, after: $cursor, isFork: false, orderBy: { field: PUSHED_AT, direction: DESC }) {
      pageInfo { hasNextPage endCursor }
      nodes {
        name
        nameWithOwner
        defaultBranchRef { target { ... on Commit { history(since: $since) { totalCount } } } }
      }
    }
  }
}`;

export interface ActivityNode {
  name: string;
  nameWithOwner: string;
  defaultBranchRef: { target: { history?: { totalCount: number } } } | null;
}

const byValue = (a: RankingEntry, b: RankingEntry) => b.value - a.value || a.name.localeCompare(b.name);

export function buildActivityRanking(nodes: ActivityNode[]): RankingEntry[] {
  return nodes
    .map((n) => ({
      fullName: n.nameWithOwner,
      name: n.name,
      value: n.defaultBranchRef?.target.history?.totalCount ?? 0,
      secondary: null,
    }))
    .filter((e) => e.value > 0)
    .sort(byValue);
}

/**
 * Commits on each repository's default branch in the last 90 days, in one GraphQL query per 100
 * repos, the most recently pushed first: past the 500 read, those left out are the quiet ones.
 */
export async function getActivityRanking(
  gh: GitHubClient,
  now: Date = new Date(),
  /** An organization's repositories rather than your own. */
  org?: string,
): Promise<RankingResponse> {
  const since = daysAgo(ACTIVITY_WINDOW_DAYS, now).toISOString();
  const nodes: ActivityNode[] = [];
  let cursor: string | null = null;
  type Page = {
    repositories: {
      pageInfo: { hasNextPage: boolean; endCursor: string | null };
      nodes: (ActivityNode | null)[];
    };
  };
  for (let page = 0; page < 5; page++) {
    const read: { data: { viewer?: Page; organization?: Page | null }; errors: GraphQLIssue[] } = org
      ? await gh.graphqlWithErrors(ORG_ACTIVITY_QUERY, { cursor, since, org })
      : await gh.graphqlWithErrors(ACTIVITY_QUERY, { cursor, since });
    const { data, errors } = read;
    const owner: Page | null | undefined = org ? data.organization : data.viewer;
    // An organization GitHub won't show (its single sign-on, or none of that name): said, not
    // ranked as empty and kept so for half an hour.
    if (!owner && org) {
      throw new GitHubError(
        403,
        appRestricted(errors)
          ? `The ${org} organization only lets apps it has approved read its repositories. Sign in with the GitHub CLI or a token to see them.`
          : `GitHub didn't show the ${org} organization.`,
      );
    }
    if (!owner) break;
    // Null beside the rest: a repository this sign-in can't read (single sign-on, an IP allow list).
    nodes.push(...owner.repositories.nodes.filter((n): n is ActivityNode => n !== null));
    if (!owner.repositories.pageInfo.hasNextPage) break;
    cursor = owner.repositories.pageInfo.endCursor;
  }
  return { mode: 'activity', windowDays: ACTIVITY_WINDOW_DAYS, entries: buildActivityRanking(nodes) };
}

interface RawViews {
  count: number;
  uniques: number;
  views: { timestamp: string; count: number; uniques: number }[];
}

/**
 * Unique visitors in the last 14 days for every original repository you own. GitHub has no batch
 * endpoint for traffic, so this costs one request per repository; each answer is also
 * saved locally so the traffic history grows for all of them.
 */
export async function getTrafficRanking(
  gh: GitHubClient,
  store: TrafficStore,
  repos: RepoSummary[],
): Promise<RankingResponse> {
  const results = await mapLimit(repos, 8, async (repo): Promise<RankingEntry | null> => {
    const views = await optional(gh.get<RawViews>(`/repos/${repo.fullName}/traffic/views`), null);
    if (!views) return null;
    store.merge(repo.fullName, 'views', toDays(views));
    // Unique visitors are the headline; total page views stay available as the secondary value.
    return { fullName: repo.fullName, name: repo.name, value: views.uniques, secondary: views.count };
  });
  return {
    mode: 'traffic',
    windowDays: TRAFFIC_WINDOW_DAYS,
    entries: results.filter((e): e is RankingEntry => e !== null && e.value > 0).sort(byValue),
  };
}
