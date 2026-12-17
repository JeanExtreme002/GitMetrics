import { describe, expect, it } from 'vitest';
import type { MonitorNotification } from '../src/shared/types';
import { desktopText, pickNews } from '../src/web/lib/desktop-notifications';

const note = (id: string, at: string, more: Partial<MonitorNotification> = {}): MonitorNotification => ({
  id,
  login: 'ana',
  avatarUrl: '',
  kind: 'new-star',
  title: '',
  repo: 'acme/app',
  number: null,
  url: 'https://github.com/acme/app',
  detail: null,
  at,
  read: false,
  ...more,
});

describe('desktop notifications', () => {
  it('show only what is new: unread, not there at first, not shown by another tab, newest first', () => {
    const notifications = [
      note('old', '2026-12-01T10:00:00Z'),
      note('read', '2026-12-02T10:00:00Z', { read: true }),
      note('elsewhere', '2026-12-03T10:00:00Z'),
      note('a', '2026-12-04T10:00:00Z'),
      note('b', '2026-12-05T10:00:00Z'),
    ];
    const news = pickNews(notifications, new Set(['old']), new Set(['elsewhere']));
    expect(news.map((n) => n.id)).toEqual(['b', 'a']);
  });

  it('say where as the title and who did what as the body, as the bell does', () => {
    expect(desktopText(note('s', '2026-12-04T10:00:00Z'))).toEqual({
      title: 'acme/app',
      body: 'ana starred app',
    });
  });
});
