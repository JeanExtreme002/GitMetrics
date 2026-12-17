import type { MonitorKind, MonitorNotification } from './types';

/*
 * What a notification says and where it opens: the same in the bell, and in the computer's own
 * notifications, which the server shows.
 */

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
