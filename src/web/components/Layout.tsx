import {
  ActionIcon,
  Affix,
  AppShell,
  Avatar,
  Box,
  Burger,
  Button,
  CloseButton,
  CopyButton,
  Group,
  Kbd,
  Menu,
  Paper,
  Progress,
  NavLink as MantineNavLink,
  ScrollArea,
  Skeleton,
  Text,
  Tooltip,
  Transition,
  UnstyledButton,
  useComputedColorScheme,
  useMantineColorScheme,
  useMatches,
} from '@mantine/core';
import { useDebouncedValue, useDisclosure, useElementSize, useLocalStorage } from '@mantine/hooks';
import { Spotlight, spotlight, type SpotlightActionData } from '@mantine/spotlight';
import {
  IconArrowLeft,
  IconBook2,
  IconSelector,
  IconCode,
  IconEye,
  IconEyeOff,
  IconChartArea,
  IconGitCommit,
  IconGitPullRequest,
  IconHome,
  IconLayoutDashboard,
  IconLogout,
  IconMoon,
  IconPlayerPlay,
  IconRadar,
  IconMessages,
  IconRocket,
  IconSearch,
  IconSettings,
  IconStar,
  IconSun,
  IconTag,
  IconUserCheck,
  IconUsers,
  IconUser,
  IconWorld,
  IconCircleDot,
  IconHeart,
  IconChecklist,
  IconShieldCheck,
  IconUsersGroup,
} from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { NavLink, Outlet, useLocation, useMatch, useNavigate } from 'react-router';
import { api, post } from '../lib/api';
import { markUpdating } from '../lib/stopped';
import { cleanText, compact, num, relative } from '../lib/format';
import { languageColor } from '../lib/languages';
import { useRecentRepos } from '../lib/recent';
import { snoozed, type Dismissed } from '../lib/update';
import { accountAhead, usePrefetchIntent, type Ahead } from '../lib/prefetch';
import {
  sectionQuery,
  accountPageQuery,
  accountReposQuery,
  type Section,
  useAccount,
  useAccountSearch,
  useAuth,
  useMyPulls,
  useOwnRepos,
  useOwners,
  useSavedFavorites,
  useRateLimit,
  useRepos,
} from '../lib/queries';
import { parseAccountQuery } from '../lib/accounts';
import { parsePullQuery } from '../lib/pulls';
import { useHomeChoices, useHomeFocus, useHomeSearchScope } from '../lib/home';
import type { OverviewResponse, SearchResponse, SecurityResponse, UpdateInfo } from '../../shared/types';
import {
  ACCOUNT_HINTS,
  ScopeChip,
  scopePlaceholder,
  useScopedActions,
  type SearchScope,
} from './search-scope';
import { MonitorBell } from './monitor';
import { PinButton, repoPath } from './repo';
import { Logo } from './ui';
import { LaunchOffer } from './launch';
import '../styles/navigation.css';

interface NavItem {
  to: string;
  label: string;
  icon: ReactNode;
  /** What the page shows, in a few plain words: on hover in the sidebar, and in the search. */
  hint?: string;
  /** Offered only where the repository has it turned on. */
  only?: 'discussions';
}

const icon = (Component: typeof IconStar) => <Component size={18} stroke={1.6} />;

export const REPO_SECTIONS: { group: string; items: NavItem[] }[] = [
  {
    group: '',
    items: [
      { to: '', label: 'Overview', icon: icon(IconLayoutDashboard), hint: 'The repository at a glance' },
    ],
  },
  {
    group: 'Popularity',
    items: [
      { to: 'stars', label: 'Stars', icon: icon(IconStar), hint: 'Star history, and how fast it grows' },
      {
        to: 'traffic',
        label: 'Traffic',
        icon: icon(IconChartArea),
        hint: 'Views, clones and where visitors come from',
      },
    ],
  },
  {
    group: 'Activity',
    items: [
      {
        to: 'commits',
        label: 'Commits',
        icon: icon(IconGitCommit),
        hint: 'The rhythm of work on the default branch',
      },
      {
        to: 'pulls',
        label: 'Pull requests',
        icon: icon(IconGitPullRequest),
        hint: 'How changes flow in, and how fast they land',
      },
      {
        to: 'reviewers',
        label: 'Reviewers',
        icon: icon(IconUserCheck),
        hint: 'Who reviews here, and whom to ask',
      },
      {
        to: 'issues',
        label: 'Issues',
        icon: icon(IconCircleDot),
        hint: 'What people report, and how fast it gets resolved',
      },
      {
        to: 'contributors',
        label: 'Contributors',
        icon: icon(IconUsers),
        hint: 'The people behind the code',
      },
      {
        to: 'discussions',
        label: 'Discussions',
        icon: icon(IconMessages),
        hint: 'Questions and ideas, and how fast they get answered',
        only: 'discussions',
      },
    ],
  },
  {
    group: 'Code',
    items: [
      { to: 'code', label: 'Hotspots', icon: icon(IconCode), hint: 'The files that change the most' },
      {
        to: 'security',
        label: 'Security',
        icon: icon(IconShieldCheck),
        hint: 'Vulnerable dependencies, code scanning and leaked secrets',
      },
    ],
  },
  {
    group: 'Delivery',
    items: [
      {
        to: 'actions',
        label: 'Actions',
        icon: icon(IconPlayerPlay),
        hint: 'How healthy and fast the workflows are',
      },
      {
        to: 'releases',
        label: 'Releases',
        icon: icon(IconTag),
        hint: 'How often it ships, and the downloads',
      },
      {
        to: 'deployments',
        label: 'Deployments',
        icon: icon(IconRocket),
        hint: 'Where the code goes live, and whether it worked',
      },
    ],
  },
];

/**
 * A repository's pages, as its sidebar groups them: those it may not have (Discussions) only once
 * it's known to have them, so none leads to an empty page.
 */
export const repoSections = (repo: { hasDiscussions: boolean } | null | undefined) =>
  REPO_SECTIONS.map((g) => ({
    ...g,
    items: g.items.filter((item) => item.only !== 'discussions' || repo?.hasDiscussions === true),
  }));

/** The app's own pages, as the sidebar and the search list them. */
const MAIN_HINTS = {
  home: 'Your projects, activity and top repositories',
  repositories: 'Browse and filter every repository you can see',
  pulls: 'Every pull request that involves you, and what each one needs',
  radar: 'What anyone on GitHub opens and reviews',
  settings: 'Your account, API usage and data',
};

/**
 * The sections loaded when the pointer rests on their link: cheap for GitHub. Not Traffic (only with
 * push access), nor Pull requests and Issues (their monthly counts are searches), nor those reading
 * hundreds of things: Reviewers, Hotspots, Actions and Deployments.
 */
const AHEAD_SECTIONS = new Set(['stars', 'commits', 'contributors', 'releases']);

function NavItemLink({
  to,
  label,
  icon,
  hint,
  end,
  right,
  active,
  title,
  onClick,
  ahead,
}: NavItem & {
  end?: boolean;
  right?: ReactNode;
  active?: boolean;
  title?: string;
  onClick?: () => void;
  /** What the page it opens reads, loaded when the pointer rests on it. */
  ahead?: Ahead | Ahead[] | null;
}) {
  const intent = usePrefetchIntent();
  const link = (
    <NavLink
      to={to}
      end={end}
      title={hint ? undefined : title}
      style={{ textDecoration: 'none', color: 'inherit' }}
      onClick={onClick}
      {...intent(ahead)}
    >
      {({ isActive }) => (
        <MantineNavLink
          component="span"
          label={label}
          leftSection={icon}
          rightSection={right}
          active={active ?? isActive}
          className="nav-link"
        />
      )}
    </NavLink>
  );
  if (!hint) return link;
  // What the page shows, beside the sidebar after a short rest: there for whoever wonders, never in
  // the way of whoever knows.
  return (
    <Tooltip label={hint} position="right" offset={14} openDelay={550} multiline maw={240} fz="xs">
      {link}
    </Tooltip>
  );
}

function GroupLabel({ children, right }: { children: ReactNode; right?: ReactNode }) {
  const label = (
    <Text size="xs" fw={600} c="dimmed" tt="uppercase" px="sm" className="nav-group-label">
      {children}
    </Text>
  );
  if (!right) return label;
  return (
    <Group justify="space-between" wrap="nowrap" pr="sm">
      {label}
      <Box className="nav-group-label">{right}</Box>
    </Group>
  );
}

function RepoNavigation({
  owner,
  repo,
  onNavigate,
}: {
  owner: string;
  repo: string;
  onNavigate: () => void;
}) {
  const base = `/r/${owner}/${repo}`;
  const { data } = useRepos();
  // In any case, as the address may be typed.
  const summary = data?.repos.find((r) => r.fullName.toLowerCase() === `${owner}/${repo}`.toLowerCase());
  const overview = useQuery({
    ...sectionQuery<OverviewResponse>(owner, repo, 'overview'),
    staleTime: 5 * 60_000,
  });
  // Remember the repository once it has actually loaded, under GitHub's own spelling of its name,
  // so a mistyped or moved address never lands in the list.
  const { visit } = useRecentRepos();
  const loaded = overview.data?.repo;
  useEffect(() => {
    if (loaded) visit({ fullName: loaded.fullName, ownerAvatarUrl: loaded.ownerAvatarUrl });
  }, [loaded, visit]);

  // Counts shown next to the sections they open, like the repository count on the home sidebar.
  const counts: Record<string, number | null | undefined> = {
    stars: overview.data?.repo.stars ?? summary?.stars,
    issues: overview.data?.totals.openIssues,
    pulls: overview.data?.totals.openPullRequests,
    contributors: overview.data?.totals.contributors,
  };
  return (
    <>
      <Group gap="sm" wrap="nowrap" px="xs" py="sm" mb="xs" className="repo-identity">
        {/* The owner's logo and name open its page, as a user's or an organization's. */}
        <NavLink
          to={`/a/${owner}`}
          onClick={onNavigate}
          className="identity-link"
          title={`Open ${owner}'s page`}
        >
          <Avatar src={summary?.ownerAvatarUrl ?? `https://github.com/${owner}.png`} size={34} radius="md" />
          <Box miw={0} style={{ flex: 1 }}>
            <Text fw={600} size="sm" truncate>
              {repo}
            </Text>
            <Text size="xs" c="dimmed" truncate className="identity-owner">
              {owner}
            </Text>
          </Box>
        </NavLink>
        <PinButton fullName={`${owner}/${repo}`} />
      </Group>
      {repoSections(overview.data?.repo).map(({ group, items }) => (
        <Box key={group || 'main'}>
          {group && <GroupLabel>{group}</GroupLabel>}
          {items.map((item) => (
            <NavItemLink
              key={item.to}
              {...item}
              to={item.to ? `${base}/${item.to}` : base}
              end={!item.to}
              right={counts[item.to] != null ? <Count>{compact(counts[item.to]!)}</Count> : undefined}
              onClick={onNavigate}
              ahead={
                item.to === ''
                  ? sectionQuery(owner, repo, 'overview')
                  : AHEAD_SECTIONS.has(item.to)
                    ? sectionQuery(owner, repo, item.to as Section)
                    : null
              }
            />
          ))}
        </Box>
      ))}
    </>
  );
}

/** An organization's own sidebar, as a repository has one: its pages, with their counts. */
function OrgNavigation({ login, onNavigate }: { login: string; onNavigate: () => void }) {
  const { data } = useAccount(login);
  const base = `/a/${data?.login ?? login}`;
  // Only read from the cache: with its query function all the same, so a refetch of the cached
  // page (on focus, or once it's stale) never finds an observer without one.
  const security = useQuery({
    ...accountPageQuery<{ security: SecurityResponse | null }>(login, 'security'),
    enabled: false,
  });
  const securityCount = security.data?.security?.alerts?.open;
  const items: (NavItem & { count?: number | null })[] = [
    { to: '', label: 'Overview', icon: icon(IconLayoutDashboard) },
    { to: 'repositories', label: 'Repositories', icon: icon(IconBook2), count: data?.repositories.total },
    { to: 'people', label: 'People', icon: icon(IconUsers), count: data?.members },
    ...(data?.teams ? [{ to: 'teams', label: 'Teams', icon: icon(IconUsersGroup), count: data.teams }] : []),
    { to: 'quality', label: 'Quality', icon: icon(IconChecklist) },
    // The count only once the page has read it: asking for it here would make the sidebar slow.
    { to: 'security', label: 'Security', icon: icon(IconShieldCheck), count: securityCount },
    ...(data && data.sponsoring + data.sponsors > 0
      ? [{ to: 'sponsors', label: 'Sponsors', icon: icon(IconHeart), count: data.sponsoring + data.sponsors }]
      : []),
  ];
  return (
    <>
      <Group gap="sm" wrap="nowrap" px="xs" py="sm" mb="xs" className="repo-identity">
        <Avatar src={data?.avatarUrl ?? `https://github.com/${login}.png`} size={34} radius="md" />
        <Box miw={0} style={{ flex: 1 }}>
          <Text fw={600} size="sm" truncate>
            {data?.name ?? data?.login ?? login}
          </Text>
          <Text size="xs" c="dimmed" truncate>
            Organization
          </Text>
        </Box>
      </Group>
      {items.map(({ count, ...item }) => (
        <NavItemLink
          key={item.to}
          {...item}
          hint={ACCOUNT_HINTS[item.to]}
          to={item.to ? `${base}/${item.to}` : base}
          end={!item.to}
          right={count != null ? <Count>{compact(count)}</Count> : undefined}
          onClick={onNavigate}
          ahead={
            item.to === ''
              ? accountAhead(login)
              : item.to === 'repositories'
                ? accountReposQuery(login, true)
                : accountPageQuery(login, item.to)
          }
        />
      ))}
    </>
  );
}

const Count = ({ children }: { children: ReactNode }) => (
  <Text size="xs" c="dimmed" className="tabular">
    {children}
  </Text>
);

/** Rows of the sidebar still loading: an icon and a label, at the size of the real ones. */
function NavSkeleton({ rows }: { rows: number }) {
  return (
    <Box px="sm" aria-busy="true">
      {Array.from({ length: rows }, (_, i) => (
        <Group key={i} gap={12} h={42} wrap="nowrap">
          <Skeleton height={18} width={18} radius="sm" />
          <Skeleton height={10} width={`${70 - i * 12}%`} radius="xl" />
        </Group>
      ))}
    </Box>
  );
}

/** An account's sidebar before it's known whether the account is an organization. */
function AccountNavigationLoading() {
  return (
    <>
      <Group gap="sm" wrap="nowrap" px="xs" py="sm" mb="xs" className="repo-identity" aria-busy="true">
        <Skeleton height={34} width={34} radius="md" />
        <Box style={{ flex: 1 }}>
          <Skeleton height={10} width="70%" radius="xl" />
          <Skeleton height={8} width="45%" radius="xl" mt={8} />
        </Box>
      </Group>
      <NavSkeleton rows={6} />
    </>
  );
}

function MainNavigation({ onNavigate }: { onNavigate: () => void }) {
  const { data } = useRepos();
  const owners = useOwners();
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  const onRepositories = location.pathname === '/repositories';
  // Which are pinned is kept on this computer: known at once, before your repositories are read.
  const savedPins = useSavedFavorites();
  const pins = savedPins.data?.favorites ?? data?.favorites ?? null;
  // What's known of each pinned repository: from the full list, or the quick one of your own and
  // your pins, whichever has it.
  const own = useOwnRepos(false);
  const known = useMemo(
    () =>
      new Map(
        [...(own.data?.repos ?? []), ...(data?.repos ?? [])].map(
          (r) => [r.fullName.toLowerCase(), r] as const,
        ),
      ),
    [own.data, data],
  );
  // How many pull requests wait for your review, next to the link that lists them.
  const reviews = useMyPulls('open').data?.counts.review;

  // The last repositories opened, exactly as they were opened, pinned ones included.
  const { recent, clear } = useRecentRepos();
  const recentShown = recent.slice(0, 4);

  // Your accounts, blurred: for showing GitMetrics to others without showing who you work for.
  const [accountsHidden, setAccountsHidden] = useLocalStorage({
    key: 'gitmetrics:accounts-hidden',
    defaultValue: false,
    getInitialValueInEffect: false,
  });

  return (
    <>
      <NavItemLink
        to="/"
        label="Home"
        icon={icon(IconHome)}
        hint={MAIN_HINTS.home}
        end
        onClick={onNavigate}
      />
      <NavItemLink
        to="/repositories"
        label="Repositories"
        icon={icon(IconBook2)}
        hint={MAIN_HINTS.repositories}
        active={onRepositories && !params.get('owner')}
        right={<Count>{data ? data.repos.length : ''}</Count>}
        onClick={onNavigate}
      />

      <NavItemLink
        to="/pulls"
        label="Pull requests"
        icon={icon(IconGitPullRequest)}
        hint={
          reviews
            ? `${MAIN_HINTS.pulls}. ${reviews} ${reviews === 1 ? 'waits' : 'wait'} for your review.`
            : MAIN_HINTS.pulls
        }
        right={reviews ? <Count>{reviews}</Count> : undefined}
        onClick={onNavigate}
      />
      <NavItemLink
        to="/radar"
        label="Radar"
        icon={icon(IconRadar)}
        hint={MAIN_HINTS.radar}
        // A faint glow in the logo's red, breathing softly: there's something here worth a look.
        right={<span className="nav-dot" aria-hidden />}
        onClick={onNavigate}
      />

      {/* Until even the quick list of your accounts is here, hold their place. */}
      {!data && owners.length === 0 && (
        <>
          <GroupLabel>Accounts</GroupLabel>
          <NavSkeleton rows={3} />
        </>
      )}
      {owners.length > 1 && (
        <>
          <GroupLabel
            right={
              <Tooltip label={accountsHidden ? 'Show accounts' : 'Hide accounts'} openDelay={400}>
                <UnstyledButton
                  onClick={() => setAccountsHidden(!accountsHidden)}
                  className="group-action"
                  aria-label={accountsHidden ? 'Show accounts' : 'Hide accounts'}
                  aria-pressed={accountsHidden}
                  style={{ display: 'flex' }}
                >
                  {accountsHidden ? (
                    <IconEyeOff size={14} stroke={1.8} />
                  ) : (
                    <IconEye size={14} stroke={1.8} />
                  )}
                </UnstyledButton>
              </Tooltip>
            }
          >
            Accounts
          </GroupLabel>
          <div className={accountsHidden ? 'nav-accounts hidden' : 'nav-accounts'}>
            {owners.map((o) => (
              <NavItemLink
                key={o.login}
                to={`/a/${o.login}`}
                label={o.login}
                icon={<Avatar src={o.avatarUrl} size={18} radius="sm" />}
                // The account's page, and its repositories opened from there.
                active={
                  location.pathname.toLowerCase() === `/a/${o.login.toLowerCase()}` ||
                  (onRepositories && params.get('owner') === o.login)
                }
                // Counted once every repository is read: the quick list's count could still change.
                right={data ? <Count>{o.count}</Count> : undefined}
                onClick={onNavigate}
                ahead={accountAhead(o.login)}
              />
            ))}
          </div>
        </>
      )}

      <GroupLabel>Pinned</GroupLabel>
      {/* The pins in the order they were pinned, as kept here: each with its language and stars once
          a list has them, by name until then, or if none does (one outside your accounts). Only
          before even the pins are known is their place held. */}
      {!pins ? (
        <NavSkeleton rows={2} />
      ) : pins.length ? (
        pins.map((fullName) => {
          const repo = known.get(fullName.toLowerCase());
          const [owner, name] = fullName.split('/') as [string, string];
          return (
            <NavItemLink
              key={fullName}
              to={repoPath(repo ?? { owner, name })}
              label={repo?.name ?? name}
              title={fullName}
              icon={
                <span
                  className="lang-dot"
                  style={{ background: repo ? languageColor(repo.language) : 'var(--mantine-color-dimmed)' }}
                />
              }
              right={repo ? <Count>{compact(repo.stars)}</Count> : undefined}
              onClick={onNavigate}
            />
          );
        })
      ) : (
        <Text size="xs" c="dimmed" px="sm" lh={1.5}>
          Use the pin on any repository to keep it one click away.
        </Text>
      )}

      {recentShown.length > 0 && (
        <>
          <GroupLabel
            right={
              <UnstyledButton onClick={clear} className="group-action" aria-label="Clear recent repositories">
                Clear
              </UnstyledButton>
            }
          >
            Recent
          </GroupLabel>
          {recentShown.map((r) => {
            const [owner, name] = r.fullName.split('/') as [string, string];
            return (
              <NavItemLink
                key={r.fullName}
                to={repoPath({ owner, name })}
                label={name}
                title={r.fullName}
                icon={<Avatar src={r.ownerAvatarUrl} size={18} radius="sm" />}
                onClick={onNavigate}
              />
            );
          })}
        </>
      )}
    </>
  );
}

/**
 * A newer GitMetrics is on npm: a small card in the bottom right corner. Started through npx, one
 * click restarts into it; installed with npm, it gives the command that updates it. GitMetrics
 * looks again every hour while it runs, and the page asks it now and then, so one left open for
 * days still hears of it. Closing it hides it for a week, or until an even newer version comes out.
 */
function UpdatePopup() {
  const { data } = useQuery({
    queryKey: ['update'],
    queryFn: () => api<UpdateInfo>('/update'),
    staleTime: Infinity,
    refetchInterval: 15 * 60_000,
  });
  const restart = useMutation({
    mutationFn: () => post<{ version: string }>('/update/restart'),
    onSuccess: (answer) => markUpdating(answer.version),
  });
  const [dismissed, setDismissed] = useLocalStorage<Dismissed | null>({
    key: 'gitmetrics:update-dismissed',
    defaultValue: null,
    getInitialValueInEffect: false,
  });
  const show = Boolean(data?.available && data.command && !snoozed(dismissed, data.latest));

  return (
    <Affix position={{ bottom: 20, right: 20 }} zIndex={150}>
      <Transition mounted={show} transition="slide-up" duration={220}>
        {(style) => (
          <Paper style={style} className="update-popup" shadow="lg" withBorder role="status">
            <Group justify="space-between" wrap="nowrap" align="center" gap="sm">
              <Group gap={12} wrap="nowrap" align="center">
                <Logo size={36} />
                <Text fw={700}>GitMetrics has a new version</Text>
              </Group>
              <CloseButton
                size="sm"
                aria-label="Dismiss"
                onClick={() => setDismissed({ version: data?.latest ?? '', at: Date.now() })}
              />
            </Group>
            {data?.restart ? (
              <>
                <Text size="sm" mt="md" lh={1.5}>
                  You are missing the latest features and fixes. GitMetrics restarts into {data.latest}, and
                  this page comes back on its own.
                </Text>
                <Button
                  mt="md"
                  fullWidth
                  color="dark"
                  loading={restart.isPending}
                  onClick={() => restart.mutate()}
                >
                  Restart to update
                </Button>
                {restart.isError && (
                  <Text size="xs" c="red" mt={8}>
                    Couldn&apos;t start the new version. Try again in a moment.
                  </Text>
                )}
              </>
            ) : (
              <>
                <Text size="sm" mt="md" lh={1.5}>
                  You are missing the latest features and fixes. Update now, then start GitMetrics again:
                </Text>
                <Group gap={8} wrap="nowrap" mt={10} className="update-command">
                  <Text component="code" size="xs" truncate>
                    <span className="update-prompt" aria-hidden>
                      ${' '}
                    </span>
                    {data?.command}
                  </Text>
                  <CopyButton value={data?.command ?? ''}>
                    {({ copied, copy }) => (
                      <UnstyledButton
                        onClick={copy}
                        className="group-action"
                        aria-label="Copy the update command"
                      >
                        {copied ? 'Copied' : 'Copy'}
                      </UnstyledButton>
                    )}
                  </CopyButton>
                </Group>
              </>
            )}
          </Paper>
        )}
      </Transition>
    </Affix>
  );
}

/** The signed-in account and how much of the hourly GitHub API budget is left. */
function AccountFooter({ onNavigate }: { onNavigate: () => void }) {
  const { data } = useAuth();
  const rate = useRateLimit();
  const viewer = data?.viewer;
  if (!viewer) return null;
  const left = rate.data ? rate.data.remaining / rate.data.limit : null;
  const budget = rate.data
    ? `GitHub allows ${num(rate.data.limit)} API calls an hour. GitMetrics keeps answers, so browsing costs little. Back to ${num(rate.data.limit)} ${relative(rate.data.resetAt)}.`
    : '';
  const link = (
    <UnstyledButton component={NavLink} to="/settings" className="account-footer" onClick={onNavigate}>
      <Group gap="sm" wrap="nowrap">
        <Avatar src={viewer.avatarUrl} size={32} radius="xl" />
        <Box miw={0} style={{ flex: 1 }}>
          <Text size="sm" fw={600} truncate>
            {viewer.name ?? viewer.login}
          </Text>
          <Text size="xs" c="dimmed" truncate>
            @{viewer.login}
          </Text>
        </Box>
        <IconSettings size={17} stroke={1.6} color="var(--mantine-color-dimmed)" />
      </Group>
      {rate.data && left !== null && (
        // What the budget is, for whoever wonders: GitHub's hourly allowance, and when it refills.
        <Tooltip label={budget} position="top" openDelay={400} multiline w={260} fz="xs">
          <Box mt={12}>
            <Group justify="space-between" mb={5}>
              <Text size="xs" c={left < 0.15 ? 'red.6' : 'dimmed'}>
                {left < 0.15 ? 'Few API calls left' : 'API calls left'}
              </Text>
              <Text size="xs" c="dimmed" className="tabular">
                {num(rate.data.remaining)} / {num(rate.data.limit)}
              </Text>
            </Group>
            <Progress
              value={left * 100}
              size={4}
              color={left < 0.15 ? 'red' : 'gray'}
              aria-label={`${num(rate.data.remaining)} of ${num(rate.data.limit)} API calls left this hour`}
            />
          </Box>
        </Tooltip>
      )}
    </UnstyledButton>
  );
  // From the keyboard the link itself takes the focus: the same explanation shows then.
  return budget ? (
    <Tooltip
      label={budget}
      position="top"
      multiline
      w={260}
      fz="xs"
      events={{ hover: false, focus: true, touch: false }}
    >
      {link}
    </Tooltip>
  ) : (
    link
  );
}

/** The search shortcut is "mod + K": Command on macOS, Control everywhere else. */
const IS_MAC =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

function SearchButton({ scope, onClear }: { scope: SearchScope | null; onClear: () => void }) {
  return (
    <UnstyledButton
      // The chip's X clears the scope without opening the search.
      onClick={(event) => {
        if (!(event.target as HTMLElement).closest('[data-scope-clear]')) spotlight.open();
      }}
      className="search-button"
      aria-label={`Search (${IS_MAC ? '⌘K' : 'Ctrl+K'}, or /)`}
      aria-keyshortcuts="Meta+K Control+K /"
    >
      <Group gap="xs" wrap="nowrap">
        <IconSearch size={16} stroke={1.6} style={{ flex: 'none' }} />
        {scope && <ScopeChip scope={scope} onClear={onClear} maxWidth={150} short />}
        {/* What the search finds: repositories, accounts and pull requests, by name or by link. */}
        <Text size="sm" c="dimmed" truncate style={{ flex: 1 }}>
          {scope ? scopePlaceholder(scope) : 'Search repositories, accounts and PRs'}
        </Text>
        <Kbd size="xs" className="search-kbd">
          {IS_MAC ? '⌘ K' : 'Ctrl K'}
        </Kbd>
      </Group>
    </UnstyledButton>
  );
}

function ColorSchemeToggle() {
  const { setColorScheme } = useMantineColorScheme();
  const computed = useComputedColorScheme('dark');
  return (
    <Tooltip label={computed === 'dark' ? 'Light mode' : 'Dark mode'}>
      <ActionIcon
        variant="default"
        size="lg"
        aria-label="Toggle color scheme"
        onClick={() => setColorScheme(computed === 'dark' ? 'light' : 'dark')}
      >
        {computed === 'dark' ? <IconSun size={18} stroke={1.6} /> : <IconMoon size={18} stroke={1.6} />}
      </ActionIcon>
    </Tooltip>
  );
}

function ColorSchemeItem() {
  const { setColorScheme } = useMantineColorScheme();
  const computed = useComputedColorScheme('dark');
  return (
    <Menu.Item
      hiddenFrom="sm"
      closeMenuOnClick={false}
      leftSection={computed === 'dark' ? <IconSun size={16} /> : <IconMoon size={16} />}
      onClick={() => setColorScheme(computed === 'dark' ? 'light' : 'dark')}
    >
      {computed === 'dark' ? 'Light mode' : 'Dark mode'}
    </Menu.Item>
  );
}

function UserMenu() {
  const { data } = useAuth();
  const navigate = useNavigate();
  const client = useQueryClient();
  const viewer = data?.viewer;
  if (!viewer) return null;

  const signOut = async () => {
    await post('/auth/logout');
    client.clear();
    navigate('/login');
  };

  return (
    <Menu position="bottom-end" width={220} shadow="md">
      <Menu.Target>
        <UnstyledButton aria-label="Account menu">
          <Avatar src={viewer.avatarUrl} size={34} radius="xl" />
        </UnstyledButton>
      </Menu.Target>
      <Menu.Dropdown>
        <Menu.Label>
          <Text size="sm" fw={600} c="var(--mantine-color-text)">
            {viewer.name ?? viewer.login}
          </Text>
          <Text size="xs" c="dimmed">
            @{viewer.login}
          </Text>
        </Menu.Label>
        <Menu.Divider />
        <Menu.Item leftSection={<IconUser size={16} />} onClick={() => navigate(`/a/${viewer.login}`)}>
          Your profile
        </Menu.Item>
        <Menu.Item leftSection={<IconSettings size={16} />} onClick={() => navigate('/settings')}>
          Settings
        </Menu.Item>
        {/* On a phone the top bar has no room for the theme switch: it lives here too. */}
        <ColorSchemeItem />
        <Menu.Divider />
        <Menu.Item color="red" leftSection={<IconLogout size={16} />} onClick={signOut}>
          Sign out
        </Menu.Item>
      </Menu.Dropdown>
    </Menu>
  );
}

/** What the search lists: results, in named groups or alone. */
type SpotlightGroups = (SpotlightActionData | { group: string; actions: SpotlightActionData[] })[];

/** A typed owner/name, or a pasted GitHub link, turned into owner/name. */
export function parseRepoQuery(text: string): string {
  const trimmed = text.trim();
  const link = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+)/i.exec(trimmed);
  return link ? `${link[1]}/${link[2]!.replace(/\.git$/, '')}` : trimmed;
}

/** Same rule as the server: name characters in words, or owner/name. */
const SEARCHABLE = /^(?:[\w.-]+(?: [\w.-]+)*|[a-z\d-]+\/[\w.-]*)$/i;
const FULL_NAME = /^[a-z\d-]+\/[\w.-]+$/i;

/** Pages and your repositories matching the query: by name first, then by description or topic. */
function matchActions(query: string, actions: SpotlightActionData[]) {
  const q = query.trim().toLowerCase();
  if (!q) return actions;
  const byLabel = actions.filter((a) => a.label?.toLowerCase().includes(q));
  const byOther = actions.filter(
    (a) =>
      !byLabel.includes(a) &&
      (a.description?.toLowerCase().includes(q) ||
        (a.keywords as string[] | undefined)?.some((k) => k.toLowerCase().includes(q))),
  );
  return [...byLabel, ...byOther];
}

const stars = (count: number) => (
  <Group gap={4} wrap="nowrap">
    <IconStar size={14} stroke={1.6} />
    <Text size="xs">{compact(count)}</Text>
  </Group>
);

function RepoSpotlight({ scope, onClear }: { scope: SearchScope | null; onClear: () => void }) {
  const { data } = useRepos();
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  // The repository's pages, as its sidebar lists them: what it has, known from its overview. Watched,
  // so they show once it's read, but never asked for here (off: it only follows what's cached).
  const scopedOverview = useQuery({
    ...sectionQuery<OverviewResponse>(
      scope?.kind === 'repo' ? scope.owner : '',
      scope?.kind === 'repo' ? scope.name : '',
      'overview',
    ),
    enabled: false,
  });
  const scopedRepo = scope?.kind === 'repo' ? scopedOverview.data?.repo : null;
  const repoPages = repoSections(scopedRepo).flatMap((section) => section.items);
  const scoped = useScopedActions(scope, query, navigate, stars, repoPages);
  // The chip's width, so the typed text starts after it; on a phone, a shorter chip and a word.
  const { ref: chipRef, width: chipWidth } = useElementSize();
  const narrow = useMatches({ base: true, sm: false });
  const text = parseRepoQuery(query);
  const [debounced] = useDebouncedValue(text, 300);
  // A pull request opens its own page, before anything else, with no search.
  const pull = parsePullQuery(query);
  // Within a scope, only its own searches run: these would cost GitHub searches for nothing shown.
  const searchable =
    !scope && !pull && debounced.length >= 2 && debounced.length <= 100 && SEARCHABLE.test(debounced);

  // Accounts: yours that match, then GitHub's, in their own group below everything else. Their
  // search is a request of its own, so it never slows or breaks the repository search.
  const account = pull || scope ? null : parseAccountQuery(query);
  const [accountTerm] = useDebouncedValue(account?.login ?? '', 300);
  const accountSearch = useAccountSearch(
    accountTerm,
    Boolean(account) && accountTerm === account?.login && accountTerm.length >= 3,
  );
  const owners = useOwners();

  // GitHub is searched only once you type, and only below your own repositories.
  const search = useQuery({
    queryKey: ['search', debounced.toLowerCase()],
    queryFn: () => api<SearchResponse>(`/search/repos?q=${encodeURIComponent(debounced)}`),
    enabled: searchable,
    staleTime: 10 * 60_000,
  });

  const own = data?.repos ?? [];
  const ownNames = new Set(own.map((r) => r.fullName.toLowerCase()));
  const pageAction = (
    id: string,
    label: string,
    Icon: typeof IconHome,
    to: string,
    description: string,
  ): SpotlightActionData => ({
    id,
    label,
    description,
    leftSection: <Icon size={20} stroke={1.5} />,
    onClick: () => navigate(to),
  });
  const pages: SpotlightActionData[] = [
    pageAction('home', 'Home', IconHome, '/', MAIN_HINTS.home),
    pageAction('repositories', 'Repositories', IconBook2, '/repositories', MAIN_HINTS.repositories),
    pageAction('pulls', 'Pull requests', IconGitPullRequest, '/pulls', MAIN_HINTS.pulls),
    pageAction('radar', 'Radar', IconRadar, '/radar', MAIN_HINTS.radar),
    pageAction('settings', 'Settings', IconSettings, '/settings', MAIN_HINTS.settings),
  ];
  const mine: SpotlightActionData[] = own.map((r) => ({
    id: r.fullName,
    label: r.fullName,
    description: cleanText(r.description) || undefined,
    keywords: [r.name, r.language ?? '', ...r.topics],
    leftSection: <Avatar src={r.ownerAvatarUrl} size={26} radius="md" />,
    rightSection: stars(r.stars),
    onClick: () => navigate(repoPath(r)),
  }));
  // Before anything is typed: the pages, then the repositories opened last, to get back to at once.
  const { recent } = useRecentRepos();
  const recentActions: SpotlightActionData[] = recent.slice(0, 5).map((r) => {
    const known = own.find((o) => o.fullName.toLowerCase() === r.fullName.toLowerCase());
    const [owner, name] = r.fullName.split('/') as [string, string];
    return {
      id: `recent:${r.fullName}`,
      label: r.fullName,
      description: cleanText(known?.description) || undefined,
      leftSection: <Avatar src={r.ownerAvatarUrl} size={26} radius="md" />,
      rightSection: known ? stars(known.stars) : undefined,
      onClick: () => navigate(repoPath({ owner, name })),
    };
  });
  const local: SpotlightGroups = text
    ? [
        { group: 'Pages', actions: matchActions(text, pages).slice(0, 3) },
        { group: 'Your repositories', actions: matchActions(text, mine).slice(0, 6) },
      ]
    : [
        // The app's own pages first, with no heading: they read as what they are.
        ...pages,
        recentActions.length
          ? { group: 'Recent repositories', actions: recentActions }
          : { group: 'Your repositories', actions: mine.slice(0, 4) },
      ];

  const elsewhere: SpotlightActionData[] = [];
  if (pull) {
    const path = `${pull.owner}/${pull.name}`;
    elsewhere.push({
      id: `pull:${path}#${pull.number}`,
      label: `${path} #${pull.number}`,
      description: 'Open this pull request',
      leftSection: <IconGitPullRequest size={20} stroke={1.5} />,
      onClick: () => navigate(`/r/${path}/pull/${pull.number}`),
    });
  } else if (text) {
    const results = searchable && debounced === text ? (search.data?.repos ?? []) : [];
    // An exact owner/name opens directly, even before (or without) a search result for it.
    if (FULL_NAME.test(text) && !ownNames.has(text.toLowerCase())) {
      const [owner, name] = text.split('/') as [string, string];
      const found = results.find((r) => r.fullName.toLowerCase() === text.toLowerCase());
      elsewhere.push({
        id: `open:${text}`,
        label: found?.fullName ?? text,
        description: cleanText(found?.description) || 'Open this repository',
        leftSection: found ? (
          <Avatar src={found.ownerAvatarUrl} size={26} radius="md" />
        ) : (
          <IconWorld size={20} stroke={1.5} />
        ),
        rightSection: found ? stars(found.stars) : undefined,
        onClick: () => navigate(found ? repoPath(found) : `/r/${owner}/${name}`),
      });
    }
    for (const r of results) {
      const key = r.fullName.toLowerCase();
      if (ownNames.has(key) || elsewhere.some((a) => a.id.toLowerCase() === `open:${key}`)) continue;
      elsewhere.push({
        id: `github:${r.fullName}`,
        label: r.fullName,
        description: cleanText(r.description) || undefined,
        leftSection: <Avatar src={r.ownerAvatarUrl} size={26} radius="md" />,
        rightSection: stars(r.stars),
        onClick: () => navigate(repoPath(r)),
      });
    }
  }

  const accounts: SpotlightActionData[] = [];
  if (account) {
    const term = account.login.toLowerCase();
    const seen = new Set<string>();
    const add = (item: SpotlightActionData & { login: string }) => {
      const key = item.login.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      const { login, ...action } = item;
      accounts.push({ ...action, id: `account:${login}`, onClick: () => navigate(`/a/${login}`) });
    };
    const hits = accountTerm === account.login ? (accountSearch.data?.accounts ?? []) : [];
    const found = hits.find((h) => h.login.toLowerCase() === term);
    // A link or @login opens that account, even before (or without) a search result for it.
    if (account.exact) {
      add({
        id: '',
        login: found?.login ?? account.login,
        label: found?.login ?? account.login,
        description: 'Open this account',
        leftSection: found ? (
          <Avatar src={found.avatarUrl} size={26} radius={found.kind === 'user' ? 'xl' : 'md'} />
        ) : (
          <IconUser size={20} stroke={1.5} />
        ),
      });
    }
    for (const o of owners.filter((o) => o.login.toLowerCase().includes(term))) {
      add({
        id: '',
        login: o.login,
        label: o.login,
        description: `${o.count} of your repositories`,
        leftSection: <Avatar src={o.avatarUrl} size={26} radius="md" />,
      });
    }
    for (const h of hits) {
      add({
        id: '',
        login: h.login,
        label: h.login,
        description: h.kind === 'organization' ? 'Organization' : 'User',
        leftSection: <Avatar src={h.avatarUrl} size={26} radius={h.kind === 'user' ? 'xl' : 'md'} />,
      });
    }
  }

  const groups: SpotlightGroups = pull
    ? [{ group: 'Pull request', actions: elsewhere }]
    : [
        ...local,
        { group: 'On GitHub', actions: elsewhere.slice(0, 6) },
        { group: 'Accounts', actions: accounts.slice(0, 4) },
      ];
  const actions = (scope ? scoped.actions : groups).filter((g) => !('actions' in g) || g.actions.length);
  const searching =
    (searchable && (search.isFetching || debounced !== text)) ||
    (Boolean(account) && accountSearch.isFetching);

  const nothingFound = scope
    ? scoped.searching
      ? 'Searching GitHub…'
      : 'Nothing here matches your search'
    : searching
      ? 'Searching GitHub…'
      : 'No repository or account matches your search';

  return (
    <Spotlight.Root
      query={query}
      onQueryChange={setQuery}
      shortcut={['mod + K', '/']}
      scrollable
      maxHeight="min(560px, calc(100dvh - 200px))"
    >
      <Spotlight.Search
        leftSection={
          scope ? (
            <Group gap={8} wrap="nowrap" ref={chipRef} pl={12}>
              <IconSearch size={18} stroke={1.5} style={{ flex: 'none' }} />
              <ScopeChip scope={scope} onClear={onClear} maxWidth={narrow ? 140 : 180} />
            </Group>
          ) : (
            <IconSearch size={18} stroke={1.5} />
          )
        }
        leftSectionWidth={scope ? chipWidth + 20 : undefined}
        // Mantine lets clicks through the left section by default: the chip's X has to get them.
        leftSectionPointerEvents={scope ? 'auto' : undefined}
        placeholder={
          scope
            ? narrow
              ? 'Search…'
              : scopePlaceholder(scope)
            : narrow
              ? 'Repositories, accounts, links…'
              : 'Jump to a repository or account, search GitHub, or paste a link…'
        }
        // As on GitHub: Backspace in an empty search lets go of the scope.
        onKeyDown={(event) => {
          if (scope && event.key === 'Backspace' && !query) onClear();
        }}
      />
      {actions.length > 0 && (
        <Spotlight.ActionsList>
          {actions.map((item) =>
            'actions' in item ? (
              <Spotlight.ActionsGroup key={item.group} label={item.group}>
                {item.actions.map((action) => (
                  <SpotlightItem key={action.id} action={action} />
                ))}
              </Spotlight.ActionsGroup>
            ) : (
              <SpotlightItem key={item.id} action={item} />
            ),
          )}
        </Spotlight.ActionsList>
      )}
      {actions.length === 0 && <Spotlight.Empty>{nothingFound}</Spotlight.Empty>}
    </Spotlight.Root>
  );
}

/** One result outside any group. */
function SpotlightItem({ action: { id: _id, group: _group, ...action } }: { action: SpotlightActionData }) {
  return <Spotlight.Action highlightQuery {...action} />;
}

/** The organization pages' names, as its sidebar has them, for the bar that says where you are. */
const ACCOUNT_PAGE_LABELS: Record<string, string> = {
  '': 'Overview',
  repositories: 'Repositories',
  people: 'People',
  teams: 'Teams',
  quality: 'Quality',
  security: 'Security',
  sponsors: 'Sponsors',
};

/** Every page a repository may have, to name the one an address opens. */
const REPO_PAGES = REPO_SECTIONS.flatMap((section) => section.items);

/** A repository's page, by the part of its address after owner/name. */
function repoPageLabel(rest: string): string {
  const [first = '', number] = rest.split('/');
  if (first === 'pull' && number) return `Pull request #${number}`;
  return REPO_PAGES.find((p) => p.to === first)?.label ?? 'Overview';
}

/**
 * On a phone, where the sidebar hides behind the menu: which repository or organization this is
 * and which of its pages, in one line under the top bar, that opens its sections when tapped.
 */
function PhoneContext({
  avatarUrl,
  owner,
  name,
  page,
  opened,
  onOpen,
}: {
  avatarUrl: string;
  owner?: string;
  name: string;
  page: string;
  opened: boolean;
  onOpen: () => void;
}) {
  return (
    <UnstyledButton
      hiddenFrom="sm"
      className="phone-context"
      onClick={onOpen}
      aria-expanded={opened}
      aria-label={`${owner ? `${owner}/${name}` : name}, ${page}. Show its pages`}
    >
      <Avatar src={avatarUrl} size={22} radius="sm" />
      <Text size="sm" truncate miw={0} style={{ flex: 1 }}>
        {owner && (
          <Text span c="dimmed" inherit>
            {owner} /{' '}
          </Text>
        )}
        <Text span fw={600} inherit>
          {name}
        </Text>
      </Text>
      <Group gap={4} wrap="nowrap" className="phone-context-page">
        <Text size="sm" c="dimmed" truncate maw={150}>
          {page}
        </Text>
        <IconSelector size={15} stroke={1.6} style={{ flex: 'none' }} />
      </Group>
    </UnstyledButton>
  );
}

export function Layout() {
  const [opened, { toggle, close }] = useDisclosure();
  const repoMatch = useMatch('/r/:owner/:repo/*');
  const accountMatch = useMatch('/a/:login/*');
  const account = useAccount(accountMatch?.params.login ?? '');
  const { data: auth } = useAuth();
  const owners = useOwners();
  // An account's kind before it's read, so its sidebar shows at once: your own login is a user, and
  // any other owner in your repositories is an organization, as your list holds only yours and your
  // organizations'. Anyone else waits for the account, a placeholder in the meantime.
  const login = accountMatch?.params.login?.toLowerCase();
  const kind =
    account.data?.kind ??
    (!login
      ? undefined
      : login === auth?.viewer?.login.toLowerCase()
        ? 'user'
        : owners.some((o) => o.login.toLowerCase() === login)
          ? 'organization'
          : undefined);
  const orgLogin = kind === 'organization' ? accountMatch?.params.login : undefined;
  const accountPending = Boolean(accountMatch) && !kind && account.isLoading;
  // From a repository, back to its owner's repositories: an organization's own list, or the list
  // filtered to the user, under GitHub's spelling of the login once known.
  const repoOwner = useAccount(repoMatch?.params.owner ?? '');
  const ownerLogin = repoOwner.data?.login ?? repoMatch?.params.owner ?? '';
  const ownedByOrganization = repoOwner.data?.kind === 'organization';
  const location = useLocation();

  // With the home page about an organization, the search is about it too on every page that isn't
  // a repository's or an account's own, which scope it themselves: from the app's opening, until
  // its chip is cleared; then on all of them as it is without, until the app is opened again.
  const homeOrg = useHomeFocus();
  const homeChoices = useHomeChoices();
  const [homeSearch] = useHomeSearchScope();
  const [homeScoped, setHomeScoped] = useState(true);
  // Turned on in Settings: on at once, even where its chip was cleared.
  useEffect(() => {
    if (homeSearch) setHomeScoped(true);
  }, [homeSearch]);
  const homeScope = homeSearch && homeScoped && !repoMatch && !accountMatch ? homeOrg : null;

  // The search scoped to the repository or account being looked at, until its chip is cleared;
  // the next repository or account scopes it again, as on GitHub.
  const scopeKey = repoMatch
    ? `r:${repoMatch.params.owner}/${repoMatch.params.repo}`.toLowerCase()
    : accountMatch
      ? `a:${accountMatch.params.login}`.toLowerCase()
      : homeScope
        ? `h:${homeScope}`.toLowerCase()
        : null;
  const [unscoped, setUnscoped] = useState<string | null>(null);
  useEffect(() => setUnscoped(null), [scopeKey]);
  const avatar = (who: string, url?: string) => url ?? `https://github.com/${who}.png?size=40`;
  const searchScope: SearchScope | null =
    !scopeKey || unscoped === scopeKey
      ? null
      : repoMatch
        ? {
            kind: 'repo',
            owner: repoOwner.data?.login ?? repoMatch.params.owner ?? '',
            name: repoMatch.params.repo ?? '',
            avatarUrl: avatar(repoMatch.params.owner ?? '', repoOwner.data?.avatarUrl),
          }
        : accountMatch
          ? {
              kind: 'account',
              login: account.data?.login ?? accountMatch.params.login ?? '',
              organization: kind === 'organization',
              avatarUrl: avatar(accountMatch.params.login ?? '', account.data?.avatarUrl),
            }
          : homeScope
            ? {
                kind: 'account',
                login: homeScope,
                organization: true,
                avatarUrl: avatar(
                  homeScope,
                  homeChoices.accounts.find((a) => a.login.toLowerCase() === homeScope.toLowerCase())
                    ?.avatarUrl,
                ),
              }
            : null;
  const clearScope = () => {
    // The home organization's scope let go of: gone from every page it was on.
    if (scopeKey?.startsWith('h:')) setHomeScoped(false);
    else setUnscoped(scopeKey);
  };

  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [location.pathname]);

  return (
    <AppShell
      header={{ height: 60 }}
      navbar={{ width: 248, breakpoint: 'sm', collapsed: { mobile: !opened } }}
      padding={{ base: 'md', md: 'xl' }}
    >
      {/* Once per computer, after signing in: open GitMetrics like any app next time. */}
      <LaunchOffer />
      <AppShell.Header className="app-header">
        <Group h="100%" px="md" justify="space-between" wrap="nowrap">
          <Group gap="sm" wrap="nowrap">
            <Burger opened={opened} onClick={toggle} hiddenFrom="sm" size="sm" />
            <UnstyledButton component={NavLink} to="/">
              <Group gap={10} wrap="nowrap">
                <Logo />
                <Text fw={700} fz={17} style={{ letterSpacing: -0.3 }} className="brand-name">
                  GitMetrics
                </Text>
              </Group>
            </UnstyledButton>
          </Group>
          {/* The bell hangs beside the search, so the search stays centered. */}
          <Box pos="relative" visibleFrom="sm">
            <SearchButton scope={searchScope} onClear={clearScope} />
            <Box pos="absolute" left="calc(100% + 6px)" top={0}>
              <MonitorBell />
            </Box>
          </Box>
          <Group gap="sm" wrap="nowrap">
            <ActionIcon
              variant="default"
              size="lg"
              hiddenFrom="sm"
              onClick={() => spotlight.open()}
              aria-label="Search"
            >
              <IconSearch size={18} stroke={1.6} />
            </ActionIcon>
            <Box hiddenFrom="sm">
              <MonitorBell />
            </Box>
            {/* On a phone, Settings has it: the top bar keeps to search, the bell and you. */}
            <Box visibleFrom="sm">
              <ColorSchemeToggle />
            </Box>
            <UserMenu />
          </Group>
        </Group>
      </AppShell.Header>

      {/* No padding on the navbar itself: the scrollbar runs flush along the edge, from the header
          to the footer, and the padding lives inside the scrolled content instead. */}
      <AppShell.Navbar p={0}>
        <AppShell.Section
          grow
          component={ScrollArea}
          scrollbarSize={6}
          type="hover"
          className="navbar-scroll"
        >
          <Box p="sm" pr={14}>
            {repoMatch ? (
              <>
                {/* Back to its owner: a person's page, named; an organization's list of repositories. */}
                <NavItemLink
                  to={ownedByOrganization ? `/a/${ownerLogin}/repositories` : `/a/${ownerLogin}`}
                  label={ownedByOrganization ? 'All repositories' : ownerLogin}
                  icon={icon(IconArrowLeft)}
                  onClick={close}
                />
                <Box mt="sm" />
                <RepoNavigation
                  owner={repoMatch.params.owner!}
                  repo={repoMatch.params.repo!}
                  onNavigate={close}
                />
              </>
            ) : orgLogin || accountPending ? (
              <>
                <NavItemLink to="/" label="Home" icon={icon(IconArrowLeft)} onClick={close} />
                <Box mt="sm" />
                {orgLogin ? (
                  <OrgNavigation login={orgLogin} onNavigate={close} />
                ) : (
                  <AccountNavigationLoading />
                )}
              </>
            ) : (
              <MainNavigation onNavigate={close} />
            )}
          </Box>
        </AppShell.Section>
        <AppShell.Section className="navbar-footer">
          <AccountFooter onNavigate={close} />
        </AppShell.Section>
      </AppShell.Navbar>

      <AppShell.Main>
        {repoMatch ? (
          <PhoneContext
            avatarUrl={avatar(repoMatch.params.owner ?? '', repoOwner.data?.avatarUrl)}
            owner={repoOwner.data?.login ?? repoMatch.params.owner ?? ''}
            name={repoMatch.params.repo ?? ''}
            page={repoPageLabel(repoMatch.params['*'] ?? '')}
            opened={opened}
            onOpen={toggle}
          />
        ) : orgLogin && accountMatch ? (
          <PhoneContext
            avatarUrl={avatar(orgLogin, account.data?.avatarUrl)}
            name={account.data?.name ?? account.data?.login ?? orgLogin}
            page={ACCOUNT_PAGE_LABELS[accountMatch.params['*'] ?? ''] ?? 'Overview'}
            opened={opened}
            onOpen={toggle}
          />
        ) : null}
        <Box maw={1280} mx="auto">
          <Outlet />
        </Box>
      </AppShell.Main>
      <RepoSpotlight scope={searchScope} onClear={clearScope} />
      <UpdatePopup />
    </AppShell>
  );
}
