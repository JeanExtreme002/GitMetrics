import type { RepoMonitorKind, WatchedRepo } from '../shared/types.js';
import type { GitHubClient } from './github.js';
import { mapLimit } from './util.js';

/*
 * Monitoring a repository: who stars it, and what GitHub tells no one about (a burst of stars or of
 * views, a new site sending visitors) and what comes into it (a first-time contributor's pull
 * request, new issues, releases, Actions starting to fail on its default branch). Checked with the
 * people you monitor, every minute while GitMetrics runs; its traffic, which GitHub updates slowly
 * and shows only to those who can push, once an hour.
 */

/** The newest stars read, with when each was given: GitHub's most in one page. */
export const STARS_READ = 100;
/** A burst: at least this many in a day, and this many times what's usual. */
const BURST_STARS = 10;
const BURST_VIEWS = 50;
const BURST_TIMES = 4;
/** A new site worth telling: at least this many views from it in GitHub's two weeks. */
const REFERRER_VIEWS = 10;
/** Sites remembered as known: GitHub lists ten at a time, which come and go. */
const MAX_REFERRERS = 100;
/** How often traffic is read: GitHub updates it every hour or so. */
const TRAFFIC_EVERY_MS = 60 * 60_000;
/** The newest releases each check reads: a minute rarely brings more. */
const PER_SEARCH = 10;
/**
 * Pull requests and issues read per check, oldest first since the last: a page that comes back
 * full is read on from its last the next time, so a busy window (a bot, GitMetrics closed for a
 * day) is read whole, a page at a time.
 */
export const PER_WINDOW = 50;
/** Repositories asked of GitHub in one query. */
const PER_QUERY = 8;

const DAY_MS = 86_400_000;

/** What's kept between checks for a repository, beyond what was told. */
export interface RepoState {
  /** The sites known to send it visitors: only one not among them is new. */
  referrers?: string[];
  /** When its traffic was last read. */
  trafficAt?: string;
  /**
   * Each workflow on its default branch, by id: its latest run read, and whether it was failing
   * then (null after one that neither passed nor failed, as cancelled). Only a workflow known not to
   * be failing that fails is told: the runs read are a window, which a long failure outlasts.
   */
  workflows?: Record<string, { run: number; attempt?: number; failing: boolean | null }>;
}

/** Something that happened to a repository, before it's a notification. */
export interface RepoFound {
  kind: RepoMonitorKind;
  /** Told once by this: by default its kind, link and moment. */
  id?: string;
  /** Who did it, when someone did, with their picture. */
  login: string;
  avatarUrl?: string;
  title: string;
  number: number | null;
  url: string;
  detail: string | null;
  at: string;
}

export const repoKey = (repo: string) => `repo:${repo.toLowerCase()}`;
export const actionsKey = (repo: string) => `actions:${repo.toLowerCase()}`;

const utcDay = (at: Date) => at.toISOString().slice(0, 10);
const count = (n: number) => n.toLocaleString('en-US');

/**
 * Whether its latest stars (when each was given, up to the newest 100) make a burst: how many in
 * the last day, against how many a day it got before. What's usual comes from the stars before the
 * last day among those read, or, when they're too few to say (a small repository, or a burst of
 * 100 or more), from all its stars since it was made.
 */
export function starBurst(
  starredAt: string[],
  total: number,
  createdAt: string,
  now: Date,
): { count: number; more: boolean; usual: number } | null {
  const dayAgo = now.getTime() - DAY_MS;
  const times = starredAt.map(Date.parse).filter(Number.isFinite);
  const recent = times.filter((t) => t >= dayAgo).length;
  const older = times.filter((t) => t < dayAgo);
  let usual: number;
  if (total > times.length && older.length >= 5) {
    usual = older.length / Math.max(1, (dayAgo - Math.min(...older)) / DAY_MS);
  } else {
    usual = Math.max(0, total - recent) / Math.max(1, (dayAgo - Date.parse(createdAt)) / DAY_MS);
  }
  if (recent < BURST_STARS || recent < BURST_TIMES * usual) return null;
  // Every one of the newest it reads came in the last day: there may be more than that.
  return { count: recent, more: times.length >= STARS_READ && recent === times.length, usual };
}

/**
 * Which of its latest two days of views (GitHub's, by UTC day: today, and the one that just
 * ended) are a burst against the days before each: the median, so one busy day before doesn't hide
 * it. Needs a week before it to say. Each day is told once, by its id.
 */
export function viewsBursts(
  days: { timestamp: string; count: number }[],
): { day: string; count: number; usual: number }[] {
  const sorted = [...days].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  const bursts: { day: string; count: number; usual: number }[] = [];
  // Today, as far as it's gone, and the day before, now whole: a day that ended between two
  // hourly reads is weighed once more, finished. Each against the days before it.
  for (const i of [sorted.length - 2, sorted.length - 1]) {
    const day = sorted[i];
    const before = sorted.slice(0, Math.max(0, i)).map((d) => d.count);
    if (!day || before.length < 7) continue;
    const ordered = [...before].sort((a, b) => a - b);
    const mid = Math.floor(ordered.length / 2);
    const usual = ordered.length % 2 ? ordered[mid]! : (ordered[mid - 1]! + ordered[mid]!) / 2;
    if (day.count < BURST_VIEWS || day.count < BURST_TIMES * usual) continue;
    bursts.push({ day: day.timestamp.slice(0, 10), count: day.count, usual });
  }
  return bursts;
}

/**
 * The sites sending visitors that weren't known, with enough views to tell; and those known now.
 * The first time, every site is only learnt: what sent visitors before monitoring began isn't news.
 */
export function newReferrers(
  known: string[] | undefined,
  referrers: { referrer: string; count: number }[],
): { fresh: { referrer: string; count: number }[]; known: string[] } {
  const was = new Set((known ?? []).map((r) => r.toLowerCase()));
  // Only a site with enough views counts: one with fewer isn't learnt, so it's told once it grows.
  const counted = referrers.filter((r) => r.count >= REFERRER_VIEWS);
  const fresh = known ? counted.filter((r) => !was.has(r.referrer.toLowerCase())) : [];
  // Each one counted is known from now on, the newest last, so the oldest go first.
  const all = [
    ...(known ?? []).filter((r) => !counted.some((x) => x.referrer.toLowerCase() === r.toLowerCase())),
  ];
  for (const r of counted) all.push(r.referrer);
  return { fresh, known: all.slice(-MAX_REFERRERS) };
}

/** The searches for a repository's pull requests and issues since a moment, as GitHub writes them. */
export function repoSearches(watched: WatchedRepo, since: string): { pulls?: string; issues?: string } {
  const at = since.slice(0, 19) + 'Z';
  const labels = watched.labels.length
    ? ` label:${watched.labels.map((l) => JSON.stringify(l)).join(',')}`
    : '';
  return {
    ...(watched.kinds.includes('first-contribution')
      ? { pulls: `is:pr repo:${watched.repo} created:>=${at} sort:created-asc` }
      : {}),
    // With labels, those updated since: a label put on later is an update, and when it was put on is
    // what counts (buildFromRepo). Without, those opened since.
    ...(watched.kinds.includes('repo-issue')
      ? {
          issues: watched.labels.length
            ? `is:issue repo:${watched.repo} updated:>=${at}${labels} sort:updated-asc`
            : `is:issue repo:${watched.repo} created:>=${at} sort:created-asc`,
        }
      : {}),
  };
}

const PULL = `... on PullRequest { title number url createdAt authorAssociation author { login avatarUrl } }`;
const ISSUE = `... on Issue { title number url createdAt updatedAt author { login avatarUrl } labels(first: 5) { nodes { name } } }`;
/** With labels chosen: when each was put on, as triage puts them on after an issue is opened. */
const LABELLED_ISSUE = `... on Issue { title number url createdAt updatedAt author { login avatarUrl } labels(first: 5) { nodes { name } }
  timelineItems(last: 10, itemTypes: [LABELED_EVENT]) { nodes { ... on LabeledEvent { createdAt label { name } } } } }`;

/**
 * One query for several repositories: each one's stars, default branch and releases under r0, r1
 * and on, and its searches under p0 and i0, p1 and i1, and on; only what its kinds need.
 */
export function repoQuery(part: { watched: WatchedRepo; since: string }[]): {
  query: string;
  variables: Record<string, string>;
} {
  const variables: Record<string, string> = {};
  const params: string[] = [];
  const fields: string[] = [];
  part.forEach(({ watched, since }, i) => {
    const [owner = '', name = ''] = watched.repo.split('/');
    variables[`o${i}`] = owner;
    variables[`n${i}`] = name;
    params.push(`$o${i}: String!`, `$n${i}: String!`);
    const has = (kind: RepoMonitorKind) => watched.kinds.includes(kind);
    const repoFields = [
      'nameWithOwner stargazerCount createdAt',
      has('new-star') || has('stars-burst')
        ? `stargazers(last: ${STARS_READ}, orderBy: { field: STARRED_AT, direction: ASC }) { edges { starredAt node { login avatarUrl } } }`
        : '',
      has('actions-failed') ? 'defaultBranchRef { name }' : '',
      has('repo-release')
        ? `releases(first: ${PER_SEARCH}, orderBy: { field: CREATED_AT, direction: DESC }) { nodes { name tagName url publishedAt isDraft author { login avatarUrl } } }`
        : '',
    ].filter(Boolean);
    fields.push(`r${i}: repository(owner: $o${i}, name: $n${i}) { ${repoFields.join(' ')} }`);
    const searches = repoSearches(watched, since);
    for (const [alias, q, item] of [
      ['p', searches.pulls, PULL],
      ['i', searches.issues, watched.labels.length ? LABELLED_ISSUE : ISSUE],
    ] as const) {
      if (!q) continue;
      variables[`${alias}${i}q`] = q;
      params.push(`$${alias}${i}q: String!`);
      fields.push(
        `${alias}${i}: search(query: $${alias}${i}q, type: ISSUE, first: ${PER_WINDOW}) { nodes { ${item} } }`,
      );
    }
  });
  return { query: `query (${params.join(', ')}) { ${fields.join('\n')} }`, variables };
}

interface Author {
  login: string;
  avatarUrl: string;
}

export interface RawRepoState {
  /** Its name now: renamed or moved, GitHub still finds it by the old one, but search doesn't. */
  nameWithOwner?: string;
  stargazerCount?: number;
  createdAt?: string;
  stargazers?: { edges: { starredAt: string; node?: Author | null }[] };
  defaultBranchRef?: { name: string } | null;
  releases?: {
    nodes: {
      name: string | null;
      tagName: string;
      url: string;
      publishedAt: string | null;
      isDraft: boolean;
      author: Author | null;
    }[];
  };
}

export interface RawRepoItem {
  title?: string;
  number?: number;
  url?: string;
  createdAt?: string;
  updatedAt?: string;
  /** With labels chosen: when each was put on. */
  timelineItems?: { nodes: ({ createdAt?: string; label?: { name: string } } | null)[] };
  authorAssociation?: string;
  author?: Author | null;
  labels?: { nodes: { name: string }[] };
}

/** First-timers, as GitHub tells them: new to this repository, or to GitHub altogether. */
const FIRST_TIME = new Set(['FIRST_TIME_CONTRIBUTOR', 'FIRST_TIMER']);

/** What one repository's answer says came in: releases, first-time contributors' pull requests, issues. */
export function buildFromRepo(
  raw: {
    repo: RawRepoState | null;
    pulls: RawRepoItem[];
    issues: RawRepoItem[];
  },
  /** The labels chosen, and the window's start: an issue counts from when one was put on. */
  window: { labels: string[]; since: string } = { labels: [], since: '' },
): RepoFound[] {
  const found: RepoFound[] = [];
  for (const release of raw.repo?.releases?.nodes ?? []) {
    if (!release || release.isDraft || !release.publishedAt) continue;
    found.push({
      kind: 'repo-release',
      login: release.author?.login ?? '',
      avatarUrl: release.author?.avatarUrl,
      title: release.name || release.tagName,
      number: null,
      url: release.url,
      detail: release.name && release.name !== release.tagName ? release.tagName : null,
      at: release.publishedAt,
    });
  }
  for (const pull of raw.pulls) {
    if (!pull.url || !pull.createdAt || !FIRST_TIME.has(pull.authorAssociation ?? '')) continue;
    found.push({
      kind: 'first-contribution',
      login: pull.author?.login ?? '',
      avatarUrl: pull.author?.avatarUrl,
      title: pull.title ?? '',
      number: pull.number ?? null,
      url: pull.url,
      detail: null,
      at: pull.createdAt,
    });
  }
  const chosen = new Set(window.labels.map((l) => l.toLowerCase()));
  for (const issue of raw.issues) {
    if (!issue.url || !issue.createdAt) continue;
    const labels = (issue.labels?.nodes ?? []).map((l) => l.name);
    // With labels: from when one chosen was last put on (or, put on as it was opened, its opening);
    // an issue labelled long ago and only commented on since is no news.
    let at = issue.createdAt;
    if (chosen.size) {
      const put = (issue.timelineItems?.nodes ?? [])
        .filter((e) => e?.createdAt && chosen.has(e.label?.name.toLowerCase() ?? ''))
        .map((e) => e!.createdAt!)
        .sort();
      at = put.at(-1) ?? issue.createdAt;
      if (window.since && Date.parse(at) < Date.parse(window.since)) continue;
    }
    found.push({
      kind: 'repo-issue',
      // Once per issue, however its labels come and go.
      id: `repo-issue:${issue.url}`,
      login: issue.author?.login ?? '',
      avatarUrl: issue.author?.avatarUrl,
      title: issue.title ?? '',
      number: issue.number ?? null,
      url: issue.url,
      detail: labels.length ? labels.join(', ') : null,
      at,
    });
  }
  return found;
}

/**
 * Its latest stars: each one given (who, and when, so only those since monitoring began are told),
 * and a burst, if it's in one.
 */
export function buildFromStars(watched: WatchedRepo, raw: RawRepoState | null, now: Date): RepoFound[] {
  const total = raw?.stargazerCount;
  if (total == null) return [];
  const found: RepoFound[] = [];
  const stargazers = `https://github.com/${watched.repo}/stargazers`;
  const at = now.toISOString();
  if (watched.kinds.includes('new-star')) {
    for (const edge of raw?.stargazers?.edges ?? []) {
      if (!edge.node?.login) continue;
      found.push({
        kind: 'new-star',
        // Once per person: starred again after taking it back, it isn't news.
        id: `new-star:${watched.repo.toLowerCase()}:${edge.node.login.toLowerCase()}`,
        login: edge.node.login,
        avatarUrl: edge.node.avatarUrl,
        title: '',
        number: null,
        url: `https://github.com/${edge.node.login}`,
        detail: null,
        at: edge.starredAt,
      });
    }
  }
  const burst =
    watched.kinds.includes('stars-burst') && raw?.stargazers && raw.createdAt
      ? starBurst(
          raw.stargazers.edges.map((e) => e.starredAt),
          total,
          raw.createdAt,
          now,
        )
      : null;
  if (burst) {
    found.push({
      kind: 'stars-burst',
      // Once a day at most, however long it lasts.
      id: `stars-burst:${watched.repo.toLowerCase()}:${utcDay(now)}`,
      login: '',
      title: `${count(burst.count)}${burst.more ? '+' : ''} stars in a day`,
      number: null,
      url: stargazers,
      detail: `usually ${usualText(burst.usual)} a day`,
      at,
    });
  }
  return found;
}

/** What's usual, as said: under one, "less than one". */
const usualText = (usual: number) => (usual < 1 ? 'less than one' : `about ${count(Math.round(usual))}`);

/** Its traffic, read: a burst of views, and new sites sending visitors. */
export function buildFromTraffic(
  watched: WatchedRepo,
  views: { timestamp: string; count: number }[] | null,
  referrers: { referrer: string; count: number }[] | null,
  state: RepoState,
  now: Date,
): { found: RepoFound[]; referrers?: string[] } {
  const found: RepoFound[] = [];
  const traffic = `https://github.com/${watched.repo}/graphs/traffic`;
  const at = now.toISOString();
  const bursts = views && watched.kinds.includes('views-burst') ? viewsBursts(views) : [];
  for (const burst of bursts) {
    found.push({
      kind: 'views-burst',
      id: `views-burst:${watched.repo.toLowerCase()}:${burst.day}`,
      login: '',
      title: `${count(burst.count)} views in a day`,
      number: null,
      url: traffic,
      detail: `usually ${usualText(burst.usual)} a day`,
      at,
    });
  }
  if (!referrers || !watched.kinds.includes('new-referrer')) return { found };
  const sites = newReferrers(state.referrers, referrers);
  for (const site of sites.fresh) {
    found.push({
      kind: 'new-referrer',
      id: `new-referrer:${watched.repo.toLowerCase()}:${site.referrer.toLowerCase()}`,
      login: '',
      title: site.referrer,
      number: null,
      url: traffic,
      detail: `${count(site.count)} views`,
      at,
    });
  }
  return { found, referrers: sites.known };
}

/** A run's conclusions that are a failure. */
const FAILED = new Set(['failure', 'timed_out', 'startup_failure']);

export interface RawRun {
  id: number;
  /** Run again, a run keeps its id and counts its attempts. */
  run_attempt?: number;
  /** When its latest attempt started. */
  run_started_at?: string;
  name: string | null;
  html_url: string;
  workflow_id: number;
  conclusion: string | null;
  head_branch: string | null;
  updated_at: string;
  created_at: string;
  actor?: { login: string; avatar_url: string } | null;
  head_commit?: { message: string } | null;
}

/**
 * Its default branch's runs (newest first, as GitHub lists them), against what each workflow was
 * the last time: a workflow is told when it starts failing, once, however many failed runs follow.
 * One seen for the first time is only learnt, from its latest run.
 */
export function buildFromRuns(
  runs: RawRun[],
  known: RepoState['workflows'],
): { found: RepoFound[]; workflows: NonNullable<RepoState['workflows']> } {
  const found: RepoFound[] = [];
  const workflows = { ...known };
  // Failing: failed, timed out or couldn't start. Passing: succeeded. Anything else (cancelled,
  // skipped, waiting for approval) says neither.
  const verdict = (run: RawRun) =>
    FAILED.has(run.conclusion ?? '') ? true : run.conclusion === 'success' ? false : null;
  // Oldest first, so each run is weighed against the one before it.
  for (const run of [...runs].sort((a, b) => a.id - b.id)) {
    const id = String(run.workflow_id);
    // First seen now: learnt below, from its latest run.
    if (!known?.[id]) continue;
    const was = workflows[id];
    const attempt = run.run_attempt ?? 1;
    // Read already: an older run, or this one at an attempt already read. A run again is newer.
    if (was && (run.id < was.run || (run.id === was.run && attempt <= (was.attempt ?? 1)))) continue;
    const failing = verdict(run);
    workflows[id] = { run: run.id, attempt, failing: failing ?? was?.failing ?? null };
    if (!was || failing !== true || was.failing !== false) continue;
    const commit = run.head_commit?.message.split('\n')[0];
    found.push({
      kind: 'actions-failed',
      // Each attempt its own: run again, failing after passing is news again.
      id: `actions-failed:${run.html_url}:${attempt}`,
      login: run.actor?.login ?? '',
      avatarUrl: run.actor?.avatar_url,
      title: run.name ?? 'A workflow',
      number: null,
      url: run.html_url,
      detail: [run.head_branch, commit].filter(Boolean).join(' · ') || null,
      // A run run again keeps its creation: its attempt counts from when it started.
      at: run.run_started_at ?? run.updated_at ?? run.created_at,
    });
  }
  // A workflow first seen now: learnt from its latest run alone, whatever came before it.
  for (const run of runs) {
    const id = String(run.workflow_id);
    if (known?.[id]) continue;
    const latest = runs.filter((r) => r.workflow_id === run.workflow_id).sort((a, b) => b.id - a.id)[0]!;
    workflows[id] = { run: latest.id, attempt: latest.run_attempt ?? 1, failing: verdict(latest) };
  }
  return { found, workflows };
}

/** What a check found for each repository, and what it learnt of it. */
export interface RepoCheck {
  found: RepoFound[];
  state: RepoState;
  /**
   * Whether its searches read their whole window: if not, it isn't marked checked, so the window is
   * read again. Only the searches use it: runs and traffic keep their own state, and failing to
   * read them (no access to Actions, say) mustn't hold new pull requests and issues back.
   */
  complete: boolean;
  /** Its runs' ETag, when they were read. */
  etag?: string;
  /** Its name now, when it was renamed or moved: searched for by that from then on. */
  renamed?: string;
  /**
   * When a search came back full: the moment of the last thing it read, as far as it got. The next
   * check reads on from there rather than from now.
   */
  searchedTo?: string;
}

/**
 * Reads every repository monitored once: stars, releases and searches in a few queries, runs with
 * their ETag, and traffic when it's an hour old.
 */
export async function readRepos(
  gh: GitHubClient,
  repos: { watched: WatchedRepo; since: string; state: RepoState; etag?: string }[],
  now: Date,
): Promise<Map<string, RepoCheck>> {
  const checks = new Map<string, RepoCheck>();
  for (const r of repos) {
    const state = { ...r.state };
    // What a kind that's off had learnt is forgotten, so turned on again it learns afresh rather
    // than telling at once what came meanwhile.
    if (!r.watched.kinds.includes('new-referrer')) delete state.referrers;
    if (!r.watched.kinds.includes('actions-failed')) delete state.workflows;
    checks.set(repoKey(r.watched.repo), { found: [], state, complete: true });
  }
  const parts = Array.from({ length: Math.ceil(repos.length / PER_QUERY) }, (_, i) =>
    repos.slice(i * PER_QUERY, (i + 1) * PER_QUERY),
  );
  const branches = new Map<string, string>();

  await mapLimit(parts, 3, async (part) => {
    try {
      const { query, variables } = repoQuery(part);
      const data = await gh.graphql<Record<string, unknown>>(query, variables);
      part.forEach((r, i) => {
        const check = checks.get(repoKey(r.watched.repo))!;
        const raw = (data[`r${i}`] ?? null) as RawRepoState | null;
        // Gone, or out of reach now: asked again next time.
        if (!raw) {
          check.complete = false;
          return;
        }
        const searches = repoSearches(r.watched, r.since);
        // A search GitHub failed comes back empty beside the others: the repository isn't marked
        // checked, so the window it missed is read again next time.
        if ((searches.pulls && !data[`p${i}`]) || (searches.issues && !data[`i${i}`])) check.complete = false;
        const nodes = (alias: string, by: 'createdAt' | 'updatedAt' = 'createdAt') => {
          // Null nodes beside partial data (an organization the token isn't authorized for) are left out.
          const raw = (data[alias] as { nodes: (RawRepoItem | null)[] } | null)?.nodes ?? [];
          const read = raw.filter((n): n is RawRepoItem => n != null);
          // Full, by what came back, nulls and all: there may be more after its last, read on from
          // there next time.
          const last = read.at(-1)?.[by];
          if (raw.length >= PER_WINDOW && last && (!check.searchedTo || last < check.searchedTo))
            check.searchedTo = last;
          return read;
        };
        const issues = nodes(`i${i}`, r.watched.labels.length ? 'updatedAt' : 'createdAt');
        check.found.push(
          ...buildFromRepo(
            { repo: raw, pulls: nodes(`p${i}`), issues },
            { labels: r.watched.labels, since: r.since },
          ),
        );
        check.found.push(...buildFromStars(r.watched, raw, now));
        if (raw.defaultBranchRef?.name) branches.set(repoKey(r.watched.repo), raw.defaultBranchRef.name);
        // Renamed or moved: its searches, by the old name, found nothing; read again by the new one.
        if (raw.nameWithOwner && raw.nameWithOwner.toLowerCase() !== r.watched.repo.toLowerCase()) {
          check.renamed = raw.nameWithOwner;
          check.complete = false;
        }
      });
    } catch {
      // Tried again in a minute.
      for (const r of part) checks.get(repoKey(r.watched.repo))!.complete = false;
    }
  });

  await mapLimit(repos, 4, async (r) => {
    const check = checks.get(repoKey(r.watched.repo))!;
    const has = (kind: RepoMonitorKind) => r.watched.kinds.includes(kind);
    // Runs: its default branch's, finished, unless unchanged since last time.
    const branch = branches.get(repoKey(r.watched.repo));
    // Not answered, its searches failed too, and it's unchecked already. Answered with no default
    // branch (empty): no runs to read.
    if (has('actions-failed') && branch) {
      try {
        const page = await gh.request<{ workflow_runs: RawRun[] }>(`/repos/${r.watched.repo}/actions/runs`, {
          query: { branch, status: 'completed', per_page: 20, exclude_pull_requests: 'true' },
          etag: r.etag,
        });
        if (page.etag) check.etag = page.etag;
        if (page.status !== 304) {
          const runs = buildFromRuns(page.data?.workflow_runs ?? [], check.state.workflows);
          check.found.push(...runs.found);
          check.state.workflows = runs.workflows;
        }
      } catch {
        // Read again next time, from the same ETag and state; the searches' window goes on.
      }
    }
    // Traffic: once an hour, and only where it can be read.
    const trafficAt = r.state.trafficAt ? Date.parse(r.state.trafficAt) : -Infinity;
    if ((has('views-burst') || has('new-referrer')) && now.getTime() - trafficAt >= TRAFFIC_EVERY_MS) {
      const base = `/repos/${r.watched.repo}/traffic`;
      try {
        const [views, referrers] = await Promise.all([
          has('views-burst')
            ? gh.get<{ views: { timestamp: string; count: number }[] }>(`${base}/views`)
            : null,
          has('new-referrer')
            ? gh.get<{ referrer: string; count: number }[]>(`${base}/popular/referrers`)
            : null,
        ]);
        const traffic = buildFromTraffic(r.watched, views?.views ?? null, referrers, check.state, now);
        check.found.push(...traffic.found);
        if (traffic.referrers) check.state.referrers = traffic.referrers;
        check.state.trafficAt = now.toISOString();
      } catch {
        // No push access, or GitHub failed: tried again in an hour, the rest still told.
        check.state.trafficAt = now.toISOString();
      }
    }
  });
  return checks;
}
