import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/server/app';
import { GitHubClient } from '../src/server/github';
import {
  buildTeamMembers,
  buildTeamRepositories,
  getTeamMembers,
  getTeamRepositories,
} from '../src/server/metrics/organizations';

const person = (login: string, name: string | null, role: 'MAINTAINER' | 'MEMBER') => ({
  role,
  node: { login, name, avatarUrl: `https://avatars.example/${login}` },
});

/** GitHub with one team, `platform`, whose members come in two pages. */
function gitHub() {
  const asked: { slug: string; after: string | null }[] = [];
  const gh = new GitHubClient('gho_test', async (_input, init) => {
    const { variables } = JSON.parse(String(init?.body)) as {
      variables: { slug: string; after: string | null };
    };
    asked.push({ slug: variables.slug, after: variables.after });
    if (variables.slug !== 'platform') return Response.json({ data: { organization: { team: null } } });
    const first = !variables.after;
    return Response.json({
      data: {
        organization: {
          team: {
            members: {
              totalCount: 4,
              pageInfo: { hasNextPage: first, endCursor: first ? 'c1' : null },
              edges: first
                ? [person('zoe', 'Zoe Park', 'MEMBER'), person('bo', null, 'MAINTAINER')]
                : [person('ana', 'ana Lima', 'MEMBER'), person('cy', ' Cy Ray ', 'MAINTAINER')],
            },
          },
        },
      },
    });
  });
  return { gh, asked };
}

describe("a team's members", () => {
  it('are read page by page, maintainers first, then by name', async () => {
    const { gh, asked } = gitHub();
    const team = await getTeamMembers(gh, 'acme', 'platform');
    expect(asked).toEqual([
      { slug: 'platform', after: null },
      { slug: 'platform', after: 'c1' },
    ]);
    expect(team).toEqual({
      members: [
        { login: 'bo', name: null, avatarUrl: 'https://avatars.example/bo', maintainer: true },
        { login: 'cy', name: 'Cy Ray', avatarUrl: 'https://avatars.example/cy', maintainer: true },
        { login: 'ana', name: 'ana Lima', avatarUrl: 'https://avatars.example/ana', maintainer: false },
        { login: 'zoe', name: 'Zoe Park', avatarUrl: 'https://avatars.example/zoe', maintainer: false },
      ],
      total: 4,
      complete: true,
    });
  });

  it('are none where you can see no such team', async () => {
    expect(await getTeamMembers(gitHub().gh, 'acme', 'secret-team')).toBeNull();
  });
});

describe("a team's members, asked of the app", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'gitmetrics-team-members-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  /** The app signed in, its GitHub answering for the team `platform` alone, and what it was asked. */
  async function app() {
    const asked: string[] = [];
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname === '/user')
        return Response.json({ login: 'ana', name: 'Ana', avatar_url: '', html_url: '' });
      if (url.pathname !== '/graphql') return Response.json({ message: 'Not Found' }, { status: 404 });
      const { variables } = JSON.parse(String(init?.body)) as { variables: { slug: string } };
      asked.push(variables.slug);
      if (variables.slug !== 'platform') return Response.json({ data: { organization: { team: null } } });
      return Response.json({
        data: {
          organization: {
            team: {
              members: {
                totalCount: 1,
                pageInfo: { hasNextPage: false, endCursor: null },
                edges: [person('bo', 'Bo', 'MAINTAINER')],
              },
            },
          },
        },
      });
    }) as typeof fetch;
    const server = createApp({ dataDir: dir, fetchImpl, collectTraffic: false });
    const send = (url: string, init: RequestInit = {}) =>
      server.request(url, {
        ...init,
        headers: { host: 'localhost:4280', 'x-gitmetrics': '1', 'content-type': 'application/json' },
      });
    await send('/api/auth/token', { method: 'POST', body: JSON.stringify({ token: 'gho_ana' }) });
    return { send, asked };
  }

  it('answers with its people, read once for ten minutes', async () => {
    const { send, asked } = await app();
    const first = await send('/api/accounts/acme/teams/platform/members');
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ members: [{ login: 'bo', maintainer: true }], total: 1 });
    await send('/api/accounts/acme/teams/platform/members');
    expect(asked).toEqual(['platform']);
  });

  it('says there is no such team you can see, and refuses what is no team', async () => {
    const { send, asked } = await app();
    expect((await send('/api/accounts/acme/teams/secret-team/members')).status).toBe(404);
    expect((await send('/api/accounts/acme/teams/-odd/members')).status).toBe(400);
    expect((await send('/api/accounts/-acme/teams/platform/members')).status).toBe(400);
    expect(asked).toEqual(['secret-team']);
  });
});

const repository = (
  name: string,
  permission: 'ADMIN' | 'MAINTAIN' | 'WRITE' | 'TRIAGE' | 'READ',
  owner = 'acme',
) => ({
  permission,
  node: {
    nameWithOwner: `${owner}/${name}`,
    name,
    owner: { login: owner },
    description: ` The ${name} `,
    isPrivate: false,
    isArchived: name === 'old',
    isFork: false,
    stargazerCount: 3,
    pushedAt: '2026-12-01T00:00:00Z',
    primaryLanguage: name === 'old' ? null : { name: 'Go' },
  },
});

/** GitHub with the team `platform`, whose repositories come in two pages, one it can't show. */
function reposGitHub() {
  const asked: { slug: string; after: string | null }[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname === '/user')
      return Response.json({ login: 'ana', name: 'Ana', avatar_url: '', html_url: '' });
    const { variables } = JSON.parse(String(init?.body)) as {
      variables: { slug: string; after: string | null };
    };
    asked.push({ slug: variables.slug, after: variables.after });
    if (variables.slug !== 'platform') return Response.json({ data: { organization: { team: null } } });
    const first = !variables.after;
    return Response.json({
      data: {
        organization: {
          team: {
            repositories: {
              totalCount: 4,
              pageInfo: { hasNextPage: first, endCursor: first ? 'c1' : null },
              edges: first
                ? [repository('api', 'ADMIN'), repository('web', 'WRITE')]
                : [repository('old', 'READ'), null],
            },
          },
        },
      },
    });
  }) as typeof fetch;
  return { gh: new GitHubClient('gho_test', fetchImpl), fetchImpl, asked };
}

describe("a team's repositories", () => {
  it('are read page by page, as GitHub orders them, with what the team may do on each', async () => {
    const { gh, asked } = reposGitHub();
    const team = await getTeamRepositories(gh, 'acme', 'platform');
    expect(asked).toEqual([
      { slug: 'platform', after: null },
      { slug: 'platform', after: 'c1' },
    ]);
    expect(team?.repositories.map((r) => [r.name, r.permission, r.archived, r.language])).toEqual([
      ['api', 'admin', false, 'Go'],
      ['web', 'write', false, 'Go'],
      ['old', 'read', true, null],
    ]);
    expect(team?.repositories[0]).toMatchObject({
      fullName: 'acme/api',
      owner: 'acme',
      description: 'The api',
    });
    // One GitHub couldn't show is left out, but counted as read, as the other lists do.
    expect(team).toMatchObject({ total: 4, complete: true });
  });

  it('are none where you can see no such team', async () => {
    expect(await getTeamRepositories(reposGitHub().gh, 'acme', 'secret-team')).toBeNull();
  });
});

describe("a team's repositories, asked of the app", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'gitmetrics-team-repositories-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('answer for a team you can see, read once for ten minutes; 404 and 400 otherwise', async () => {
    const { fetchImpl, asked } = reposGitHub();
    const server = createApp({ dataDir: dir, fetchImpl, collectTraffic: false });
    const send = (url: string, init: RequestInit = {}) =>
      server.request(url, {
        ...init,
        headers: { host: 'localhost:4280', 'x-gitmetrics': '1', 'content-type': 'application/json' },
      });
    await send('/api/auth/token', { method: 'POST', body: JSON.stringify({ token: 'gho_ana' }) });
    const first = await send('/api/accounts/acme/teams/platform/repositories');
    expect(first.status).toBe(200);
    expect((await first.json()).repositories).toHaveLength(3);
    await send('/api/accounts/acme/teams/platform/repositories');
    expect(asked.filter((a) => a.slug === 'platform')).toHaveLength(2);
    expect((await send('/api/accounts/acme/teams/secret-team/repositories')).status).toBe(404);
    expect((await send('/api/accounts/acme/teams/-odd/repositories')).status).toBe(400);
  });
});

describe("a team's people and repositories, from what GitHub said", () => {
  it('are named and ordered without asking anything', () => {
    expect(
      buildTeamMembers(
        [person('zoe', 'Zoe', 'MEMBER'), { role: 'MEMBER', node: null }, person('bo', null, 'MAINTAINER')],
        3,
        true,
      ),
    ).toEqual({
      members: [
        { login: 'bo', name: null, avatarUrl: 'https://avatars.example/bo', maintainer: true },
        { login: 'zoe', name: 'Zoe', avatarUrl: 'https://avatars.example/zoe', maintainer: false },
      ],
      total: 3,
      complete: true,
    });
    type RawRepository = Parameters<typeof buildTeamRepositories>[0][number];
    const raw: RawRepository[] = [
      repository('api', 'MAINTAIN'),
      { permission: 'TRIAGE', node: null },
      repository('lib', 'TRIAGE', 'elsewhere'),
    ];
    expect(buildTeamRepositories(raw, 3, false)).toMatchObject({
      repositories: [
        { fullName: 'acme/api', permission: 'maintain', description: 'The api' },
        { fullName: 'elsewhere/lib', owner: 'elsewhere', permission: 'triage' },
      ],
      total: 3,
      complete: false,
    });
  });
});

describe("a team's list GitHub stops giving after its first page", () => {
  it('keeps what was read, said to be part of it, rather than no such team', async () => {
    const gh = new GitHubClient('gho_test', async (_input, init) => {
      const { variables } = JSON.parse(String(init?.body)) as { variables: { after: string | null } };
      if (variables.after) return Response.json({ data: { organization: { team: null } } });
      return Response.json({
        data: {
          organization: {
            team: {
              repositories: {
                totalCount: 150,
                pageInfo: { hasNextPage: true, endCursor: 'c1' },
                edges: [repository('api', 'ADMIN'), repository('web', 'WRITE')],
              },
            },
          },
        },
      });
    });
    expect(await getTeamRepositories(gh, 'acme', 'platform')).toMatchObject({
      repositories: [{ name: 'api' }, { name: 'web' }],
      total: 150,
      complete: false,
    });
  });
});
