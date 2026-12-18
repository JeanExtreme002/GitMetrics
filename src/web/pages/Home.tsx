import { DonutChart } from '@mantine/charts';
import {
  Anchor,
  Avatar,
  Box,
  Button,
  Center,
  Grid,
  Loader,
  SegmentedControl,
  Skeleton,
  Group,
  SimpleGrid,
  Stack,
  Text,
  Title,
  Tooltip,
} from '@mantine/core';
import {
  IconArrowRight,
  IconBook2,
  IconChecklist,
  IconShieldCheck,
  IconUsersGroup,
  IconGitFork,
  IconStar,
  IconUsers,
} from '@tabler/icons-react';
import { useLocalStorage } from '@mantine/hooks';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import type { RankingEntry, RankingResponse, RepoSummary } from '../../shared/types';
import { RecentActivity, SectionTitle } from '../components/overview';
import { RepoCard } from '../components/repo';
import { EmptyState, ErrorState, MiniStat } from '../components/ui';
import { compact, num, percent } from '../lib/format';
import { languageColor } from '../lib/languages';
import { accountAhead, usePrefetchWhenReady } from '../lib/prefetch';
import { ApiError, api } from '../lib/api';
import { useHomeChoices, useHomeFocus, useHomeForNow, useSetHome } from '../lib/home';
import {
  accountQuery,
  accountTotalsQuery,
  useAccountRepos,
  useAuth,
  useOwnRepos,
  useOwners,
  useRepos,
  useSavedFavorites,
} from '../lib/queries';
import '../styles/home.css';

function greeting() {
  const hour = new Date().getHours();
  if (hour >= 5 && hour < 12) return 'Good morning';
  if (hour >= 12 && hour < 18) return 'Good afternoon';
  return 'Good evening';
}

type TopMode = 'stars' | 'activity' | 'traffic';

const TOP_MODES: Record<TopMode, { caption: string; page: string; fill: string; secondary: string }> = {
  stars: {
    caption: 'Your original repositories with the most stars',
    page: 'stars',
    fill: 'var(--mantine-color-yellow-6)',
    secondary: 'Share of all your stars',
  },
  activity: {
    caption: 'Commits on the default branch in the last 90 days',
    page: 'commits',
    fill: 'var(--mantine-color-teal-6)',
    secondary: 'Share of all your recent commits',
  },
  traffic: {
    caption: 'Unique visitors in the last 14 days, with total page views on the right',
    page: 'traffic',
    fill: 'var(--mantine-color-indigo-4)',
    secondary: 'Total page views in the last 14 days',
  },
};

/** Yours, or an organization's when the home page is about one. */
const rankingQuery = (mode: 'activity' | 'traffic', owner?: string) => ({
  queryKey: owner ? ['ranking', mode, owner.toLowerCase()] : ['ranking', mode],
  queryFn: () =>
    api<RankingResponse>(`/rankings/${mode}${owner ? `?owner=${encodeURIComponent(owner)}` : ''}`),
  staleTime: 10 * 60_000,
});

/** The ranking's words for an organization's repositories rather than yours. */
const ORG_TOP_MODES: Record<TopMode, { caption: string; secondary: string }> = {
  stars: { caption: 'Its original repositories with the most stars', secondary: 'Share of all its stars' },
  activity: {
    caption: 'Commits on the default branch in the last 90 days',
    secondary: 'Share of all its recent commits',
  },
  traffic: {
    caption: 'Unique visitors in the last 14 days, with total page views on the right',
    secondary: 'Total page views in the last 14 days',
  },
};

/** The ranking opens on a few rows; each "Show more" adds this many. */
const RANK_FIRST = 5;
const RANK_STEP = 10;

/** "Show more" and "Show fewer" under a short list, quiet and centered. */
function MoreOrFewer({
  left,
  expanded,
  onMore,
  onFewer,
}: {
  left: number;
  expanded: boolean;
  onMore: () => void;
  onFewer: () => void;
}) {
  if (left <= 0 && !expanded) return null;
  return (
    <Group justify="center" gap={4} mt="xs">
      {left > 0 && (
        <Button variant="subtle" color="gray" size="xs" onClick={onMore}>
          Show more ({num(left)} left)
        </Button>
      )}
      {expanded && (
        <Button variant="subtle" color="gray" size="xs" onClick={onFewer}>
          Show fewer
        </Button>
      )}
    </Group>
  );
}

/** The ranked rows of one mode: a few at first, more on request. */
function RankRows({ entries, mode }: { entries: RankingEntry[]; mode: TopMode }) {
  const [limit, setLimit] = useState(RANK_FIRST);
  const config = TOP_MODES[mode];
  const shown = entries.slice(0, limit);
  const total = entries.reduce((s, e) => s + e.value, 0);
  const max = Math.max(1, entries[0]?.value ?? 1);
  return (
    <>
      <div className="rank-list lines-between">
        {shown.map((e, i) => (
          <Anchor
            key={e.fullName}
            component={Link}
            to={`/r/${e.fullName}/${config.page}`}
            underline="never"
            c="inherit"
            className="rank-row"
          >
            <Text size="xs" c="dimmed" className="tabular rank-pos">
              {String(i + 1).padStart(2, '0')}
            </Text>
            <Text size="sm" fw={500} truncate className="rank-name">
              {e.name}
            </Text>
            <div className="rank-track">
              <div
                className="rank-fill"
                style={{ width: `${(e.value / max) * 100}%`, background: config.fill }}
              />
            </div>
            <Text size="sm" fw={600} ta="right" className="tabular">
              {num(e.value)}
            </Text>
            <Tooltip label={config.secondary}>
              <Text size="xs" c="dimmed" ta="right" className="tabular">
                {mode === 'traffic' ? `${num(e.secondary ?? 0)} views` : percent(total ? e.value / total : 0)}
              </Text>
            </Tooltip>
          </Anchor>
        ))}
      </div>
      <MoreOrFewer
        left={entries.length - shown.length}
        expanded={limit > RANK_FIRST}
        onMore={() => setLimit((l) => l + RANK_STEP)}
        onFewer={() => setLimit(RANK_FIRST)}
      />
    </>
  );
}

/**
 * A leaderboard of your repositories, ranked by stars, recent commits or traffic.
 * Stars come with the repository list; the other two are fetched when first needed.
 */
function TopRepositories({ repos, owner }: { repos: RepoSummary[]; owner?: string }) {
  const [mode, setMode] = useLocalStorage<TopMode>({ key: 'gitmetrics:top-mode', defaultValue: 'stars' });
  const ranking = useQuery({
    ...rankingQuery(mode === 'stars' ? 'activity' : mode, owner),
    enabled: mode !== 'stars',
  });
  const config = owner ? { ...TOP_MODES[mode], ...ORG_TOP_MODES[mode] } : TOP_MODES[mode];

  const entries: RankingEntry[] =
    mode === 'stars'
      ? repos
          .map((r) => ({ fullName: r.fullName, name: r.name, value: r.stars, secondary: null }))
          .filter((e) => e.value > 0)
      : (ranking.data?.entries ?? []);
  const loading = mode !== 'stars' && ranking.isLoading;
  const failed = mode !== 'stars' && Boolean(ranking.error);

  return (
    <Box>
      <SectionTitle
        title="Top repositories"
        caption={config.caption}
        action={
          <SegmentedControl
            size="xs"
            value={mode}
            onChange={(v) => setMode(v as TopMode)}
            data={[
              { label: 'Stars', value: 'stars' },
              { label: 'Activity', value: 'activity' },
              { label: 'Traffic', value: 'traffic' },
            ]}
          />
        }
      />
      {loading ? (
        <div className="rank-list lines-between">
          {Array.from({ length: RANK_FIRST }, (_, i) => (
            <div key={i} className="rank-row">
              <Skeleton h={10} w={16} />
              <Skeleton h={12} w={`${70 - i * 6}%`} />
              <Skeleton h={4} />
              <Skeleton h={12} />
              <Skeleton h={10} />
            </div>
          ))}
        </div>
      ) : failed ? (
        <Text size="sm" c="dimmed" py="md">
          Could not load this ranking.{' '}
          <Anchor component="button" size="sm" onClick={() => ranking.refetch()}>
            Try again
          </Anchor>
        </Text>
      ) : entries.length === 0 ? (
        <Text size="sm" c="dimmed" py="md">
          Nothing to rank here yet.
        </Text>
      ) : (
        // Keyed by mode, so switching tabs starts each ranking short again.
        <RankRows key={mode} entries={entries} mode={mode} />
      )}
    </Box>
  );
}

/** How many languages the legend lists before folding the rest. */
const LANGUAGES_FIRST = 4;
const OTHER_COLOR = '#8c959f';

/**
 * Your repositories by primary language: a donut of the main ones and Other, and a legend of the
 * main ones whose fold opens every other language on its own row.
 */
function Languages({
  repos,
  owned,
  owner,
  read,
}: {
  repos: RepoSummary[];
  owned: number;
  owner?: string;
  /** Only this many of them read, the most recently pushed: said, so the count isn't taken for all. */
  read?: number;
}) {
  const [active, setActive] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const counts = new Map<string, number>();
  for (const r of repos) if (r.language) counts.set(r.language, (counts.get(r.language) ?? 0) + 1);
  const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  const main = sorted.slice(0, LANGUAGES_FIRST);
  const rest = sorted.slice(LANGUAGES_FIRST);
  const total = sorted.reduce((s, [, c]) => s + c, 0);
  const otherCount = rest.reduce((s, [, c]) => s + c, 0);
  const slices: [string, number][] = [
    ...main,
    ...(otherCount ? [['Other', otherCount] as [string, number]] : []),
  ];
  const max = Math.max(1, sorted[0]?.[1] ?? 1);
  const restNames = new Set(rest.map(([name]) => name));
  // A folded language lights up the Other slice it's part of.
  const slice = (name: string) => (restNames.has(name) ? 'Other' : name);
  const color = (name: string) => (name === 'Other' ? OTHER_COLOR : languageColor(name));

  const row = ([name, count]: [string, number]) => (
    <div
      key={name}
      className="legend-row label-legend-row"
      onMouseEnter={() => setActive(slice(name))}
      onMouseLeave={() => setActive(null)}
    >
      <span className="lang-dot" style={{ background: color(name), margin: 0 }} />
      <Text size="sm" truncate>
        {name}
      </Text>
      <Group gap={10} wrap="nowrap" className="tabular">
        <Text size="sm" fw={600}>
          {num(count)}
        </Text>
        <Text size="sm" c="dimmed" w={38} ta="right">
          {count > 0 && count / total < 0.005 ? '<1%' : percent(count / total)}
        </Text>
      </Group>
      <div className="rank-track legend-bar">
        <div className="rank-fill" style={{ width: `${(count / max) * 100}%`, background: color(name) }} />
      </div>
    </div>
  );

  return (
    <Box>
      <SectionTitle
        title={owner ? 'Languages it builds with' : 'Languages you build with'}
        caption={
          read
            ? `${num(total)} of the ${num(read)} most recently pushed of its ${num(owned)} repositories, leaving out forks and those without code`
            : `${num(total)} of ${owner ? 'its' : 'your'} ${num(owned)} repositories, leaving out forks and those without code`
        }
      />
      {/* Centered beside its legend, as on the other pages: not pressed under the caption. */}
      <Group gap="xl" wrap="nowrap" align="center" mt="lg" className="donut-split home-languages">
        <Box className="donut">
          <DonutChart
            data={slices.map(([name, value]) => ({
              name,
              value,
              color: active && active !== name ? 'var(--mantine-color-default-border)' : color(name),
            }))}
            size={160}
            thickness={12}
            paddingAngle={2}
            startAngle={90}
            endAngle={-270}
            pieProps={{ cornerRadius: 2, isAnimationActive: false }}
            strokeWidth={0}
            tooltipDataSource="segment"
            valueFormatter={(v) => `${num(v)} repositories`}
          />{' '}
          <div className="donut-label">
            <Text fz={28} fw={600} lh={1} className="tabular">
              {num(total)}
            </Text>
            <Text size="xs" c="dimmed" mt={4}>
              repositories
            </Text>
          </div>
        </Box>{' '}
        <Box style={{ flex: 1, minWidth: 0 }}>
          <div className="rank-list no-lines">
            {main.map(row)}
            {open && rest.map(row)}
          </div>
          {rest.length > 0 && (
            <Button
              variant="subtle"
              color="gray"
              size="xs"
              mt={4}
              onClick={() => setOpen((o) => !o)}
              aria-expanded={open}
            >
              {open
                ? 'Show fewer'
                : `${num(rest.length)} more ${rest.length === 1 ? 'language' : 'languages'}`}
            </Button>
          )}
        </Box>
      </Group>
    </Box>
  );
}

/** Accounts whose overview is loaded ahead from the home page: enough for most, never dozens. */
const OWNERS_AHEAD = 5;

/** The home page: about your own work, or about the organization chosen for it. */
export function Home() {
  const focus = useHomeFocus();
  const { data: auth } = useAuth();
  const choices = useHomeChoices();
  // The picture it greets with, yours or the organization's (from the quick list of your accounts,
  // so it's known at once): the page waits for it, rather than showing with a hole where it goes.
  // An organization's own details too (whether it has teams, say), so its row of pages comes in
  // whole rather than one more turning up after.
  // Asked once more if it fails, not three times: the page waits on it.
  const account = useQuery({ ...accountQuery(focus ?? ''), enabled: Boolean(focus), retry: 1 });
  // Its repositories, which its page shows, asked beside its details rather than once the page is
  // shown after them: the same query, read there from what's already on its way. Only once it's
  // known to be still one of yours (your accounts read), as its list may take several pages.
  // Asked once more if it fails, as its details are: the page waits on it.
  useAccountRepos(focus ?? '', Boolean(focus) && choices.ready, true, 1);
  const picture = focus
    ? (choices.accounts.find((a) => a.login.toLowerCase() === focus.toLowerCase())?.avatarUrl ??
      account.data?.avatarUrl)
    : auth?.viewer?.avatarUrl;
  const details = !focus || !account.isPending;
  // The list of your accounts failing has nothing to wait for: the picture comes from its details.
  const ready = useImageReady(picture, (Boolean(focus) && !choices.ready && !choices.failed) || !details);
  if (!ready) {
    return (
      <Center mih="60vh" aria-busy="true">
        <Loader size="sm" type="dots" color="gray" aria-label="Loading" />
      </Center>
    );
  }
  return focus ? <OrganizationHome org={focus} /> : <PersonalHome />;
}

/** How long a picture (and an organization's details) is waited for, at most: past it, the page shows all the same. */
const PICTURE_WAIT_MS = 3000;

/**
 * Whether a picture has loaded (or failed, or taken too long), for a page to show only with it.
 * `pending` holds it back while what it is isn't known yet, or something else shown with it is
 * still on its way; the time limit holds for both.
 */
function useImageReady(src: string | undefined, pending: boolean): boolean {
  const [done, setDone] = useState<string | null>(null);
  const [timedOut, setTimedOut] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setTimedOut(true), PICTURE_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, []);
  useEffect(() => {
    if (!src) return;
    let current = true;
    const image = new Image();
    const finish = () => current && setDone(src);
    image.onload = finish;
    image.onerror = finish;
    image.src = src;
    // Already in the browser's cache: ready at once.
    if (image.complete) finish();
    return () => {
      current = false;
    };
  }, [src]);
  if (timedOut) return true;
  if (pending) return false;
  return !src || done === src;
}

/**
 * The home page about an organization, for those who use GitMetrics for work: the same page as
 * yours, made from its repositories, greeting you with its picture.
 */
function OrganizationHome({ org }: { org: string }) {
  const { data: auth } = useAuth();
  const viewer = auth?.viewer;
  const account = useQuery({ ...accountQuery(org), retry: 1 });
  const list = useAccountRepos(org, true, true, 1);
  const saved = useSavedFavorites();
  const repos = useMemo(() => list.data?.repos ?? [], [list.data]);
  const sources = useMemo(() => repos.filter((r) => !r.fork).sort((a, b) => b.stars - a.stars), [repos]);
  const name = account.data?.name ?? org;
  // The picture the page waited for, from the list of your accounts: drawn at once, from the cache.
  const choices = useHomeChoices();
  const picture = choices.accounts.find((a) => a.login.toLowerCase() === org.toLowerCase())?.avatarUrl;
  // GitHub refuses it to this sign-in (its single sign-on not authorized now, say) or can't find it:
  // the home page is about you. Refused, for this visit, the choice kept, as it may be authorized
  // again; gone, the choice let go of too.
  // Only with nothing read: a refetch refused later (its single sign-on expired, a new network
  // outside its IP allow list) leaves what's shown in place, its error kept beside its data.
  const refusal = (q: { data?: unknown; error: unknown }) =>
    !q.data && q.error instanceof ApiError && (q.error.status === 403 || q.error.status === 404);
  const refused = refusal(list) || refusal(account);
  const setHome = useSetHome();
  // Once: failing to save it, the home page is about you this visit all the same.
  const forNow = useHomeForNow();
  const tried = useRef(false);
  const gone = !account.data && account.error instanceof ApiError && account.error.status === 404;
  useEffect(() => {
    // Decided once its own details have answered: its repositories can be refused first, before
    // it's known whether it's gone or only refused.
    if (!refused || !viewer || tried.current || account.isPending) return;
    tried.current = true;
    if (gone) setHome.mutate(viewer.login, { onError: () => forNow(viewer.login) });
    else forNow(viewer.login);
  }, [refused, gone, viewer, setHome, forNow, account.isPending]);
  // Stars and forks of every repository: summed from the list when it holds them all; past the
  // thousand it reads, the account's own totals, or none rather than a part's.
  const partial = list.data?.complete === false;
  const totals = useQuery({ ...accountTotalsQuery(org), enabled: partial });
  const sum = (field: 'stars' | 'forks') =>
    partial
      ? totals.data?.totals
        ? compact(totals.data.totals[field])
        : '—'
      : compact(repos.reduce((s, r) => s + r[field], 0));
  // Shown together, as on yours: the four numbers come in at once.
  // Its details failing (not a refusal: a limit, an outage) don't hold them: unknown ones say so.
  const loaded = Boolean(list.data && (account.data || account.isError)) && (!partial || !totals.isPending);
  const total = account.data?.repositories.total ?? repos.length;

  const header = (
    <Group justify="space-between" align="center" mb={44} gap="xl">
      <Group gap="lg" wrap="nowrap">
        {/* Its picture leads to its page too, as the row of its pages under the greeting does. */}
        <Link to={`/a/${org}`} aria-label={`Open ${name}'s page`} className="home-avatar-link">
          <Avatar
            src={picture ?? account.data?.avatarUrl}
            name={org}
            size={64}
            radius="md"
            className="home-avatar"
          />
        </Link>
        <Box>
          <Title order={1} fz={30} fw={650} lts={-0.5}>
            {greeting()}, {viewer?.name?.split(' ')[0] ?? viewer?.login}
          </Title>
          <Text c="dimmed" mt={2}>
            Here is how {name} is doing today.
          </Text>
        </Box>
      </Group>
      <Group gap={0} wrap="nowrap" className="mini-stats">
        <MiniStat
          label="Members"
          icon={IconUsers}
          value={loaded && account.data?.members != null ? num(account.data.members) : loaded ? '—' : null}
          hint={
            account.data?.teams
              ? `In ${num(account.data.teams)} ${account.data.teams === 1 ? 'team' : 'teams'}`
              : 'The members you can see'
          }
        />
        <MiniStat
          label="Repositories"
          icon={IconBook2}
          value={loaded ? num(total) : null}
          hint={
            account.data?.repositories.private
              ? `${num(account.data.repositories.private)} private`
              : 'All public'
          }
        />
        <MiniStat
          label="Stars"
          icon={IconStar}
          value={loaded ? sum('stars') : null}
          hint="Across its repositories"
        />
        <MiniStat
          label="Forks"
          icon={IconGitFork}
          value={loaded ? sum('forks') : null}
          hint="People building on its work"
        />
      </Group>
    </Group>
  );

  // Its own pages, a step away: what the organization's page has beyond its repositories.
  const explore = <OrganizationExplore org={org} name={name} teams={account.data?.teams ?? 0} />;

  // Going back to yours: nothing of it shown meanwhile, the refusal least of all.
  if (refused) return null;

  if (!list.data && list.isLoading) {
    return (
      <>
        {header}
        {explore}
        <HomeBodySkeleton />
      </>
    );
  }
  if (!list.data) return <ErrorState error={list.error} onRetry={() => list.refetch()} />;

  // Your pins in it first, then its most starred: four cards, as on yours.
  const pinned = (saved.data?.favorites ?? [])
    .map((pin) => repos.find((r) => r.fullName.toLowerCase() === pin.toLowerCase()))
    .filter((r): r is RepoSummary => r !== undefined);
  const highlighted = [...pinned, ...sources.filter((r) => !pinned.includes(r))].slice(0, 4);
  const title = !pinned.length
    ? 'Its repositories'
    : pinned.length >= highlighted.length
      ? 'Pinned'
      : 'Pinned and top repositories';

  return (
    <>
      {header}
      {explore}

      <Grid gap="md">
        <Grid.Col span={{ base: 12, lg: 8 }}>
          <SectionTitle
            title={title}
            caption={
              !pinned.length
                ? 'Its most starred. Pin any repository to keep it here'
                : pinned.length >= highlighted.length
                  ? 'The repositories you pinned'
                  : 'Your pins first, then its most starred'
            }
            action={
              <Button
                component={Link}
                to={`/a/${org}/repositories`}
                variant="subtle"
                size="compact-sm"
                rightSection={<IconArrowRight size={14} />}
              >
                All {num(total)} repositories
              </Button>
            }
          />
          {highlighted.length ? (
            <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md">
              {highlighted.map((repo) => (
                <RepoCard key={repo.id} repo={repo} />
              ))}
            </SimpleGrid>
          ) : (
            <EmptyState icon={<IconBook2 size={28} />} title="No repositories yet" />
          )}
        </Grid.Col>
        <Grid.Col span={{ base: 12, lg: 4 }}>
          <Box className="activity-col">
            <SectionTitle title="Recent activity" caption="Its repositories with the latest pushes" />
            <Box className="activity-body">
              <RecentActivity repos={repos} />
            </Box>
          </Box>
        </Grid.Col>
      </Grid>

      <Grid gap="md" mt={56} className="home-second">
        <Grid.Col span={{ base: 12, md: 7 }} pr={{ md: 'xl' }}>
          <TopRepositories repos={sources} owner={org} />
        </Grid.Col>
        <Grid.Col span={{ base: 12, md: 5 }} pl={{ md: 'xl' }} className="lines-between">
          <Languages repos={sources} owned={total} owner={org} read={partial ? repos.length : undefined} />
        </Grid.Col>
      </Grid>
    </>
  );
}

/**
 * The organization's own pages, as the repository's overview maps its own: each with the question
 * it answers, in a row under the greeting, for whoever wants more than its repositories.
 */
function OrganizationExplore({ org, name, teams }: { org: string; name: string; teams: number }) {
  const pages = [
    { to: 'people', label: 'People', icon: IconUsers, question: 'Its members and their roles' },
    ...(teams
      ? [
          {
            to: 'teams',
            label: 'Teams',
            icon: IconUsersGroup,
            question: 'Its teams and who is in them',
          },
        ]
      : []),
    {
      to: 'quality',
      label: 'Quality',
      icon: IconChecklist,
      question: 'Health of its repositories',
    },
    {
      to: 'security',
      label: 'Security',
      icon: IconShieldCheck,
      question: 'Its Dependabot alerts',
    },
  ];
  return (
    <Box component="section" className="explore home-explore" aria-label={`Explore ${name}`}>
      <Text fw={600} size="sm">
        Explore {name}
      </Text>
      <div className="explore-groups">
        {pages.map((page) => (
          <Link key={page.to} to={`/a/${org}/${page.to}`} className="explore-link">
            <span className="explore-icon">
              <page.icon size={16} stroke={1.7} />
            </span>
            <span className="explore-text">
              <span className="explore-name">
                {page.label}
                <IconArrowRight size={13} stroke={1.8} className="explore-arrow" />
              </span>
              <span className="explore-question" title={page.question}>
                {page.question}
              </span>
            </span>
          </Link>
        ))}
      </div>
    </Box>
  );
}

/** A section's title and caption, still on their way: two lines of their size. */
function TitleSkeleton({ width }: { width: number }) {
  return (
    <Box mb="sm" h={48} pt={5}>
      <Skeleton h={18} w={width} radius="sm" />
      <Skeleton h={10} w={width + 110} radius="sm" mt={11} />
    </Box>
  );
}

/**
 * The home page's body while its repositories are read, shaped as it will be: four cards and the
 * latest pushes beside them, then a ranking and the languages' donut, so nothing jumps once it's
 * there.
 */
function HomeBodySkeleton() {
  const pushes = [96, 140, 112, 80, 124];
  const ranks = [124, 100, 146, 88, 112];
  const languages = [92, 110, 72, 60];
  return (
    <Box aria-busy="true" aria-label="Loading">
      <Grid gap="md">
        <Grid.Col span={{ base: 12, lg: 8 }}>
          <TitleSkeleton width={150} />
          <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md">
            {[0, 1, 2, 3].map((n) => (
              <Skeleton key={n} h={148} radius="lg" />
            ))}
          </SimpleGrid>
        </Grid.Col>
        <Grid.Col span={{ base: 12, lg: 4 }}>
          <TitleSkeleton width={130} />
          <Stack gap={0} pl={6} pt={18}>
            {pushes.map((width, i) => (
              <Group key={i} gap={16} align="flex-start" wrap="nowrap" h={59}>
                <Skeleton circle h={9} w={9} mt={5} />
                <Box>
                  <Skeleton h={12} w={width} radius="sm" />
                  <Skeleton h={9} w={86} radius="sm" mt={9} />
                </Box>
              </Group>
            ))}
          </Stack>
        </Grid.Col>
      </Grid>

      <Grid gap="md" mt={56} className="home-second">
        <Grid.Col span={{ base: 12, md: 7 }} pr={{ md: 'xl' }}>
          <Group justify="space-between" align="flex-end" wrap="nowrap">
            <TitleSkeleton width={170} />
            <Skeleton h={30} w={210} radius="md" mb="sm" visibleFrom="sm" />
          </Group>
          <Stack gap={0}>
            {ranks.map((width, i) => (
              <Group key={i} h={43} gap="md" wrap="nowrap">
                <Skeleton h={10} w={16} radius="sm" />
                <Skeleton h={12} w={width} radius="sm" />
                <Skeleton h={6} radius="xl" style={{ flex: 1 }} />
                <Skeleton h={12} w={30} radius="sm" />
              </Group>
            ))}
          </Stack>
          {/* Its "Show more", under the rows. */}
          <Group justify="center" h={40}>
            <Skeleton h={12} w={110} radius="sm" />
          </Group>
        </Grid.Col>
        <Grid.Col span={{ base: 12, md: 5 }} pl={{ md: 'xl' }}>
          <TitleSkeleton width={190} />
          <Group gap="xl" wrap="nowrap" align="center" mt="lg">
            {/* A ring, as the donut it stands for, not a disc. */}
            <Skeleton circle h={160} w={160} className="home-donut-skeleton" />
            <Stack gap={16} style={{ flex: 1 }} miw={0}>
              {languages.map((width, i) => (
                <Box key={i}>
                  <Group justify="space-between" wrap="nowrap">
                    <Skeleton h={12} w={width} radius="sm" />
                    <Skeleton h={12} w={48} radius="sm" />
                  </Group>
                  <Skeleton h={4} radius="xl" mt={9} />
                </Box>
              ))}
            </Stack>
          </Group>
        </Grid.Col>
      </Grid>
    </Box>
  );
}

/** The home page about your own work. */
function PersonalHome() {
  const { data: auth } = useAuth();
  const repos = useRepos();
  const client = useQueryClient();
  const viewer = auth?.viewer;

  // Activity is a single GraphQL call, so warm it up in the background.
  useEffect(() => {
    void client.prefetchQuery(rankingQuery('activity'));
  }, [client]);
  const login = viewer?.login.toLowerCase() ?? '';

  // The overviews of the accounts in the sidebar, the first few, so opening one is quick.
  const owners = useOwners();
  const others = owners.filter((o) => o.login.toLowerCase() !== login).slice(0, OWNERS_AHEAD);
  usePrefetchWhenReady(
    repos.isSuccess && Boolean(login),
    others.flatMap((o) => accountAhead(o.login)),
  );

  // Your own repositories and pins come first, in a moment; every organization's join them once
  // read. Both are kept together rather than one replacing the other: the full list leaves out pins
  // outside your accounts, and may stop short of every one of yours, so nothing shown goes away.
  const own = useOwnRepos(true);
  const saved = useSavedFavorites();
  const list = repos.data ?? own.data;
  const all = useMemo(() => {
    const byId = new Map<number, RepoSummary>();
    for (const repo of [...(own.data?.repos ?? []), ...(repos.data?.repos ?? [])]) byId.set(repo.id, repo);
    return [...byId.values()];
  }, [own.data, repos.data]);
  const mine = useMemo(() => all.filter((r) => r.owner.toLowerCase() === login), [all, login]);
  const sources = useMemo(() => mine.filter((r) => !r.fork).sort((a, b) => b.stars - a.stars), [mine]);

  // Who you are and your followers are known from signing in, before your repositories are read:
  // the greeting shows at once, only the numbers made from your repositories wait.
  const loaded = Boolean(list);
  const header = (
    <Group justify="space-between" align="center" mb={44} gap="xl">
      <Group gap="lg" wrap="nowrap">
        <Avatar src={viewer?.avatarUrl} size={64} radius="xl" className="home-avatar" />
        <Box>
          <Title order={1} fz={30} fw={650} lts={-0.5}>
            {greeting()}, {viewer?.name?.split(' ')[0] ?? viewer?.login}
          </Title>
          <Text c="dimmed" mt={2}>
            Here is how your projects are doing today.
          </Text>
        </Box>
      </Group>
      <Group gap={0} wrap="nowrap" className="mini-stats">
        <MiniStat
          label="Followers"
          icon={IconUsers}
          // Shown with the other three, not before them: the four numbers come in together.
          value={loaded ? num(viewer?.followers) : null}
          hint={`Following ${num(viewer?.following)}`}
        />
        <MiniStat
          label="Repositories"
          icon={IconBook2}
          value={loaded ? num(mine.length) : null}
          hint={
            repos.data
              ? `${num(repos.data.repos.filter((r) => r.owner.toLowerCase() !== login).length)} more in your organizations`
              : 'Counting the ones in your organizations…'
          }
        />
        <MiniStat
          label="Stars"
          icon={IconStar}
          value={loaded ? compact(mine.reduce((s, r) => s + r.stars, 0)) : null}
          hint="Across the repositories you own"
        />
        <MiniStat
          label="Forks"
          icon={IconGitFork}
          value={loaded ? compact(mine.reduce((s, r) => s + r.forks, 0)) : null}
          hint="People building on your work"
        />
      </Group>
    </Group>
  );

  if (!list && (repos.isLoading || own.isLoading)) {
    return (
      <>
        {header}
        <HomeBodySkeleton />
      </>
    );
  }
  if (!list) return <ErrorState error={repos.error} onRetry={() => repos.refetch()} />;

  // Always four cards: pinned repositories first, then your most starred ones fill the rest, so a
  // single pin never leaves the grid (and the activity column next to it) half empty.
  // In the order they were pinned, from the pins as this computer keeps them, which the sidebar and
  // the pin buttons read too; a repository list's own copy only until those are here.
  const pinned = (saved.data?.favorites ?? list.favorites)
    .map((name) => all.find((r) => r.fullName.toLowerCase() === name.toLowerCase()))
    .filter((r): r is RepoSummary => r !== undefined);
  const highlighted = [...pinned, ...sources.filter((r) => !pinned.includes(r))].slice(0, 4);
  // Not "top": that's the ranking further down.
  const title = !pinned.length
    ? 'Your repositories'
    : pinned.length >= highlighted.length
      ? 'Pinned'
      : 'Pinned and top repositories';

  return (
    <>
      {header}

      <Grid gap="md">
        <Grid.Col span={{ base: 12, lg: 8 }}>
          <SectionTitle
            title={title}
            // Pins are easy to miss: said where they show, until there is one.
            caption={
              !pinned.length
                ? 'Your most starred. Pin any repository to keep it here'
                : pinned.length >= highlighted.length
                  ? 'The repositories you pinned'
                  : 'Your pins first, then your most starred'
            }
            action={
              // Your own, as the page is about you: the list opens on them, the count matching it.
              <Button
                component={Link}
                to={viewer ? `/repositories?owner=${encodeURIComponent(viewer.login)}` : '/repositories'}
                variant="subtle"
                size="compact-sm"
                rightSection={<IconArrowRight size={14} />}
              >
                All {num(mine.length)} repositories
              </Button>
            }
          />
          {highlighted.length ? (
            <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md">
              {highlighted.map((repo) => (
                <RepoCard key={repo.id} repo={repo} showOwner={repo.owner.toLowerCase() !== login} />
              ))}
            </SimpleGrid>
          ) : (
            <EmptyState icon={<IconBook2 size={28} />} title="No repositories yet" />
          )}
        </Grid.Col>
        <Grid.Col span={{ base: 12, lg: 4 }}>
          <Box className="activity-col">
            <SectionTitle title="Recent activity" caption="Your repositories with the latest pushes" />
            <Box className="activity-body">
              <RecentActivity repos={mine} />
            </Box>
          </Box>
        </Grid.Col>
      </Grid>

      <Grid gap="md" mt={56} className="home-second">
        <Grid.Col span={{ base: 12, md: 7 }} pr={{ md: 'xl' }}>
          <TopRepositories repos={sources} />
        </Grid.Col>
        <Grid.Col span={{ base: 12, md: 5 }} pl={{ md: 'xl' }} className="lines-between">
          <Languages repos={sources} owned={mine.length} />
        </Grid.Col>
      </Grid>
    </>
  );
}
