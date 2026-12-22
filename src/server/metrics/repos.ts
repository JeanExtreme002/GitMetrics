import type { IssueHit, OverviewResponse, RepoDetails, RepoSummary } from '../../shared/types.js';
import { type GitHubClient, optional } from '../github.js';
import { mapLimit } from '../util.js';

export interface RawRepo {
  id: number;
  name: string;
  full_name: string;
  owner: { login: string; avatar_url: string };
  description: string | null;
  private: boolean;
  fork: boolean;
  archived: boolean;
  stargazers_count: number;
  forks_count: number;
  watchers_count: number;
  open_issues_count: number;
  language: string | null;
  topics?: string[];
  pushed_at: string | null;
  created_at: string;
  html_url: string;
  default_branch: string;
  license: { spdx_id: string | null; name: string } | null;
  homepage: string | null;
  size: number;
  subscribers_count?: number;
  visibility?: string;
  /** Yours, on it: only when signed in. */
  permissions?: { admin?: boolean; maintain?: boolean; push?: boolean; triage?: boolean; pull?: boolean };
  has_issues?: boolean;
  has_discussions?: boolean;
}

/**
 * Every repository of an organization through REST, most recently pushed first: for one that keeps
 * its repositories from this sign-in's app on GraphQL (see `appRestricted`). Null when there are
 * more than `limit`, or when some were created or deleted while read, rather than only part of them.
 */
export async function readOrgReposRest(
  gh: GitHubClient,
  login: string,
  limit: number,
): Promise<RawRepo[] | null> {
  const path = `/orgs/${login}/repos`;
  const total = await gh.count(path, { type: 'all' });
  if (total > limit) return null;
  const repos = await gh.paginate<RawRepo>(
    path,
    { type: 'all', sort: 'pushed' },
    { maxPages: Math.ceil(limit / 100) },
  );
  return repos.length === total ? repos : null;
}

/** A repository's visibility as GitHub names it, from older answers too, which only say private. */
const visibilityOf = (repo: { private: boolean; visibility?: string }): RepoSummary['visibility'] =>
  repo.visibility === 'internal' ? 'internal' : repo.private ? 'private' : 'public';

export const toSummary = (repo: RawRepo): RepoSummary => ({
  id: repo.id,
  owner: repo.owner.login,
  name: repo.name,
  fullName: repo.full_name,
  description: repo.description,
  private: repo.private,
  visibility: visibilityOf(repo),
  fork: repo.fork,
  archived: repo.archived,
  stars: repo.stargazers_count,
  forks: repo.forks_count,
  watchers: repo.subscribers_count ?? repo.watchers_count,
  openIssues: repo.open_issues_count,
  language: repo.language,
  topics: repo.topics ?? [],
  pushedAt: repo.pushed_at,
  createdAt: repo.created_at,
  htmlUrl: repo.html_url,
  ownerAvatarUrl: repo.owner.avatar_url,
});

export const toDetails = (repo: RawRepo): RepoDetails => ({
  ...toSummary(repo),
  defaultBranch: repo.default_branch,
  canPush: repo.permissions?.push ?? false,
  license:
    repo.license?.spdx_id && repo.license.spdx_id !== 'NOASSERTION'
      ? repo.license.spdx_id
      : (repo.license?.name ?? null),
  homepage: repo.homepage || null,
  sizeKb: repo.size,
  subscribers: repo.subscribers_count ?? 0,
  hasDiscussions: repo.has_discussions ?? false,
});

/** Repositories read from one list: ten pages of a hundred. */
const MAX_LIST_PAGES = 10;

/**
 * Every repository you can reach: your own, and every one you can see in your organizations. The
 * user listing alone leaves out an organization's public and internal repositories, those you see
 * without having been given access, so each organization's own list is read too and merged in.
 */
export async function listRepos(gh: GitHubClient): Promise<RepoSummary[]> {
  const [mine, orgs] = await Promise.all([
    gh.paginate<RawRepo>(
      '/user/repos',
      { affiliation: 'owner,organization_member', sort: 'pushed' },
      { maxPages: MAX_LIST_PAGES },
    ),
    // Organizations that can't be listed add nothing: the user listing still gives what it has.
    optional(gh.paginate<{ login: string }>('/user/orgs', {}, { maxPages: 3 }), []),
  ]);
  // An organization that refuses (single sign-on not authorized for this token, say) keeps what
  // the user listing gave of it.
  const theirs = await mapLimit(orgs, 4, async (org) =>
    (
      await optional(
        gh.pages<RawRepo[]>(
          `/orgs/${org.login}/repos`,
          { type: 'all', sort: 'pushed' },
          { maxPages: MAX_LIST_PAGES },
        ),
        [],
      )
    ).flat(),
  );
  const byId = new Map<number, RawRepo>();
  for (const repo of [...mine, ...theirs.flat()]) byId.set(repo.id, repo);
  // Pushed to most recently first, as GitHub sorts each list.
  return [...byId.values()]
    .sort((a, b) => (b.pushed_at ?? '').localeCompare(a.pushed_at ?? ''))
    .map(toSummary);
}

/**
 * Your own repositories, and the ones you pinned elsewhere: all the home page shows, from one list
 * instead of every organization's, so it shows in a moment rather than after all of them are read.
 * A pin GitHub won't give (gone, or no longer yours to see) is left out.
 */
export async function listOwnRepos(
  gh: GitHubClient,
  favorites: string[],
  // Each part kept on its own by the caller: your list, and each pin, so a new pin costs one request.
  cached: {
    own: (load: () => Promise<RepoSummary[]>) => Promise<RepoSummary[]>;
    pin: (name: string, load: () => Promise<RepoSummary | null>) => Promise<RepoSummary | null>;
  } = { own: (load) => load(), pin: (_name, load) => load() },
): Promise<RepoSummary[]> {
  // Both at once: the pins are few, and asking again for one of your own costs nothing more.
  const [own, pinned] = await Promise.all([
    cached.own(async () =>
      (
        await gh.paginate<RawRepo>(
          '/user/repos',
          { affiliation: 'owner', sort: 'pushed' },
          { maxPages: MAX_LIST_PAGES },
        )
      ).map(toSummary),
    ),
    mapLimit(favorites, 4, (name) =>
      cached.pin(name, async () => {
        const repo = await optional(gh.get<RawRepo>(`/repos/${name}`), null);
        return repo ? toSummary(repo) : null;
      }),
    ),
  ]);
  const byId = new Map<number, RepoSummary>();
  for (const repo of [...own, ...pinned.filter((p): p is RepoSummary => p !== null)]) byId.set(repo.id, repo);
  return [...byId.values()];
}

/** An account your repositories belong to, as the sidebar lists it. */
export interface OwnerSummary {
  login: string;
  avatarUrl: string;
  /** How many of its repositories you can reach. */
  count: number;
}

interface RawOwners {
  viewer: {
    login: string;
    avatarUrl: string;
    repositories: { totalCount: number };
    organizations: {
      nodes: ({ login: string; avatarUrl: string; repositories: { totalCount: number } } | null)[];
    };
  };
}

/**
 * Your account and your organizations, each with how many repositories you can reach there, in one
 * quick query: what the sidebar lists, long before every repository has been read. Yours first,
 * then the rest by how many they hold, as the full list orders them. An organization GitHub won't
 * answer for (single sign-on not authorized, say) is left out here, as it adds nothing there.
 */
export async function listOwners(gh: GitHubClient): Promise<OwnerSummary[]> {
  const data = await gh.graphql<RawOwners>(`query {
    viewer {
      login
      avatarUrl
      repositories(ownerAffiliations: OWNER) { totalCount }
      organizations(first: 100) { nodes { login avatarUrl repositories { totalCount } } }
    }
  }`);
  const viewer = data.viewer;
  // Counted as the full list reads them, at most a thousand an account: the number doesn't drop when
  // that list takes over.
  const capped = (total: number) => Math.min(total, MAX_LIST_PAGES * 100);
  const orgs = viewer.organizations.nodes
    .filter((org): org is NonNullable<typeof org> => Boolean(org))
    .map((org) => ({
      login: org.login,
      avatarUrl: org.avatarUrl,
      count: capped(org.repositories.totalCount),
    }))
    .filter((org) => org.count > 0)
    .sort((a, b) => b.count - a.count);
  // You too only with repositories of your own, as the full list knows only owners it found.
  const you = {
    login: viewer.login,
    avatarUrl: viewer.avatarUrl,
    count: capped(viewer.repositories.totalCount),
  };
  return you.count > 0 ? [you, ...orgs] : orgs;
}

/** How many GitHub search results the quick search shows. */
const SEARCH_RESULTS = 6;

/**
 * Finds repositories anywhere on GitHub, best match first, for the quick search. Typing
 * owner/name searches that owner's repositories by name, so the exact repository comes up; and
 * the search scoped to an account searches only that account's.
 */
export async function searchRepos(gh: GitHubClient, text: string, scope?: string): Promise<RepoSummary[]> {
  const [owner, name] = text.split('/');
  const q = scope
    ? `${text} in:name user:${scope}`
    : name !== undefined && owner
      ? `${name} in:name user:${owner}`
      : `${text} in:name`;
  const { items } = await gh.get<{ items: RawRepo[] }>('/search/repositories', {
    q,
    per_page: SEARCH_RESULTS,
  });
  return items.map(toSummary);
}

interface RawIssueHit {
  number: number;
  title: string;
  state: 'open' | 'closed';
  html_url: string;
  user: { login: string } | null;
  pull_request?: { merged_at: string | null };
}

/** What a search of a repository's issues and pull requests found, as the quick search shows it. */
export const buildIssueHits = (items: RawIssueHit[]): IssueHit[] =>
  items.map((item) => ({
    number: item.number,
    title: item.title,
    kind: item.pull_request ? 'pull' : 'issue',
    state: item.pull_request?.merged_at ? 'merged' : item.state,
    url: item.html_url,
    author: item.user?.login ?? null,
  }));

/** Pull requests and issues of one repository whose title has the words, for its scoped search. */
export async function searchIssues(gh: GitHubClient, repo: string, text: string): Promise<IssueHit[]> {
  const { items } = await gh.get<{ items: RawIssueHit[] }>('/search/issues', {
    q: `repo:${repo} ${text} in:title`,
    per_page: 8,
  });
  return buildIssueHits(items);
}

export const getRepo = (gh: GitHubClient, owner: string, repo: string) =>
  gh.get<RawRepo>(`/repos/${owner}/${repo}`);

const COUNTS_QUERY = `
query ($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: OPEN) { totalCount }
    issues(states: OPEN) { totalCount }
    releases { totalCount }
    isSecurityPolicyEnabled
    defaultBranchRef { target { ... on Commit { history { totalCount } } } }
  }
}`;

interface CountsResult {
  repository: {
    pullRequests: { totalCount: number };
    issues: { totalCount: number };
    releases: { totalCount: number };
    isSecurityPolicyEnabled?: boolean | null;
    defaultBranchRef: { target: { history?: { totalCount: number } } } | null;
  } | null;
}

const HEALTH_FILES: [string, string][] = [
  ['readme', 'README'],
  ['license', 'License'],
  ['contributing', 'Contributing guide'],
  ['code_of_conduct', 'Code of conduct'],
  ['security_policy', 'Security policy'],
  ['issue_template', 'Issue templates'],
  ['pull_request_template', 'Pull request template'],
];

export function buildLanguages(languages: Record<string, number>) {
  const total = Object.values(languages).reduce((sum, bytes) => sum + bytes, 0);
  return Object.entries(languages)
    .sort((a, b) => b[1] - a[1])
    .map(([name, bytes]) => ({ name, bytes, share: total ? bytes / total : 0 }));
}

export async function getOverview(
  gh: GitHubClient,
  owner: string,
  name: string,
  /** The repository itself: the server's, read once for all that need it. */
  readRepo: () => Promise<RawRepo> = () => getRepo(gh, owner, name),
): Promise<OverviewResponse> {
  // The community profile only reports the legacy single ISSUE_TEMPLATE.md. Repositories using the
  // template folder (issue forms or several templates) come back as null, so the folder is read too:
  // beside the profile rather than after it, as most need it, so the page doesn't wait on the two in a
  // row. One request spent where the profile already reports one, or isn't there (private ones).
  const templates = optional(
    gh.get<unknown[]>(`/repos/${owner}/${name}/contents/.github/ISSUE_TEMPLATE`),
    [],
  );
  // Not always waited on: a failure then is nobody's to hear, and mustn't go unhandled. Waited on,
  // it fails the overview as before.
  templates.catch(() => {});
  const [repo, languages, health, counts, contributors, latest] = await Promise.all([
    readRepo(),
    optional(gh.get<Record<string, number>>(`/repos/${owner}/${name}/languages`), {}),
    optional(
      gh.get<{ health_percentage: number; files: Record<string, unknown> }>(
        `/repos/${owner}/${name}/community/profile`,
      ),
      null,
    ),
    optional(gh.graphql<CountsResult>(COUNTS_QUERY, { owner, name }), { repository: null }),
    optional(gh.count(`/repos/${owner}/${name}/contributors`, { anon: 1 }), null),
    optional(
      gh.get<{ tag_name: string; name: string | null; published_at: string; html_url: string }>(
        `/repos/${owner}/${name}/releases/latest`,
      ),
      null,
    ),
  ]);

  const files = { ...health?.files };
  if (health && !files.issue_template) {
    const folder = await templates;
    if (Array.isArray(folder) && folder.length > 0) files.issue_template = true;
  }

  const r = counts.repository;
  // Not part of the community profile; GraphQL knows about SECURITY.md in the root, .github or docs.
  if (r?.isSecurityPolicyEnabled) files.security_policy = true;
  return {
    repo: toDetails(repo),
    totals: {
      commits: r?.defaultBranchRef?.target.history?.totalCount ?? null,
      contributors,
      openPullRequests: r?.pullRequests.totalCount ?? null,
      openIssues: r?.issues.totalCount ?? null,
      releases: r?.releases.totalCount ?? null,
    },
    languages: buildLanguages(languages),
    health: health
      ? {
          percentage: health.health_percentage,
          files: HEALTH_FILES.map(([key, label]) => ({
            name: label,
            present: Boolean(files[key]),
          })),
        }
      : null,
    latestRelease: latest
      ? {
          tag: latest.tag_name,
          name: latest.name || latest.tag_name,
          publishedAt: latest.published_at,
          url: latest.html_url,
        }
      : null,
  };
}
