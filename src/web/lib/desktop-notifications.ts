import { useLocalStorage } from '@mantine/hooks';
import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router';
import type { MonitorNotification } from '../../shared/types';
import { describe, inAppPath, useMonitor, useMonitorActions } from './monitor';

/**
 * The bell's news shown by the computer too, through the browser's own notifications: the same in
 * every browser and system, with a GitMetrics tab or window open, even behind others or minimized.
 * Turned on in Settings, as the browser asks first.
 */

const SETTING = 'gitmetrics-desktop-notifications';
/** Those already shown, by any tab: so two tabs, or a reload, don't show one twice. */
const SHOWN = 'gitmetrics-desktop-notified';
const SHOWN_KEPT = 200;
/** At most this many at once; past it, one more says how many others came. */
const AT_ONCE = 3;

export const desktopNotificationsSupported = () => typeof window !== 'undefined' && 'Notification' in window;

export function useDesktopNotificationsSetting() {
  return useLocalStorage<boolean>({ key: SETTING, defaultValue: false, getInitialValueInEffect: false });
}

/**
 * What's news to show: unread, not there when this page first read the bell (what was waiting
 * already isn't news), and not shown before by any tab. Newest first.
 */
export function pickNews(
  notifications: MonitorNotification[],
  known: ReadonlySet<string>,
  shown: ReadonlySet<string>,
): MonitorNotification[] {
  return notifications
    .filter((n) => !n.read && !known.has(n.id) && !shown.has(n.id))
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

/** One notification's words: where, as its title; who did what, as its body. */
export function desktopText(n: MonitorNotification): { title: string; body: string } {
  const said = describe(n);
  return { title: n.repo, body: [said.lead, said.verb, said.title].filter(Boolean).join(' ') };
}

function readShown(): Set<string> {
  try {
    const stored = JSON.parse(localStorage.getItem(SHOWN) ?? '[]') as unknown;
    return new Set(Array.isArray(stored) ? stored.filter((id): id is string => typeof id === 'string') : []);
  } catch {
    return new Set();
  }
}

function keepShown(ids: string[]) {
  const all = [...readShown(), ...ids];
  localStorage.setItem(SHOWN, JSON.stringify(all.slice(-SHOWN_KEPT)));
}

/** Mounted once, in the layout: shows each piece of news as it comes, while GitMetrics isn't in front. */
export function useDesktopNotifier() {
  const { data } = useMonitor();
  const [on] = useDesktopNotificationsSetting();
  const { read } = useMonitorActions();
  const navigate = useNavigate();
  const known = useRef<Set<string> | null>(null);
  // The latest of each, for a click that comes long after the notification was shown.
  const latest = useRef({ navigate, read: read.mutate });
  latest.current = { navigate, read: read.mutate };

  useEffect(() => {
    if (!data) return;
    // The first read of this page: what's there already was waiting, not news.
    if (!known.current) {
      known.current = new Set(data.notifications.map((n) => n.id));
      return;
    }
    const news = pickNews(data.notifications, known.current, readShown());
    for (const n of data.notifications) known.current.add(n.id);
    if (!news.length || !on || !desktopNotificationsSupported() || Notification.permission !== 'granted')
      return;
    // In front: the bell already shows it.
    if (document.visibilityState === 'visible' && document.hasFocus()) return;
    keepShown(news.map((n) => n.id));

    for (const n of news.slice(0, AT_ONCE)) {
      const { title, body } = desktopText(n);
      const shown = new Notification(title, { body, icon: n.avatarUrl || undefined, tag: n.id });
      shown.onclick = () => {
        window.focus();
        const path = inAppPath(n);
        if (path) latest.current.navigate(path);
        else window.open(n.url, '_blank', 'noopener');
        latest.current.read([n.id]);
        shown.close();
      };
    }
    const others = news.length - AT_ONCE;
    if (others > 0) {
      const more = new Notification('GitMetrics', {
        body: `And ${others} more in the bell.`,
        icon: '/icon-192.png',
        tag: 'gitmetrics-more',
      });
      more.onclick = () => {
        window.focus();
        more.close();
      };
    }
  }, [data, on]);
}

/** Shown once on turning it on: what they'll look like, and proof they're allowed. */
export function showDesktopSample() {
  new Notification('GitMetrics', {
    body: 'Notifications are on. News from the bell will show here while GitMetrics is in the background.',
    icon: '/icon-192.png',
    tag: 'gitmetrics-sample',
  });
}
