import {
  Anchor,
  Avatar,
  Box,
  Button,
  Grid,
  SegmentedControl,
  Skeleton,
  Group,
  SimpleGrid,
  Text,
  Title,
  Tooltip,
  UnstyledButton,
} from '@mantine/core';
import {
  IconArrowRight,
  IconBellRinging,
  IconBook2,
  IconBuilding,
  IconChevronDown,
  IconGitFork,
  IconGitPullRequest,
  IconLayoutDashboard,
  IconRadar,
  IconStar,
  IconUsers,
  type Icon,
} from '@tabler/icons-react';
import { useLocalStorage } from '@mantine/hooks';
import { spotlight } from '@mantine/spotlight';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, type ReactNode } from 'react';
import { Link } from 'react-router';
import type { RankingEntry, RankingResponse, RepoSummary } from '../../shared/types';
import { api } from '../lib/api';
import { LanguagesDonut, RecentActivity, SectionTitle } from '../components/overview';
import { RepoCard } from '../components/repo';
import { EmptyState, ErrorState, MiniStat, PageSkeleton } from '../components/ui';
import { compact, num, percent } from '../lib/format';
import { accountAhead, usePrefetchWhenReady } from '../lib/prefetch';
import { isPinned, useAuth, useOwners, useRepos } from '../lib/queries';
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

const rankingQuery = (mode: 'activity' | 'traffic') => ({
  queryKey: ['ranking', mode],
  queryFn: () => api<RankingResponse>(`/rankings/${mode}`),
  staleTime: 10 * 60_000,
});

/**
 * A leaderboard of your repositories, ranked by stars, recent commits or traffic.
 * Stars come with the repository list; the other two are fetched when first needed.
 */
function TopRepositories({ repos }: { repos: RepoSummary[] }) {
  const [mode, setMode] = useLocalStorage<TopMode>({ key: 'gitmetrics:top-mode', defaultValue: 'stars' });
  const ranking = useQuery({
    ...rankingQuery(mode === 'stars' ? 'activity' : mode),
    enabled: mode !== 'stars',
  });
  const config = TOP_MODES[mode];

  const entries: RankingEntry[] =
    mode === 'stars'
      ? repos
          .map((r) => ({ fullName: r.fullName, name: r.name, value: r.stars, secondary: null }))
          .filter((e) => e.value > 0)
      : (ranking.data?.entries ?? []);
  const top = entries.slice(0, 6);
  const total = entries.reduce((s, e) => s + e.value, 0);
  const max = Math.max(1, top[0]?.value ?? 1);
  const loading = mode !== 'stars' && ranking.isLoading;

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
      <div className="rank-list lines-between">
        {loading &&
          Array.from({ length: 6 }, (_, i) => (
            <div key={i} className="rank-row">
              <Skeleton h={10} w={16} />
              <Skeleton h={12} w={`${70 - i * 6}%`} />
              <Skeleton h={4} />
              <Skeleton h={12} />
              <Skeleton h={10} />
            </div>
          ))}
        {!loading && ranking.error && mode !== 'stars' && (
          <Text size="sm" c="dimmed" py="md">
            Could not load this ranking.{' '}
            <Anchor component="button" size="sm" onClick={() => ranking.refetch()}>
              Try again
            </Anchor>
          </Text>
        )}
        {!loading && !ranking.error && top.length === 0 && (
          <Text size="sm" c="dimmed" py="md">
            Nothing to rank here yet.
          </Text>
        )}
        {!loading &&
          top.map((e, i) => (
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
                  {mode === 'traffic'
                    ? `${num(e.secondary ?? 0)} views`
                    : percent(total ? e.value / total : 0)}
                </Text>
              </Tooltip>
            </Anchor>
          ))}
      </div>
    </Box>
  );
}

/** Your repositories by primary language. */
function Languages({ repos, owned }: { repos: RepoSummary[]; owned: number }) {
  const counts = new Map<string, number>();
  for (const r of repos) if (r.language) counts.set(r.language, (counts.get(r.language) ?? 0) + 1);
  const total = [...counts.values()].reduce((sum, c) => sum + c, 0);
  return (
    <LanguagesDonut
      title="Languages you build with"
      caption={`${total} of your ${owned} repositories, leaving out forks and those without code`}
      counts={[...counts.entries()]}
    />
  );
}

/** One way into the app: where it goes, and what is there, in plain words. */
interface Path {
  icon: Icon;
  title: string;
  /** Its name in the short row, once the guide is folded. */
  short: string;
  description: string;
  /** Where it goes; without one, the search opens to pick from. */
  to?: string;
}

/** A path as a link, or as the search when it's a choice to make first. */
function Go({ path, className, children }: { path: Path; className: string; children: ReactNode }) {
  return path.to ? (
    <Anchor component={Link} to={path.to} underline="never" c="inherit" className={className}>
      {children}
    </Anchor>
  ) : (
    <UnstyledButton className={className} onClick={() => spotlight.open()}>
      {children}
    </UnstyledButton>
  );
}

/**
 * The common jobs, a click away. Open at first, each with what it shows, so someone new learns what
 * GitMetrics offers; folded, one short row of the same paths, for those who already know.
 */
function Guide({ paths }: { paths: Path[] }) {
  const [open, setOpen] = useLocalStorage({
    key: 'gitmetrics:home-guide',
    defaultValue: true,
    // Read at once: folded stays folded, with no flash of the open guide.
    getInitialValueInEffect: false,
  });

  if (!open) {
    return (
      <nav className="home-jump" aria-label="Jump to">
        <Text size="xs" c="dimmed" className="home-jump-label">
          Jump to
        </Text>
        {paths.map((p) => (
          <Go key={p.title} path={p} className="home-jump-link">
            <p.icon size={15} stroke={1.7} />
            {p.short}
          </Go>
        ))}
        <UnstyledButton className="home-jump-link home-jump-more" onClick={() => setOpen(true)}>
          What each one shows
          <IconChevronDown size={14} stroke={1.8} />
        </UnstyledButton>
      </nav>
    );
  }

  return (
    <Box component="section" className="home-guide" aria-label="Where to start">
      <SectionTitle
        title="Where to start"
        caption="Everything is read from your GitHub account and stays on this computer. Pick what you came for."
        action={
          <Button variant="subtle" color="gray" c="dimmed" size="compact-sm" onClick={() => setOpen(false)}>
            Show less
          </Button>
        }
      />
      <div className="home-paths">
        {paths.map((p) => (
          <Go key={p.title} path={p} className="home-path">
            <span className="home-path-icon">
              <p.icon size={18} stroke={1.7} />
            </span>
            <Box miw={0}>
              <Text size="sm" fw={600} className="home-path-title">
                {p.title}
                <IconArrowRight size={14} stroke={1.8} className="home-path-arrow" />
              </Text>
              <Text size="xs" c="dimmed" mt={3} lh={1.5}>
                {p.description}
              </Text>
            </Box>
          </Go>
        ))}
      </div>
    </Box>
  );
}

/** Accounts whose overview is loaded ahead from the home page: enough for most, never dozens. */
const OWNERS_AHEAD = 5;

export function Home() {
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

  const all = useMemo(() => repos.data?.repos ?? [], [repos.data]);
  const mine = useMemo(() => all.filter((r) => r.owner.toLowerCase() === login), [all, login]);
  const sources = useMemo(() => mine.filter((r) => !r.fork).sort((a, b) => b.stars - a.stars), [mine]);

  if (repos.isLoading) return <PageSkeleton />;
  if (!repos.data) return <ErrorState error={repos.error} onRetry={() => repos.refetch()} />;

  // Always four cards: pinned repositories first, then your most starred ones fill the rest, so a
  // single pin never leaves the grid (and the activity column next to it) half empty.
  const pinned = all.filter((r) => isPinned(repos.data.favorites, r.fullName));
  const highlighted = [...pinned, ...sources.filter((r) => !pinned.includes(r))].slice(0, 4);
  const title = !pinned.length
    ? 'Your top repositories'
    : pinned.length >= highlighted.length
      ? 'Pinned'
      : 'Pinned and top repositories';

  const yours = viewer ? `/repositories?owner=${encodeURIComponent(viewer.login)}` : '/repositories';
  const paths: Path[] = [
    {
      icon: IconBook2,
      title: 'Your repositories',
      short: 'Your repositories',
      description: 'All of yours in one list, to sort and filter by stars, activity and more.',
      to: yours,
    },
    {
      icon: IconGitPullRequest,
      title: 'Your pull requests',
      short: 'Pull requests',
      description: 'Everything that involves you, and what each one is waiting for.',
      to: '/pulls',
    },
    {
      icon: IconLayoutDashboard,
      title: "A repository's health",
      short: 'A repository',
      description:
        'Stars, visitors, commits, reviews, issues, Actions and releases. Search for any repository.',
    },
    {
      icon: IconBuilding,
      title: 'An organization',
      short: 'An organization',
      description: 'Its repositories, people, teams, code quality and security. Search for any account.',
    },
    {
      icon: IconRadar,
      title: "Someone's activity",
      short: 'Radar',
      description: 'On Radar: what a person opens and reviews, where and when they work, and with whom.',
      to: '/radar',
    },
    {
      icon: IconBellRinging,
      title: 'Get told when things happen',
      short: 'Monitoring',
      description: 'Pick someone on Radar and choose Monitor: what they do shows up in the bell at the top.',
      to: '/radar',
    },
  ];

  return (
    <>
      <Group justify="space-between" align="center" mb={32} gap="xl">
        <Group gap="lg" wrap="nowrap">
          <Avatar src={viewer?.avatarUrl} size={64} radius="xl" />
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
            value={num(viewer?.followers)}
            hint={`Following ${num(viewer?.following)}`}
          />
          <MiniStat
            label="Repositories"
            icon={IconBook2}
            value={num(mine.length)}
            hint={`${num(all.length - mine.length)} more in your organizations`}
          />
          <MiniStat
            label="Stars"
            icon={IconStar}
            value={compact(mine.reduce((s, r) => s + r.stars, 0))}
            hint="Across the repositories you own"
          />
          <MiniStat
            label="Forks"
            icon={IconGitFork}
            value={compact(mine.reduce((s, r) => s + r.forks, 0))}
            hint="People building on your work"
          />
        </Group>
      </Group>

      <Guide paths={paths} />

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
                to={yours}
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
            <SectionTitle title="Recent activity" caption="Where you pushed most recently" />
            <Box className="activity-body">
              <RecentActivity repos={mine} />
            </Box>
          </Box>
        </Grid.Col>
      </Grid>

      <Grid gap="md" mt="xl">
        <Grid.Col span={{ base: 12, md: 7 }} pr={{ md: 'xl' }}>
          <TopRepositories repos={sources} />
        </Grid.Col>
        <Grid.Col span={{ base: 12, md: 5 }} pl={{ md: 'xl' }} className="split-col lines-between">
          <Languages repos={sources} owned={mine.length} />
        </Grid.Col>
      </Grid>
    </>
  );
}
