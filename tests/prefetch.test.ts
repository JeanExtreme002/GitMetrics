import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountResponse } from '../src/shared/types';
import {
  INTENT_MS,
  KEEP_FOR_PAGES,
  intentHandlers,
  orgPagesAhead,
  prefetchInTurn,
  type Ahead,
} from '../src/web/lib/prefetch';

const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

/** Something to load ahead, noting when it starts and ends. */
function ahead(name: string, log: string[], fail = false): Ahead {
  return {
    queryKey: [name],
    staleTime: 60_000,
    queryFn: async () => {
      log.push(`start ${name}`);
      await new Promise((resolve) => setTimeout(resolve, 5));
      log.push(`end ${name}`);
      if (fail) throw new Error('GitHub is down');
      return name;
    },
  };
}

describe('loading ahead, in turn', () => {
  it('one at a time, in order, into the same cache the pages read', async () => {
    const c = client();
    const log: string[] = [];
    await prefetchInTurn(c, [ahead('people', log), ahead('teams', log)]);
    expect(log).toEqual(['start people', 'end people', 'start teams', 'end teams']);
    expect(c.getQueryData(['teams'])).toBe('teams');
  });

  it("goes on past one that fails: it's only not loaded ahead", async () => {
    const log: string[] = [];
    await prefetchInTurn(client(), [ahead('people', log, true), ahead('teams', log)]);
    expect(log).toContain('end teams');
  });

  it('never asks again for what is still fresh', async () => {
    const c = client();
    c.setQueryData(['people'], 'already here');
    const log: string[] = [];
    await prefetchInTurn(c, [ahead('people', log)]);
    expect(log).toEqual([]);
  });

  it('stops when the page is left, and when few requests are left this hour', async () => {
    const log: string[] = [];
    let left = false;
    const list = [ahead('people', log), ahead('teams', log)];
    const first = list[0]!.queryFn;
    list[0]!.queryFn = async (context) => {
      const value = await first(context);
      left = true;
      return value;
    };
    await prefetchInTurn(client(), list, () => left);
    expect(log).not.toContain('start teams');

    const low = client();
    low.setQueryData(['rate-limit'], { limit: 5000, remaining: KEEP_FOR_PAGES - 1, resetAt: '' });
    const none: string[] = [];
    await prefetchInTurn(low, [ahead('people', none)]);
    expect(none).toEqual([]);
  });

  it('says each read is made ahead, and gets an unfinished answer checked again when its page opens', async () => {
    const c = client();
    const seen: unknown[] = [];
    const contributors: Ahead = {
      queryKey: ['contributors'],
      staleTime: 60_000,
      queryFn: async ({ meta }) => {
        seen.push(meta?.ahead);
        return { pending: true };
      },
    };
    await prefetchInTurn(c, [contributors]);
    expect(seen).toEqual([true]);
    expect(c.getQueryData(['contributors'])).toEqual({ pending: true });
    expect(c.getQueryState(['contributors'])?.isInvalidated).toBe(true);
  });

  it("keeps to GraphQL's budget too, which most of what's loaded ahead spends", async () => {
    const c = client();
    const graphql = { limit: 5000, remaining: KEEP_FOR_PAGES - 1, resetAt: '' };
    c.setQueryData(['rate-limit'], { limit: 5000, remaining: 4000, resetAt: '', graphql });
    const log: string[] = [];
    await prefetchInTurn(c, [ahead('people', log)]);
    expect(log).toEqual([]);
  });

  it('reads the budget afresh before each one, not as last polled', async () => {
    const c = client();
    let remaining = 4000;
    // The sidebar's own reading, held as the app holds it: each one asks the local server.
    const reading = new QueryObserver(c, {
      queryKey: ['rate-limit'],
      queryFn: async () => ({ limit: 5000, remaining, resetAt: '' }),
    });
    const release = reading.subscribe(() => {});
    await c.refetchQueries({ queryKey: ['rate-limit'] });
    const log: string[] = [];
    const spending: Ahead = { ...ahead('people', log), queryFn: async () => ((remaining = 900), 'people') };
    await prefetchInTurn(c, [spending, ahead('teams', log)]);
    release();
    expect(log).not.toContain('start teams');
  });
});

describe('loading what a link opens, as the pointer rests on it', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('only after resting a moment: passing over loads nothing', async () => {
    const c = client();
    const log: string[] = [];
    const link = intentHandlers(c, ahead('people', log));
    link.onMouseEnter!();
    await vi.advanceTimersByTimeAsync(INTENT_MS - 50);
    link.onMouseLeave!();
    await vi.advanceTimersByTimeAsync(INTENT_MS * 2);
    expect(log).toEqual([]);

    link.onMouseEnter!();
    await vi.advanceTimersByTimeAsync(INTENT_MS + 10);
    expect(log).toEqual(['start people', 'end people']);
  });

  it('resting on another link replaces the wait for the first', async () => {
    const c = client();
    const log: string[] = [];
    intentHandlers(c, ahead('people', log)).onMouseEnter!();
    await vi.advanceTimersByTimeAsync(INTENT_MS / 2);
    intentHandlers(c, ahead('teams', log)).onFocus!();
    await vi.advanceTimersByTimeAsync(INTENT_MS * 2);
    expect(log).toEqual(['start teams', 'end teams']);
  });

  it("leaving the link lets go of what it hasn't started loading; what's running finishes", async () => {
    const c = client();
    const log: string[] = [];
    const link = intentHandlers(c, [ahead('account', log), ahead('totals', log)]);
    link.onMouseEnter!();
    await vi.advanceTimersByTimeAsync(INTENT_MS + 1);
    link.onMouseLeave!();
    await vi.advanceTimersByTimeAsync(100);
    expect(log).toEqual(['start account', 'end account']);
  });

  it('a link with nothing to load gets no handlers', () => {
    expect(intentHandlers(client(), null)).toEqual({});
  });
});

describe("an organization's pages, from its overview", () => {
  const org = (over: Partial<AccountResponse>) =>
    ({ teams: 0, sponsoring: 0, sponsors: 0, ...over }) as AccountResponse;
  const pages = (account: AccountResponse) => orgPagesAhead('Acme', account).map((a) => a.queryKey[0]);

  it("in the sidebar's order, Security last, without pages it doesn't have", () => {
    expect(pages(org({}))).toEqual([
      'account-repos',
      'account-people',
      'account-quality',
      'account-security',
    ]);
    expect(pages(org({ teams: 3, sponsors: 1 }))).toEqual([
      'account-repos',
      'account-people',
      'account-teams',
      'account-quality',
      'account-sponsors',
      'account-security',
    ]);
  });

  it('under the keys its pages read', () => {
    expect(orgPagesAhead('Acme', org({}))[0]!.queryKey).toEqual(['account-repos', 'acme', true]);
    expect(orgPagesAhead('Acme', org({}))[1]!.queryKey).toEqual(['account-people', 'acme']);
  });
});
