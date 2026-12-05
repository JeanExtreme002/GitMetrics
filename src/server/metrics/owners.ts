import type { ReviewerSuggestion, SuggestionsResponse } from '../../shared/types.js';
import { GitHubError, type GitHubClient } from '../github.js';
import { mapLimit } from '../util.js';

/*
 * Whom to ask for a review of one pull request: the code owners of the files it changes, and the
 * people who changed that code lately, for the Reviewers page to narrow its ranking to. Only
 * suggested: GitMetrics never asks anyone on GitHub itself.
 */

/** Where GitHub looks for a CODEOWNERS file, in its order. */
const CODEOWNERS_PATHS = ['.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS'];
/** Folders of the pull request whose recent history is read: those it changes the most. */
const FOLDERS = 5;
/** How far back "changed this code lately" looks. */
const LATELY_DAYS = 182;
/** Teams whose members are looked up, when GitHub shows them; past these, a team stays a team. */
const TEAMS = 3;
/** People suggested beside the code owners, who are all kept: those who changed the code the most. */
const SHOWN = 50;

export interface OwnerRule {
  pattern: string;
  owners: string[];
  match: RegExp;
}

/**
 * A CODEOWNERS pattern as GitHub reads it, much like .gitignore: anchored to the root when it starts
 * with or holds a slash; a trailing slash for a folder, anywhere; * within a name, ** across folders;
 * and a pattern ending in a plain name covering everything under it, but one ending in a wildcard
 * only what it names ("docs/*" is docs' own files, not those in its folders).
 */
export function ownerPattern(raw: string): RegExp {
  let pattern = raw;
  const folder = pattern.endsWith('/');
  if (folder) pattern = pattern.slice(0, -1);
  const anchored = pattern.startsWith('/') || pattern.includes('/');
  pattern = pattern.replace(/^\//, '');
  const last = pattern.split('/').at(-1) ?? '';
  const wild = /[*?]/.test(last) && last !== '**';
  let body = '';
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i]!;
    if (pattern.startsWith('**/', i)) {
      body += '(?:.*/)?';
      i += 2;
    } else if (pattern.startsWith('/**', i) && i + 3 === pattern.length) {
      body += '(?:/.*)?';
      i += 2;
    } else if (pattern.startsWith('**', i)) {
      body += '.*';
      i += 1;
    } else if (char === '*') body += '[^/]*';
    else if (char === '?') body += '[^/]';
    else body += char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  const start = anchored ? '^' : '^(?:.*/)?';
  const end = folder ? '/.*$' : wild ? '$' : '(?:/.*)?$';
  return new RegExp(start + body + end);
}

/** A CODEOWNERS file's rules, in order: comments, blank lines and emails left out. */
export function parseCodeowners(text: string): OwnerRule[] {
  const rules: OwnerRule[] = [];
  for (const line of text.split(/\r?\n/)) {
    const content = line.replace(/(^|\s)#.*$/, '').trim();
    if (!content) continue;
    const [pattern, ...rest] = content.split(/\s+/);
    if (!pattern) continue;
    const owners = rest.filter((o) => o.startsWith('@')).map((o) => o.slice(1));
    rules.push({ pattern, owners, match: ownerPattern(pattern) });
  }
  return rules;
}

/** The owners of a path: the last rule that matches it wins, as on GitHub, even with no owners. */
export function ownersOf(rules: OwnerRule[], path: string): { pattern: string; owners: string[] } | null {
  for (let i = rules.length - 1; i >= 0; i--) {
    const rule = rules[i]!;
    if (rule.match.test(path)) return { pattern: rule.pattern, owners: rule.owners };
  }
  return null;
}

/**
 * The CODEOWNERS a pull request goes by: its base branch's, from the first place GitHub looks that
 * has one, even an empty one, which then means no owners; null when there's none.
 */
export async function getCodeowners(
  gh: GitHubClient,
  owner: string,
  repo: string,
  ref?: string,
): Promise<OwnerRule[] | null> {
  for (const path of CODEOWNERS_PATHS) {
    try {
      const file = await gh.get<{ content?: string; encoding?: string }>(
        `/repos/${owner}/${repo}/contents/${path}`,
        { ref },
      );
      if (file.content !== undefined && file.encoding === 'base64') {
        return parseCodeowners(Buffer.from(file.content, 'base64').toString('utf8'));
      }
    } catch (error) {
      if (!(error instanceof GitHubError && error.status === 404)) throw error;
    }
  }
  return null;
}

/** The folder a file is in, two levels deep at most: what "this code" means for its history. */
export const folderOf = (path: string) => path.split('/').slice(0, -1).slice(0, 2).join('/');

interface RawPull {
  user: { login: string } | null;
  base: { ref: string };
  requested_reviewers: { login: string }[];
  requested_teams: { slug: string }[];
}
interface RawFile {
  filename: string;
  changes: number;
}
interface RawCommit {
  sha: string;
  author: { login: string; avatar_url: string; type?: string } | null;
}
interface RawReview {
  user: { login: string } | null;
  state: string;
}

export interface SuggestionInput {
  owner: string;
  author: string | null;
  files: RawFile[];
  rules: OwnerRule[] | null;
  /** Commit authors in the pull request's folders lately, by lowercase login, with their commits. */
  touched: Map<string, { login: string; count: number; avatarUrl: string }>;
  /** Members of the owning teams GitHub showed. */
  teamMembers: Map<string, string[]>;
  requested: Set<string>;
  reviewed: Set<string>;
}

const key = (login: string) => login.toLowerCase();

/**
 * Who to suggest, and why: code owners of the files changed first, by how many they own; then the
 * people who changed that code lately.
 */
export function buildSuggestions(input: SuggestionInput): SuggestionsResponse {
  const author = input.author ? key(input.author) : '';
  const people = new Map<string, ReviewerSuggestion>();
  const get = (login: string, kind: ReviewerSuggestion['kind']): ReviewerSuggestion => {
    const k = key(login);
    const existing = people.get(k);
    if (existing) return existing;
    const fresh: ReviewerSuggestion = {
      login,
      kind,
      avatarUrl: kind === 'team' ? null : (input.touched.get(k)?.avatarUrl ?? null),
      ownsFiles: 0,
      owns: [],
      via: null,
      changed: input.touched.get(k)?.count ?? 0,
      requested: input.requested.has(k),
      alreadyReviewed: input.reviewed.has(k),
    };
    people.set(k, fresh);
    return fresh;
  };

  // Code owners of each file changed: users, and teams (with their members, when GitHub shows them).
  let owned = 0;
  for (const file of input.files) {
    const rule = input.rules ? ownersOf(input.rules, file.filename) : null;
    if (!rule?.owners.length) continue;
    owned++;
    // Each owner of the file once, whether named directly or through a team, or both.
    const counted = new Set<string>();
    for (const owner of rule.owners) {
      const team = owner.includes('/') ? owner : null;
      const members = team ? input.teamMembers.get(key(team)) : undefined;
      const entries =
        team && members ? members.map((m) => ({ login: m, via: team })) : [{ login: owner, via: null }];
      for (const entry of entries) {
        if (key(entry.login) === author) continue;
        const s = get(entry.login, team && !members ? 'team' : 'user');
        if (!counted.has(key(entry.login))) {
          counted.add(key(entry.login));
          s.ownsFiles++;
          if (!s.owns.includes(rule.pattern) && s.owns.length < 3) s.owns.push(rule.pattern);
        }
        if (entry.via) {
          s.via ??= entry.via;
          // The team was asked: so, through it, were they.
          if (input.requested.has(key(entry.via))) s.requested = true;
        }
      }
    }
  }
  // People who changed this code lately.
  for (const [k, who] of input.touched) if (k !== author) get(who.login, 'user');

  // Every code owner; of the rest, who changed the code the most.
  const sorted = [...people.values()]
    .filter((s) => s.kind === 'team' || !s.login.endsWith('[bot]'))
    .sort((a, b) => b.ownsFiles - a.ownsFiles || b.changed - a.changed);
  const suggestions = [
    ...sorted.filter((s) => s.ownsFiles > 0),
    ...sorted.filter((s) => s.ownsFiles === 0).slice(0, SHOWN),
  ];
  return {
    codeowners: input.rules !== null,
    files: input.files.length,
    ownedFiles: owned,
    owner: input.owner,
    suggestions,
  };
}

/** Reads what a pull request's suggestions need: its files, the owners, the history, the requests. */
export async function getSuggestions(
  gh: GitHubClient,
  owner: string,
  repo: string,
  number: number,
  now = new Date(),
): Promise<SuggestionsResponse | null> {
  const base = `/repos/${owner}/${repo}`;
  let pull: RawPull;
  try {
    pull = await gh.get<RawPull>(`${base}/pulls/${number}`);
  } catch (error) {
    if (error instanceof GitHubError && error.status === 404) return null;
    throw error;
  }
  const [files, rules, reviews] = await Promise.all([
    // Every file GitHub lists for it (up to its 3,000), and every review.
    gh.paginate<RawFile>(`${base}/pulls/${number}/files`, {}, { maxPages: 30 }),
    getCodeowners(gh, owner, repo, pull.base.ref),
    gh.paginate<RawReview>(`${base}/pulls/${number}/reviews`, {}, { maxPages: 10 }),
  ]);

  // The owning teams' members, when GitHub shows them to you; otherwise the team stays a team.
  const teams = [
    ...new Set(
      files
        .map((f) => (rules ? ownersOf(rules, f.filename) : null))
        .flatMap((r) => r?.owners ?? [])
        .filter((o) => o.includes('/'))
        .map(key),
    ),
  ].slice(0, TEAMS);
  const teamMembers = new Map<string, string[]>();
  await mapLimit(teams, TEAMS, async (team) => {
    const [org, slug] = team.split('/');
    try {
      const members = await gh.paginate<{ login: string }>(
        `/orgs/${org}/teams/${slug}/members`,
        {},
        { maxPages: 5 },
      );
      if (members.length)
        teamMembers.set(
          team,
          members.map((m) => m.login),
        );
    } catch {
      // Not shown to you: the team is suggested as a team.
    }
  });

  // Who changed its code lately, from the folders it changes the most: only when there are no
  // people to rank among its owners (none at all, or teams GitHub doesn't show the members of), as
  // the ranking uses them only then, and reading them costs up to fifteen requests.
  const weight = new Map<string, number>();
  for (const file of files)
    weight.set(folderOf(file.filename), (weight.get(folderOf(file.filename)) ?? 0) + file.changes);
  const folders = [...weight]
    .sort((a, b) => b[1] - a[1])
    .slice(0, FOLDERS)
    .map(([folder]) => folder);
  const since = new Date(now.getTime() - LATELY_DAYS * 86_400_000).toISOString();
  const touched = new Map<string, { login: string; count: number; avatarUrl: string }>();
  const seenCommits = new Set<string>();
  const author = key(pull.user?.login ?? '');
  const people = files
    .flatMap((f) => (rules ? (ownersOf(rules, f.filename)?.owners ?? []) : []))
    .flatMap((o) => (o.includes('/') ? (teamMembers.get(key(o)) ?? []) : [o]))
    .filter((login) => key(login) !== author);
  await mapLimit(people.length ? [] : folders, FOLDERS, async (folder) => {
    // Up to 300 commits a folder: a busy one's last months, without reading its whole history.
    const commits = await gh.paginate<RawCommit>(
      `${base}/commits`,
      { path: folder || undefined, since },
      { maxPages: 3 },
    );
    for (const commit of commits) {
      // A commit in two of the folders counts once.
      if (seenCommits.has(commit.sha)) continue;
      seenCommits.add(commit.sha);
      const who = commit.author;
      if (!who || who.type === 'Bot' || who.login.endsWith('[bot]')) continue;
      const entry = touched.get(key(who.login)) ?? { login: who.login, count: 0, avatarUrl: who.avatar_url };
      entry.count++;
      touched.set(key(who.login), entry);
    }
  });

  return buildSuggestions({
    owner,
    author: pull.user?.login ?? null,
    files,
    rules,
    touched,
    teamMembers,
    requested: new Set([
      ...pull.requested_reviewers.map((r) => key(r.login)),
      ...pull.requested_teams.map((t) => key(`${owner}/${t.slug}`)),
    ]),
    // Submitted reviews only: a draft one, still pending, isn't a review given.
    reviewed: new Set(reviews.flatMap((r) => (r.state !== 'PENDING' && r.user ? [key(r.user.login)] : []))),
  });
}
