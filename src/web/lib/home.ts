import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { AuthStatus } from '../../shared/types';
import { api, put } from './api';
import { useAuth } from './queries';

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
  const owners = useQuery({
    queryKey: ['owners'],
    queryFn: () => api<{ owners: { login: string; avatarUrl: string; count: number }[] }>('/owners'),
    staleTime: 10 * 60_000,
    // Asked once more if it fails, not three times: the first screen waits on it.
    retry: 1,
  });
  return useMemo(() => {
    const viewer = auth?.viewer;
    if (!viewer || !owners.data) return { ready: false, failed: owners.isError, accounts: [] };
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
  }, [auth, owners.data, owners.isError]);
}

/**
 * Your own home page for this visit alone, nothing saved: what the first screen does when your
 * accounts can't be read, so it asks again once they can.
 */
export function useHomeForNow() {
  const client = useQueryClient();
  // The same function every render, so an effect it's a dependency of doesn't run again for it.
  return useCallback(
    (login: string) =>
      client.setQueryData<AuthStatus>(['auth'], (auth) => (auth ? { ...auth, home: login } : auth)),
    [client],
  );
}

/** Whose work the home page is about, saved: the page follows at once. */
export function useSetHome() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (focus: string) => put<{ home: string }>('/home', { focus }),
    onSuccess: ({ home }) => {
      client.setQueryData<AuthStatus>(['auth'], (auth) => (auth ? { ...auth, home } : auth));
    },
  });
}

/**
 * The organization the home page is about, or null when it's about you. One you no longer belong
 * to (left, or no longer reachable) is let go of: the home page is about you again, and that's
 * kept as the choice, so Settings says it too.
 */
export function useHomeFocus(): string | null {
  const { data: auth } = useAuth();
  const choices = useHomeChoices();
  const setHome = useSetHome();
  const home = auth?.home;
  const login = auth?.viewer?.login;
  const chosen = home && login && home.toLowerCase() !== login.toLowerCase() ? home : null;
  // Known only once your organizations are read; until then, as chosen.
  const gone =
    Boolean(chosen) &&
    choices.ready &&
    !choices.accounts.some((a) => a.login.toLowerCase() === chosen!.toLowerCase());
  // Once: failing, the home page is about you all the same, and it's tried again next visit.
  const tried = useRef(false);
  useEffect(() => {
    if (!gone || !login || tried.current) return;
    tried.current = true;
    setHome.mutate(login);
  }, [gone, login, setHome]);
  return gone ? null : chosen;
}
