import type {
  AccountHit,
  AccountResponse,
  AccountReposResponse,
  AccountTotals,
  RepoSummary,
} from '../../shared/types.js';
import { appRestricted, GitHubError, type GitHubClient, type GraphQLIssue } from '../github.js';
import { type RawRepo, readOrgReposRest, toSummary } from './repos.js';
import { present } from '../util.js';

/*
 * A user's or an organization's page: who it is, and the repositories it owns. Counts come from
 * GitHub's own totals, so they are exact; stars, forks and languages are added up over every
 * repository that isn't a fork, read page by page, and left out for accounts with too many to read.
 */

/** Repositories read to add up stars, forks and languages: ten pages of a hundred. */
export const MAX_SOURCES = 1000;

const REPO = `
  databaseId name nameWithOwner description isPrivate visibility isFork isArchived stargazerCount forkCount
  pushedAt createdAt url owner { login avatarUrl } primaryLanguage { name }
  watchers { totalCount } issues(states: OPEN) { totalCount }
  repositoryTopics(first: 10) { nodes { topic { name } } }`;

/** Who the account is, apart from its repositories. */
const PROFILE = `
    __typename login avatarUrl url
    ... on User {
      name bio company location websiteUrl twitterUsername createdAt
      followers { totalCount } following { totalCount }
      organizations(first: 30) { nodes { login avatarUrl } }
      sponsoring { totalCount } sponsors { totalCount }
    }
    ... on Organization {
      name description location websiteUrl twitterUsername createdAt isVerified
      membersWithRole { totalCount }
      viewerIsAMember
      teams { totalCount }
      sponsoring { totalCount } sponsors { totalCount }
    }`;

const ACCOUNT_QUERY = `
query ($login: String!) {
  repositoryOwner(login: $login) {
    ${PROFILE}
    all: repositories(ownerAffiliations: OWNER) { totalCount }
    forks: repositories(ownerAffiliations: OWNER, isFork: true) { totalCount }
    archived: repositories(ownerAffiliations: OWNER, isArchived: true) { totalCount }
    private: repositories(ownerAffiliations: OWNER, privacy: PRIVATE) { totalCount }
    # Private alone, not internal: the rest of the private count above is internal. GitHub's own
    # internal filter counts repositories you can't see when you're outside the enterprise.
    privateOnly: repositories(ownerAffiliations: OWNER, visibility: PRIVATE) { totalCount }
    # In GitHub's own order, as on its repositories tab: pushed to most recently first, forks too.
    repos: repositories(first: 6, ownerAffiliations: OWNER, orderBy: { field: PUSHED_AT, direction: DESC }) {
      nodes { ${REPO} }
    }
    top: repositories(first: 3, ownerAffiliations: OWNER, isFork: false, orderBy: { field: STARGAZERS, direction: DESC }) {
      nodes { ${REPO} }
    }
  }
}`;

const SOURCES = `
query ($login: String!, $after: String) {
  repositoryOwner(login: $login) {
    sources: repositories(first: 100, after: $after, ownerAffiliations: OWNER) {
      totalCount
      pageInfo { hasNextPage endCursor }
      nodes { isFork stargazerCount forkCount primaryLanguage { name } }
    }
  }
}`;

interface RawGraphRepo {
  databaseId: number;
  name: string;
  nameWithOwner: string;
  description: string | null;
  isPrivate: boolean;
  visibility?: 'PUBLIC' | 'PRIVATE' | 'INTERNAL';
  isFork: boolean;
  isArchived: boolean;
  stargazerCount: number;
  forkCount: number;
  pushedAt: string | null;
  createdAt: string;
  url: string;
  owner: { login: string; avatarUrl: string };
  primaryLanguage: { name: string } | null;
  watchers: { totalCount: number };
  issues: { totalCount: number };
  repositoryTopics: { nodes: { topic: { name: string } }[] };
}

interface SourceNode {
  isFork: boolean;
  stargazerCount: number;
  forkCount: number;
  primaryLanguage: { name: string } | null;
}

interface SourcesRead {
  data: { repositoryOwner: { sources: SourcesPage } | null };
  errors: GraphQLIssue[];
}

interface SourcesPage {
  totalCount?: number;
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
  nodes: (SourceNode | null)[];
}

export interface RawAccount {
  __typename: 'User' | 'Organization';
  login: string;
  avatarUrl: string;
  url: string;
  name?: string | null;
  bio?: string | null;
  description?: string | null;
  company?: string | null;
  location?: string | null;
  websiteUrl?: string | null;
  twitterUsername?: string | null;
  createdAt: string;
  isVerified?: boolean;
  followers?: { totalCount: number };
  following?: { totalCount: number };
  membersWithRole?: { totalCount: number };
  viewerIsAMember?: boolean;
  teams?: { totalCount: number };
  sponsoring?: { totalCount: number };
  sponsors?: { totalCount: number };
  organizations?: { nodes: { login: string; avatarUrl: string }[] };
  all: { totalCount: number };
  forks: { totalCount: number };
  archived: { totalCount: number };
  private: { totalCount: number };
  privateOnly?: { totalCount: number };
  // Null where GitHub couldn't give one (an organization's single sign-on not allowed for the token).
  repos: { nodes: (RawGraphRepo | null)[] };
  top: { nodes: (RawGraphRepo | null)[] };
}

export const fromGraph = (r: RawGraphRepo): RepoSummary => ({
  id: r.databaseId,
  owner: r.owner.login,
  name: r.name,
  fullName: r.nameWithOwner,
  description: r.description,
  private: r.isPrivate,
  visibility: r.visibility === 'INTERNAL' ? 'internal' : r.isPrivate ? 'private' : 'public',
  fork: r.isFork,
  archived: r.isArchived,
  stars: r.stargazerCount,
  forks: r.forkCount,
  watchers: r.watchers.totalCount,
  openIssues: r.issues.totalCount,
  language: r.primaryLanguage?.name ?? null,
  topics: r.repositoryTopics.nodes.map((t) => t.topic.name),
  pushedAt: r.pushedAt,
  createdAt: r.createdAt,
  htmlUrl: r.url,
  ownerAvatarUrl: r.owner.avatarUrl,
});

/** Puts an account together from what GitHub said about it. */
export function buildAccount(raw: RawAccount): AccountResponse {
  const user = raw.__typename === 'User';
  return {
    kind: user ? 'user' : 'organization',
    login: raw.login,
    name: raw.name || null,
    avatarUrl: raw.avatarUrl,
    url: raw.url,
    bio: (user ? raw.bio : raw.description)?.trim() || null,
    company: raw.company?.trim() || null,
    location: raw.location?.trim() || null,
    websiteUrl: raw.websiteUrl?.trim() || null,
    twitter: raw.twitterUsername || null,
    createdAt: raw.createdAt,
    verified: Boolean(raw.isVerified),
    followers: user ? (raw.followers?.totalCount ?? 0) : null,
    following: user ? (raw.following?.totalCount ?? 0) : null,
    members: user ? null : (raw.membersWithRole?.totalCount ?? null),
    member: user ? null : Boolean(raw.viewerIsAMember),
    teams: user ? null : (raw.teams?.totalCount ?? 0),
    sponsoring: raw.sponsoring?.totalCount ?? 0,
    sponsors: raw.sponsors?.totalCount ?? 0,
    organizations: user ? (raw.organizations?.nodes ?? []) : [],
    repositories: {
      total: raw.all.totalCount,
      sources: raw.all.totalCount - raw.forks.totalCount,
      forks: raw.forks.totalCount,
      archived: raw.archived.totalCount,
      private: raw.privateOnly?.totalCount ?? raw.private.totalCount,
      internal: Math.max(0, raw.private.totalCount - (raw.privateOnly?.totalCount ?? raw.private.totalCount)),
    },
    repos: present(raw.repos.nodes).map(fromGraph),
    top: present(raw.top.nodes)
      .filter((r) => r.stargazerCount > 0)
      .map(fromGraph),
  };
}

/** One account, or null when no user or organization has that login. */
export async function getAccount(gh: GitHubClient, login: string): Promise<AccountResponse | null> {
  const { data, errors } = await gh.graphqlWithErrors<{ repositoryOwner: RawAccount | null }>(ACCOUNT_QUERY, {
    login,
  });
  if (data.repositoryOwner) return buildAccount(data.repositoryOwner);
  // Not none of that name: an organization keeping its repositories from this sign-in's app.
  return appRestricted(errors) ? getRestrictedAccount(gh, login) : null;
}

/**
 * The same counts and lists by search, which counts an organization's repositories when GraphQL
 * won't list them (see `appRestricted`): its forks as all of them less its own, as search leaves
 * forks out unless asked. The latest pushed, through REST, as search can't order by it.
 */
const RESTRICTED_ACCOUNT = `
query ($login: String!, $own: String!, $all: String!, $archived: String!) {
  repositoryOwner(login: $login) {
    ${PROFILE}
  }
  own: search(type: REPOSITORY, query: $own, first: 3) {
    repositoryCount
    nodes { ... on Repository { ${REPO} } }
  }
  all: search(type: REPOSITORY, query: $all, first: 0) { repositoryCount }
  archived: search(type: REPOSITORY, query: $archived, first: 0) { repositoryCount }
}`;

type Profile = Omit<RawAccount, 'all' | 'forks' | 'archived' | 'private' | 'privateOnly' | 'repos' | 'top'>;

async function getRestrictedAccount(gh: GitHubClient, login: string): Promise<AccountResponse | null> {
  const org = `org:${login}`;
  const [data, latest] = await Promise.all([
    gh.graphql<{
      repositoryOwner: Profile | null;
      own: { repositoryCount: number; nodes: (RawGraphRepo | null)[] };
      all: { repositoryCount: number };
      archived: { repositoryCount: number };
    }>(RESTRICTED_ACCOUNT, {
      login,
      // Its own, the most starred first: the top three come with the count.
      own: `${org} fork:false sort:stars-desc`,
      all: `${org} fork:true`,
      archived: `${org} fork:true archived:true`,
    }),
    gh.get<RawRepo[]>(`/orgs/${login}/repos`, { type: 'all', sort: 'pushed', per_page: 6 }),
  ]);
  if (!data.repositoryOwner) return null;
  const all = data.all.repositoryCount;
  const own = data.own.repositoryCount;
  const account = buildAccount({
    ...data.repositoryOwner,
    all: { totalCount: all },
    forks: { totalCount: Math.max(0, all - own) },
    archived: { totalCount: data.archived.repositoryCount },
    // Private and internal ones are what the restriction keeps from this app.
    private: { totalCount: 0 },
    privateOnly: { totalCount: 0 },
    repos: { nodes: [] },
    top: { nodes: data.own.nodes },
  });
  return { ...account, repos: latest.map(toSummary), restricted: true };
}

/**
 * The app behind a name with no account, like Copilot or github-actions: GitHub names an app's
 * pull requests and reviews by the app's slug, while its account is slug[bot]. Null when there's no
 * app by that name either.
 */
export async function getApp(
  gh: GitHubClient,
  login: string,
): Promise<{ login: string; url: string } | null> {
  try {
    const bot = await gh.get<{ login: string; type: string; html_url: string }>(`/users/${login}[bot]`);
    return bot.type === 'Bot' ? { login: bot.login, url: bot.html_url } : null;
  } catch (error) {
    if (error instanceof GitHubError && error.status === 404) return null;
    throw error;
  }
}

/**
 * Adds up stars and forks over every repository it owns, as the home page does, and main languages
 * over those that aren't forks.
 */
export function buildTotals(sources: SourceNode[]): AccountTotals {
  const languages = new Map<string, number>();
  for (const s of sources) {
    const name = s.isFork ? null : s.primaryLanguage?.name;
    if (name) languages.set(name, (languages.get(name) ?? 0) + 1);
  }
  return {
    stars: sources.reduce((sum, s) => sum + s.stargazerCount, 0),
    forks: sources.reduce((sum, s) => sum + s.forkCount, 0),
    languages: [...languages.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
  };
}

/**
 * Stars, forks and languages over every repository the account owns, read page by page. Null when
 * there are more than can be read, rather than totals for only part of them.
 */
export async function getAccountTotals(gh: GitHubClient, login: string): Promise<AccountTotals | null> {
  const nodes: SourceNode[] = [];
  let unreadable = 0;
  let after: string | null = null;
  let total = 0;
  do {
    const read: SourcesRead = await gh.graphqlWithErrors(SOURCES, { login, after });
    const { data, errors } = read;
    const page: SourcesPage | undefined = data.repositoryOwner?.sources;
    // An organization keeping its repositories from this sign-in's app: the same, through REST.
    if (!page) return !after && appRestricted(errors) ? restrictedTotals(gh, login) : null;
    total = page.totalCount ?? total;
    if (total > MAX_SOURCES) return null;
    // One GitHub couldn't give (its organization's single sign-on not allowed for the token) is left
    // out, but counts as read: the totals are over every repository you can see.
    const given = present(page.nodes);
    unreadable += page.nodes.length - given.length;
    nodes.push(...given);
    after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
  } while (after);
  // Repositories created or deleted while reading would make the totals uneven: none then.
  return nodes.length + unreadable === total ? buildTotals(nodes) : null;
}

async function restrictedTotals(gh: GitHubClient, login: string): Promise<AccountTotals | null> {
  const repos = await readOrgReposRest(gh, login, MAX_SOURCES);
  return repos
    ? buildTotals(
        repos.map((r) => ({
          isFork: r.fork,
          stargazerCount: r.stargazers_count,
          forkCount: r.forks_count,
          primaryLanguage: r.language ? { name: r.language } : null,
        })),
      )
    : null;
}

/**
 * The repositories an account shows to you, most recently pushed first, up to a thousand. An
 * organization's are listed as the organization's: every one you can see, public, internal and
 * private, where the user listing would show its public ones alone.
 */
export async function getAccountRepos(
  gh: GitHubClient,
  login: string,
  organization = false,
): Promise<AccountReposResponse> {
  const pages = organization
    ? await gh.pages<RawRepo[]>(`/orgs/${login}/repos`, { type: 'all', sort: 'pushed' })
    : await gh.pages<RawRepo[]>(`/users/${login}/repos`, { type: 'owner', sort: 'pushed' });
  const repos = pages.flat();
  return { repos: repos.map(toSummary), complete: repos.length < MAX_SOURCES };
}

/** An organization's repositories whose traffic is read for its ranking, at most. */
export const MAX_TRAFFIC_REPOS = 100;

/**
 * An organization's original repositories you can push to, the most recently pushed first, as
 * many as its traffic ranking reads: GitHub shows traffic only to those who can push, and reading
 * it is one request a repository.
 */
export async function getPushableRepos(gh: GitHubClient, org: string): Promise<RepoSummary[]> {
  const read: RawRepo[] = [];
  // A page at a time, the most recently pushed first, until there are enough: not every page.
  for (let page = 1; page <= MAX_LIST_PAGES; page++) {
    const { data, lastPage } = await gh.request<RawRepo[]>(`/orgs/${org}/repos`, {
      query: { type: 'all', sort: 'pushed', per_page: 100, page },
    });
    read.push(...data);
    if (buildPushableRepos(read).length >= MAX_TRAFFIC_REPOS || page >= lastPage) break;
  }
  return buildPushableRepos(read);
}

/** Of repositories read, the originals you can push to, as many as the traffic ranking reads. */
export function buildPushableRepos(repos: RawRepo[]): RepoSummary[] {
  return repos
    .filter((r) => !r.fork && r.permissions?.push)
    .slice(0, MAX_TRAFFIC_REPOS)
    .map(toSummary);
}

/** Pages of an organization's repositories read for its traffic ranking, at most. */
const MAX_LIST_PAGES = 10;

/** Accounts whose login matches, for the quick search; people alone when `users` is set. */
export async function searchAccounts(
  gh: GitHubClient,
  text: string,
  { users = false }: { users?: boolean } = {},
): Promise<AccountHit[]> {
  const { items } = await gh.get<{ items: { login: string; avatar_url: string; type: string }[] }>(
    '/search/users',
    { q: `${text} in:login${users ? ' type:user' : ''}`, per_page: 4 },
  );
  return items.map((i) => ({
    login: i.login,
    avatarUrl: i.avatar_url,
    kind: i.type === 'Organization' ? 'organization' : 'user',
  }));
}

/** Organizations read for the people you know: plenty for anyone, and few enough to read fast. */
export const MAX_OWN_ORGANIZATIONS = 30;

const OWN_ORGANIZATIONS = `
query ($first: Int!) {
  viewer { organizations(first: $first) { nodes { login } } }
}`;

/** The organizations you belong to, private memberships too, by login. */
export async function ownOrganizations(gh: GitHubClient): Promise<string[]> {
  const data = await gh.graphql<{ viewer: { organizations: { nodes: { login: string }[] } } }>(
    OWN_ORGANIZATIONS,
    { first: MAX_OWN_ORGANIZATIONS },
  );
  return data.viewer.organizations.nodes.map((o) => o.login);
}
