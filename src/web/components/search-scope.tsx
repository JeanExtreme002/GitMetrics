import { ActionIcon, Avatar, Badge, Text, Tooltip } from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import type { SpotlightActionData } from '@mantine/spotlight';
import {
  IconBook2,
  IconChecklist,
  IconCircleDot,
  IconGitPullRequest,
  IconHeart,
  IconLayoutDashboard,
  IconShieldCheck,
  IconUsers,
  IconUsersGroup,
  IconX,
} from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import type { MouseEvent, ReactNode } from 'react';
import type { IssueHit, IssueSearchResponse, RepoSummary, SearchResponse } from '../../shared/types';
import { api } from '../lib/api';
import { cleanText } from '../lib/format';
import { useOrgMembers, useRepos } from '../lib/queries';

/*
 * The search scoped to where you are, as GitHub's: on a repository, or a user's or an
 * organization's page, the search bar holds it as a chip, and searches inside it, until the chip's
 * X lets it search everywhere again.
 */

export type SearchScope =
  | { kind: 'repo'; owner: string; name: string; avatarUrl: string }
  | { kind: 'account'; login: string; organization: boolean; avatarUrl: string };

/** What the chip says: the repository's full name, or the account's login. */
export const scopeLabel = (scope: SearchScope) =>
  scope.kind === 'repo' ? `${scope.owner}/${scope.name}` : scope.login;

/** What the search bar says beside the chip: short, so a long name beside it leaves it room. */
export const scopePlaceholder = (scope: SearchScope) =>
  scope.kind === 'repo'
    ? 'Search pages, PRs and issues'
    : scope.organization
      ? 'Search pages, repos and people'
      : 'Search pages and repos';

/** The scope in the search bar: what it is, and an X to search everywhere instead. */
export function ScopeChip({
  scope,
  onClear,
  maxWidth = 180,
  short = false,
}: {
  scope: SearchScope;
  onClear: () => void;
  /** How wide the name may get before it ends in an ellipsis: less in the narrow bar. */
  maxWidth?: number;
  /** A repository by its name alone, its owner on hover: for the top bar, where room is short. */
  short?: boolean;
}) {
  const clear = (event: MouseEvent) => {
    // Inside the search button: clearing mustn't open the search too.
    event.stopPropagation();
    event.preventDefault();
    onClear();
  };
  return (
    <Badge
      variant="default"
      radius="sm"
      size="lg"
      tt="none"
      fw={500}
      className="scope-chip"
      leftSection={
        scope.kind === 'repo' ? (
          <IconBook2 size={14} stroke={1.7} />
        ) : (
          <Avatar src={scope.avatarUrl} size={16} radius={scope.organization ? 'sm' : 'xl'} />
        )
      }
      rightSection={
        <Tooltip label="Search everywhere" withinPortal>
          {/* Out of the tab order: the search field keeps the focus, and Backspace in it does the same. */}
          <ActionIcon
            component="span"
            role="button"
            tabIndex={-1}
            size={16}
            ml={2}
            variant="subtle"
            color="gray"
            radius="xl"
            data-scope-clear
            aria-label={`Search everywhere, not only in ${scopeLabel(scope)}`}
            onMouseDown={(event) => event.preventDefault()}
            onClick={clear}
          >
            <IconX size={12} stroke={2} />
          </ActionIcon>
        </Tooltip>
      }
    >
      <Text span size="sm" truncate maw={maxWidth} style={{ display: 'block' }} title={scopeLabel(scope)}>
        {short && scope.kind === 'repo' ? scope.name : scopeLabel(scope)}
      </Text>
    </Badge>
  );
}

const icon = (Component: typeof IconBook2) => <Component size={20} stroke={1.5} />;

/** What each of an account's pages shows, in a few plain words: in its sidebar, and in the search. */
export const ACCOUNT_HINTS: Record<string, string> = {
  '': 'The account at a glance',
  repositories: 'Every repository it owns',
  people: 'Who belongs to it, and the role of each',
  teams: 'Its teams, with their members and repositories',
  quality: 'How well kept and alive its repositories are',
  security: 'What Dependabot found in its repositories',
  sponsors: 'Who it supports, and who supports it',
};

/** An account's pages: an organization has more than a user. */
const ACCOUNT_PAGES: { to: string; label: string; icon: ReactNode; organization?: boolean }[] = [
  { to: '', label: 'Overview', icon: icon(IconLayoutDashboard) },
  { to: 'repositories', label: 'Repositories', icon: icon(IconBook2) },
  { to: 'people', label: 'People', icon: icon(IconUsers), organization: true },
  { to: 'teams', label: 'Teams', icon: icon(IconUsersGroup), organization: true },
  { to: 'quality', label: 'Quality', icon: icon(IconChecklist), organization: true },
  { to: 'security', label: 'Security', icon: icon(IconShieldCheck), organization: true },
  { to: 'sponsors', label: 'Sponsors', icon: icon(IconHeart), organization: true },
];

/** Same rule as the server: words of name characters. */
const WORDS = /^[\p{L}\p{N}_.-]+(?: [\p{L}\p{N}_.-]+)*$/u;
const NUMBER = /^#?(\d{1,7})$/;

const matches = (label: string, q: string) => !q || label.toLowerCase().includes(q.toLowerCase());

/** Pages by name first, then by what they show: "views" finds Traffic. */
function matchPages<T extends { label: string; hint?: string }>(pages: T[], q: string): T[] {
  const byLabel = pages.filter((p) => matches(p.label, q));
  return [...byLabel, ...pages.filter((p) => !byLabel.includes(p) && p.hint && matches(p.hint, q))];
}

const STATE: Record<IssueHit['state'], string> = { open: 'Open', closed: 'Closed', merged: 'Merged' };

/**
 * What the search finds inside its scope: in a repository, its pages, and its pull requests and
 * issues by title or number; for an account, its pages, and its repositories, yours first; and for
 * an organization, its people too.
 */
export function useScopedActions(
  scope: SearchScope | null,
  query: string,
  navigate: (to: string) => void,
  stars: (count: number) => ReactNode,
  /** A repository's pages, as its sidebar has them, with what each shows. */
  repoPages: { to: string; label: string; icon: ReactNode; hint?: string }[],
): {
  actions: (SpotlightActionData | { group: string; actions: SpotlightActionData[] })[];
  searching: boolean;
} {
  const text = query.trim();
  const [debounced] = useDebouncedValue(text, 300);
  const words = debounced.length >= 2 && debounced.length <= 100 && WORDS.test(debounced);
  const repo = scope?.kind === 'repo' ? `${scope.owner}/${scope.name}` : null;
  const login = scope?.kind === 'account' ? scope.login : null;

  const issues = useQuery({
    queryKey: ['search-issues', repo?.toLowerCase(), debounced.toLowerCase()],
    queryFn: () =>
      api<IssueSearchResponse>(
        `/search/issues?repo=${encodeURIComponent(repo ?? '')}&q=${encodeURIComponent(debounced)}`,
      ),
    enabled: Boolean(repo) && words,
    staleTime: 5 * 60_000,
  });
  const repos = useQuery({
    queryKey: ['search', login?.toLowerCase(), debounced.toLowerCase()],
    queryFn: () =>
      api<SearchResponse>(
        `/search/repos?owner=${encodeURIComponent(login ?? '')}&q=${encodeURIComponent(debounced)}`,
      ),
    enabled: Boolean(login) && words,
    staleTime: 10 * 60_000,
  });
  const { data: mine } = useRepos();
  // An organization's people, read once you type in its scope: the same list its People page reads.
  const organization = scope?.kind === 'account' && scope.organization ? scope.login : '';
  const members = useOrgMembers(organization, Boolean(organization) && text.length > 0);

  if (!scope) return { actions: [], searching: false };
  const settled = debounced === text;

  if (scope.kind === 'repo') {
    const base = `/r/${scope.owner}/${scope.name}`;
    // One line per page, as the sidebar lists them: what each shows is in the sidebar's hints.
    const pages: SpotlightActionData[] = matchPages(repoPages, text).map((p) => ({
      id: `page:${p.to}`,
      label: p.label,
      className: 'spotlight-page',
      leftSection: p.icon,
      onClick: () => navigate(p.to ? `${base}/${p.to}` : base),
    }));
    const found: SpotlightActionData[] = [];
    // A number opens that pull request at once, before (or without) a search.
    const number = NUMBER.exec(text)?.[1];
    if (number) {
      found.push({
        // Apart from the search's own results, which may hold the same pull request.
        id: `number:${number}`,
        label: `#${number}`,
        description: 'Open this pull request',
        leftSection: icon(IconGitPullRequest),
        onClick: () => navigate(`${base}/pull/${number}`),
      });
    }
    for (const hit of words && settled ? (issues.data?.items ?? []) : []) {
      found.push({
        id: `${hit.kind}:${hit.number}`,
        label: hit.title,
        description: `#${hit.number} · ${STATE[hit.state]}${hit.author ? ` · ${hit.author}` : ''}`,
        leftSection: icon(hit.kind === 'pull' ? IconGitPullRequest : IconCircleDot),
        // Pull requests have their page here; issues open on GitHub.
        onClick: () =>
          hit.kind === 'pull'
            ? navigate(`${base}/pull/${hit.number}`)
            : window.open(hit.url, '_blank', 'noopener'),
      });
    }
    return {
      actions: [
        ...(found.length ? [{ group: 'Pull requests and issues', actions: found }] : []),
        ...(pages.length ? [{ group: 'Pages', actions: pages.slice(0, text ? 4 : 11) }] : []),
      ],
      searching: words && (!settled || issues.isFetching),
    };
  }

  const base = `/a/${scope.login}`;
  const pages: SpotlightActionData[] = matchPages(
    ACCOUNT_PAGES.filter((p) => !p.organization || scope.organization).map((p) => ({
      ...p,
      hint: ACCOUNT_HINTS[p.to],
    })),
    text,
  ).map((p) => ({
    id: `page:${p.to}`,
    label: p.label,
    className: 'spotlight-page',
    leftSection: p.icon,
    onClick: () =>
      navigate(
        p.to === 'repositories' && !scope.organization
          ? `/repositories?owner=${encodeURIComponent(scope.login)}`
          : p.to
            ? `${base}/${p.to}`
            : base,
      ),
  }));
  const repoAction = (r: RepoSummary): SpotlightActionData => ({
    id: `repo:${r.fullName}`,
    label: r.name,
    description: cleanText(r.description) || undefined,
    leftSection: <Avatar src={r.ownerAvatarUrl} size={26} radius="md" />,
    rightSection: stars(r.stars),
    onClick: () => navigate(`/r/${r.fullName}`),
  });
  // Yours first, at once; then GitHub's, for any it has that your list doesn't.
  const own = (mine?.repos ?? []).filter(
    (r) =>
      r.owner.toLowerCase() === scope.login.toLowerCase() &&
      matches(`${r.name} ${r.description ?? ''}`, text),
  );
  const ownNames = new Set(own.map((r) => r.fullName.toLowerCase()));
  const elsewhere = (words && settled ? (repos.data?.repos ?? []) : []).filter(
    (r) => !ownNames.has(r.fullName.toLowerCase()),
  );
  const list = [...own.slice(0, 6), ...elsewhere].slice(0, 8).map(repoAction);
  // Its people, by login or name: their page here, as everywhere in GitMetrics.
  const people: SpotlightActionData[] = (text && scope.organization ? (members.data?.people ?? []) : [])
    .filter((person) => matches(`${person.login} ${person.name ?? ''}`, text))
    .slice(0, 5)
    .map((person) => ({
      id: `person:${person.login}`,
      label: person.name ?? person.login,
      description: person.name ? person.login : undefined,
      leftSection: <Avatar src={person.avatarUrl} size={26} radius="xl" />,
      onClick: () => navigate(`/a/${person.login}`),
    }));
  return {
    actions: [
      ...(list.length ? [{ group: 'Repositories', actions: list }] : []),
      ...(people.length ? [{ group: 'People', actions: people }] : []),
      ...(pages.length ? [{ group: 'Pages', actions: pages }] : []),
    ],
    searching: (words && (!settled || repos.isFetching)) || members.isFetching,
  };
}
