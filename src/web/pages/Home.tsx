import { DonutChart } from '@mantine/charts';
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
  Stack,
  Text,
  Title,
  Tooltip,
} from '@mantine/core';
import { IconArrowRight, IconBook2, IconGitFork, IconStar, IconUsers } from '@tabler/icons-react';
import { useLocalStorage } from '@mantine/hooks';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import type { RankingEntry, RankingResponse, RepoSummary } from '../../shared/types';
import { api } from '../lib/api';
import { RecentActivity, SectionTitle } from '../components/overview';
import { RepoCard } from '../components/repo';
import { EmptyState, ErrorState, MiniStat } from '../components/ui';
import { compact, num, percent } from '../lib/format';
import { languageColor } from '../lib/languages';
import { accountAhead, usePrefetchWhenReady } from '../lib/prefetch';
import { useAuth, useOwnRepos, useOwners, useRepos, useSavedFavorites } from '../lib/queries';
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
function Languages({ repos, owned }: { repos: RepoSummary[]; owned: number }) {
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
        title="Languages you build with"
        caption={`${num(total)} of your ${num(owned)} repositories, leaving out forks and those without code`}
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
        <Stack gap="md" aria-busy="true">
          <SimpleGrid cols={{ base: 1, xs: 2, md: 4 }}>
            {[0, 1, 2, 3].map((n) => (
              <Skeleton key={n} h={110} radius="lg" />
            ))}
          </SimpleGrid>
          <Skeleton h={340} radius="lg" />
        </Stack>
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
