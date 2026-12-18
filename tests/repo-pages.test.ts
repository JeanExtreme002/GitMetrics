import { describe, expect, it } from 'vitest';
import { GitHubClient } from '../src/server/github';
import { getDeployments } from '../src/server/metrics/releases';

/**
 * A gate the test opens: requests wait at it until it's opened. Opened by what the test waits to
 * see, or else after a long while, so a regression fails an assertion rather than hanging the test.
 */
function gate() {
  let open: (by: string) => void = () => {};
  let openedBy: string | null = null;
  const opened = new Promise<void>((resolve) => {
    open = (by) => {
      if (openedBy) return;
      openedBy = by;
      resolve();
    };
  });
  setTimeout(() => open('nobody, after waiting'), 2000).unref?.();
  return { opened, open, by: () => openedBy };
}

const deployment = (id: number) => ({
  id,
  environment: id % 2 ? 'production' : 'preview',
  ref: 'main',
  sha: 'abc',
  created_at: new Date(Date.now() - id * 60_000).toISOString(),
  creator: { login: 'ana' },
});

const LAST = { link: '<https://api.github.com/repos/acme/app/deployments?page=3>; rel="last"' };

describe("a repository's deployments", () => {
  it('reads the latest statuses before the rest of the list, and the totals before the statuses end', async () => {
    // The later pages wait until a status is asked for; the statuses wait until each environment's
    // count is: so each can only happen if the other came first.
    const pages = gate();
    const statuses = gate();
    const asked: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      const url = new URL(String(input));
      if (url.pathname === '/graphql') {
        asked.push('environments');
        statuses.open('the environments being counted');
        return Response.json({ data: { repository: { e0: { totalCount: 150 }, e1: { totalCount: 150 } } } });
      }
      if (url.pathname.includes('/statuses')) {
        asked.push('status');
        pages.open('a status being asked for');
        await statuses.opened;
        return Response.json([{ state: 'success' }]);
      }
      const page = Number(url.searchParams.get('page') ?? 1);
      if (page > 1) await pages.opened;
      return Response.json(
        Array.from({ length: 100 }, (_, i) => deployment((page - 1) * 100 + i)),
        { headers: page === 1 ? LAST : undefined },
      );
    };
    const result = await getDeployments(new GitHubClient('gho_test', fetchImpl), 'acme', 'app');

    expect(pages.by()).toBe('a status being asked for');
    expect(statuses.by()).toBe('the environments being counted');
    expect(result.sampleSize).toBe(300);
    expect(result.recent[0]).toMatchObject({ state: 'success' });
    expect(result.environments.map((e) => e.total)).toEqual([150, 150]);
    expect(asked.filter((a) => a === 'status')).toHaveLength(30);
  });

  it('stops asking for statuses once the rest of the list has failed, nothing left unhandled', async () => {
    const failedList = gate();
    let statuses = 0;
    const fetchImpl: typeof fetch = async (input) => {
      const url = new URL(String(input));
      if (url.pathname.includes('/statuses')) {
        statuses++;
        // The first ones wait until the list has failed: the rest are then not asked for.
        await failedList.opened;
        return Response.json([{ state: 'success' }]);
      }
      const page = Number(url.searchParams.get('page') ?? 1);
      if (page > 1) {
        setTimeout(() => failedList.open('the list failing'), 20);
        return Response.json({ message: 'Server Error' }, { status: 502 });
      }
      return Response.json(
        Array.from({ length: 100 }, (_, i) => deployment(i)),
        { headers: LAST },
      );
    };
    const heard: unknown[] = [];
    const hear = (reason: unknown) => heard.push(reason);
    process.on('unhandledRejection', hear);
    try {
      await expect(getDeployments(new GitHubClient('gho_test', fetchImpl), 'acme', 'app')).rejects.toThrow();
      await failedList.opened;
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(failedList.by()).toBe('the list failing');
      // At most the first round, already on its way; not the 30.
      expect(statuses).toBeLessThanOrEqual(8);
      expect(heard).toEqual([]);
    } finally {
      process.off('unhandledRejection', hear);
    }
  });
});
