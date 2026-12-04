import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { MonitorKind, MonitorResponse } from '../../shared/types';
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
    unwatch: useMutation({
      mutationFn: (login: string) => api<MonitorResponse>(`/monitor/${login}`, { method: 'DELETE' }),
      onSuccess: done,
    }),
    read: useMutation({ mutationFn: () => post<MonitorResponse>('/monitor/read'), onSuccess: done }),
    clear: useMutation({ mutationFn: () => post<MonitorResponse>('/monitor/clear'), onSuccess: done }),
  };
}

/** The kinds, as the popup groups them, each with what it says in a notification. */
export const KIND_GROUPS: { title: string; note?: string; kinds: { kind: MonitorKind; label: string }[] }[] =
  [
    {
      title: 'Pull requests',
      kinds: [
        { kind: 'pr-opened', label: 'Opened a pull request' },
        { kind: 'pr-pushed', label: 'Pushed to their pull request' },
        { kind: 'pr-merged', label: 'Merged a pull request' },
        { kind: 'pr-closed', label: 'Closed a pull request without merging' },
        { kind: 'pr-reviewed', label: 'Reviewed a pull request' },
        { kind: 'pr-commented', label: 'Commented on a pull request' },
      ],
    },
    {
      title: 'Issues',
      kinds: [
        { kind: 'issue-opened', label: 'Opened an issue' },
        { kind: 'issue-closed', label: 'Closed an issue' },
        { kind: 'issue-commented', label: 'Commented on an issue' },
      ],
    },
    {
      title: 'Code',
      note: 'Only in public repositories, and these can arrive from minutes to a few hours late: GitHub is slow to show them.',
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
