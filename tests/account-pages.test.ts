import { describe, expect, it } from 'vitest';
import { GitHubClient } from '../src/server/github';
import { getActions } from '../src/server/metrics/actions';
import { getPeople } from '../src/server/metrics/organizations';
import { outsideYourList } from '../src/web/pages/Repositories';

describe("an account's repositories, outside your list or in it", () => {
  const listed = ['octo', 'acme'];
  it("are another person's own, known at once, without waiting on your list", () => {
    expect(
      outsideYourList({ owner: 'jane-doe', fixed: true, organization: false, viewer: 'octo', listed: null }),
    ).toBe(true);
    // Yours, on your own page: in your list, however it's typed.
    expect(
      outsideYourList({ owner: 'Octo', fixed: true, organization: false, viewer: 'octo', listed: null }),
    ).toBe(false);
  });

  it("are an organization's own on its page, and, picked in the list, outside it once it's here", () => {
    expect(outsideYourList({ owner: 'acme', fixed: true, organization: true, viewer: 'octo', listed })).toBe(
      true,
    );
    expect(
      outsideYourList({ owner: 'acme', fixed: false, organization: false, viewer: 'octo', listed }),
    ).toBe(false);
    expect(
      outsideYourList({ owner: 'elsewhere', fixed: false, organization: false, viewer: 'octo', listed }),
    ).toBe(true);
    // Your list not here yet: not decided as outside.
    expect(
      outsideYourList({
        owner: 'elsewhere',
        fixed: false,
        organization: false,
        viewer: 'octo',
        listed: null,
      }),
    ).toBe(false);
    expect(outsideYourList({ owner: 'all', fixed: false, organization: false, viewer: 'octo', listed })).toBe(
      false,
    );
  });
});

/** GitHub answering by path; a GraphQL query by what it asks for. Each request's time is kept. */
function github(
  answer: (path: string, query: string, search: URLSearchParams) => Promise<Response> | Response,
) {
  const asked: { path: string; at: number }[] = [];
  const answered: { path: string; at: number }[] = [];
  const t0 = Date.now();
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const query = url.pathname === '/graphql' ? String(JSON.parse(String(init?.body)).query) : '';
    const name =
      url.pathname === '/graphql'
        ? `graphql:${query.includes('viewerIsAMember') ? 'people' : query.includes('enterpriseOwners') ? 'enterprise' : 'names'}`
        : url.pathname;
    const runs = url.pathname.endsWith('/actions/runs')
      ? url.searchParams.get('created')?.startsWith('>=')
        ? 'runs-list'
        : 'runs-day'
      : null;
    const label = runs ?? name;
    asked.push({ path: label, at: Date.now() - t0 });
    const response = await answer(url.pathname, query, url.searchParams);
    answered.push({ path: label, at: Date.now() - t0 });
    return response;
  }) as typeof fetch;
  return { gh: new GitHubClient('gho_test', fetchImpl), asked, answered };
}
const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Collects unhandled rejections while `run` runs, a moment after too. */
async function unhandledDuring(run: () => Promise<unknown>) {
  const heard: unknown[] = [];
  const hear = (reason: unknown) => heard.push(reason);
  process.on('unhandledRejection', hear);
  try {
    await run().catch(() => {});
    await later(80);
  } finally {
    process.off('unhandledRejection', hear);
  }
  return heard;
}

describe("an organization's people", () => {
  const org = (member: boolean) =>
    github(async (path, query) => {
      if (path === '/graphql' && query.includes('viewerIsAMember')) {
        await later(120);
        return Response.json({
          data: { organization: { viewerIsAMember: member, membersWithRole: { totalCount: 2 } } },
        });
      }
      if (path === '/graphql' && query.includes('enterpriseOwners'))
        return Response.json({ data: { organization: null } });
      if (path === '/graphql') return Response.json({ data: { u0: { name: 'Ana' }, u1: { name: null } } });
      if (path === '/orgs/acme/members')
        return Response.json([
          { login: 'ana', avatar_url: '' },
          { login: 'bob', avatar_url: '' },
        ]);
      return Response.json({ message: 'Not Found' }, { status: 404 });
    });

  it('are read, with their names, beside whether you are one of them', async () => {
    const { gh, asked, answered } = org(false);
    const people = await getPeople(gh, 'acme');
    expect(people?.people.map((p) => [p.login, p.name])).toEqual([
      ['ana', 'Ana'],
      ['bob', null],
    ]);
    const askedMembers = asked.find((a) => a.path === '/orgs/acme/members')!.at;
    const askedNames = asked.find((a) => a.path === 'graphql:names')!.at;
    const membership = answered.find((a) => a.path === 'graphql:people')!.at;
    expect(askedMembers).toBeLessThan(membership);
    expect(askedNames).toBeLessThan(membership);
  });

  it("are a member's with roles, the admins asked once that's known", async () => {
    const { gh, asked } = org(true);
    const people = await getPeople(gh, 'acme');
    expect(people?.member).toBe(true);
    expect(asked.filter((a) => a.path === '/orgs/acme/members')).toHaveLength(2);
  });

  it('are nobody’s where there is no such organization, nothing left unhandled', async () => {
    const { gh } = github((path) =>
      path === '/graphql'
        ? Response.json({ data: { organization: null } })
        : Response.json({}, { status: 404 }),
    );
    let result: unknown = 'unset';
    const heard = await unhandledDuring(async () => {
      result = await getPeople(gh, 'nobody');
    });
    expect(result).toBeNull();
    expect(heard).toEqual([]);
  });

  it('fail the page when GitHub fails, as before, nothing left unhandled', async () => {
    const { gh } = github((path) =>
      path === '/graphql'
        ? Response.json({ message: 'Server Error' }, { status: 502 })
        : Response.json({ message: 'Server Error' }, { status: 502 }),
    );
    let failed = false;
    const heard = await unhandledDuring(() => getPeople(gh, 'acme').catch(() => (failed = true)));
    expect(failed).toBe(true);
    expect(heard).toEqual([]);
  });
});

/** A finished run of today, as GitHub lists them. */
const run = (i: number) => {
  const at = new Date().toISOString();
  return {
    id: i,
    name: 'CI',
    workflow_id: 1,
    event: 'push',
    status: 'completed',
    conclusion: 'success',
    head_branch: 'main',
    head_sha: 'abc',
    run_started_at: at,
    created_at: at,
    updated_at: at,
    html_url: '',
    display_title: 'A change',
    actor: { login: 'ana', avatar_url: '' },
  };
};

describe("a repository's Actions", () => {
  const actions = (total: number, perPage: number) =>
    github(async (path, _query, search) => {
      if (path.endsWith('/actions/workflows')) return Response.json({ workflows: [] });
      if (path.endsWith('/actions/runs') && search.get('created')?.startsWith('>=')) {
        const page = Number(search.get('page') ?? 1);
        // The later pages take a while: the daily counts shouldn't wait on them.
        if (page > 1) await later(150);
        const last = Math.ceil(total / 100);
        const headers =
          page === 1 && last > 1
            ? { link: `<https://api.github.com${path}?page=${last}>; rel="last"` }
            : undefined;
        return Response.json(
          { total_count: total, workflow_runs: Array.from({ length: perPage }, (_, i) => run(i)) },
          { headers },
        );
      }
      if (path.endsWith('/actions/runs')) return Response.json({ total_count: 1, workflow_runs: [] });
      return Response.json({ message: 'Not Found' }, { status: 404 });
    });
  it('counts each day beside the rest of the pages when the first says they hold too few', async () => {
    const { gh, asked, answered } = actions(5000, 0);
    const result = await getActions(gh, 'acme', 'app');
    expect(result.daily).toHaveLength(30);
    const lastPage = Math.max(...answered.filter((a) => a.path === 'runs-list').map((a) => a.at));
    const firstDay = Math.min(...asked.filter((a) => a.path === 'runs-day').map((a) => a.at));
    // A day was asked for before the last page of runs had answered.
    expect(firstDay).toBeLessThan(lastPage);
  });

  it("doesn't count the days where the pages hold them all", async () => {
    const { gh, asked } = actions(150, 100);
    await getActions(gh, 'acme', 'app');
    expect(asked.filter((a) => a.path === 'runs-day')).toEqual([]);
  });
});

describe('reads given up once the page has failed', () => {
  it("stops counting an Actions page's days once its runs couldn't be read", async () => {
    const { gh, asked } = github(async (path, _query, search) => {
      if (path.endsWith('/actions/workflows')) return Response.json({ workflows: [] });
      if (path.endsWith('/actions/runs') && search.get('created')?.startsWith('>=')) {
        const page = Number(search.get('page') ?? 1);
        if (page > 1) {
          await later(40);
          return Response.json({ message: 'Server Error' }, { status: 502 });
        }
        return Response.json(
          { total_count: 5000, workflow_runs: [] },
          { headers: { link: `<https://api.github.com${path}?page=50>; rel="last"` } },
        );
      }
      // Each day's count takes a while: without giving up, all 30 days (120 requests) would be asked.
      await later(60);
      return Response.json({ total_count: 1, workflow_runs: [] });
    });
    await expect(getActions(gh, 'acme', 'app')).rejects.toThrow();
    await later(400);
    const days = asked.filter((a) => a.path === 'runs-day').length;
    expect(days).toBeGreaterThan(0);
    expect(days).toBeLessThan(120);
  });

  it("stops reading an organization's names once the page has failed", async () => {
    const logins = Array.from({ length: 1000 }, (_, i) => ({ login: `p${i}`, avatar_url: '' }));
    const { gh, asked } = github(async (path, query, search) => {
      if (path === '/graphql' && query.includes('viewerIsAMember')) {
        await later(30);
        return Response.json({ message: 'Server Error' }, { status: 502 });
      }
      if (path === '/graphql' && query.includes('enterpriseOwners'))
        return Response.json({ data: { organization: null } });
      if (path === '/graphql') {
        await later(80);
        return Response.json({ data: {} });
      }
      if (path === '/orgs/acme/members') {
        const page = Number(search.get('page') ?? 1);
        const headers =
          page === 1 ? { link: `<https://api.github.com${path}?page=10>; rel="last"` } : undefined;
        return Response.json(logins.slice((page - 1) * 100, page * 100), { headers });
      }
      return Response.json({ message: 'Not Found' }, { status: 404 });
    });
    await expect(getPeople(gh, 'acme')).rejects.toThrow();
    await later(400);
    // Ten batches of names; once the page failed, those not yet asked aren't.
    const batches = asked.filter((a) => a.path === 'graphql:names').length;
    expect(batches).toBeLessThan(10);
  });
});
