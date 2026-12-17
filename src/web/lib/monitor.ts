import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  MineSettings,
  MineKind,
  MonitorKind,
  MonitorNotification,
  MonitorResponse,
  RepoMonitorKind,
} from '../../shared/types';
import { api, post, put } from './api';

/**
 * Who you monitor and what they did. Asked of the local server only, so it's free to ask often: every
 * 15 seconds, even with GitMetrics behind another window, and again on coming back to it, so the bell
 * shows a find soon after the server's minutely check makes it.
 */
export const useMonitor = () =>
  useQuery({
    queryKey: ['monitor'],
    queryFn: () => api<MonitorResponse>('/monitor'),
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

/** What each kind says in a notification, after the person's login. */
export const KIND_VERB: Record<MonitorKind, string> = {
  'pr-opened': 'opened',
  'pr-pushed': 'pushed to',
  'pr-merged': 'merged',
  'pr-closed': 'closed',
  'pr-reviewed': 'reviewed',
  'pr-commented': 'commented on',
  'issue-opened': 'opened',
  'issue-closed': 'closed',
  'issue-commented': 'commented on',
  'created-ref': 'created',
  released: 'released',
};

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

/**
 * What a notification says, in three parts: who or what, in bold; what happened; and to what. A
 * person's starts with their login; a repository's with its name, the site or the workflow.
 */
export function describe(n: MonitorNotification): { lead: string; verb: string; title: string } {
  const name = n.repo.split('/').pop() ?? n.repo;
  switch (n.kind) {
    case 'new-star':
      return { lead: n.login, verb: 'starred', title: name };
    case 'stars-burst':
      return { lead: name, verb: 'got', title: n.title };
    case 'views-burst':
      return { lead: name, verb: 'had', title: n.title };
    case 'new-referrer':
      return { lead: n.title, verb: 'started sending visitors to', title: name };
    case 'first-contribution':
      return { lead: n.login, verb: 'opened their first pull request:', title: n.title };
    case 'repo-issue':
      return { lead: n.login, verb: 'opened', title: n.title };
    case 'repo-release':
      return { lead: n.login || name, verb: 'released', title: n.title };
    case 'actions-failed':
      return { lead: n.title, verb: 'started failing', title: '' };
    case 'mine-approved':
      return { lead: n.login || 'Someone', verb: 'approved', title: n.title };
    case 'mine-changes':
      return { lead: n.login || 'Someone', verb: 'requested changes on', title: n.title };
    case 'mine-conflicts':
      return { lead: n.title, verb: 'has conflicts with its base branch', title: '' };
    case 'mine-checks':
      return { lead: n.title, verb: 'has failing checks', title: '' };
    case 'review-waiting':
      return { lead: n.login || 'Someone', verb: 'is still waiting on your review:', title: n.title };
    default:
      return { lead: n.login, verb: KIND_VERB[n.kind], title: n.title };
  }
}

/** Where a notification opens in GitMetrics, when it has a page there; otherwise GitHub. */
export function inAppPath(n: MonitorNotification): string | null {
  const pull =
    n.kind.startsWith('pr-') ||
    n.kind.startsWith('mine-') ||
    n.kind === 'first-contribution' ||
    n.kind === 'review-waiting';
  if (pull && n.number != null) return `/r/${n.repo}/pull/${n.number}`;
  if (n.kind === 'new-star' || n.kind === 'stars-burst') return `/r/${n.repo}/stars`;
  if (n.kind === 'views-burst' || n.kind === 'new-referrer') return `/r/${n.repo}/traffic`;
  return null;
}

/** What you can be told about your own pull requests, as Settings lists them. */
export const MINE_CHOICES: { kind: MineKind; label: string }[] = [
  { kind: 'mine-approved', label: 'Approved' },
  { kind: 'mine-changes', label: 'Changes requested' },
  { kind: 'mine-conflicts', label: 'Conflicts' },
  { kind: 'mine-checks', label: 'Checks failing' },
];
