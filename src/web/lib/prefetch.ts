import { type QueryClient, type QueryKey, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect } from 'react';
import type { AccountResponse, RateLimitInfo } from '../../shared/types';
import { accountPageQuery, accountQuery, accountReposQuery, accountTotalsQuery } from './queries';

/*
 * Loading ahead what's likely opened next, so it's there on arrival. Only what's cheap for GitHub:
 * never searches (Radar), nor pages that read hundreds of things (Reviewers, Hotspots, Actions).
 *
 * The local server keeps a request while it runs, so a page opened before its prefetch is done
 * joins it rather than asking GitHub again: starting early helps even when it hasn't finished.
 */

/** What can be loaded ahead: the same options the page itself uses, so both share one cache. */
export interface Ahead {
  queryKey: QueryKey;
  queryFn: () => Promise<unknown>;
  staleTime: number;
}

/** Requests left this hour below which nothing is loaded ahead: the pages opened come first. */
export const KEEP_FOR_PAGES = 1000;

/** How long the pointer rests on a link before what it opens is loaded: passing over isn't asking. */
export const INTENT_MS = 150;

/** Whether there's room this hour, from the count the sidebar shows; unknown yet, there is. */
export function roomToPrefetch(client: QueryClient): boolean {
  const limit = client.getQueryData<RateLimitInfo | null>(['rate-limit']);
  return !limit || limit.remaining >= KEEP_FOR_PAGES;
}

/** Loads each in turn, one at a time so none slows another; stops when `stopped` says so. */
export async function prefetchInTurn(
  client: QueryClient,
  list: Ahead[],
  stopped: () => boolean = () => false,
) {
  for (const options of list) {
    if (stopped() || !roomToPrefetch(client)) return;
    // A failure is the page's to show, if it's opened: here it's only not loaded ahead.
    await client.prefetchQuery(options);
  }
}

/**
 * Once `ready` (the page on screen has what it needs), loads `list` ahead, in turn. Leaving the page
 * stops what hasn't started.
 */
export function usePrefetchWhenReady(ready: boolean, list: Ahead[]) {
  const client = useQueryClient();
  // The keys say what's asked; the options are made anew each render.
  const keys = JSON.stringify(list.map((options) => options.queryKey));
  useEffect(() => {
    if (!ready || !list.length) return;
    let stopped = false;
    void prefetchInTurn(client, list, () => stopped);
    return () => {
      stopped = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, keys, client]);
}

/** One wait at a time: resting on another link replaces it. */
let resting: ReturnType<typeof setTimeout> | undefined;

/**
 * Handlers for a link: resting on it (or reaching it with the keyboard) loads what it opens, so
 * it's there on the click. Nothing given, nothing loaded.
 */
export function intentHandlers(client: QueryClient, ahead: Ahead | Ahead[] | null | undefined) {
  if (!ahead) return {};
  const list = Array.isArray(ahead) ? ahead : [ahead];
  const start = () => {
    clearTimeout(resting);
    resting = setTimeout(() => void prefetchInTurn(client, list), INTENT_MS);
  };
  const stop = () => clearTimeout(resting);
  return { onMouseEnter: start, onFocus: start, onMouseLeave: stop, onBlur: stop };
}

/** {@link intentHandlers}, with the app's query client. */
export function usePrefetchIntent() {
  const client = useQueryClient();
  return useCallback((ahead: Ahead | Ahead[] | null | undefined) => intentHandlers(client, ahead), [client]);
}

/**
 * An organization's other pages, from its overview, in the order its sidebar lists them; Security
 * last, as its alerts in detail come after it, and only when it found some.
 */
export function orgPagesAhead(login: string, account: AccountResponse): Ahead[] {
  return [
    accountReposQuery(login, true),
    accountPageQuery(login, 'people'),
    ...(account.teams ? [accountPageQuery(login, 'teams')] : []),
    accountPageQuery(login, 'quality'),
    ...(account.sponsoring + account.sponsors > 0 ? [accountPageQuery(login, 'sponsors')] : []),
    accountPageQuery(login, 'security'),
  ];
}

/** An account's overview: what its page opens with. */
export const accountAhead = (login: string): Ahead[] => [accountQuery(login), accountTotalsQuery(login)];
