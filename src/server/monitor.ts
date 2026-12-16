import path from 'node:path';
import { MINE_KINDS, MONITOR_KINDS, REPO_MONITOR_KINDS } from '../shared/types.js';
import type {
  ActivityScope,
  MineKind,
  MineSettings,
  MonitorKind,
  MonitorNotification,
  MonitorResponse,
  RepoMonitorKind,
  Watched,
  WatchedRepo,
} from '../shared/types.js';
import type { GitHubClient } from './github.js';
import { qualifier } from './metrics/activity.js';
import { DEFAULT_MINE, MINE_QUERY, type PullState, type RawMinePull, buildFromMine } from './monitor-mine.js';
import {
  STARS_READ,
  type RepoFound,
  type RepoState,
  actionsKey,
  readRepos,
  repoKey,
} from './monitor-repos.js';
import { readJson, writePrivate } from './store.js';
import { mapLimit } from './util.js';

/*
 * Monitoring: what the people you watch do, found every minute while GitMetrics runs, and kept as
 * notifications. Pull requests and issues, pushes to pull requests included, come from GitHub's
 * search, many searches to a query, private repositories you can see included; new branches, tags
 * and releases from each one's public events, asked with an ETag, so an unchanged feed costs nothing.
 * Pushes don't come from the events: GitHub can take hours to show them there.
 */

/** Notifications kept, newest first. */
const MAX_NOTIFICATIONS = 200;
/** What was already told about, per person, so a thing found twice is told once. */
const MAX_SEEN = 400;
/**
 * Of that, what their public events told, kept apart: the feed read holds their latest 100 events,
 * so a branch or tag in it is still remembered however much else was told since.
 */
const MAX_SEEN_EVENTS = 200;
/** How far back each check looks past the last one: GitHub's search can be a few minutes late. */
const OVERLAP_MS = 15 * 60_000;
/**
 * How long before it's pushed a commit can have been made, and still be told: it carries the time
 * it was made, not pushed, and committing first and pushing later is common. Seen, it isn't told again.
 */
const PUSH_LAG_MS = 7 * 86_400_000;
/** The latest items each search reads: a minute rarely brings more. */
const PER_SEARCH = 5;
/** The latest reviews and comments read on each: more doubles what a check costs. */
const PER_ITEM = 10;
/**
 * Searches asked in one query. Each takes GitHub a third of a second or more, and a query has 10
 * seconds: past about 30 it fails whole. 12 answer in about 4, with room for busy people.
 */
const PER_QUERY = 12;

const SEARCHED: MonitorKind[] = [
  'pr-opened',
  'pr-pushed',
  'pr-merged',
  'pr-closed',
  'pr-reviewed',
  'pr-commented',
  'issue-opened',
  'issue-closed',
  'issue-commented',
];
const FROM_EVENTS: MonitorKind[] = ['created-ref', 'released'];

interface StoredMonitor {
  watched: Watched[];
  repos: WatchedRepo[];
  notifications: MonitorNotification[];
  /** What was told already, by person (their login) or repository (repo:owner/name). */
  seen: Record<string, string[]>;
  checkedAt: Record<string, string>;
  /** By person, for their events; and by repository (actions:owner/name), for its runs. */
  etags: Record<string, string>;
  /** What each repository's checks learnt, by repo:owner/name. */
  repoState: Record<string, RepoState>;
  /** What you're told about your pull requests: unset, everything. */
  mine?: MineSettings;
  /** What each of your open pull requests waited on the last time, by its link; unset before the first look. */
  mineState?: Record<string, PullState>;
  /** When your review was asked, as last seen, by each pull request asking it. */
  mineAsked?: Record<string, string>;
  /** The days a review asked of you could wait at the last look: changed, what then waits is learnt. */
  mineReviewDays?: number;
}

/** What was told about your pull requests, among what was seen: no login has a colon. */
const MINE_SEEN = 'mine:pulls';

const key = (login: string) => login.toLowerCase();
const isKind = (kind: unknown): kind is MonitorKind => (MONITOR_KINDS as readonly unknown[]).includes(kind);
const isRepoKind = (kind: unknown): kind is RepoMonitorKind =>
  (REPO_MONITOR_KINDS as readonly unknown[]).includes(kind);
const isMineKind = (kind: unknown): kind is MineKind => (MINE_KINDS as readonly unknown[]).includes(kind);
const sameRepo = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * When each kind now chosen was turned on, for those turned on after monitoring began: a kind
 * already on keeps its own, and one added now starts now. A kind on from the start needs none.
 */
function kindsSinceFor<K extends string>(
  kinds: K[],
  existing: { kinds: K[]; since: string; kindsSince?: Partial<Record<K, string>> } | undefined,
  now: Date,
): Partial<Record<K, string>> | undefined {
  if (!existing) return undefined;
  const since: Partial<Record<K, string>> = {};
  for (const kind of kinds) {
    if (!existing.kinds.includes(kind)) since[kind] = now.toISOString();
    else if (existing.kindsSince?.[kind]) since[kind] = existing.kindsSince[kind];
  }
  return Object.keys(since).length ? since : undefined;
}

/** From when a kind counts: when it was turned on, or else when monitoring began. */
const kindStart = <K extends string>(
  w: { since: string; kindsSince?: Partial<Record<K, string>> },
  kind: K,
) => Date.parse(w.kindsSince?.[kind] ?? w.since);

/**
 * Who you monitor and what they did, in ~/.gitmetrics/monitor/<you>.json: one file per GitHub
 * account, so signing in as another never shows what this one was told about its private
 * repositories, nor whom it monitors.
 */
export class MonitorStore {
  private readonly file: string;

  constructor(
    dir: string,
    /** Whose it is: their pull requests, and the reviews asked of them. */
    readonly viewer: string,
  ) {
    this.file = path.join(dir, 'monitor', `${viewer.toLowerCase()}.json`);
  }

  read(): StoredMonitor {
    const stored: StoredMonitor = {
      watched: [],
      repos: [],
      notifications: [],
      seen: {},
      checkedAt: {},
      etags: {},
      repoState: {},
      ...readJson<Partial<StoredMonitor>>(this.file, {}),
    };
    // A kind no longer offered is let go of, rather than shown as a choice that isn't there.
    return {
      ...stored,
      watched: stored.watched.map((w) => ({ ...w, kinds: w.kinds.filter(isKind) })),
      repos: stored.repos.map((r) => ({ ...r, kinds: r.kinds.filter(isRepoKind) })),
      notifications: stored.notifications.filter(
        (n) => isKind(n.kind) || isRepoKind(n.kind) || isMineKind(n.kind),
      ),
      mine: stored.mine ? { ...stored.mine, kinds: stored.mine.kinds.filter(isMineKind) } : undefined,
    };
  }

  write(value: StoredMonitor) {
    writePrivate(this.file, value);
  }

  view(): MonitorResponse {
    const { watched, repos, notifications, mine } = this.read();
    return {
      watched,
      repos,
      mine: mine ?? DEFAULT_MINE,
      notifications,
      unread: notifications.filter((n) => !n.read).length,
    };
  }

  /** Starts monitoring someone, or changes what for; with no kinds, stops. */
  watch(person: Omit<Watched, 'since'>, now = new Date()) {
    const stored = this.read();
    const existing = stored.watched.find((w) => key(w.login) === key(person.login));
    const others = stored.watched.filter((w) => key(w.login) !== key(person.login));
    if (!person.kinds.length) return this.unwatch(person.login);
    // Changing where starts over: what they did elsewhere before doesn't come in now.
    const sameScope = existing && JSON.stringify(existing.scope) === JSON.stringify(person.scope);
    const since = sameScope ? existing.since : now.toISOString();
    // A kind turned on now counts from now, not from when monitoring began.
    const kindsSince = kindsSinceFor(person.kinds, sameScope ? existing : undefined, now);
    this.write({
      ...stored,
      watched: [...others, { ...person, since, ...(kindsSince ? { kindsSince } : {}) }],
    });
  }

  unwatch(login: string) {
    const stored = this.read();
    const k = key(login);
    const without = <T>(record: Record<string, T>) =>
      Object.fromEntries(Object.entries(record).filter(([login]) => login !== k));
    this.write({
      ...stored,
      watched: stored.watched.filter((w) => key(w.login) !== k),
      seen: without(stored.seen),
      checkedAt: without(stored.checkedAt),
      etags: without(stored.etags),
    });
  }

  /** What you're told about your pull requests. */
  setMine(mine: MineSettings) {
    this.write({ ...this.read(), mine });
  }

  /** Starts monitoring a repository, or changes what for; with no kinds, stops. */
  watchRepo(repo: Omit<WatchedRepo, 'since'>, now = new Date()) {
    if (!repo.kinds.length) return this.unwatchRepo(repo.repo);
    const stored = this.read();
    const existing = stored.repos.find((r) => sameRepo(r.repo, repo.repo));
    const others = stored.repos.filter((r) => !sameRepo(r.repo, repo.repo));
    // A kind turned on now counts from now, not from when monitoring began.
    const kindsSince = kindsSinceFor(repo.kinds, existing, now);
    this.write({
      ...stored,
      repos: [
        ...others,
        { ...repo, since: existing?.since ?? now.toISOString(), ...(kindsSince ? { kindsSince } : {}) },
      ],
    });
  }

  unwatchRepo(repo: string) {
    const stored = this.read();
    const keys = new Set([repoKey(repo), actionsKey(repo)]);
    const without = <T>(record: Record<string, T>) =>
      Object.fromEntries(Object.entries(record).filter(([k]) => !keys.has(k)));
    this.write({
      ...stored,
      repos: stored.repos.filter((r) => !sameRepo(r.repo, repo)),
      seen: without(stored.seen),
      checkedAt: without(stored.checkedAt),
      etags: without(stored.etags),
      repoState: without(stored.repoState),
    });
  }

  /**
   * Marks read what was shown (`ids`), or everything: one found since the list was last read stays
   * new, so it isn't marked read before it was seen.
   */
  markRead(ids?: readonly string[]) {
    const stored = this.read();
    const shown = ids && new Set(ids);
    this.write({
      ...stored,
      notifications: stored.notifications.map((n) => (!shown || shown.has(n.id) ? { ...n, read: true } : n)),
    });
  }

  /** Clears what was shown (`ids`), or everything: one found since stays, as it was never seen. */
  clear(ids?: readonly string[]) {
    const stored = this.read();
    const shown = ids && new Set(ids);
    this.write({
      ...stored,
      notifications: shown ? stored.notifications.filter((n) => !shown.has(n.id)) : [],
    });
  }
}

// Finding what they did ----------------------------------------------------------------------------

/** A thing someone did, before it's a notification. */
export interface Found {
  login: string;
  kind: MonitorKind;
  title: string;
  repo: string;
  number: number | null;
  url: string;
  detail: string | null;
  at: string;
}

/** The search for one kind, for one person, since a moment, where they're watched. */
export function searchFor(kind: MonitorKind, login: string, since: string, scope: ActivityScope): string {
  const where = qualifier(scope);
  const at = since.slice(0, 19) + 'Z';
  const queries: Partial<Record<MonitorKind, string>> = {
    'pr-opened': `is:pr author:${login} created:>=${at}`,
    'pr-pushed': `is:pr author:${login} updated:>=${at}`,
    'pr-merged': `is:pr involves:${login} merged:>=${at}`,
    'pr-closed': `is:pr is:unmerged involves:${login} closed:>=${at}`,
    'pr-reviewed': `is:pr reviewed-by:${login} updated:>=${at}`,
    'pr-commented': `is:pr commenter:${login} updated:>=${at}`,
    'issue-opened': `is:issue author:${login} created:>=${at}`,
    'issue-closed': `is:issue involves:${login} closed:>=${at}`,
    'issue-commented': `is:issue commenter:${login} updated:>=${at}`,
  };
  return `${queries[kind]}${where} sort:updated-desc`;
}

const ITEM = `
  __typename
  ... on PullRequest {
    title number url createdAt mergedAt closedAt
    repository { nameWithOwner }
    author { login }
    mergedBy { login }
    reviews(last: ${PER_ITEM}) { nodes { author { login } state submittedAt url } }
    comments(last: ${PER_ITEM}) { nodes { author { login } createdAt url } }
    timelineItems(last: 1, itemTypes: [CLOSED_EVENT]) { nodes { ... on ClosedEvent { actor { login } createdAt } } }
  }
  ... on Issue {
    title number url createdAt closedAt
    repository { nameWithOwner }
    author { login }
    comments(last: ${PER_ITEM}) { nodes { author { login } createdAt url } }
    timelineItems(last: 1, itemTypes: [CLOSED_EVENT]) { nodes { ... on ClosedEvent { actor { login } createdAt } } }
  }`;

/** A pull request's latest commits and who wrote them: read only for pushes, which need them. */
const COMMITS = `
  ... on PullRequest {
    commits(last: 20) { nodes { commit { oid messageHeadline committedDate author { user { login } } } } }
  }`;

/** One query for every search: each under its own alias, s0, s1 and on. */
export function monitorQuery(searches: { q: string; kind: MonitorKind }[]): {
  query: string;
  variables: Record<string, string>;
} {
  const variables: Record<string, string> = {};
  const fields = searches.map(({ q, kind }, i) => {
    variables[`q${i}`] = q;
    const item = kind === 'pr-pushed' ? ITEM + COMMITS : ITEM;
    return `s${i}: search(query: $q${i}, type: ISSUE, first: ${PER_SEARCH}) { nodes { ${item} } }`;
  });
  const params = searches.map((_, i) => `$q${i}: String!`).join(', ');
  return { query: `query (${params}) { ${fields.join('\n')} }`, variables };
}

interface RawItem {
  __typename?: string;
  title?: string;
  number?: number;
  url?: string;
  createdAt?: string;
  mergedAt?: string | null;
  closedAt?: string | null;
  repository?: { nameWithOwner: string };
  author?: { login: string } | null;
  mergedBy?: { login: string } | null;
  reviews?: {
    nodes: { author: { login: string } | null; state: string; submittedAt: string; url: string }[];
  };
  comments?: { nodes: { author: { login: string } | null; createdAt: string; url: string }[] };
  timelineItems?: { nodes: { actor?: { login: string } | null; createdAt?: string }[] };
  commits?: {
    nodes: {
      commit: {
        oid: string;
        messageHeadline: string;
        committedDate: string;
        author: { user: { login: string } | null } | null;
      };
    }[];
  };
}

const REVIEW_STATE: Record<string, string> = {
  APPROVED: 'approved',
  CHANGES_REQUESTED: 'changes requested',
  COMMENTED: 'commented',
  DISMISSED: 'dismissed',
};

/**
 * What one search found someone doing, of its kind: by them, at its own moment. For pushes, each of
 * their commits to the pull request since `since`.
 */
export function buildFromSearch(
  kind: MonitorKind,
  login: string,
  items: (RawItem | null)[],
  since = '',
): Found[] {
  const me = (who: { login: string } | null | undefined) => who?.login.toLowerCase() === login.toLowerCase();
  // Reviews, comments and commits come with the item, older ones too: only those since the last look
  // count, or one already told would be told again once it's no longer remembered as seen.
  const from = since ? Date.parse(since) : -Infinity;
  const recent = (at: string) => Date.parse(at) >= from;
  const pushedRecently = (madeAt: string) => Date.parse(madeAt) >= from - PUSH_LAG_MS;
  const found: Found[] = [];
  for (const item of items) {
    // Null beside partial data, as for an organization the token isn't authorized for.
    if (!item?.url || !item.repository) continue;
    const base = {
      login,
      kind,
      title: item.title ?? '',
      repo: item.repository.nameWithOwner,
      number: item.number ?? null,
      detail: null,
    };
    if (kind === 'pr-opened' || kind === 'issue-opened') {
      if (me(item.author) && item.createdAt) found.push({ ...base, url: item.url, at: item.createdAt });
    } else if (kind === 'pr-merged') {
      if (me(item.mergedBy) && item.mergedAt) found.push({ ...base, url: item.url, at: item.mergedAt });
    } else if (kind === 'pr-closed' || kind === 'issue-closed') {
      const closed = item.timelineItems?.nodes[0];
      if (closed && me(closed.actor) && closed.createdAt)
        found.push({ ...base, url: item.url, at: closed.createdAt });
    } else if (kind === 'pr-pushed') {
      // Each commit of theirs pushed since the last look, as far as can be told from when it was made;
      // told together, per pull request, once it's known which are new (see newNotifications).
      for (const { commit } of item.commits?.nodes ?? []) {
        if (!me(commit.author?.user) || !pushedRecently(commit.committedDate)) continue;
        found.push({
          ...base,
          url: `${item.url}/commits/${commit.oid}`,
          detail: commit.messageHeadline,
          at: commit.committedDate,
        });
      }
    } else if (kind === 'pr-reviewed') {
      for (const review of item.reviews?.nodes ?? []) {
        if (!me(review.author) || review.state === 'PENDING' || !recent(review.submittedAt)) continue;
        found.push({
          ...base,
          url: review.url,
          detail: REVIEW_STATE[review.state] ?? null,
          at: review.submittedAt,
        });
      }
    } else if (kind === 'pr-commented' || kind === 'issue-commented') {
      for (const comment of item.comments?.nodes ?? []) {
        if (me(comment.author) && recent(comment.createdAt))
          found.push({ ...base, url: comment.url, at: comment.createdAt });
      }
    }
  }
  return found;
}

interface RawEvent {
  type: string;
  created_at: string;
  repo: { name: string };
  payload: {
    ref?: string | null;
    ref_type?: string;
    action?: string;
    release?: { name: string | null; tag_name: string; html_url: string };
  };
}

const inScope = (repo: string, scope: ActivityScope) =>
  scope.kind === 'all'
    ? true
    : scope.kind === 'repo'
      ? repo.toLowerCase() === scope.name.toLowerCase()
      : repo.toLowerCase().startsWith(`${scope.name.toLowerCase()}/`);

/** What someone's public events say they did to code: new branches and tags, and releases. */
export function buildFromEvents(login: string, events: RawEvent[], scope: ActivityScope): Found[] {
  const found: Found[] = [];
  for (const event of events) {
    const repo = event.repo.name;
    if (!inScope(repo, scope)) continue;
    const base = { login, repo, number: null, at: event.created_at };
    if (
      event.type === 'CreateEvent' &&
      (event.payload.ref_type === 'branch' || event.payload.ref_type === 'tag')
    ) {
      const ref = event.payload.ref ?? '';
      found.push({
        ...base,
        kind: 'created-ref',
        title: ref,
        url: `https://github.com/${repo}/tree/${encodeURIComponent(ref)}`,
        detail: event.payload.ref_type,
      });
    } else if (
      event.type === 'ReleaseEvent' &&
      event.payload.action === 'published' &&
      event.payload.release
    ) {
      const release = event.payload.release;
      found.push({
        ...base,
        kind: 'released',
        title: release.name || release.tag_name,
        url: release.html_url,
        detail: release.tag_name,
      });
    }
  }
  return found;
}

/**
 * Turns what was found into notifications: only of kinds asked for, since monitoring began, once.
 * New commits to a pull request are told as one push: how many, at the latest.
 */
export function newNotifications(
  person: Watched,
  found: Found[],
  seen: Set<string>,
): { notifications: MonitorNotification[]; seen: string[] } {
  const notifications: MonitorNotification[] = [];
  const pushes = new Map<string, Found[]>();
  for (const item of found) {
    if (!person.kinds.includes(item.kind) || Date.parse(item.at) < kindStart(person, item.kind)) continue;
    const id = `${item.kind}:${item.url}:${item.at}`;
    // Found again: told already, and remembered afresh, so what's still around is the last to go.
    if (seen.delete(id)) {
      seen.add(id);
      continue;
    }
    seen.add(id);
    if (item.kind === 'pr-pushed') {
      const pull = `${item.repo}#${item.number}`;
      pushes.set(pull, [...(pushes.get(pull) ?? []), item]);
    } else {
      notifications.push({ ...item, id, avatarUrl: person.avatarUrl, read: false });
    }
  }
  for (const commits of pushes.values()) {
    const latest = commits.reduce((a, b) => (Date.parse(b.at) > Date.parse(a.at) ? b : a));
    notifications.push({
      ...latest,
      id: `${latest.kind}:${latest.url}:${latest.at}`,
      detail: commits.length === 1 ? latest.detail : `${commits.length} commits`,
      avatarUrl: person.avatarUrl,
      read: false,
    });
  }
  const ids = [...seen];
  const fromEvents = (id: string) => FROM_EVENTS.some((kind) => id.startsWith(`${kind}:`));
  return {
    notifications,
    seen: [
      ...ids.filter((id) => !fromEvents(id)).slice(-MAX_SEEN),
      ...ids.filter(fromEvents).slice(-MAX_SEEN_EVENTS),
    ],
  };
}

/** Checks everyone and every repository monitored, once. */
export async function checkMonitored(gh: GitHubClient, store: MonitorStore, now = new Date()) {
  await checkPeople(gh, store, now);
  await checkRepos(gh, store, now);
  await checkMine(gh, store, now);
}

/**
 * Checks your pull requests and the reviews asked of you once. The first look only learns: what
 * they waited on, and the reviews already waiting, which were there before.
 */
async function checkMine(gh: GitHubClient, store: MonitorStore, now: Date) {
  const stored = store.read();
  const settings = stored.mine ?? DEFAULT_MINE;
  if (!settings.kinds.length) {
    // Off: what they waited on is forgotten, so turning it on again learns afresh rather than
    // telling, as news, what changed while it was off.
    if (stored.mineState) store.write({ ...stored, mineState: undefined });
    return;
  }
  // A search's nodes can be null beside the rest (an organization the token isn't authorized for):
  // those are left out.
  let data: {
    authored: { nodes: (RawMinePull | null)[] } | null;
    asked: { nodes: (RawMinePull | null)[] } | null;
  };
  try {
    data = await gh.graphql(MINE_QUERY, {});
  } catch {
    // Tried again in a minute.
    return;
  }
  if (!data.authored || !data.asked) return;
  const result = buildFromMine(
    store.viewer,
    {
      authored: data.authored.nodes.filter((p): p is RawMinePull => p != null),
      asked: data.asked.nodes.filter((p): p is RawMinePull => p != null),
    },
    stored.mineState,
    settings,
    now,
    stored.mineAsked,
  );
  const fresh = store.read();
  // Changed meanwhile: what was found is let go of, and found again next time as it is then.
  if (JSON.stringify(fresh.mine ?? DEFAULT_MINE) !== JSON.stringify(settings)) return;
  const seen = new Set(fresh.seen[MINE_SEEN] ?? []);
  const first = !fresh.mineState;
  // A shorter wait chosen: the reviews that now count were waiting already, and are learnt rather
  // than told at once; one that comes to wait after is told.
  const waitChanged = fresh.mineReviewDays !== undefined && fresh.mineReviewDays !== settings.reviewDays;
  const notifications: MonitorNotification[] = [];
  // Each found is remembered, of a kind that's off too: turned on later, what was already so (a
  // review already waiting) isn't told all at once.
  for (const item of result.found) {
    if (seen.delete(item.id)) {
      seen.add(item.id);
      continue;
    }
    seen.add(item.id);
    if (first || !settings.kinds.includes(item.kind)) continue;
    if (waitChanged && item.kind === 'review-waiting') continue;
    notifications.push({ ...item, read: false });
  }
  const all = [...notifications, ...fresh.notifications].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  store.write({
    ...fresh,
    notifications: all.slice(0, MAX_NOTIFICATIONS),
    seen: { ...fresh.seen, [MINE_SEEN]: [...seen].slice(-MAX_SEEN) },
    mineState: result.state,
    mineAsked: result.asked,
    mineReviewDays: settings.reviewDays,
  });
}

/** Checks everyone monitored once: their searches in a few queries, and the events of those who need them. */
async function checkPeople(gh: GitHubClient, store: MonitorStore, now: Date) {
  const stored = store.read();
  if (!stored.watched.length) return;
  // What each person was checked for: changed or stopped meanwhile, what was found is let go of.
  const asked = (w: Watched) => JSON.stringify([w.scope, w.kinds, w.since, w.kindsSince]);
  const checkedFor = new Map(stored.watched.map((w) => [key(w.login), asked(w)]));
  const sinceFor = (w: Watched) => {
    const checked = stored.checkedAt[key(w.login)];
    const from = checked ? Date.parse(checked) - OVERLAP_MS : Date.parse(w.since);
    return new Date(Math.max(from, Date.parse(w.since))).toISOString();
  };

  // Pull requests and issues: every person's searches, in one query.
  const searches: { login: string; kind: MonitorKind; q: string; since: string }[] = [];
  for (const w of stored.watched) {
    const since = sinceFor(w);
    for (const kind of w.kinds.filter((k) => SEARCHED.includes(k))) {
      searches.push({ login: w.login, kind, q: searchFor(kind, w.login, since, w.scope), since });
    }
  }
  const found = new Map<string, Found[]>();
  const add = (login: string, items: Found[]) =>
    found.set(key(login), [...(found.get(key(login)) ?? []), ...items]);
  // In parts GitHub answers in time, a few at once; a part that fails leaves its people unchecked.
  const unsearched = new Set<string>();
  const parts = Array.from({ length: Math.ceil(searches.length / PER_QUERY) }, (_, i) =>
    searches.slice(i * PER_QUERY, (i + 1) * PER_QUERY),
  );
  await mapLimit(parts, 3, async (part) => {
    try {
      const { query, variables } = monitorQuery(part);
      const data = await gh.graphql<Record<string, { nodes: RawItem[] } | null>>(query, variables);
      part.forEach((s, i) => {
        const result = data[`s${i}`];
        // A search GitHub failed comes back empty beside the others: asked again next time.
        if (!result) unsearched.add(key(s.login));
        add(s.login, buildFromSearch(s.kind, s.login, result?.nodes ?? [], s.since));
      });
    } catch {
      // Tried again in a minute; until then, these people aren't marked checked.
      for (const s of part) unsearched.add(key(s.login));
    }
  });

  // Code: each person's public events, unless unchanged since last time.
  const etags: Record<string, string> = {};
  const eventsRead = new Set<string>();
  await mapLimit(
    stored.watched.filter((w) => w.kinds.some((k) => FROM_EVENTS.includes(k))),
    4,
    async (w) => {
      try {
        const page = await gh.request<RawEvent[]>(`/users/${w.login}/events/public`, {
          query: { per_page: 100 },
          etag: stored.etags[key(w.login)],
        });
        if (page.etag) etags[key(w.login)] = page.etag;
        if (page.status !== 304) add(w.login, buildFromEvents(w.login, page.data ?? [], w.scope));
        eventsRead.add(key(w.login));
      } catch {
        // Tried again in a minute.
      }
    },
  );

  // Kept as notifications, newest first; and each person marked checked as far as they were read.
  const fresh = store.read();
  let notifications = fresh.notifications;
  const seen = { ...fresh.seen };
  const checkedAt = { ...fresh.checkedAt };
  const freshEtags = { ...fresh.etags };
  const same = (w: Watched) => checkedFor.get(key(w.login)) === asked(w);
  for (const w of fresh.watched) {
    const etag = etags[key(w.login)];
    if (etag && same(w)) freshEtags[key(w.login)] = etag;
  }
  for (const w of fresh.watched) {
    if (!same(w)) continue;
    const k = key(w.login);
    const result = newNotifications(w, found.get(k) ?? [], new Set(seen[k] ?? []));
    seen[k] = result.seen;
    notifications = [...result.notifications, ...notifications];
    const needsEvents = w.kinds.some((kind) => FROM_EVENTS.includes(kind));
    if (!unsearched.has(k) && (!needsEvents || eventsRead.has(k))) checkedAt[k] = now.toISOString();
  }
  // By the moment, not the text: GitHub may write a time with its offset rather than in UTC.
  notifications.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  store.write({
    ...fresh,
    notifications: notifications.slice(0, MAX_NOTIFICATIONS),
    seen,
    checkedAt,
    etags: freshEtags,
  });
}

/** New stars told one by one up to this many in a check; more, as one: the latest, and how many others. */
const STARS_ONE_BY_ONE = 3;

/**
 * Turns what was found for a repository into notifications: only of kinds asked for, since
 * monitoring began, once; each with who did it, or else the repository's owner, pictured. Many new
 * stars at once are told together.
 */
/** What a repository's monitor leaves out when you did it yourself: you know already. */
const YOURS: RepoMonitorKind[] = ['new-star', 'repo-issue', 'repo-release', 'first-contribution'];

export function newRepoNotifications(
  watched: WatchedRepo,
  found: RepoFound[],
  seen: Set<string>,
  /** Who you are: your own issues, releases and stars aren't told to you. */
  viewer = '',
): { notifications: MonitorNotification[]; seen: string[] } {
  const notifications: MonitorNotification[] = [];
  const stars: MonitorNotification[] = [];
  for (const item of found) {
    if (!watched.kinds.includes(item.kind) || Date.parse(item.at) < kindStart(watched, item.kind)) continue;
    if (viewer && YOURS.includes(item.kind) && item.login.toLowerCase() === viewer.toLowerCase()) continue;
    const id = item.id ?? `${item.kind}:${item.url}:${item.at}`;
    if (seen.delete(id)) {
      seen.add(id);
      continue;
    }
    seen.add(id);
    const notification: MonitorNotification = {
      id,
      login: item.login,
      avatarUrl: item.avatarUrl || watched.avatarUrl,
      kind: item.kind,
      title: item.title,
      repo: watched.repo,
      number: item.number,
      url: item.url,
      detail: item.detail,
      at: item.at,
      read: false,
    };
    (item.kind === 'new-star' ? stars : notifications).push(notification);
  }
  if (stars.length > STARS_ONE_BY_ONE) {
    const latest = stars.reduce((a, b) => (Date.parse(b.at) > Date.parse(a.at) ? b : a));
    const others = stars.length - 1;
    // Every star read is new: there may be more before them.
    const more = stars.length >= STARS_READ ? '+' : '';
    notifications.push({
      ...latest,
      url: `https://github.com/${watched.repo}/stargazers`,
      detail: `and ${others.toLocaleString('en-US')}${more} others`,
    });
  } else {
    notifications.push(...stars);
  }
  return { notifications, seen: [...seen].slice(-MAX_SEEN) };
}

/** Checks every repository monitored once, keeping what each told and learnt. */
async function checkRepos(gh: GitHubClient, store: MonitorStore, now: Date) {
  const stored = store.read();
  if (!stored.repos.length) return;
  const asked = (r: WatchedRepo) => JSON.stringify([r.kinds, r.labels, r.since, r.kindsSince]);
  const checkedFor = new Map(stored.repos.map((r) => [repoKey(r.repo), asked(r)]));
  const sinceFor = (r: WatchedRepo) => {
    const checked = stored.checkedAt[repoKey(r.repo)];
    const from = checked ? Date.parse(checked) - OVERLAP_MS : Date.parse(r.since);
    return new Date(Math.max(from, Date.parse(r.since))).toISOString();
  };
  const checks = await readRepos(
    gh,
    stored.repos.map((r) => ({
      watched: r,
      since: sinceFor(r),
      state: stored.repoState[repoKey(r.repo)] ?? {},
      etag: stored.etags[actionsKey(r.repo)],
    })),
    now,
  );

  // Kept as notifications, newest first; what was learnt kept for those unchanged meanwhile.
  const fresh = store.read();
  let notifications = fresh.notifications;
  const seen = { ...fresh.seen };
  const checkedAt = { ...fresh.checkedAt };
  const etags = { ...fresh.etags };
  const repoState = { ...fresh.repoState };
  for (const r of fresh.repos) {
    const k = repoKey(r.repo);
    const check = checks.get(k);
    if (!check || checkedFor.get(k) !== asked(r)) continue;
    const result = newRepoNotifications(r, check.found, new Set(seen[k] ?? []), store.viewer);
    seen[k] = result.seen;
    notifications = [...result.notifications, ...notifications];
    repoState[k] = check.state;
    if (check.etag) etags[actionsKey(r.repo)] = check.etag;
    // Its runs' ETag goes with what they taught: asked again, they're read whole and learnt.
    if (!r.kinds.includes('actions-failed')) delete etags[actionsKey(r.repo)];
    // Read whole: checked now. A search that came back full: read as far as its last, so the next
    // window starts there.
    if (check.complete)
      checkedAt[k] = check.searchedTo
        ? new Date(Math.min(now.getTime(), Date.parse(check.searchedTo) + OVERLAP_MS)).toISOString()
        : now.toISOString();
  }
  // Renamed or moved: known by its new name from now on, with all it knew, so its searches find it.
  let repos = fresh.repos;
  for (const r of fresh.repos) {
    const to = checks.get(repoKey(r.repo))?.renamed;
    if (!to || checkedFor.get(repoKey(r.repo)) !== asked(r)) continue;
    // Monitored by its new name already: the old one goes.
    const taken = repos.some((x) => sameRepo(x.repo, to));
    repos = taken ? repos.filter((x) => x !== r) : repos.map((x) => (x === r ? { ...x, repo: to } : x));
    const move = <T>(record: Record<string, T>, from: string, into: string) => {
      const kept = record[from];
      delete record[from];
      if (kept !== undefined && !taken) record[into] = kept;
    };
    // What was told is kept by ids that hold its name (and links holding it): said with the new one,
    // so nothing is told again.
    const old = new RegExp(r.repo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
    const renamed = (id: string) => id.replace(old, (m) => (m === m.toLowerCase() ? to.toLowerCase() : to));
    if (seen[repoKey(r.repo)]) seen[repoKey(r.repo)] = seen[repoKey(r.repo)]!.map(renamed);
    move(seen, repoKey(r.repo), repoKey(to));
    move(checkedAt, repoKey(r.repo), repoKey(to));
    move(repoState, repoKey(r.repo), repoKey(to));
    move(etags, actionsKey(r.repo), actionsKey(to));
  }
  notifications.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  store.write({
    ...fresh,
    repos,
    notifications: notifications.slice(0, MAX_NOTIFICATIONS),
    seen,
    checkedAt,
    etags,
    repoState,
  });
}
