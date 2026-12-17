import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  MineSettings,
  MineKind,
  MonitorKind,
  MonitorResponse,
  RepoMonitorKind,
} from '../../shared/types';
import { api, post, put } from './api';

export { KIND_VERB, describe, inAppPath } from '../../shared/notifications';

/**
 * Who you monitor and what they did. Asked of the local server only, so it's free to ask often: every
 * 15 seconds, even with GitMetrics behind another window, and again on coming back to it, so the bell
 * shows a find soon after the server's minutely check makes it.
 */
export const useMonitor = () =>
  useQuery({
    queryKey: ['monitor'],
    // Says whether GitMetrics is being looked at: then the bell tells what's new, and the computer's
    // own notifications stay quiet.
    queryFn: () =>
      api<MonitorResponse>('/monitor', {
        headers:
          document.visibilityState === 'visible' && document.hasFocus()
            ? { 'x-gitmetrics-looking': '1' }
            : {},
      }),
    refetchInterval: 15_000,
    refetchIntervalInBackground: true,
    refetchOnWindowFocus: true,
  });

export function useMonitorActions() {
  const client = useQueryClient();
  const done = (view: MonitorResponse) => client.setQueryData(['monitor'], view);
  return {
    watch: useMutation({
      mutationFn: (choice: { login: string; avatarUrl: string; in: string; kinds: MonitorKind[] }) =>
        put<MonitorResponse>(`/monitor/${choice.login}`, {
          avatarUrl: choice.avatarUrl,
          in: choice.in,
          kinds: choice.kinds,
        }),
      onSuccess: done,
    }),
    watchRepo: useMutation({
      mutationFn: (choice: { repo: string; avatarUrl: string; kinds: RepoMonitorKind[]; labels: string[] }) =>
        put<MonitorResponse>(`/monitor/repo/${choice.repo}`, {
          avatarUrl: choice.avatarUrl,
          kinds: choice.kinds,
          labels: choice.labels,
        }),
      onSuccess: done,
    }),
    setMine: useMutation({
      mutationFn: (mine: MineSettings) => put<MonitorResponse>('/monitor/settings/pulls', mine),
      onSuccess: done,
    }),
    unwatchRepo: useMutation({
      mutationFn: (repo: string) => api<MonitorResponse>(`/monitor/repo/${repo}`, { method: 'DELETE' }),
      onSuccess: done,
    }),
    unwatch: useMutation({
      mutationFn: (login: string) => api<MonitorResponse>(`/monitor/${login}`, { method: 'DELETE' }),
      onSuccess: done,
    }),
    // Only what the list showed: one found meanwhile stays new.
    read: useMutation({
      mutationFn: (ids: string[]) => post<MonitorResponse>('/monitor/read', { ids }),
      onSuccess: done,
    }),
    clear: useMutation({
      mutationFn: (ids: string[]) => post<MonitorResponse>('/monitor/clear', { ids }),
      onSuccess: done,
    }),
  };
}

/** The kinds, as the popup groups them, each with what it says in a notification. */
export const KIND_GROUPS: { title: string; note?: string; kinds: { kind: MonitorKind; label: string }[] }[] =
  [
    {
      title: 'Pull requests',
      kinds: [
        // In two columns, row by row: Opened, Merged and Reviewed on the left; Closed, Commented on
        // and Pushed commits, which can be many, on the right, last.
        { kind: 'pr-opened', label: 'Opened' },
        { kind: 'pr-closed', label: 'Closed without merging' },
        { kind: 'pr-merged', label: 'Merged' },
        { kind: 'pr-commented', label: 'Commented on' },
        { kind: 'pr-reviewed', label: 'Reviewed' },
        { kind: 'pr-pushed', label: 'Pushed commits' },
      ],
    },
    {
      title: 'Issues',
      kinds: [
        { kind: 'issue-opened', label: 'Opened' },
        { kind: 'issue-closed', label: 'Closed' },
        { kind: 'issue-commented', label: 'Commented on' },
      ],
    },
    {
      title: 'Code',
      note: 'Public repositories only, and GitHub can show these hours late.',
      kinds: [
        { kind: 'created-ref', label: 'Created a branch or tag' },
        { kind: 'released', label: 'Published a release' },
      ],
    },
  ];

/**
 * A repository's kinds, as its popup groups them: what comes into it first. Traffic's need push
 * access, as GitHub's own do.
 */
export const REPO_KIND_GROUPS: {
  title: string;
  traffic?: boolean;
  kinds: { kind: RepoMonitorKind; label: string }[];
}[] = [
  {
    title: 'Activity',
    kinds: [
      { kind: 'first-contribution', label: 'First-time contributors' },
      { kind: 'actions-failed', label: 'Actions failing on the default branch' },
      { kind: 'repo-issue', label: 'New issues' },
      { kind: 'repo-release', label: 'Releases' },
    ],
  },
  {
    title: 'Stars',
    kinds: [
      { kind: 'new-star', label: 'Someone stars it' },
      { kind: 'stars-burst', label: 'A burst in a day' },
    ],
  },
  {
    title: 'Traffic',
    traffic: true,
    kinds: [
      { kind: 'new-referrer', label: 'A new site sending visitors' },
      { kind: 'views-burst', label: 'A burst of views in a day' },
    ],
  },
];

/** What you can be told about your own pull requests, as Settings lists them. */
export const MINE_CHOICES: { kind: MineKind; label: string }[] = [
  { kind: 'mine-approved', label: 'Approved' },
  { kind: 'mine-changes', label: 'Changes requested' },
  { kind: 'mine-conflicts', label: 'Conflicts' },
  { kind: 'mine-checks', label: 'Checks failing' },
];
