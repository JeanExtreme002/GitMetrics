import { type QueryClient, type QueryKey, type QueryMeta, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect } from 'react';
import type { AccountResponse, RateLimitInfo } from '../../shared/types';
import { accountPageQuery, accountQuery, accountReposQuery, accountTotalsQuery } from './queries';

/*
 * Loading ahead what's likely opened next, so it's there on arrival. Only what's cheap for GitHub:
 * never searches (Radar, monthly counts), nor pages that read hundreds of things (Reviewers, Hotspots,
 * Actions, Deployments, an organization's alerts in detail), nor a pull request's page, which reads
 * every review, comment, commit, file and event it has, however many.
 *
 * The local server keeps a request while it runs, so a page opened before its prefetch is done
 * joins it rather than asking GitHub again: starting early helps even when it hasn't finished.
 */

/** What can be loaded ahead: the same options the page itself uses, so both share one cache. */
export interface Ahead {
  queryKey: QueryKey;
  queryFn: (context: { meta?: QueryMeta }) => Promise<unknown>;
  staleTime: number;
}

/** An answer GitHub is still working out, as a section says it (`pending`, `historyPending`). */
const unfinished = (data: unknown) => {
  const answer = data as { pending?: boolean; historyPending?: boolean } | null | undefined;
  return Boolean(answer?.pending || answer?.historyPending);
};

/** Requests left this hour below which nothing is loaded ahead: the pages opened come first. */
export const KEEP_FOR_PAGES = 1000;

/** How long the pointer rests on a link before what it opens is loaded: passing over isn't asking. */
export const INTENT_MS = 150;

/**
 * Whether there's room this hour, in REST's budget and in GraphQL's, from the counts the sidebar
 * reads; one not known yet has room.
 */
export function roomToPrefetch(client: QueryClient): boolean {
  const limit = client.getQueryData<RateLimitInfo | null>(['rate-limit']);
  if (!limit) return true;
  return limit.remaining >= KEEP_FOR_PAGES && (!limit.graphql || limit.graphql.remaining >= KEEP_FOR_PAGES);
}

/** Loads each in turn, one at a time so none slows another; stops when `stopped` says so. */
export async function prefetchInTurn(
  client: QueryClient,
  list: Ahead[],
  stopped: () => boolean = () => false,
) {
  for (const options of list) {
    // The budget as it is now, not as last polled: the local server knows it from GitHub's answers.
    await client.refetchQueries({ queryKey: ['rate-limit'], exact: true });
    if (stopped() || !roomToPrefetch(client)) return;
    // A failure is the page's to show, if it's opened: here it's only not loaded ahead. Marked as a
    // read ahead, which the local server doesn't count as a visit.
    await client.prefetchQuery({ ...options, meta: { ahead: true } });
    // Still being worked out: kept, but checked again as soon as its page opens.
    if (unfinished(client.getQueryData(options.queryKey))) {
      await client.invalidateQueries({ queryKey: options.queryKey, exact: true, refetchType: 'none' });
    }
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

/** One link at a time: its wait, and whether what it loads was let go of. */
let resting: { timer?: ReturnType<typeof setTimeout>; stopped: boolean } = { stopped: false };

/** Lets go of the link rested on: its wait ends, and what it hasn't started loading never starts. */
const letGo = () => {
  clearTimeout(resting.timer);
  resting.stopped = true;
};

/**
 * Handlers for a link: resting on it (or reaching it with the keyboard) loads what it opens, so
 * it's there on the click. Leaving it, or resting on another, lets go of what hasn't started; a
 * request already running finishes. Nothing given, nothing loaded.
 */
export function intentHandlers(client: QueryClient, ahead: Ahead | Ahead[] | null | undefined) {
  if (!ahead) return {};
  const list = Array.isArray(ahead) ? ahead : [ahead];
  const start = () => {
    letGo();
    const current: typeof resting = { stopped: false };
    current.timer = setTimeout(() => void prefetchInTurn(client, list, () => current.stopped), INTENT_MS);
    resting = current;
  };
  return { onMouseEnter: start, onFocus: start, onMouseLeave: letGo, onBlur: letGo };
}

/** {@link intentHandlers}, with the app's query client. */
export function usePrefetchIntent() {
  const client = useQueryClient();
  return useCallback((ahead: Ahead | Ahead[] | null | undefined) => intentHandlers(client, ahead), [client]);
}

/**
 * An organization's other pages, from its overview, in the order its sidebar lists them. Not the
 * alerts in detail: one read per repository with alerts, left for when Security is opened.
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
