import { describe, expect, it } from 'vitest';
import { appRestricted, GitHubClient } from '../src/server/github';
import { getAccount, getAccountTotals } from '../src/server/metrics/accounts';
import { buildSecurity, openAlerts, readOrgRepos } from '../src/server/metrics/organizations';
import { getActivityRanking } from '../src/server/metrics/rankings';

// What GitHub answers on GraphQL for an organization that lets only the OAuth apps it has approved
// read its repositories, when this sign-in's app isn't one.
const REFUSED = {
  type: 'FORBIDDEN',
  path: ['repositoryOwner', 'all'],
  message:
    'Although you appear to have the correct authorization credentials, the `acme` organization has enabled OAuth App access restrictions, meaning that data access to third-parties is limited.',
};

const restRepo = (n: number, extra: Record<string, unknown> = {}) => ({
  id: n,
  name: `repo-${n}`,
  full_name: `acme/repo-${n}`,
  owner: { login: 'acme', avatar_url: '' },
  description: n % 2 ? 'A tool' : null,
  private: false,
  fork: n === 3,
  archived: n === 4,
  stargazers_count: n * 10,
  forks_count: n,
  watchers_count: 0,
  open_issues_count: 0,
  language: n % 2 ? 'Go' : 'Rust',
  topics: n === 1 ? ['cli'] : [],
  pushed_at: new Date().toISOString(),
  created_at: '2020-01-01T00:00:00Z',
  html_url: '',
  default_branch: 'main',
  license: n === 1 ? { spdx_id: 'MIT', name: 'MIT License' } : null,
  homepage: null,
  size: 1,
  has_issues: n !== 2,
  permissions:
    n === 1 ? { admin: false, maintain: false, push: true, triage: true, pull: true } : { pull: true },
  ...extra,
});

const graphRepo = (name: string, stars: number) => ({
  databaseId: stars,
  name,
  nameWithOwner: `acme/${name}`,
  description: null,
  isPrivate: false,
  visibility: 'PUBLIC',
  isFork: false,
  isArchived: false,
  stargazerCount: stars,
  forkCount: 0,
  pushedAt: null,
  createdAt: '2020-01-01T00:00:00Z',
  url: '',
  owner: { login: 'acme', avatarUrl: '' },
  primaryLanguage: null,
  watchers: { totalCount: 0 },
  issues: { totalCount: 0 },
  repositoryTopics: { nodes: [] },
});

/** GitHub for a restricted organization of `repos` repositories: refused on GraphQL lists, given on REST. */
function restrictedGitHub(repos = [1, 2, 3, 4].map((n) => restRepo(n))) {
  const asked: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    asked.push(url.pathname + url.search);
    if (url.pathname === '/graphql') {
      const body = JSON.parse(String(init?.body)) as { query: string; variables: Record<string, string> };
      if (body.query.includes('search(type: REPOSITORY')) {
        expect(body.variables.own).toBe('org:acme fork:false sort:stars-desc');
        return Response.json({
          data: {
            repositoryOwner: {
              __typename: 'Organization',
              login: 'acme',
              avatarUrl: '',
              url: '',
              name: 'Acme',
              createdAt: '2020-01-01T00:00:00Z',
              membersWithRole: { totalCount: 12 },
              viewerIsAMember: false,
              teams: { totalCount: 2 },
            },
            own: { repositoryCount: 3, nodes: [graphRepo('popular', 40), graphRepo('unstarred', 0)] },
            all: { repositoryCount: 4 },
            archived: { repositoryCount: 1 },
          },
        });
      }
      // Every list of its repositories, refused; the owner nulled with it, as GitHub does.
      const owner = body.query.includes('organization(login') ? 'organization' : 'repositoryOwner';
      return Response.json({ data: { [owner]: null }, errors: [REFUSED] });
    }
    if (url.pathname === '/orgs/acme/repos') {
      const perPage = Number(url.searchParams.get('per_page') ?? 100);
      const page = Number(url.searchParams.get('page') ?? 1);
      const slice = repos.slice((page - 1) * perPage, page * perPage);
      const last = Math.max(1, Math.ceil(repos.length / perPage));
      const headers =
        last > 1
          ? { link: `<https://api.github.com/orgs/acme/repos?per_page=${perPage}&page=${last}>; rel="last"` }
          : undefined;
      return Response.json(slice, { headers });
    }
    return Response.json({ message: 'Not Found' }, { status: 404 });
  };
  return { gh: new GitHubClient('gho_test', fetchImpl), asked };
}

describe('an organization that lets only the apps it has approved read its repositories', () => {
  it('is told apart from one GitHub has no account for', () => {
    expect(appRestricted([REFUSED])).toBe(true);
    expect(
      appRestricted([{ type: 'NOT_FOUND', message: 'Could not resolve to a User with the login of x.' }]),
    ).toBe(false);
    expect(
      appRestricted([{ type: 'FORBIDDEN', message: 'Resource protected by organization SAML enforcement.' }]),
    ).toBe(false);
  });

  it('is shown, its repositories counted by search and its latest read through REST', async () => {
    const { gh } = restrictedGitHub();
    const account = await getAccount(gh, 'acme');
    expect(account).toMatchObject({
      kind: 'organization',
      name: 'Acme',
      members: 12,
      restricted: true,
      repositories: { total: 4, sources: 3, forks: 1, archived: 1, private: 0, internal: 0 },
    });
    expect(account?.repos.map((r) => r.name)).toEqual(['repo-1', 'repo-2', 'repo-3', 'repo-4']);
    // The most starred, those with none left out as ever.
    expect(account?.top.map((r) => r.name)).toEqual(['popular']);
  });

  it('is still none where GitHub has no account of that name', async () => {
    const gh = new GitHubClient('gho_test', async () =>
      Response.json({
        data: { repositoryOwner: null },
        errors: [{ type: 'NOT_FOUND', message: 'Could not resolve.' }],
      }),
    );
    expect(await getAccount(gh, 'nobody')).toBeNull();
  });

  it('has its totals and the repositories Quality and Security measure read through REST', async () => {
    const { gh } = restrictedGitHub();
    // As over GraphQL: stars and forks over every one, languages over its own.
    expect(await getAccountTotals(gh, 'acme')).toEqual({
      stars: 100,
      forks: 10,
      languages: [
        { name: 'Rust', count: 2 },
        { name: 'Go', count: 1 },
      ],
    });
    const repos = await readOrgRepos(gh, 'acme');
    expect(repos).toHaveLength(4);
    expect(repos?.[0]).toEqual({
      nameWithOwner: 'acme/repo-1',
      isFork: false,
      isArchived: false,
      pushedAt: expect.any(String),
      description: 'A tool',
      viewerPermission: 'WRITE',
      hasIssuesEnabled: true,
      licenseInfo: { spdxId: 'MIT', name: 'MIT License' },
      primaryLanguage: { name: 'Go' },
      repositoryTopics: { totalCount: 1 },
    });
    expect(repos?.[1]).toMatchObject({
      viewerPermission: 'READ',
      hasIssuesEnabled: false,
      licenseInfo: null,
    });
  });

  it('has none read when it has more than can be read, after a single count', async () => {
    const { gh, asked } = restrictedGitHub(Array.from({ length: 1001 }, (_, i) => restRepo(i + 10)));
    expect(await readOrgRepos(gh, 'acme')).toBeNull();
    expect(asked.filter((p) => p.startsWith('/orgs/acme/repos'))).toHaveLength(1);
  });

  it('says why its activity can not be ranked', async () => {
    const { gh } = restrictedGitHub();
    await expect(getActivityRanking(gh, new Date(), 'acme')).rejects.toMatchObject({
      status: 403,
      message: expect.stringContaining('only lets apps it has approved'),
    });
  });

  it('leaves out of Security the repositories whose alerts it keeps from the app, rather than finding none', async () => {
    const gh = new GitHubClient('gho_test', async () =>
      Response.json({
        data: { r0: { vulnerabilityAlerts: { totalCount: 3 } }, r1: null, r2: { vulnerabilityAlerts: null } },
        errors: [
          { ...REFUSED, path: ['r1'] },
          { type: 'FORBIDDEN', path: ['r2', 'vulnerabilityAlerts'], message: 'Resource not accessible.' },
        ],
      }),
    );
    const alerts = await openAlerts(gh, ['acme/a', 'acme/b', 'acme/c']);
    // Kept from the app: unknown. Refused otherwise (no access to its alerts): none, as before.
    expect([...alerts]).toEqual([
      ['acme/a', 3],
      ['acme/b', null],
      ['acme/c', 0],
    ]);
    const writable = (name: string) => ({
      nameWithOwner: name,
      isFork: false,
      isArchived: false,
      pushedAt: null,
      description: null,
      viewerPermission: 'WRITE' as const,
      hasIssuesEnabled: true,
      licenseInfo: null,
      repositoryTopics: { totalCount: 0 },
    });
    expect(buildSecurity(['acme/a', 'acme/b', 'acme/c'].map(writable), alerts).alerts).toEqual({
      readable: 2,
      kept: 1,
      open: 3,
      repositories: [{ fullName: 'acme/a', open: 3 }],
    });
    // All of them kept: still ones you can write to, not none.
    expect(buildSecurity([writable('acme/b')], alerts).alerts).toEqual({
      readable: 0,
      kept: 1,
      open: 0,
      repositories: [],
    });
  });
});
