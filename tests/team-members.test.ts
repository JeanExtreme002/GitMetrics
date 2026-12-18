import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/server/app';
import { GitHubClient } from '../src/server/github';
import { getTeamMembers } from '../src/server/metrics/organizations';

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
