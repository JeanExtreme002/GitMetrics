import {
  ActionIcon,
  Affix,
  AppShell,
  Avatar,
  Box,
  Burger,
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
  IconChevronRight,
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
import { MarkGithubIcon } from '@primer/octicons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { NavLink, Outlet, useLocation, useMatch, useNavigate } from 'react-router';
import { api, post } from '../lib/api';
import { cleanText, compact, num, relative } from '../lib/format';
import { languageColor } from '../lib/languages';
import { useRecentRepos } from '../lib/recent';
import { snoozed, type Dismissed } from '../lib/update';
import { accountAhead, usePrefetchIntent, type Ahead } from '../lib/prefetch';
import {
  isPinned,
  sectionQuery,
  accountPageQuery,
  accountReposQuery,
  type Section,
  useAccount,
  useAccountSearch,
  useAuth,
  useMyPulls,
  useOwners,
  useRateLimit,
  useRepos,
} from '../lib/queries';
import { parseAccountQuery } from '../lib/accounts';
import { parsePullQuery } from '../lib/pulls';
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
    ],
  },
  {
    group: 'Code',
    items: [{ to: 'code', label: 'Hotspots', icon: icon(IconCode), hint: 'The files that change the most' }],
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

/** "15 stars", "1 contributor": a count and its noun, for the hints that carry the sidebar's numbers. */
const counted = (count: number, one: string, many = `${one}s`) => `${num(count)} ${count === 1 ? one : many}`;

function NavItemLink({
  to,
  label,
  icon,
  hint,
  detail,
  end,
  right,
  active,
  title,
  onClick,
  ahead,
}: NavItem & {
  /** A number about the page, under its hint: kept off the row, so the sidebar reads as places. */
  detail?: string;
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
  if (!hint && !detail) return link;
  // What the page shows, beside the sidebar after a short rest: there for whoever wonders, never in
  // the way of whoever knows.
  return (
    <Tooltip
      label={
        <>
          {hint}
          {detail && <span className="nav-hint-detail">{detail}</span>}
        </>
      }
      position="right"
      offset={14}
      openDelay={550}
      multiline
      maw={240}
      fz="xs"
    >
      {link}
    </Tooltip>
  );
}

function GroupLabel({ children }: { children: ReactNode }) {
  return (
    <Text size="xs" fw={500} c="dimmed" px="sm" className="nav-group-label">
      {children}
    </Text>
  );
}

/**
 * A secondary group of the home sidebar (pinned, recent, accounts) that folds under its label, so
 * the four main places stand alone. Folded or not is remembered on this computer.
 */
function NavSection({
  id,
  label,
  defaultOpen,
  action,
  folded,
  children,
}: {
  id: string;
  label: string;
  defaultOpen: boolean;
  /** A quiet action beside the label, such as Clear: shown while the section is open. */
  action?: ReactNode;
  /** What still shows while folded: the row of the page you're on, so where you are never hides. */
  folded?: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useLocalStorage({
    key: `gitmetrics:nav-${id}`,
    defaultValue: defaultOpen,
    getInitialValueInEffect: false,
  });
  return (
    <Box className="nav-section">
      <Group justify="space-between" wrap="nowrap" pr="sm" className="nav-section-head">
        <UnstyledButton
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          className="nav-section-toggle"
          px="sm"
        >
          <Text span size="xs" fw={500}>
            {label}
          </Text>
          <IconChevronRight
            size={12}
            stroke={2}
            className="nav-section-chevron"
            data-open={open || undefined}
          />
        </UnstyledButton>
        {open && action}
      </Group>
      {open ? children : folded}
    </Box>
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

  // The counts of the sections they open, in their hints: the rows stay names, quick to scan.
  const stars = overview.data?.repo.stars ?? summary?.stars;
  const totals = overview.data?.totals;
  const details: Record<string, string | undefined> = {
    stars: stars != null ? counted(stars, 'star') : undefined,
    issues: totals ? `${num(totals.openIssues)} open` : undefined,
    pulls: totals ? `${num(totals.openPullRequests)} open` : undefined,
    contributors: totals?.contributors != null ? counted(totals.contributors, 'contributor') : undefined,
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
      {REPO_SECTIONS.map(({ group, items }) => (
        <Box key={group || 'main'}>
          {group && <GroupLabel>{group}</GroupLabel>}
          {items.map((item) => (
            <NavItemLink
              key={item.to}
              {...item}
              to={item.to ? `${base}/${item.to}` : base}
              end={!item.to}
              detail={details[item.to]}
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
  // Each count in its page's hint, as in a repository's sidebar.
  const items: (NavItem & { detail?: string })[] = [
    { to: '', label: 'Overview', icon: icon(IconLayoutDashboard) },
    {
      to: 'repositories',
      label: 'Repositories',
      icon: icon(IconBook2),
      detail: data ? counted(data.repositories.total, 'repository', 'repositories') : undefined,
    },
    {
      to: 'people',
      label: 'People',
      icon: icon(IconUsers),
      detail: data?.members != null ? counted(data.members, 'member') : undefined,
    },
    ...(data?.teams
      ? [{ to: 'teams', label: 'Teams', icon: icon(IconUsersGroup), detail: counted(data.teams, 'team') }]
      : []),
    { to: 'quality', label: 'Quality', icon: icon(IconChecklist) },
    // The count only once the page has read it: asking for it here would make the sidebar slow.
    {
      to: 'security',
      label: 'Security',
      icon: icon(IconShieldCheck),
      detail: securityCount != null ? counted(securityCount, 'open alert') : undefined,
    },
    ...(data && data.sponsoring + data.sponsors > 0
      ? [
          {
            to: 'sponsors',
            label: 'Sponsors',
            icon: icon(IconHeart),
            detail: `Supports ${num(data.sponsoring)}, supported by ${num(data.sponsors)}`,
          },
        ]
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
      {items.map((item) => (
        <NavItemLink
          key={item.to}
          {...item}
          hint={ACCOUNT_HINTS[item.to]}
          to={item.to ? `${base}/${item.to}` : base}
          end={!item.to}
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
  const pinned = (data?.repos ?? []).filter((r) => isPinned(data?.favorites ?? [], r.fullName));
  // How many pull requests wait for your review, next to the link that lists them.
  const reviews = useMyPulls('open').data?.counts.review;

  // The last repositories opened, exactly as they were opened, pinned ones included.
  const { recent, clear } = useRecentRepos();
  const recentShown = recent.slice(0, 3);

  // Your accounts, blurred: for showing GitMetrics to others without showing who you work for.
  const [accountsHidden, setAccountsHidden] = useLocalStorage({
    key: 'gitmetrics:accounts-hidden',
    defaultValue: false,
    getInitialValueInEffect: false,
  });
  const accountActive = (login: string) =>
    location.pathname.toLowerCase() === `/a/${login.toLowerCase()}` ||
    (onRepositories && params.get('owner') === login);
  const accountLink = (o: (typeof owners)[number]) => (
    <NavItemLink
      key={o.login}
      to={`/a/${o.login}`}
      label={o.login}
      icon={<Avatar src={o.avatarUrl} size={18} radius="sm" />}
      detail={counted(o.count, 'of your repositories', 'of your repositories')}
      // The account's page, and its repositories opened from there.
      active={accountActive(o.login)}
      onClick={onNavigate}
      ahead={accountAhead(o.login)}
    />
  );
  const activeAccount = owners.find((o) => accountActive(o.login));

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
        detail={data ? counted(data.repos.length, 'repository', 'repositories') : undefined}
        active={onRepositories && !params.get('owner')}
        onClick={onNavigate}
      />
      <NavItemLink
        to="/pulls"
        label="Pull requests"
        icon={icon(IconGitPullRequest)}
        hint={MAIN_HINTS.pulls}
        detail={reviews ? `${reviews} ${reviews === 1 ? 'waits' : 'wait'} for your review` : undefined}
        // The one number on the sidebar: something waits for you.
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

      <Box className="nav-secondary">
        <NavSection id="pinned" label="Pinned" defaultOpen>
          {/* Until your repositories load, which are pinned isn't known: no "nothing pinned" yet. */}
          {!data ? (
            <NavSkeleton rows={2} />
          ) : pinned.length ? (
            pinned.map((r) => (
              <NavItemLink
                key={r.id}
                to={repoPath(r)}
                label={r.name}
                title={r.fullName}
                icon={<span className="lang-dot" style={{ background: languageColor(r.language) }} />}
                detail={`${r.fullName} · ${counted(r.stars, 'star')}`}
                onClick={onNavigate}
              />
            ))
          ) : (
            <Text size="xs" c="dimmed" px="sm" py={4}>
              Pin a repository to keep it here
            </Text>
          )}
        </NavSection>

        {recentShown.length > 0 && (
          <NavSection
            id="recent"
            label="Recent"
            defaultOpen
            action={
              <UnstyledButton onClick={clear} className="group-action" aria-label="Clear recent repositories">
                Clear
              </UnstyledButton>
            }
          >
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
          </NavSection>
        )}

        {/* Folded at first: the Repositories page filters by account too. While your repositories
            load, the accounts they belong to aren't known yet. */}
        {(!data || owners.length > 1) && (
          <NavSection
            id="accounts"
            label="Accounts"
            defaultOpen={false}
            action={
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
            folded={
              activeAccount && (
                <div className={accountsHidden ? 'nav-accounts hidden' : 'nav-accounts'}>
                  {accountLink(activeAccount)}
                </div>
              )
            }
          >
            {!data ? (
              <NavSkeleton rows={3} />
            ) : (
              <div className={accountsHidden ? 'nav-accounts hidden' : 'nav-accounts'}>
                {owners.map(accountLink)}
              </div>
            )}
          </NavSection>
        )}
      </Box>
    </>
  );
}

/**
 * A newer GitMetrics is on npm: a small card in the bottom right corner with the command that
 * updates it. Started through npx GitMetrics updates itself, so this mostly shows for a global
 * install. Closing it hides it for a week, or until an even newer version comes out.
 */
function UpdatePopup() {
  const { data } = useQuery({
    queryKey: ['update'],
    queryFn: () => api<UpdateInfo>('/update'),
    staleTime: Infinity,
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
    ? `${num(rate.data.remaining)} of the ${num(rate.data.limit)} API calls GitHub allows an hour are left. GitMetrics keeps answers, so browsing costs little. Back to ${num(rate.data.limit)} ${relative(rate.data.resetAt)}.`
    : '';
  const low = left !== null && left < 0.15;
  // You and the budget in two lines: your login is in the menu under your picture.
  const link = (
    <UnstyledButton
      component={NavLink}
      to="/settings"
      className="account-footer"
      onClick={onNavigate}
      aria-label={`Settings, signed in as @${viewer.login}`}
    >
      <Group gap={10} wrap="nowrap">
        <Avatar src={viewer.avatarUrl} size={24} radius="xl" />
        <Text size="sm" fw={500} truncate style={{ flex: 1 }}>
          {viewer.name ?? viewer.login}
        </Text>
        <IconSettings size={16} stroke={1.6} color="var(--mantine-color-dimmed)" />
      </Group>
      {rate.data && left !== null && (
        // What the budget is, for whoever wonders: GitHub's hourly allowance, and when it refills.
        <Tooltip label={budget} position="top" openDelay={400} multiline w={260} fz="xs">
          <Group gap={10} wrap="nowrap" mt={10}>
            <Progress
              value={left * 100}
              size={3}
              color={low ? 'red' : 'gray'}
              style={{ flex: 1 }}
              aria-label={`${num(rate.data.remaining)} of ${num(rate.data.limit)} API calls left this hour`}
            />
            <Text size="xs" c={low ? 'red.6' : 'dimmed'} className="tabular" style={{ flex: 'none' }}>
              {low ? `Only ${num(rate.data.remaining)} calls left` : `${num(rate.data.remaining)} calls left`}
            </Text>
          </Group>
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
        variant="subtle"
        color="gray"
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
        <Menu.Item
          leftSection={<MarkGithubIcon size={16} />}
          component="a"
          href={viewer.htmlUrl}
          target="_blank"
        >
          GitHub profile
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

/** A repository's pages, as its sidebar lists them, for the search scoped to it. */
const REPO_PAGES = REPO_SECTIONS.flatMap((section) => section.items);

function RepoSpotlight({ scope, onClear }: { scope: SearchScope | null; onClear: () => void }) {
  const { data } = useRepos();
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const scoped = useScopedActions(scope, query, navigate, stars, REPO_PAGES);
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
    // One line per page: what it shows still finds it ("API usage" finds Settings).
    keywords: [description],
    className: 'spotlight-page',
    leftSection: <Icon size={18} stroke={1.5} />,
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
  const ownerRepositories =
    repoOwner.data?.kind === 'organization'
      ? `/a/${ownerLogin}/repositories`
      : `/repositories?owner=${encodeURIComponent(ownerLogin)}`;
  const location = useLocation();

  // The search scoped to the repository or account being looked at, until its chip is cleared;
  // the next repository or account scopes it again, as on GitHub.
  const scopeKey = repoMatch
    ? `r:${repoMatch.params.owner}/${repoMatch.params.repo}`.toLowerCase()
    : accountMatch
      ? `a:${accountMatch.params.login}`.toLowerCase()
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
        : {
            kind: 'account',
            login: account.data?.login ?? accountMatch?.params.login ?? '',
            organization: kind === 'organization',
            avatarUrl: avatar(accountMatch?.params.login ?? '', account.data?.avatarUrl),
          };
  const clearScope = () => setUnscoped(scopeKey);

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
                <Box className="nav-back">
                  <NavItemLink
                    to={ownerRepositories}
                    label="All repositories"
                    icon={icon(IconArrowLeft)}
                    onClick={close}
                  />
                </Box>
                <RepoNavigation
                  owner={repoMatch.params.owner!}
                  repo={repoMatch.params.repo!}
                  onNavigate={close}
                />
              </>
            ) : orgLogin || accountPending ? (
              <>
                <Box className="nav-back">
                  <NavItemLink to="/" label="Home" icon={icon(IconArrowLeft)} onClick={close} />
                </Box>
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
