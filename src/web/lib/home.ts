import { useLocalStorage } from '@mantine/hooks';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useMemo, useSyncExternalStore } from 'react';
import type { AuthStatus } from '../../shared/types';
import { put } from './api';
import { ownersQuery, useAuth } from './queries';

/** One account the home page can be about: you, or an organization you belong to. */
export interface HomeChoice {
  login: string;
  avatarUrl: string;
  you: boolean;
}

/**
 * You and the organizations you belong to, in the order the sidebar lists them: you first. Read
 * from the quick list of accounts, which answers in a moment.
 */
export function useHomeChoices(): { ready: boolean; failed: boolean; accounts: HomeChoice[] } {
  const { data: auth } = useAuth();
  const owners = useQuery(ownersQuery);
  return useMemo(() => {
    const viewer = auth?.viewer;
    // Failed once with nothing read: so said while it's asked again (each part that needs it asks
    // anew on showing), not "loading" again each time.
    const failed = !owners.data && owners.errorUpdatedAt > 0;
    if (!viewer || !owners.data) return { ready: false, failed, accounts: [] };
    const login = viewer.login.toLowerCase();
    const orgs = owners.data.owners
      .filter((o) => o.login.toLowerCase() !== login)
      .map((o) => ({ login: o.login, avatarUrl: o.avatarUrl, you: false }));
    // You always, with no repository of your own too: it's where everything else is.
    return {
      ready: true,
      failed: false,
      accounts: [{ login: viewer.login, avatarUrl: viewer.avatarUrl, you: true }, ...orgs],
    };
  }, [auth, owners.data, owners.errorUpdatedAt]);
}

/**
 * Your own home page for this visit alone, nothing saved: what's used when your accounts can't be
 * read, or the choice can't be saved. Kept here, beside the sign-in, not in its cache, which a
 * refetch would undo within the minute; for the account it was set for only.
 */
let forNow: { account: string; home: string } | null = null;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const setForNow = (value: typeof forNow) => {
  forNow = value;
  for (const listener of listeners) listener();
};

export function useHomeForNow() {
  const { data: auth } = useAuth();
  const account = auth?.viewer?.login;
  return useCallback((home: string) => account && setForNow({ account, home }), [account]);
}

/**
 * Whose work the home page is about now: this visit's, if one was set, else what's saved; null
 * when it's to be asked.
 */
/** A new session begun: the last one's home page for its visit is forgotten, so it's asked again. */
export function forgetHomeForNow() {
  setForNow(null);
}

export function useCurrentHome(): string | null | undefined {
  const { data: auth } = useAuth();
  const now = useSyncExternalStore(subscribe, () => forNow);
  const account = auth?.viewer?.login;
  if (now && account && now.account.toLowerCase() === account.toLowerCase()) return now.home;
  return auth?.home;
}

/** Whose work the home page is about, saved: the page follows at once. */
export function useSetHome() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (focus: string) => put<{ home: string }>('/home', { focus }),
    onSuccess: ({ home }) => {
      // Saved: what was used for the visit gives way to it.
      setForNow(null);
      client.setQueryData<AuthStatus>(['auth'], (auth) => (auth ? { ...auth, home } : auth));
    },
  });
}

/**
 * The organization the home page is about, or null when it's about you. One that isn't among your
 * accounts now (left, or not seen by this sign-in) shows yours, the choice kept: only GitHub
 * refusing it (on its own home page) lets it go.
 */
export function useHomeFocus(): string | null {
  const { data: auth } = useAuth();
  const choices = useHomeChoices();
  const home = useCurrentHome();
  const login = auth?.viewer?.login;
  const chosen = home && login && home.toLowerCase() !== login.toLowerCase() ? home : null;
  // Known only once your organizations are read; until then, as chosen.
  const missing =
    Boolean(chosen) &&
    choices.ready &&
    !choices.accounts.some((a) => a.login.toLowerCase() === chosen!.toLowerCase());
  return missing ? null : chosen;
}

/**
 * Whether the search starts within the organization the home page is about, on the pages that
 * aren't a repository's or an account's own. On unless turned off in Settings; kept on this
 * computer, like the theme.
 */
export function useHomeSearchScope() {
  return useLocalStorage<boolean>({
    key: 'gitmetrics:home-search-scope',
    defaultValue: true,
    getInitialValueInEffect: false,
  });
}
