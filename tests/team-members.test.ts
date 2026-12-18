import { describe, expect, it } from 'vitest';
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
