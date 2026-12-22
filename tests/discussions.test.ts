import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/server/app';
import { GitHubClient } from '../src/server/github';
import {
  buildDiscussions,
  discussionsWorth,
  getDiscussions,
  getMonthlyDiscussionCounts,
} from '../src/server/metrics/discussions';

const at = (day: number, hour = 0) => new Date(Date.UTC(2026, 10, day, hour)).toISOString();

type Raw = Parameters<typeof buildDiscussions>[0][number];
const discussion = (n: number, over: Partial<Raw> = {}): Raw => ({
  number: n,
  createdAt: at(n),
  isAnswered: false,
  answerChosenAt: null,
  author: { login: 'ana' },
  category: { name: 'Q&A', isAnswerable: true },
  answer: null,
  comments: { nodes: [] },
  ...over,
});
const answeredBy = (typename: string, login: string, n: number, hours: number): Partial<Raw> => ({
  isAnswered: true,
  answerChosenAt: at(n, hours),
  answer: { author: { __typename: typename, login, avatarUrl: '' } },
});

describe("a repository's latest discussions", () => {
  it('give their categories, replies, answers and who gives them', () => {
    const built = buildDiscussions([
      // Its author's own follow-up first, then someone else's reply three hours in; answered at ten.
      discussion(1, {
        ...answeredBy('User', 'bo', 1, 10),
        comments: {
          nodes: [
            { createdAt: at(1, 1), author: { login: 'ana' } },
            { createdAt: at(1, 3), author: { login: 'bo' } },
          ],
        },
      }),
      discussion(2, {
        ...answeredBy('Bot', 'helper', 2, 2),
        comments: { nodes: [{ createdAt: at(2, 1), author: { login: 'helper' } }] },
      }),
      // An imported account's answer: counted, not listed, as it has no page to open.
      discussion(3, answeredBy('Mannequin', 'old-import', 3, 4)),
      discussion(4, { category: { name: 'Ideas', isAnswerable: false } }),
      // Replied to by its author alone: no first reply to count.
      discussion(5, { comments: { nodes: [{ createdAt: at(5, 1), author: { login: 'ana' } }] } }),
    ]);
    expect(built.sampleSize).toBe(5);
    expect(built.categories).toEqual([
      { name: 'Q&A', answerable: true, count: 4 },
      { name: 'Ideas', answerable: false, count: 1 },
    ]);
    expect(built).toMatchObject({
      medianFirstReplyHours: 2,
      replied: 2,
      medianAnswerHours: 4,
      answeredInSample: 3,
    });
    expect(built.topAnswerers).toEqual([
      { login: 'bo', avatarUrl: '', count: 1 },
      { login: 'helper', avatarUrl: '', count: 1, bot: true },
    ]);
  });
});

const item = (n: number, upvotes: number) => ({
  number: n,
  title: `Discussion ${n}`,
  url: `https://github.com/acme/app/discussions/${n}`,
  createdAt: at(n),
  upvoteCount: upvotes,
  isAnswered: false,
  author: { login: 'ana', avatarUrl: '' },
  category: { name: 'Q&A' },
  comments: { totalCount: 2 },
});

/** GitHub answering the counts, the latest list, the searched lists and the monthly searches. */
function gitHub({ enabled = true, repository = true, searchFails = false } = {}) {
  const asked: string[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname === '/user')
      return Response.json({ login: 'ana', name: 'Ana', avatar_url: '', html_url: '' });
    if (url.pathname === '/repos/acme/app' || url.pathname === '/repos/acme/quiet') {
      asked.push('details');
      return Response.json({
        id: 1,
        name: url.pathname.split('/')[3],
        full_name: url.pathname.slice(7),
        owner: { login: 'acme', avatar_url: '' },
        created_at: '2020-01-01T00:00:00Z',
        has_discussions: url.pathname === '/repos/acme/app',
      });
    }
    if (url.pathname !== '/graphql') return Response.json({ message: 'Not Found' }, { status: 404 });
    const { query } = JSON.parse(String(init?.body)) as { query: string };
    if (query.includes('type: DISCUSSION')) {
      const lists = query.includes('sort:top');
      asked.push(lists ? 'lists' : 'monthly');
      if (searchFails)
        return Response.json({ message: 'You have exceeded a secondary rate limit.' }, { status: 403 });
      if (lists) {
        return Response.json({
          data: {
            waiting: { discussionCount: 2, nodes: [item(1, 0), item(2, 0)] },
            // Ranked by upvotes, those with none too.
            upvoted: { nodes: [item(3, 5), item(1, 0)] },
          },
        });
      }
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
                all: { totalCount: 40 },
                answered: { totalCount: 9 },
                unanswered: { totalCount: 3 },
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

  it("are GitHub's exact counts, each month's, its lists across all of them, and what the latest say", async () => {
    const result = await getDiscussions(gitHub().gh, 'acme', 'app', true, now);
    expect(result).toMatchObject({
      enabled: true,
      total: 40,
      answered: 9,
      unanswered: 3,
      waiting: 2,
      sampleSize: 1,
    });
    expect(result.monthly).toHaveLength(12);
    expect(result.monthly?.[11]).toEqual({ month: '2026-12', opened: 3, answered: 1 });
    expect(result.unansweredOldest?.map((d) => d.number)).toEqual([1, 2]);
    // The open ones upvoted at all.
    expect(result.mostUpvoted?.map((d) => [d.number, d.upvotes])).toEqual([[3, 5]]);
    expect(discussionsWorth(result)).toBe(true);
  });

  it('ask GitHub nothing where the repository has Discussions off', async () => {
    const { gh, asked } = gitHub();
    expect(await getDiscussions(gh, 'acme', 'app', false, now)).toMatchObject({ enabled: false, total: 0 });
    expect(asked).toEqual([]);
    // Off by GraphQL's own word too, the repository's details being behind.
    expect(await getDiscussions(gitHub({ enabled: false }).gh, 'acme', 'app', true, now)).toMatchObject({
      enabled: false,
    });
  });

  it("say what search couldn't give, and aren't kept so", async () => {
    const result = await getDiscussions(gitHub({ searchFails: true }).gh, 'acme', 'app', true, now);
    expect(result).toMatchObject({
      enabled: true,
      total: 40,
      waiting: null,
      monthly: null,
      unansweredOldest: null,
      mostUpvoted: null,
    });
    expect(discussionsWorth(result)).toBe(false);
  });

  it('say there is no such repository', async () => {
    await expect(
      getDiscussions(gitHub({ repository: false }).gh, 'acme', 'gone', true, now),
    ).rejects.toMatchObject({
      status: 404,
    });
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

  async function app(options: Parameters<typeof gitHub>[0] = {}) {
    const { fetchImpl, asked } = gitHub(options);
    const server = createApp({ dataDir: dir, fetchImpl, collectTraffic: false });
    const send = (url: string, init: RequestInit = {}) =>
      server.request(url, {
        ...init,
        headers: { host: 'localhost:4280', 'x-gitmetrics': '1', 'content-type': 'application/json' },
      });
    await send('/api/auth/token', { method: 'POST', body: JSON.stringify({ token: 'gho_ana' }) });
    return { send, asked };
  }

  it('are their own section, and their months another period on asking', async () => {
    const { send } = await app();
    const section = await send('/api/repos/acme/app/discussions');
    expect(section.status).toBe(200);
    expect(await section.json()).toMatchObject({ enabled: true, total: 40 });
    const months = await send('/api/repos/acme/app/monthly/discussion?range=3');
    expect(months.status).toBe(200);
    expect((await months.json()).months).toHaveLength(3);
    expect((await send('/api/repos/acme/app/monthly/wiki?range=3')).status).toBe(404);
  });

  it('ask only for the details of a repository with Discussions off', async () => {
    const { send, asked } = await app();
    expect(await (await send('/api/repos/acme/quiet/discussions')).json()).toMatchObject({ enabled: false });
    expect(asked).toEqual(['details']);
  });

  it('are read again the next time when search failed, not kept for ten minutes', async () => {
    const { send, asked } = await app({ searchFails: true });
    await send('/api/repos/acme/app/discussions');
    await send('/api/repos/acme/app/discussions');
    expect(asked.filter((a) => a === 'counts')).toHaveLength(2);
  });
});
