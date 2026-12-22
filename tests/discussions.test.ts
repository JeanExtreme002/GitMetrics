import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/server/app';
import { GitHubClient } from '../src/server/github';
import {
  buildDiscussions,
  getDiscussions,
  getMonthlyDiscussionCounts,
} from '../src/server/metrics/discussions';

const at = (day: number, hour = 0) => new Date(Date.UTC(2026, 10, day, hour)).toISOString();

type Raw = Parameters<typeof buildDiscussions>[0][number];
const discussion = (n: number, over: Partial<Raw> = {}): Raw => ({
  number: n,
  title: `Discussion ${n}`,
  url: `https://github.com/acme/app/discussions/${n}`,
  createdAt: at(n),
  closed: false,
  upvoteCount: 0,
  isAnswered: false,
  answerChosenAt: null,
  author: { login: 'ana', avatarUrl: 'https://avatars.example/ana' },
  category: { name: 'Q&A', isAnswerable: true },
  answer: null,
  comments: { totalCount: 0, nodes: [] },
  ...over,
});

describe("a repository's latest discussions", () => {
  it('give their categories, replies, answers and who gives them', () => {
    const built = buildDiscussions([
      // Its author's own follow-up first, then someone else's reply three hours in; answered at ten.
      discussion(1, {
        isAnswered: true,
        answerChosenAt: at(1, 10),
        answer: { author: { __typename: 'User', login: 'bo', avatarUrl: '' } },
        comments: {
          totalCount: 2,
          nodes: [
            { createdAt: at(1, 1), author: { login: 'ana' } },
            { createdAt: at(1, 3), author: { login: 'bo' } },
          ],
        },
      }),
      discussion(2, {
        isAnswered: true,
        answerChosenAt: at(2, 2),
        answer: { author: { __typename: 'Bot', login: 'helper', avatarUrl: '' } },
        comments: { totalCount: 1, nodes: [{ createdAt: at(2, 1), author: { login: 'helper' } }] },
      }),
      discussion(3, { category: { name: 'Ideas', isAnswerable: false }, upvoteCount: 5 }),
      discussion(4, { upvoteCount: 2 }),
      discussion(5, { closed: true }),
    ]);
    expect(built.sampleSize).toBe(5);
    expect(built.categories).toEqual([
      { name: 'Q&A', answerable: true, count: 4 },
      { name: 'Ideas', answerable: false, count: 1 },
    ]);
    expect(built.medianFirstReplyHours).toBe(2);
    expect(built.medianAnswerHours).toBe(6);
    expect(built.topAnswerers).toEqual([
      { login: 'bo', avatarUrl: '', count: 1 },
      { login: 'helper', avatarUrl: '', count: 1, bot: true },
    ]);
    // Open questions only, the oldest first: not the idea, nor the closed one.
    expect(built.unansweredOldest.map((d) => d.number)).toEqual([4]);
    expect(built.mostUpvoted.map((d) => [d.number, d.upvotes])).toEqual([
      [3, 5],
      [4, 2],
    ]);
  });

  it('list seven of each at most', () => {
    const many = Array.from({ length: 14 }, (_, i) => discussion(i + 1, { upvoteCount: i + 1 }));
    const built = buildDiscussions(many);
    expect(built.unansweredOldest).toHaveLength(7);
    expect(built.mostUpvoted).toHaveLength(7);
    expect(built.mostUpvoted[0]?.upvotes).toBe(14);
  });
});

/** GitHub answering the counts, the latest list and the monthly searches. */
function gitHub({ enabled = true, repository = true, searchFails = false } = {}) {
  const asked: string[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname === '/user')
      return Response.json({ login: 'ana', name: 'Ana', avatar_url: '', html_url: '' });
    if (url.pathname === '/repos/acme/app') {
      return Response.json({
        id: 1,
        name: 'app',
        full_name: 'acme/app',
        owner: { login: 'acme', avatar_url: '' },
        created_at: '2020-01-01T00:00:00Z',
      });
    }
    if (url.pathname !== '/graphql') return Response.json({ message: 'Not Found' }, { status: 404 });
    const { query } = JSON.parse(String(init?.body)) as { query: string };
    if (query.includes('type: DISCUSSION')) {
      asked.push('monthly');
      if (searchFails)
        return Response.json({ message: 'You have exceeded a secondary rate limit.' }, { status: 403 });
      const aliases = [...query.matchAll(/(\w+): search\(query: "([^"]+)"/g)];
      return Response.json({
        data: Object.fromEntries(
          aliases.map(([, alias, q]) => [alias, { discussionCount: q!.includes('is:answered') ? 1 : 3 }]),
        ),
      });
    }
    if (query.includes('hasDiscussionsEnabled')) {
      asked.push('counts');
      return Response.json({
        data: {
          repository: repository
            ? {
                hasDiscussionsEnabled: enabled,
                all: { totalCount: enabled ? 40 : 0 },
                answered: { totalCount: enabled ? 9 : 0 },
                unanswered: { totalCount: enabled ? 3 : 0 },
              }
            : null,
        },
      });
    }
    asked.push('latest');
    return Response.json({ data: { repository: { discussions: { nodes: [discussion(1), null] } } } });
  }) as typeof fetch;
  return { gh: new GitHubClient('gho_test', fetchImpl), fetchImpl, asked };
}

describe("a repository's discussions", () => {
  const now = new Date(Date.UTC(2026, 11, 22));

  it("are GitHub's exact counts, each month's, and what the latest say", async () => {
    const result = await getDiscussions(gitHub().gh, 'acme', 'app', now);
    expect(result).toMatchObject({ enabled: true, total: 40, answered: 9, unanswered: 3, sampleSize: 1 });
    expect(result.monthly).toHaveLength(12);
    expect(result.monthly?.[11]).toEqual({ month: '2026-12', opened: 3, answered: 1 });
  });

  it('are none where Discussions is off, and none where search fails but its counts', async () => {
    expect(await getDiscussions(gitHub({ enabled: false }).gh, 'acme', 'app', now)).toMatchObject({
      enabled: false,
      total: 0,
      monthly: null,
      sampleSize: 0,
    });
    const searchless = await getDiscussions(gitHub({ searchFails: true }).gh, 'acme', 'app', now);
    expect(searchless).toMatchObject({ enabled: true, total: 40, monthly: null });
  });

  it('say there is no such repository', async () => {
    await expect(getDiscussions(gitHub({ repository: false }).gh, 'acme', 'gone', now)).rejects.toMatchObject(
      {
        status: 404,
      },
    );
  });

  it('are counted a month at a time, opened and answered', async () => {
    expect(await getMonthlyDiscussionCounts(gitHub().gh, 'acme/app', ['2026-01', '2026-02'])).toEqual([
      { month: '2026-01', opened: 3, answered: 1 },
      { month: '2026-02', opened: 3, answered: 1 },
    ]);
  });
});

describe("a repository's discussions, asked of the app", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'gitmetrics-discussions-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('are their own section, and their months another period on asking', async () => {
    const { fetchImpl } = gitHub();
    const app = createApp({ dataDir: dir, fetchImpl, collectTraffic: false });
    const send = (url: string, init: RequestInit = {}) =>
      app.request(url, {
        ...init,
        headers: { host: 'localhost:4280', 'x-gitmetrics': '1', 'content-type': 'application/json' },
      });
    await send('/api/auth/token', { method: 'POST', body: JSON.stringify({ token: 'gho_ana' }) });
    const section = await send('/api/repos/acme/app/discussions');
    expect(section.status).toBe(200);
    expect(await section.json()).toMatchObject({ enabled: true, total: 40 });
    const months = await send('/api/repos/acme/app/monthly/discussion?range=3');
    expect(months.status).toBe(200);
    expect((await months.json()).months).toHaveLength(3);
    expect((await send('/api/repos/acme/app/monthly/wiki?range=3')).status).toBe(404);
  });
});
