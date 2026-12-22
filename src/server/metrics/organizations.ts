import type {
  AccountPerson,
  QualityResponse,
  SecurityResponse,
  PeopleResponse,
  QualityMeasure,
  AlertDetailsResponse,
  SeverityCounts,
  SponsorsResponse,
  TeamMembersResponse,
  TeamPermission,
  TeamRepositoriesResponse,
  TeamsResponse,
} from '../../shared/types.js';
import { SEVERITIES } from '../../shared/types.js';
import { appRestricted, type GitHubClient } from '../github.js';
import { type RawRepo, readOrgReposRest } from './repos.js';
import { mapLimit, present } from '../util.js';

/*
 * The pages of an organization beyond its overview: its people, its teams, how well kept and how
 * safe its repositories are, and its sponsors. Each list is read to the end, up to a thousand;
 * past that it says so, and what can't be counted exactly is left out.
 */

/** Pages of a hundred read for a list. */
const MAX_PAGES = 10;
const DAY_MS = 86_400_000;

interface Page<T> {
  totalCount: number;
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
  // Null where GitHub couldn't give one (an organization's single sign-on not allowed for the token).
  nodes?: (T | null)[];
  edges?: (T | null)[];
}

/**
 * Reads a connection page by page, up to the limit. `pick` finds it in each answer; `items` are its
 * nodes (or edges). Returns what was read, its total, and whether that's all of it.
 */
async function readPages<T>(
  gh: GitHubClient,
  query: string,
  variables: Record<string, unknown>,
  pick: (data: unknown) => Page<T> | null | undefined,
  /** Only all of it is any use, as for totals: stop as soon as there's more than can be read. */
  allOrNothing = false,
): Promise<{ items: T[]; total: number; complete: boolean; found: boolean; restricted?: true }> {
  const items: T[] = [];
  let unreadable = 0;
  let after: string | null = null;
  let total = 0;
  for (let page = 0; page < MAX_PAGES; page++) {
    const { data, errors } = await gh.graphqlWithErrors<unknown>(query, { ...variables, after });
    const connection = pick(data);
    if (!connection) {
      // A page past the first not given (single sign-on, a partial answer): what was read is still
      // there, just not all of it, rather than none of that name.
      if (after) return { items, total, complete: false, found: true };
      // Not none: an organization keeping it from this sign-in's app.
      const restricted = appRestricted(errors) ? ({ restricted: true } as const) : {};
      return { items, total, complete: false, found: false, ...restricted };
    }
    total = connection.totalCount;
    // More than can be read: no use reading the rest when only all of it would do. A list still
    // shows what was read, saying there's more.
    if (allOrNothing && total > MAX_PAGES * 100) return { items, total, complete: false, found: true };
    // One GitHub couldn't give (its organization's single sign-on not allowed for the token) is left
    // out, but counts as read: what's measured is everything you can see, as GitHub's own lists do.
    const answered = connection.nodes ?? connection.edges ?? [];
    const given = present<T>(answered);
    unreadable += answered.length - given.length;
    items.push(...given);
    after = connection.pageInfo.hasNextPage ? connection.pageInfo.endCursor : null;
    if (!after) break;
  }
  return { items, total, complete: !after && items.length + unreadable === total, found: true };
}

// People ------------------------------------------------------------------------------------------

const PEOPLE = `
query ($login: String!) {
  organization(login: $login) {
    viewerIsAMember
    membersWithRole { totalCount }
  }
}`;

interface RawMember {
  login: string;
  avatar_url: string;
}

/** Names asked about in one query, each login under its own alias. */
const NAMES_AT_ONCE = 100;

/**
 * The names of these users, by login, a batch per query, a few at once. A batch that fails leaves
 * its people with their logins alone: names are for show, not counted.
 */
async function userNames(
  gh: GitHubClient,
  logins: string[],
  /** Whether what they're for has failed: then no batch still to read is asked for. */
  given: () => boolean = () => false,
): Promise<Map<string, string>> {
  const batches: string[][] = [];
  for (let i = 0; i < logins.length; i += NAMES_AT_ONCE) batches.push(logins.slice(i, i + NAMES_AT_ONCE));
  const names = new Map<string, string>();
  await mapLimit(batches, 5, async (batch) => {
    if (given()) return;
    const variables: Record<string, string> = {};
    const fields = batch.map((login, i) => {
      variables[`l${i}`] = login;
      return `u${i}: user(login: $l${i}) { name }`;
    });
    const params = batch.map((_, i) => `$l${i}: String!`).join(', ');
    try {
      const data = await gh.graphql<Record<string, { name: string | null } | null>>(
        `query (${params}) { ${fields.join(' ')} }`,
        variables,
      );
      batch.forEach((login, i) => {
        const name = data[`u${i}`]?.name?.trim();
        if (name) names.set(login, name);
      });
    } catch {
      // Logins alone for this batch.
    }
  });
  return names;
}

/**
 * An organization's members, admins first; null when no organization has that login. The list and
 * its admins come a page per request, all at once, and their names in batches: a big organization
 * reads in seconds instead of page after page.
 */
export async function getPeople(gh: GitHubClient, login: string): Promise<PeopleResponse | null> {
  // Its members, and their names after, read beside whether you're one of them, which only the
  // admins wait on: so the page doesn't wait on the two in a row. Given up once the page has failed,
  // or there's no such organization: no more names are asked for a page that won't show them.
  let failed = false;
  const members = gh.pages<RawMember[]>(`/orgs/${login}/members`).then(async (pages) => {
    const list = pages.flat();
    return {
      list,
      names: await userNames(
        gh,
        list.map((m) => m.login),
        () => failed,
      ),
    };
  });
  // Not waited on when there's no such organization: its failure then is nobody's to hear, and
  // mustn't go unhandled. Waited on, it fails the page as before.
  members.catch(() => {});
  const [summary, enterpriseOwners] = await Promise.all([
    gh.graphql<{
      organization: { viewerIsAMember: boolean; membersWithRole: { totalCount: number } } | null;
    }>(PEOPLE, { login }),
    getEnterpriseOwners(gh, login),
  ]).catch((error: unknown) => {
    failed = true;
    throw error;
  });
  const org = summary.organization;
  if (!org) {
    failed = true;
    return null;
  }
  const member = org.viewerIsAMember;
  // To someone outside, GitHub lists its public members alone; roles are its to show members only.
  const [{ list, names }, adminPages] = await Promise.all([
    members,
    member ? gh.pages<RawMember[]>(`/orgs/${login}/members`, { role: 'admin' }) : Promise.resolve([]),
  ]).catch((error: unknown) => {
    failed = true;
    throw error;
  });
  const admins = new Set(adminPages.flat().map((m) => m.login));
  return {
    member,
    people: list
      .map((m) => ({
        login: m.login,
        name: names.get(m.login) ?? null,
        avatarUrl: m.avatar_url,
        role: member ? (admins.has(m.login) ? ('admin' as const) : ('member' as const)) : null,
      }))
      .sort(
        (a, b) => Number(b.role === 'admin') - Number(a.role === 'admin') || a.login.localeCompare(b.login),
      ),
    total: org.membersWithRole.totalCount,
    complete: list.length === org.membersWithRole.totalCount,
    enterpriseOwners,
  };
}

const ENTERPRISE_OWNERS = `
query ($login: String!) {
  organization(login: $login) {
    enterpriseOwners(first: 100) { totalCount nodes { login name avatarUrl } }
  }
}`;

/**
 * The owners of the enterprise an organization belongs to, by login; empty without an enterprise,
 * null when GitHub doesn't show them (an error, or more than were read).
 */
async function getEnterpriseOwners(gh: GitHubClient, login: string): Promise<AccountPerson[] | null> {
  try {
    const data = await gh.graphql<{
      organization: { enterpriseOwners: { totalCount: number; nodes: AccountPerson[] } | null } | null;
    }>(ENTERPRISE_OWNERS, { login });
    const owners = data.organization?.enterpriseOwners;
    if (!owners || owners.nodes.length !== owners.totalCount) return null;
    return owners.nodes
      .map((p) => ({ login: p.login, name: p.name || null, avatarUrl: p.avatarUrl }))
      .sort((a, b) => a.login.localeCompare(b.login));
  } catch {
    return null;
  }
}

// Teams -------------------------------------------------------------------------------------------

const TEAMS = `
query ($login: String!, $after: String) {
  organization(login: $login) {
    teams(first: 100, after: $after) {
      totalCount
      pageInfo { hasNextPage endCursor }
      nodes {
        name slug description privacy url
        members { totalCount }
        repositories { totalCount }
        parentTeam { name }
      }
    }
  }
}`;

interface RawTeam {
  name: string;
  slug: string;
  description: string | null;
  privacy: 'SECRET' | 'VISIBLE';
  url: string;
  members: { totalCount: number };
  repositories: { totalCount: number };
  parentTeam: { name: string } | null;
}

/** The teams you can see in an organization, biggest first; null when there's no such organization. */
export async function getTeams(gh: GitHubClient, login: string): Promise<TeamsResponse | null> {
  const read = await readPages<RawTeam>(
    gh,
    TEAMS,
    { login },
    (data) => (data as { organization: { teams: Page<RawTeam> } | null }).organization?.teams,
  );
  if (!read.found) return null;
  return {
    teams: read.items
      .map((t) => ({
        name: t.name,
        slug: t.slug,
        description: t.description?.trim() || null,
        secret: t.privacy === 'SECRET',
        url: t.url,
        members: t.members.totalCount,
        repositories: t.repositories.totalCount,
        parent: t.parentTeam?.name ?? null,
      }))
      .sort((a, b) => b.members - a.members || a.name.localeCompare(b.name)),
    total: read.total,
    complete: read.complete,
  };
}

const TEAM_MEMBERS = `
query ($login: String!, $slug: String!, $after: String) {
  organization(login: $login) {
    team(slug: $slug) {
      members(first: 100, after: $after) {
        totalCount
        pageInfo { hasNextPage endCursor }
        edges { role node { login name avatarUrl } }
      }
    }
  }
}`;

interface RawTeamMember {
  role: 'MAINTAINER' | 'MEMBER';
  node: { login: string; name: string | null; avatarUrl: string } | null;
}

/**
 * The people in one of an organization's teams, read when it's opened: those of the teams inside it
 * too, as its member count has them. Null when you can see no such team.
 */
export async function getTeamMembers(
  gh: GitHubClient,
  login: string,
  slug: string,
): Promise<TeamMembersResponse | null> {
  const read = await readPages<RawTeamMember>(
    gh,
    TEAM_MEMBERS,
    { login, slug },
    (data) =>
      (data as { organization: { team: { members: Page<RawTeamMember> } | null } | null }).organization?.team
        ?.members,
  );
  return read.found ? buildTeamMembers(read.items, read.total, read.complete) : null;
}

/** A team's people from GitHub's answer: its maintainers first, then by name. */
export function buildTeamMembers(
  items: RawTeamMember[],
  total: number,
  complete: boolean,
): TeamMembersResponse {
  const members = items
    .filter((m): m is RawTeamMember & { node: NonNullable<RawTeamMember['node']> } => m.node !== null)
    .map((m) => ({
      login: m.node.login,
      name: m.node.name?.trim() || null,
      avatarUrl: m.node.avatarUrl,
      maintainer: m.role === 'MAINTAINER',
    }))
    .sort(
      (a, b) =>
        Number(b.maintainer) - Number(a.maintainer) ||
        (a.name ?? a.login).localeCompare(b.name ?? b.login, undefined, { sensitivity: 'base' }),
    );
  return { members, total, complete };
}

const TEAM_REPOSITORIES = `
query ($login: String!, $slug: String!, $after: String) {
  organization(login: $login) {
    team(slug: $slug) {
      repositories(first: 100, after: $after, orderBy: { field: PUSHED_AT, direction: DESC }) {
        totalCount
        pageInfo { hasNextPage endCursor }
        edges {
          permission
          node {
            nameWithOwner name owner { login } description isPrivate isArchived isFork stargazerCount
            pushedAt primaryLanguage { name }
          }
        }
      }
    }
  }
}`;

interface RawTeamRepository {
  permission: 'ADMIN' | 'MAINTAIN' | 'WRITE' | 'TRIAGE' | 'READ';
  node: {
    nameWithOwner: string;
    name: string;
    owner: { login: string };
    description: string | null;
    isPrivate: boolean;
    isArchived: boolean;
    isFork: boolean;
    stargazerCount: number;
    pushedAt: string | null;
    primaryLanguage: { name: string } | null;
  } | null;
}

const TEAM_PERMISSION: Record<RawTeamRepository['permission'], TeamPermission> = {
  ADMIN: 'admin',
  MAINTAIN: 'maintain',
  WRITE: 'write',
  TRIAGE: 'triage',
  READ: 'read',
};

/** A team's repositories from GitHub's answer: what it may do on each, those it couldn't give left out. */
export function buildTeamRepositories(
  items: RawTeamRepository[],
  total: number,
  complete: boolean,
): TeamRepositoriesResponse {
  const repositories = items.flatMap(({ permission, node }) =>
    node
      ? [
          {
            fullName: node.nameWithOwner,
            owner: node.owner.login,
            name: node.name,
            description: node.description?.trim() || null,
            private: node.isPrivate,
            archived: node.isArchived,
            fork: node.isFork,
            stars: node.stargazerCount,
            language: node.primaryLanguage?.name ?? null,
            pushedAt: node.pushedAt,
            permission: TEAM_PERMISSION[permission],
          },
        ]
      : [],
  );
  return { repositories, total, complete };
}

/**
 * The repositories one of an organization's teams can reach, read when asked for on its fold:
 * pushed to most recently first, with what the team may do on each, up to a thousand. Null when you
 * can see no such team.
 */
export async function getTeamRepositories(
  gh: GitHubClient,
  login: string,
  slug: string,
): Promise<TeamRepositoriesResponse | null> {
  const read = await readPages<RawTeamRepository>(
    gh,
    TEAM_REPOSITORIES,
    { login, slug },
    (data) =>
      (data as { organization: { team: { repositories: Page<RawTeamRepository> } | null } | null })
        .organization?.team?.repositories,
  );
  return read.found ? buildTeamRepositories(read.items, read.total, read.complete) : null;
}

const MEMBER_TEAMS = `
query ($login: String!, $member: String!, $after: String) {
  organization(login: $login) {
    teams(first: 100, after: $after, userLogins: [$member]) {
      totalCount
      pageInfo { hasNextPage endCursor }
      nodes { slug }
    }
  }
}`;

/**
 * The teams a member belongs to, by slug, out of those you can see; null when there's no such
 * organization. GitHub filters them itself, so it's one small read whatever the organization's size.
 */
export async function getMemberTeams(
  gh: GitHubClient,
  login: string,
  member: string,
): Promise<{ teams: string[]; complete: boolean } | null> {
  const read = await readPages<{ slug: string }>(
    gh,
    MEMBER_TEAMS,
    { login, member },
    (data) => (data as { organization: { teams: Page<{ slug: string }> } | null }).organization?.teams,
  );
  if (!read.found) return null;
  return { teams: read.items.map((t) => t.slug), complete: read.complete };
}

// Security and quality ----------------------------------------------------------------------------

const HEALTH = `
query ($login: String!, $after: String) {
  repositoryOwner(login: $login) {
    repositories(first: 100, after: $after, ownerAffiliations: OWNER) {
      totalCount
      pageInfo { hasNextPage endCursor }
      nodes {
        nameWithOwner isFork isArchived pushedAt description viewerPermission primaryLanguage { name }
        hasIssuesEnabled
        licenseInfo { spdxId name }
        repositoryTopics(first: 1) { totalCount }
      }
    }
  }
}`;

export interface RawHealthRepo {
  nameWithOwner: string;
  isFork: boolean;
  isArchived: boolean;
  pushedAt: string | null;
  description: string | null;
  viewerPermission: 'ADMIN' | 'MAINTAIN' | 'WRITE' | 'TRIAGE' | 'READ' | null;
  hasIssuesEnabled: boolean;
  licenseInfo: { spdxId: string | null; name: string } | null;
  primaryLanguage?: { name: string } | null;
  repositoryTopics: { totalCount: number };
}

/** GitHub shows a repository's Dependabot alerts only to people who can write to it. */
const SEES_ALERTS = new Set(['ADMIN', 'MAINTAIN', 'WRITE']);

/** Repositories whose alerts you can see: active ones (its own, not archived) you can write to. */
export const alertable = (repos: RawHealthRepo[]) =>
  repos.filter(
    (r) => !r.isFork && !r.isArchived && r.viewerPermission && SEES_ALERTS.has(r.viewerPermission),
  );

/** How well kept an organization's repositories are, measured over all of them. */
export function buildQuality(repos: RawHealthRepo[], now = new Date()): QualityResponse {
  const sources = repos.filter((r) => !r.isFork);
  const active = sources.filter((r) => !r.isArchived);
  const has: Record<QualityMeasure['key'], (r: RawHealthRepo) => boolean> = {
    license: (r) => Boolean(r.licenseInfo),
    description: (r) => Boolean(r.description?.trim()),
    topics: (r) => r.repositoryTopics.totalCount > 0,
    issues: (r) => r.hasIssuesEnabled,
  };
  const licenses = new Map<string, number>();
  for (const r of active) {
    // A license file GitHub can't name is still a license: a custom one.
    const name = !r.licenseInfo
      ? 'None'
      : r.licenseInfo.spdxId === 'NOASSERTION'
        ? 'Custom'
        : (r.licenseInfo.spdxId ?? r.licenseInfo.name);
    licenses.set(name, (licenses.get(name) ?? 0) + 1);
  }
  const age = (r: RawHealthRepo) =>
    r.pushedAt ? (now.getTime() - new Date(r.pushedAt).getTime()) / DAY_MS : null;
  const activity = { month: 0, quarter: 0, year: 0, older: 0, never: 0 };
  for (const r of active) {
    const days = age(r);
    if (days === null) activity.never++;
    else if (days <= 30) activity.month++;
    else if (days <= 90) activity.quarter++;
    else if (days <= 365) activity.year++;
    else activity.older++;
  }
  // Untouched for over a year, or never pushed to: candidates for archiving.
  const stale = active
    .filter((r) => {
      const days = age(r);
      return days === null || days > 365;
    })
    .map((r) => ({
      fullName: r.nameWithOwner,
      pushedAt: r.pushedAt,
      description: r.description?.trim() || null,
      language: r.primaryLanguage?.name ?? null,
    }))
    .sort(
      (a, b) => (a.pushedAt ?? '').localeCompare(b.pushedAt ?? '') || a.fullName.localeCompare(b.fullName),
    );
  return {
    sources: sources.length,
    archived: sources.length - active.length,
    active: active.length,
    quality: (Object.keys(has) as QualityMeasure['key'][]).map((key) => ({
      key,
      count: active.filter(has[key]).length,
    })),
    licenses: [...licenses.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort(
        (a, b) =>
          Number(a.name === 'None') - Number(b.name === 'None') ||
          b.count - a.count ||
          a.name.localeCompare(b.name),
      ),
    activity,
    stale,
  };
}

const noSeverity = (): SeverityCounts => ({ critical: 0, high: 0, moderate: 0, low: 0 });

/**
 * Open Dependabot alerts over an organization's active repositories. `alerts` holds each one's
 * count, by full name, for those you can see them on.
 */
export function buildSecurity(repos: RawHealthRepo[], alerts: Map<string, number | null>): SecurityResponse {
  const active = repos.filter((r) => !r.isFork && !r.isArchived).length;
  const writable = alertable(repos);
  // Those whose alerts the organization keeps from this sign-in's app aren't read: said apart, not
  // counted as having none, nor as ones you can't write to.
  const readable = writable.filter((r) => alerts.get(r.nameWithOwner) !== null);
  const withAlerts = readable
    .map((r) => ({ fullName: r.nameWithOwner, open: alerts.get(r.nameWithOwner) ?? 0 }))
    .filter((r) => r.open > 0)
    .sort((a, b) => b.open - a.open || a.fullName.localeCompare(b.fullName));
  return {
    active,
    alerts: writable.length
      ? {
          readable: readable.length,
          kept: writable.length - readable.length,
          open: withAlerts.reduce((sum, r) => sum + r.open, 0),
          repositories: withAlerts,
        }
      : null,
  };
}

/** Repositories asked about in one query, each under its own alias. */
const ALERTS_AT_ONCE = 25;

/**
 * How many open alerts each repository has: a batch of repositories per query, a few at once. Null
 * for those an organization keeps from this sign-in's app (see `appRestricted`).
 */
export async function openAlerts(gh: GitHubClient, fullNames: string[]): Promise<Map<string, number | null>> {
  const batches: string[][] = [];
  for (let i = 0; i < fullNames.length; i += ALERTS_AT_ONCE)
    batches.push(fullNames.slice(i, i + ALERTS_AT_ONCE));
  const counts = new Map<string, number | null>();
  await mapLimit(batches, 4, async (batch) => {
    const variables: Record<string, string> = {};
    const fields = batch.map((fullName, i) => {
      const [owner, name] = fullName.split('/') as [string, string];
      variables[`o${i}`] = owner;
      variables[`n${i}`] = name;
      return `r${i}: repository(owner: $o${i}, name: $n${i}) { vulnerabilityAlerts(states: OPEN) { totalCount } }`;
    });
    const params = batch.map((_, i) => `$o${i}: String!, $n${i}: String!`).join(', ');
    const { data, errors } = await gh.graphqlWithErrors<
      Record<string, { vulnerabilityAlerts: { totalCount: number } | null } | null>
    >(`query (${params}) { ${fields.join(' ')} }`, variables);
    const kept = new Set(errors.filter((e) => appRestricted([e])).map((e) => e.path?.[0]));
    batch.forEach((fullName, i) => {
      const count = data[`r${i}`]?.vulnerabilityAlerts?.totalCount;
      counts.set(fullName, count === undefined && kept.has(`r${i}`) ? null : (count ?? 0));
    });
  });
  return counts;
}

const SEVERITY_PAGE = `
query ($owner: String!, $name: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    vulnerabilityAlerts(states: OPEN, first: 100, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes { createdAt securityVulnerability { severity package { name ecosystem } } }
    }
  }
}`;

interface Alert {
  fullName: string;
  createdAt: string;
  severity: keyof SeverityCounts;
  package: string;
  ecosystem: string;
}

interface RawAlert {
  createdAt: string;
  securityVulnerability: { severity: string; package: { name: string; ecosystem: string } } | null;
}

/**
 * Every open alert of a repository, read page by page; null unless all of the `open` alerts were
 * read whole, so what's added up from them is exact or not shown.
 */
async function readAlerts(gh: GitHubClient, fullName: string, open: number): Promise<Alert[] | null> {
  const [owner, name] = fullName.split('/') as [string, string];
  const alerts: Alert[] = [];
  let after: string | null = null;
  do {
    const data: {
      repository: {
        vulnerabilityAlerts: {
          pageInfo: { hasNextPage: boolean; endCursor: string | null };
          nodes: (RawAlert | null)[];
        } | null;
      } | null;
    } = await gh.graphql(SEVERITY_PAGE, { owner, name, after });
    const page = data.repository?.vulnerabilityAlerts;
    if (!page) return null;
    for (const node of page.nodes) {
      const vulnerability = node?.securityVulnerability;
      const severity = vulnerability?.severity.toLowerCase();
      if (!node || !vulnerability || !severity || !(SEVERITIES as readonly string[]).includes(severity)) {
        return null;
      }
      alerts.push({
        fullName,
        createdAt: node.createdAt,
        severity: severity as keyof SeverityCounts,
        package: vulnerability.package.name,
        ecosystem: vulnerability.package.ecosystem,
      });
    }
    after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
  } while (after);
  return alerts.length === open ? alerts : null;
}

const countSeverities = (alerts: Alert[]) => {
  const counts = noSeverity();
  for (const a of alerts) counts[a.severity]++;
  return counts;
};

/** What the alerts say together: how old they are, where they come from, and which packages. */
export function buildAlertDetails(
  alerts: Alert[],
  now = new Date(),
): NonNullable<AlertDetailsResponse['details']> {
  const age = { month: 0, quarter: 0, year: 0, older: 0 };
  const ecosystems = new Map<string, number>();
  const packages = new Map<
    string,
    { name: string; ecosystem: string; alerts: number; repositories: Set<string> }
  >();
  let oldestCritical: Alert | null = null;
  for (const a of alerts) {
    const days = (now.getTime() - new Date(a.createdAt).getTime()) / DAY_MS;
    if (days <= 30) age.month++;
    else if (days <= 90) age.quarter++;
    else if (days <= 365) age.year++;
    else age.older++;
    ecosystems.set(a.ecosystem, (ecosystems.get(a.ecosystem) ?? 0) + 1);
    const key = `${a.ecosystem}:${a.package}`;
    const found = packages.get(key) ?? {
      name: a.package,
      ecosystem: a.ecosystem,
      alerts: 0,
      repositories: new Set(),
    };
    found.alerts++;
    found.repositories.add(a.fullName);
    packages.set(key, found);
    if (a.severity === 'critical' && (!oldestCritical || a.createdAt < oldestCritical.createdAt))
      oldestCritical = a;
  }
  return {
    age,
    oldestCritical: oldestCritical
      ? {
          fullName: oldestCritical.fullName,
          createdAt: oldestCritical.createdAt,
          package: oldestCritical.package,
        }
      : null,
    ecosystems: [...ecosystems.entries()]
      .map(([name, count]) => ({ name, alerts: count }))
      .sort((a, b) => b.alerts - a.alerts || a.name.localeCompare(b.name)),
    packages: [...packages.values()]
      .map((p) => ({
        name: p.name,
        ecosystem: p.ecosystem,
        alerts: p.alerts,
        repositories: p.repositories.size,
      }))
      .sort((a, b) => b.alerts - a.alerts || b.repositories - a.repositories || a.name.localeCompare(b.name))
      .slice(0, 30),
  };
}

/**
 * Every open alert of the repositories that have some, each repository's read page by page, those
 * with the most first, as their pages take longest. Totals and details are null unless every
 * repository's alerts were all read, so what's shown is exact.
 */
export async function getAlertDetails(
  gh: GitHubClient,
  repositories: { fullName: string; open: number }[],
  now = new Date(),
): Promise<AlertDetailsResponse> {
  const order = [...repositories].sort((a, b) => b.open - a.open);
  const read = await mapLimit(order, 8, async (r) => ({
    fullName: r.fullName,
    alerts: r.open ? await readAlerts(gh, r.fullName, r.open) : [],
  }));
  const complete = read.every((r) => r.alerts);
  const all = complete ? read.flatMap((r) => r.alerts!) : [];
  return {
    severity: complete ? countSeverities(all) : null,
    repositories: read.map((r) => ({
      fullName: r.fullName,
      severity: r.alerts ? countSeverities(r.alerts) : null,
    })),
    details: complete ? buildAlertDetails(all, now) : null,
  };
}

/**
 * Every repository an account owns, with what its quality and security are measured from; null
 * when there's no such account or more than can be read, rather than measures of only part.
 */
export async function readOrgRepos(gh: GitHubClient, login: string): Promise<RawHealthRepo[] | null> {
  const read = await readPages<RawHealthRepo>(
    gh,
    HEALTH,
    { login },
    (data) =>
      (data as { repositoryOwner: { repositories: Page<RawHealthRepo> } | null }).repositoryOwner
        ?.repositories,
    true,
  );
  if (read.restricted) {
    // An organization keeping its repositories from this sign-in's app: the same, through REST.
    const repos = await readOrgReposRest(gh, login, MAX_PAGES * 100);
    return repos ? repos.map(healthFromRest) : null;
  }
  return read.found && read.complete ? read.items : null;
}

/** Your permission on a repository, as GraphQL names it, from REST's flags: the highest you have. */
const permissionOf = (p: RawRepo['permissions']): RawHealthRepo['viewerPermission'] =>
  p?.admin
    ? 'ADMIN'
    : p?.maintain
      ? 'MAINTAIN'
      : p?.push
        ? 'WRITE'
        : p?.triage
          ? 'TRIAGE'
          : p?.pull
            ? 'READ'
            : null;

/** A repository as the health query reads it, from REST's answer. */
export const healthFromRest = (r: RawRepo): RawHealthRepo => ({
  nameWithOwner: r.full_name,
  isFork: r.fork,
  isArchived: r.archived,
  pushedAt: r.pushed_at,
  description: r.description,
  viewerPermission: permissionOf(r.permissions),
  hasIssuesEnabled: r.has_issues ?? true,
  licenseInfo: r.license ? { spdxId: r.license.spdx_id, name: r.license.name } : null,
  primaryLanguage: r.language ? { name: r.language } : null,
  repositoryTopics: { totalCount: r.topics?.length ?? 0 },
});

/** Open Dependabot alerts over those repositories, counted where GitHub shows them. */
export async function getSecurity(gh: GitHubClient, repos: RawHealthRepo[]): Promise<SecurityResponse> {
  const alerts = await openAlerts(
    gh,
    alertable(repos).map((r) => r.nameWithOwner),
  );
  return buildSecurity(repos, alerts);
}

// Sponsors ----------------------------------------------------------------------------------------

const SPONSORS = `
query ($login: String!) {
  repositoryOwner(login: $login) {
    ... on Sponsorable {
      sponsoring(first: 100) { totalCount nodes { ...Who } }
      sponsors(first: 100) { totalCount nodes { ...Who } }
    }
  }
}
fragment Who on Sponsor {
  ... on User { login name avatarUrl }
  ... on Organization { login name avatarUrl }
}`;

interface RawSponsors {
  sponsoring: { totalCount: number; nodes: AccountPerson[] };
  sponsors: { totalCount: number; nodes: AccountPerson[] };
}

/** Who an account sponsors and who sponsors it, up to a hundred each; null with no such account. */
export async function getSponsors(gh: GitHubClient, login: string): Promise<SponsorsResponse | null> {
  const data = await gh.graphql<{ repositoryOwner: RawSponsors | null }>(SPONSORS, { login });
  const raw = data.repositoryOwner;
  if (!raw?.sponsoring) return null;
  const people = (list: AccountPerson[]) =>
    list.map((p) => ({ login: p.login, name: p.name || null, avatarUrl: p.avatarUrl }));
  return {
    sponsoring: people(raw.sponsoring.nodes),
    sponsors: people(raw.sponsors.nodes),
    totals: { sponsoring: raw.sponsoring.totalCount, sponsors: raw.sponsors.totalCount },
    complete:
      raw.sponsoring.nodes.length === raw.sponsoring.totalCount &&
      raw.sponsors.nodes.length === raw.sponsors.totalCount,
  };
}
