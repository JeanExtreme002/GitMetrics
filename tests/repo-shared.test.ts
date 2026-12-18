import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/server/app';
import { getOverview } from '../src/server/metrics/repos';
import { GitHubClient } from '../src/server/github';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'gitmetrics-repo-shared-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Each token is someone: ana can push to acme/app, bob can't. */
const people: Record<string, { login: string; push: boolean }> = {
  gho_ana: { login: 'ana', push: true },
  gho_bob: { login: 'bob', push: false },
};

const raw = (push: boolean) => ({
  id: 1,
  name: 'app',
  full_name: 'acme/app',
  owner: { login: 'acme', avatar_url: 'https://avatars.example/acme' },
  description: null,
  private: false,
  fork: false,
  archived: false,
  stargazers_count: 7,
  forks_count: 0,
  watchers_count: 0,
  open_issues_count: 0,
  language: null,
  pushed_at: null,
  created_at: '2026-01-01T00:00:00Z',
  html_url: 'https://github.com/acme/app',
  default_branch: 'main',
  license: null,
  homepage: null,
  size: 1,
  permissions: { push },
});

/** GitHub, answering a little later, so requests asked at the same time are in flight together. */
function github(over: Record<string, () => Response> = {}) {
  const asked: string[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    asked.push(url.pathname);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const token = String(new Headers(init?.headers).get('authorization') ?? '').replace(
      /^(token|Bearer) /,
      '',
    );
    const who = people[token] ?? people.gho_ana!;
    if (over[url.pathname]) return over[url.pathname]!();
    if (url.pathname === '/user')
      return Response.json({ login: who.login, name: who.login, avatar_url: '', html_url: '', followers: 0 });
    if (url.pathname === '/repos/acme/app') return Response.json(raw(who.push));
    if (url.pathname === '/repos/acme/app/community/profile')
      return Response.json({ health_percentage: 50, files: { readme: {}, issue_template: null } });
    if (url.pathname === '/repos/acme/app/contents/.github/ISSUE_TEMPLATE')
      return Response.json([{ name: 'bug.yml' }]);
    if (url.pathname === '/repos/acme/app/languages') return Response.json({});
    if (url.pathname === '/graphql')
      return Response.json({
        data: {
          repository: {
            pullRequests: { totalCount: 0 },
            issues: { totalCount: 0 },
            releases: { totalCount: 0 },
          },
        },
      });
    return Response.json({ message: 'Not Found' }, { status: 404 });
  }) as typeof fetch;
  return { fetchImpl, asked };
}

describe('a repository, read once for all that need it', () => {
  it('is read once when its overview and the monitor’s choice ask at the same time', async () => {
    const { fetchImpl, asked } = github();
    const app = createApp({ dataDir: dir, fetchImpl, collectTraffic: false });
    const send = (url: string, init: RequestInit = {}) =>
      app.request(url, {
        ...init,
        headers: {
          host: 'localhost:4280',
          'x-gitmetrics': '1',
          'content-type': 'application/json',
          ...init.headers,
        },
      });
    await send('/api/auth/token', { method: 'POST', body: JSON.stringify({ token: 'gho_ana' }) });

    const [overviewResponse, targetResponse] = await Promise.all([
      send('/api/repos/acme/app/overview'),
      send('/api/repos/acme/app/monitoring'),
    ]);
    const overview = await overviewResponse.json();
    const target = await targetResponse.json();
    expect(overview.repo).toMatchObject({ fullName: 'acme/app', canPush: true, defaultBranch: 'main' });
    expect(target).toMatchObject({ canPush: true });
    expect(asked.filter((p) => p === '/repos/acme/app')).toHaveLength(1);
  });

  it('is read again for someone else, whose permissions on it are their own', async () => {
    const { fetchImpl, asked } = github();
    const app = createApp({ dataDir: dir, fetchImpl, collectTraffic: false });
    const send = (url: string, init: RequestInit = {}) =>
      app.request(url, {
        ...init,
        headers: {
          host: 'localhost:4280',
          'x-gitmetrics': '1',
          'content-type': 'application/json',
          ...init.headers,
        },
      });
    await send('/api/auth/token', { method: 'POST', body: JSON.stringify({ token: 'gho_ana' }) });
    expect(await (await send('/api/repos/acme/app/monitoring')).json()).toMatchObject({ canPush: true });

    // Bob takes the sign-in over without this server's sign-in, which would have emptied its cache
    // (another GitMetrics writing the same data folder, say): his answer is his own all the same.
    const file = path.join(dir, 'config.json');
    const config = JSON.parse(readFileSync(file, 'utf8'));
    writeFileSync(
      file,
      JSON.stringify({ ...config, auth: { ...config.auth, token: 'gho_bob', login: 'bob' } }),
    );
    expect(await (await send('/api/repos/acme/app/monitoring')).json()).toMatchObject({ canPush: false });
    expect(asked.filter((p) => p === '/repos/acme/app')).toHaveLength(2);
  });
});

/** Whether the overview lists Issue templates as present. */
const templatesShown = (overview: Awaited<ReturnType<typeof getOverview>>) =>
  overview.health?.files.find((f) => f.name === 'Issue templates')?.present;

describe("an overview's issue-template folder", () => {
  const client = (over: Record<string, () => Response> = {}) => {
    const { fetchImpl, asked } = github(over);
    return { gh: new GitHubClient('gho_ana', fetchImpl), asked };
  };

  it('is read beside the community profile, and counts when the profile doesn’t say', async () => {
    const { gh, asked } = client();
    const overview = await getOverview(gh, 'acme', 'app');
    expect(templatesShown(overview)).toBe(true);
    // Asked with the rest, before any answered: not after the profile, as it used to be, last.
    expect(asked[0]).toBe('/repos/acme/app/contents/.github/ISSUE_TEMPLATE');
    expect(asked.indexOf('/repos/acme/app/community/profile')).toBeGreaterThan(0);
  });

  it('failing, fails the overview only when it was needed, and is never left unhandled', async () => {
    const broken = () => Response.json({ message: 'Server Error' }, { status: 500 });
    // The profile already says: the folder isn't needed, so its failure changes nothing.
    const said = () => Response.json({ health_percentage: 100, files: { issue_template: { url: '' } } });
    const unhandled: unknown[] = [];
    const hear = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', hear);
    try {
      const fine = await getOverview(
        client({
          '/repos/acme/app/contents/.github/ISSUE_TEMPLATE': broken,
          '/repos/acme/app/community/profile': said,
        }).gh,
        'acme',
        'app',
      );
      expect(templatesShown(fine)).toBe(true);
      // Needed, as before: the overview fails.
      await expect(
        getOverview(client({ '/repos/acme/app/contents/.github/ISSUE_TEMPLATE': broken }).gh, 'acme', 'app'),
      ).rejects.toThrow();
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', hear);
    }
  });
});
