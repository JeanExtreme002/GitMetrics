import {
  keepPreviousData,
  type QueryMeta,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useMemo } from 'react';
import { useParams } from 'react-router';
import type {
  ActivityCommentedResponse,
  ActivityResponse,
  AlertDetailsResponse,
  AccountHit,
  KnownPerson,
  AccountReposResponse,
  AccountResponse,
  AccountTotals,
  AuthStatus,
  QualityResponse,
  SecurityResponse,
  PeopleResponse,
  SponsorsResponse,
  TeamMembersResponse,
  TeamRepositoriesResponse,
  TeamsResponse,
  MyPullsResponse,
  PullChurn,
  PullDetail,
  PullFilter,
  RateLimitInfo,
  RepoBaseline,
  ReposResponse,
  DesktopStatus,
  RepoMonitorTarget,
} from '../../shared/types';
import { api, post, put } from './api';

export const useAuth = () =>
  useQuery({ queryKey: ['auth'], queryFn: () => api<AuthStatus>('/auth/status'), staleTime: 60_000 });

export const useRepos = () =>
  useQuery({ queryKey: ['repos'], queryFn: () => api<ReposResponse>('/repos'), staleTime: 5 * 60_000 });

/**
 * Your own repositories and your pins, from one quick list: what the home page shows, while every
 * organization's repositories are still being read. Only asked for until those are here.
 */
export function useOwnRepos(enabled: boolean) {
  // It carries your pins, so it's asked for again whenever they change, here or in another tab:
  // keyed by them, the last answer kept on screen meanwhile.
  const pins = useSavedFavorites().data?.favorites;
  return useQuery({
    queryKey: ['repos-own', (pins ?? []).join(',').toLowerCase()],
    queryFn: () => api<ReposResponse>('/repos/own'),
    enabled: enabled && pins !== undefined,
    staleTime: 5 * 60_000,
    placeholderData: keepPreviousData,
  });
}

export const useRateLimit = () =>
  useQuery({
    queryKey: ['rate-limit'],
    queryFn: () => api<RateLimitInfo | null>('/rate-limit'),
    refetchInterval: 30_000,
  });

export function useRepoParams() {
  const { owner = '', repo = '' } = useParams();
  return { owner, repo, fullName: `${owner}/${repo}` };
}

export type Section =
  | 'overview'
  | 'stars'
  | 'traffic'
  | 'commits'
  | 'pulls'
  | 'issues'
  | 'contributors'
  | 'files'
  | 'actions'
  | 'releases'
  | 'deployments'
  | 'security'
  | 'discussions'
  | 'reviewers';

/**
 * A read made ahead, before anyone opened its page, says so: the local server then doesn't count it as
 * a visit to the repository, which would keep its traffic collected for a year.
 */
const ahead = (meta: QueryMeta | undefined): RequestInit | undefined =>
  meta?.ahead ? { headers: { 'X-GitMetrics-Ahead': '1' } } : undefined;

const sectionUrl = (owner: string, repo: string, section: Section, params: Record<string, string>) => {
  const query = new URLSearchParams(params).toString();
  return `/repos/${owner}/${repo}/${section}${query ? `?${query}` : ''}`;
};

/**
 * Query options for one section, shared by the pages, the sidebar and what's loaded ahead, so they
 * all hit the same cache.
 */
export const sectionQuery = <T>(
  owner: string,
  repo: string,
  section: Section,
  params: Record<string, string> = {},
) => ({
  queryKey: ['section', owner, repo, section, params],
  queryFn: ({ meta }: { meta?: QueryMeta }) => api<T>(sectionUrl(owner, repo, section, params), ahead(meta)),
  staleTime: 5 * 60_000,
});

/**
 * Loads one dashboard section for the repository in the URL. While GitHub is still
 * computing statistics (`pending`, or `historyPending` when a partial answer is on screen),
 * it keeps polling every few seconds.
 */
export function useSection<T>(
  section: Section,
  params: Record<string, string> = {},
  /** False to hold it back, as a section that needn't be read once another failed. */
  enabled = true,
) {
  const { owner, repo } = useRepoParams();

  const query = useQuery({
    ...sectionQuery<T>(owner, repo, section, params),
    enabled: enabled && Boolean(owner && repo),
    refetchInterval: (q) => {
      const data = q.state.data as { pending?: boolean; historyPending?: boolean } | undefined;
      // Nothing to show yet: poll fast. Partial data on screen: check back less often.
      return data?.pending ? 5000 : data?.historyPending ? 10_000 : false;
    },
  });

  return query;
}

/** Whether a repository is pinned, however its name was typed when it was: names are the same in any case. */
export const isPinned = (favorites: readonly string[], fullName: string) =>
  favorites.some((f) => f.toLowerCase() === fullName.toLowerCase());

/** Your pins, kept on this computer: known at once, without asking GitHub. */
export const useSavedFavorites = () =>
  useQuery({
    queryKey: ['favorites'],
    queryFn: () => api<{ favorites: string[] }>('/favorites'),
    // Read again when you come back to the page: another tab may have pinned something meanwhile.
    staleTime: 30_000,
    refetchOnWindowFocus: true,
  });

export function useFavorites() {
  const client = useQueryClient();
  // The pins as this computer keeps them, which every list that carries them agrees with: never the
  // empty list of one still loading, which a click would then save over the rest.
  const saved = useSavedFavorites();
  const favorites = saved.data?.favorites ?? null;

  // Every list that carries the pins, kept the same.
  const store = (next: string[]) => {
    client.setQueryData<{ favorites: string[] }>(['favorites'], { favorites: next });
    client.setQueryData<ReposResponse>(['repos'], (old) => (old ? { ...old, favorites: next } : old));
    client.setQueriesData<ReposResponse>({ queryKey: ['repos-own'] }, (old) =>
      old ? { ...old, favorites: next } : old,
    );
  };
  // What was clicked, pin or unpin, as it showed: not a flip of whatever is saved now, which another
  // tab may have changed meanwhile.
  type Change = { fullName: string; pin: boolean };
  const apply = (list: string[], { fullName, pin }: Change) => {
    const without = list.filter((f) => f.toLowerCase() !== fullName.toLowerCase());
    return pin ? [...without, fullName] : without;
  };
  const mutation = useMutation({
    // The server applies it to the pins as they are now, in one step: one pinned in another tab, or
    // by a click just before, is kept.
    mutationFn: (change: Change) => post<{ favorites: string[] }>('/favorites/pin', change),
    // Shown at once, and put back if it couldn't be saved.
    onMutate: (change) => {
      const previous = favorites;
      if (previous) store(apply(previous, change));
      return { previous };
    },
    onError: (_error, _fullName, context) => {
      if (context?.previous) store(context.previous);
      for (const key of [['favorites'], ['repos'], ['repos-own']])
        void client.invalidateQueries({ queryKey: key });
    },
    onSuccess: async ({ favorites: kept }) => {
      store(kept);
      // A list of your own read before this was saved mustn't stay as the one for the new pins.
      await client.cancelQueries({ queryKey: ['repos-own'] });
      // Answers can come back out of order: read the pins again, so what shows is what's saved, and
      // your own repositories with them.
      void client.invalidateQueries({ queryKey: ['favorites'] });
      void client.invalidateQueries({ queryKey: ['repos-own'] });
    },
  });

  // Until the pins are known, a click would save over them: it does nothing.
  const toggle = (fullName: string) => {
    if (!favorites) return;
    mutation.mutate({ fullName, pin: !isPinned(favorites, fullName) });
  };

  return {
    favorites: favorites ?? [],
    isFavorite: (fullName: string) => isPinned(favorites ?? [], fullName),
    toggle,
  };
}

/** You and the organizations you belong to, in one quick query: the sidebar's and the home page's. */
export const ownersQuery = {
  queryKey: ['owners'],
  queryFn: () => api<{ owners: { login: string; avatarUrl: string; count: number }[] }>('/owners'),
  staleTime: 10 * 60_000,
  // Asked once more if it fails, not three times: the first screen and the home page wait on it,
  // and whichever asks, it's one query, so it's said once, here.
  retry: 1,
};

/**
 * Every account that owns at least one of the repositories, the signed-in user first. Until every
 * repository has been read (seconds, for someone in large organizations), your accounts and
 * organizations come from one quick query instead, counted as that list counts them, so they show
 * at once.
 */
export function useOwners() {
  const { data: auth } = useAuth();
  const { data } = useRepos();
  const quick = useQuery({ ...ownersQuery, enabled: !data });
  return useMemo(() => {
    if (!data) return quick.data?.owners ?? [];
    const login = auth?.viewer?.login ?? '';
    const owners = new Map<string, { login: string; avatarUrl: string; count: number }>();
    for (const r of data?.repos ?? []) {
      const entry = owners.get(r.owner) ?? { login: r.owner, avatarUrl: r.ownerAvatarUrl, count: 0 };
      entry.count++;
      owners.set(r.owner, entry);
    }
    return [...owners.values()].sort(
      (a, b) => Number(b.login === login) - Number(a.login === login) || b.count - a.count,
    );
  }, [auth, data, quick.data]);
}

// Your pull requests ------------------------------------------------------

/** Your pull requests; `owner` keeps only one account's repositories. */
export interface PullSearch {
  text: string;
  tab: PullFilter;
}

/** `person`, when given, is someone else whose pull requests are asked for, not yours. */
export const myPullsPath = (state: 'open' | 'closed', owner = '', search?: PullSearch, person = '') => {
  const params = new URLSearchParams({ state });
  if (person) params.set('user', person);
  if (owner) params.set('owner', owner);
  if (search) {
    params.set('q', search.text);
    params.set('tab', search.tab);
  }
  return `/pulls?${params.toString()}`;
};

export const myPullsKey = (state: 'open' | 'closed', owner = '', search?: PullSearch, person = '') =>
  person
    ? [
        'person-pulls',
        person.toLowerCase(),
        state,
        owner.toLowerCase(),
        search?.tab ?? '',
        search?.text.toLowerCase() ?? '',
      ]
    : ['my-pulls', state, owner.toLowerCase(), search?.tab ?? '', search?.text.toLowerCase() ?? ''];

export const useMyPulls = (state: 'open' | 'closed', owner = '', search?: PullSearch, person = '') =>
  useQuery({
    queryKey: myPullsKey(state, owner, search, person),
    queryFn: () => api<MyPullsResponse>(myPullsPath(state, owner, search, person)),
    staleTime: 2 * 60_000,
    // While a search runs, keep the results on screen instead of flashing a skeleton.
    placeholderData: search ? keepPreviousData : undefined,
  });

/** A repository's usual review and merge times, shared by every row from that repository. */
export const useBaseline = (repo: string) =>
  useQuery({
    queryKey: ['baseline', repo.toLowerCase()],
    queryFn: () => api<RepoBaseline>(`/repos/${repo}/baseline`),
    staleTime: 60 * 60_000,
  });

export const usePull = (owner: string, repo: string, number: string) =>
  useQuery({
    queryKey: ['pull', owner.toLowerCase(), repo.toLowerCase(), number],
    queryFn: () => api<PullDetail>(`/repos/${owner}/${repo}/pull/${number}`),
    // Asked only with a number: the Reviewers page asks with none outside a pull request.
    enabled: /^\d+$/.test(number),
    staleTime: 2 * 60_000,
  });

/** Which files and folders a pull request's commits keep coming back to; null past GitHub's limits. */
export const usePullChurn = (
  owner: string,
  repo: string,
  number: string,
  { enabled = true, retry = true }: { enabled?: boolean; retry?: boolean } = {},
) =>
  useQuery({
    queryKey: ['pull-churn', owner.toLowerCase(), repo.toLowerCase(), number],
    queryFn: () => api<{ churn: PullChurn | null }>(`/repos/${owner}/${repo}/pull/${number}/churn`),
    enabled: enabled && /^\d+$/.test(number),
    // retry false: not asked again on failing (the app's usual tries otherwise).
    ...(retry ? {} : { retry: false }),
    staleTime: 10 * 60_000,
  });

// Accounts ------------------------------------------------------------------

export const accountKey = (login: string) => ['account', login.toLowerCase()];

export const accountQuery = (login: string) => ({
  queryKey: accountKey(login),
  queryFn: () => api<AccountResponse>(`/accounts/${login}`),
  staleTime: 10 * 60_000,
});

/** A user or an organization. */
export const useAccount = (login: string) => useQuery({ ...accountQuery(login), enabled: Boolean(login) });

export const accountTotalsQuery = (login: string) => ({
  queryKey: ['account-totals', login.toLowerCase()],
  queryFn: () => api<{ totals: AccountTotals | null }>(`/accounts/${login}/totals`),
  staleTime: 10 * 60_000,
});

/** Stars, forks and languages over an account's repositories; null when there are too many. */
export const useAccountTotals = (login: string) => useQuery(accountTotalsQuery(login));

export const accountReposQuery = (login: string, organization = false) => ({
  queryKey: ['account-repos', login.toLowerCase(), organization],
  queryFn: () =>
    api<AccountReposResponse>(`/accounts/${login}/repos${organization ? '?kind=organization' : ''}`),
  staleTime: 10 * 60_000,
});

/** The repositories of an account outside your own list. */
export const useAccountRepos = (login: string, enabled: boolean, organization = false, retry?: number) =>
  useQuery({ ...accountReposQuery(login, organization), enabled, ...(retry === undefined ? {} : { retry }) });

/** Accounts whose login matches, for the quick search; people alone, with `users`. */
export const useAccountSearch = (text: string, enabled: boolean, { users = false } = {}) =>
  useQuery({
    queryKey: ['search-accounts', text.toLowerCase(), users],
    queryFn: () =>
      api<{ accounts: AccountHit[] }>(
        `/search/accounts?q=${encodeURIComponent(text)}${users ? '&type=user' : ''}`,
      ),
    enabled,
    staleTime: 10 * 60_000,
    // A failed account search never gets in the way of the repository search beside it.
    retry: false,
  });

/** The people in the organizations you belong to: asked once there's somewhere to offer them. */
export const useKnownPeople = (enabled: boolean) =>
  useQuery({
    queryKey: ['known-people'],
    queryFn: () => api<{ organizations: string[]; people: KnownPerson[] }>('/people/known'),
    enabled,
    staleTime: 10 * 60_000,
    // Only suggestions: without them, GitHub's search still offers people.
    retry: false,
  });

/** An organization's people, teams, security and quality, and sponsors: one query per page. */
export const accountPageKey = (login: string, page: string) => [`account-${page}`, login.toLowerCase()];
export const accountPageQuery = <T>(login: string, page: string) => ({
  queryKey: accountPageKey(login, page),
  queryFn: () => api<T>(`/accounts/${login}/${page}`),
  staleTime: 10 * 60_000,
});
const accountPage =
  <T>(page: string) =>
  (login: string) =>
    useQuery(accountPageQuery<T>(login, page));
export const usePeople = accountPage<PeopleResponse>('people');
export const useTeams = accountPage<TeamsResponse>('teams');
export const useQuality = accountPage<{ quality: QualityResponse | null }>('quality');
export const useSecurity = accountPage<{ security: SecurityResponse | null }>('security');
export const useSponsors = accountPage<SponsorsResponse>('sponsors');

/**
 * The public members of an organization you don't belong to, for Radar's Who: an account that
 * isn't an organization just has none.
 */
export const useOrgMembers = (login: string, enabled: boolean) =>
  useQuery({ ...accountPageQuery<PeopleResponse>(login, 'people'), enabled, retry: false });

/** Open Dependabot alerts by severity, asked once the page has found some. */
export const useAlertDetails = (login: string, enabled: boolean) =>
  useQuery({ ...accountPageQuery<AlertDetailsResponse>(login, 'alerts'), enabled });

/** The people in one of an organization's teams, asked once it's opened. */
export const useTeamMembers = (login: string, slug: string, enabled: boolean) =>
  useQuery({
    queryKey: ['team-members', login.toLowerCase(), slug.toLowerCase()],
    queryFn: () => api<TeamMembersResponse>(`/accounts/${login}/teams/${slug}/members`),
    enabled,
    staleTime: 10 * 60_000,
  });

/** The repositories one of an organization's teams can reach, asked once they're picked on its fold. */
export const useTeamRepositories = (login: string, slug: string, enabled: boolean) =>
  useQuery({
    queryKey: ['team-repositories', login.toLowerCase(), slug.toLowerCase()],
    queryFn: () => api<TeamRepositoriesResponse>(`/accounts/${login}/teams/${slug}/repositories`),
    enabled,
    staleTime: 10 * 60_000,
  });

/** The teams one member of an organization belongs to, by slug. */
export const useMemberTeams = (login: string, member: string | null) =>
  useQuery({
    queryKey: ['member-teams', login.toLowerCase(), member?.toLowerCase()],
    queryFn: () => api<{ teams: string[]; complete: boolean }>(`/accounts/${login}/teams/${member}`),
    enabled: Boolean(member),
    staleTime: 10 * 60_000,
  });

/**
 * Where an activity is read. `range` is the period as the address writes it: days=90, or
 * from=2026-01-01&to=2026-03-31.
 */
export const activityPath = (login: string, where: string, range: string, rest = '') =>
  `/activity/${login}${rest}?${range}${where ? `&in=${encodeURIComponent(where)}` : ''}`;

/** Someone's activity with pull requests, in a scope and a period. */
export const activityKey = (login: string, where: string, range: string) => [
  'activity',
  login.toLowerCase(),
  where.toLowerCase(),
  range,
];
export const useActivity = (login: string, where: string, range: string) =>
  useQuery({
    queryKey: activityKey(login, where, range),
    queryFn: () => api<ActivityResponse>(activityPath(login, where, range)),
    enabled: Boolean(login),
    staleTime: 10 * 60_000,
    // Reading a busy person takes a while: asking again on a failure would only double it.
    retry: false,
  });

/** The pull requests they commented on: another search, asked only when its list is opened. */
export const useActivityCommented = (login: string, where: string, range: string, enabled: boolean) =>
  useQuery({
    queryKey: ['activity-commented', login.toLowerCase(), where.toLowerCase(), range],
    queryFn: () => api<ActivityCommentedResponse>(activityPath(login, where, range, '/commented')),
    enabled: Boolean(login) && enabled,
    staleTime: 10 * 60_000,
    retry: false,
  });

/** Settings' Desktop notifications: whether they're on, and whether this system lets them show. */
export const useDesktopNotifications = () =>
  useQuery({
    queryKey: ['desktop-notifications'],
    queryFn: () => api<DesktopStatus>('/notifications/desktop'),
  });

/** Turns them on (the system may ask you first) or off (what was put on the computer goes). */
export function useSetDesktopNotifications() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (enabled: boolean) => put<DesktopStatus>('/notifications/desktop', { enabled }),
    onSuccess: (data) => client.setQueryData(['desktop-notifications'], data),
  });
}

/** What the monitor's choice needs of a repository, for Settings: asked only once it's opened. */
export const useRepoMonitorTarget = (repo: string, enabled: boolean) =>
  useQuery({
    queryKey: ['repo-monitoring', repo.toLowerCase()],
    queryFn: () => api<RepoMonitorTarget>(`/repos/${repo}/monitoring`),
    enabled,
    staleTime: 5 * 60_000,
    retry: 1,
  });
