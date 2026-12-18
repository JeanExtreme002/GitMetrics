import { describe, expect, it } from 'vitest';
import { GitHubClient } from '../src/server/github';
import { getDeployments } from '../src/server/metrics/releases';

const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** GitHub answering by what's asked, each request's start and end kept by name. */
function github(answer: (path: string, search: URLSearchParams) => Promise<Response> | Response) {
  const asked: { name: string; at: number }[] = [];
  const answered: { name: string; at: number }[] = [];
  const t0 = Date.now();
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    const name =
      url.pathname === '/graphql' ? 'environments' : url.pathname.includes('/statuses') ? 'status' : 'list';
    asked.push({ name, at: Date.now() - t0 });
    const response = await answer(url.pathname, url.searchParams);
    answered.push({ name, at: Date.now() - t0 });
    return response;
  }) as typeof fetch;
  return { gh: new GitHubClient('gho_test', fetchImpl), asked, answered };
}

const deployment = (id: number) => ({
  id,
  environment: id % 2 ? 'production' : 'preview',
  ref: 'main',
  sha: 'abc',
  created_at: new Date(Date.now() - id * 60_000).toISOString(),
  creator: { login: 'ana' },
});

describe("a repository's deployments", () => {
  // Three pages of them; the later two take a while, as do the statuses.
  const repo = () =>
    github(async (path, search) => {
      if (path === '/graphql')
        return Response.json({ data: { repository: { e0: { totalCount: 150 }, e1: { totalCount: 150 } } } });
      if (path.includes('/statuses')) {
        await later(60);
        return Response.json([{ state: 'success' }]);
      }
      const page = Number(search.get('page') ?? 1);
      if (page > 1) await later(120);
      const headers =
        page === 1
          ? { link: '<https://api.github.com/repos/acme/app/deployments?page=3>; rel="last"' }
          : undefined;
      return Response.json(
        Array.from({ length: 100 }, (_, i) => deployment((page - 1) * 100 + i)),
        { headers },
      );
    });

  it('reads the latest statuses as soon as the first page is here, and the totals beside them', async () => {
    const { gh, asked, answered } = repo();
    const result = await getDeployments(gh, 'acme', 'app');
    expect(result.sampleSize).toBe(300);
    expect(result.recent[0]).toMatchObject({ state: 'success' });
    expect(result.environments.map((e) => e.total)).toEqual([150, 150]);
    const lastPage = Math.max(...answered.filter((a) => a.name === 'list').map((a) => a.at));
    const firstStatus = Math.min(...asked.filter((a) => a.name === 'status').map((a) => a.at));
    const lastStatus = Math.max(...answered.filter((a) => a.name === 'status').map((a) => a.at));
    const environments = asked.find((a) => a.name === 'environments')!.at;
    // Statuses asked before the last page answered; each environment's count before the statuses ended.
    expect(firstStatus).toBeLessThan(lastPage);
    expect(environments).toBeLessThan(lastStatus);
    expect(asked.filter((a) => a.name === 'status')).toHaveLength(30);
  });

  it('is nothing to show when the list fails, nothing left unhandled', async () => {
    const heard: unknown[] = [];
    const hear = (reason: unknown) => heard.push(reason);
    process.on('unhandledRejection', hear);
    try {
      const { gh } = github(async (path, search) => {
        if (path.includes('/statuses')) {
          await later(30);
          return Response.json({ message: 'Server Error' }, { status: 502 });
        }
        const page = Number(search.get('page') ?? 1);
        if (page > 1) return Response.json({ message: 'Not Found' }, { status: 404 });
        return Response.json(
          Array.from({ length: 100 }, (_, i) => deployment(i)),
          { headers: { link: '<https://api.github.com/repos/acme/app/deployments?page=3>; rel="last"' } },
        );
      });
      const result = await getDeployments(gh, 'acme', 'app');
      expect(result.sampleSize).toBe(0);
      await later(150);
      expect(heard).toEqual([]);
    } finally {
      process.off('unhandledRejection', hear);
    }
  });
});
