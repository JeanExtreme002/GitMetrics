import { AreaChart, BarChart } from '@mantine/charts';
import {
  ActionIcon,
  Anchor,
  Avatar,
  Badge,
  Box,
  Button,
  Grid,
  Group,
  Progress,
  SegmentedControl,
  Skeleton,
  Text,
  Title,
  Tooltip,
} from '@mantine/core';
import { useLocalStorage } from '@mantine/hooks';
import { useQuery } from '@tanstack/react-query';
import { MarkGithubIcon } from '@primer/octicons-react';
import {
  IconArchive,
  IconArrowRight,
  IconBook2,
  IconCalendar,
  IconCheck,
  IconChevronRight,
  IconCircleDot,
  IconDatabase,
  IconEye,
  IconGitCommit,
  IconGitFork,
  IconGitPullRequest,
  IconHistory,
  IconLink,
  IconLock,
  IconMinus,
  IconScale,
  IconStar,
  IconUsers,
  IconWorld,
  type Icon,
} from '@tabler/icons-react';
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import type { CommitsResponse, OverviewResponse, StarsResponse } from '../../../shared/types';
import { REPO_SECTIONS } from '../../components/Layout';
import { Counter, NoData, QueryView, RefreshButton } from '../../components/ui';
import {
  cleanText,
  compact,
  date,
  dayLabel,
  diskSize,
  num,
  percent,
  relative,
  resampleCumulative,
  timeTick,
} from '../../lib/format';
import { languageColor } from '../../lib/languages';
import { usePrefetchWhenReady } from '../../lib/prefetch';
import { sectionQuery, useRepoParams, useSection } from '../../lib/queries';
import { semantic } from '../../theme';

type Growth = 'stars' | 'commits';

/** "https://docs.example.com/en/latest/" → "docs.example.com" */
function hostname(url: string) {
  try {
    return new URL(url.includes('://') ? url : `https://${url}`).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

function DetailsLink({ to, label = 'Details' }: { to: string; label?: string }) {
  const { owner, repo } = useRepoParams();
  return (
    <Button
      component={Link}
      to={`/r/${owner}/${repo}/${to}`}
      variant="subtle"
      size="compact-sm"
      rightSection={<IconArrowRight size={14} />}
    >
      {label}
    </Button>
  );
}

/** One small fact about the repository, with an icon, quieter than the description above it. */
function Meta({ icon: Icon, children }: { icon: Icon; children: ReactNode }) {
  return (
    <Group gap={6} wrap="nowrap" className="repo-meta-item">
      <Icon size={15} stroke={1.7} />
      <Text size="xs" component="span">
        {children}
      </Text>
    </Group>
  );
}

const HINTS: Record<string, string> = {
  stars: 'People who starred this repository',
  forks: 'Copies people made to build on it',
  watchers: 'People notified about its activity',
  contributors: 'People who committed to this repository',
};

function RepoCounter({ icon, value, label }: { icon: Icon; value: number; label: string }) {
  const text = (value === 1 ? label.replace(/s$/, '') : label).replace(/^./, (c) => c.toUpperCase());
  return <Counter icon={icon} value={compact(value)} label={text} hint={HINTS[label]} />;
}

/** A quiet rounded label next to the title, like GitHub's Public / Private marker. */
function Pill({ icon: Icon, tone, children }: { icon: Icon; tone?: 'yellow'; children: ReactNode }) {
  return (
    <span className={`repo-pill${tone ? ` repo-pill-${tone}` : ''}`}>
      <Icon size={13} stroke={1.8} />
      {children}
    </span>
  );
}

function Counters({
  repo,
  contributors,
  spread = false,
}: {
  repo: OverviewResponse['repo'];
  contributors: number | null;
  spread?: boolean;
}) {
  return (
    <Group
      gap="xl"
      wrap="wrap"
      justify={spread ? 'space-between' : 'flex-start'}
      style={{ rowGap: 'var(--mantine-spacing-md)' }}
    >
      <RepoCounter icon={IconStar} value={repo.stars} label="stars" />
      <RepoCounter icon={IconGitFork} value={repo.forks} label="forks" />
      <RepoCounter icon={IconEye} value={repo.subscribers} label="watchers" />
      {contributors !== null && <RepoCounter icon={IconUsers} value={contributors} label="contributors" />}
    </Group>
  );
}

/** Star growth and commit activity behind one switch, drawn straight on the page. */
function GrowthChart() {
  const [saved, setSaved] = useLocalStorage<Growth>({
    key: 'gitmetrics:overview-chart',
    defaultValue: 'stars',
  });
  const stars = useSection<StarsResponse>('stars');
  const commits = useSection<CommitsResponse>('commits');
  const { fullName } = useRepoParams();
  // A switch clicked on this repository wins. Otherwise the saved choice, except that a
  // repository whose star history GitHub hides opens on commits, without changing the saved choice.
  const [picked, setPicked] = useState<{ repo: string; view: Growth } | null>(null);
  const view =
    picked?.repo === fullName
      ? picked.view
      : saved === 'stars' && stars.data?.historyHidden
        ? 'commits'
        : saved;

  let chart: ReactNode;
  if (view === 'stars') {
    const data = stars.data;
    chart =
      data && !data.historyHidden && data.points.length ? (
        <AreaChart
          h={260}
          data={resampleCumulative(data.points, 'stars', undefined, 120)}
          dataKey="date"
          series={[{ name: 'value', label: 'Stars', color: semantic.stars }]}
          curveType="monotone"
          withDots={false}
          gridAxis="y"
          xAxisProps={{
            tickFormatter: timeTick((Date.now() - new Date(data.points[0]!.date).getTime()) / 86_400_000),
            minTickGap: 40,
          }}
          valueFormatter={num}
        />
      ) : !data && !stars.isError ? (
        // The chart's own place, while the history is read.
        <Skeleton height={260} radius="md" />
      ) : (
        <NoData>
          {data?.historyHidden
            ? 'GitHub only shares the star history with people who can push to this repository.'
            : data
              ? 'No stars yet.'
              : "Couldn't load the star history."}
        </NoData>
      );
  } else {
    const data = commits.data;
    chart =
      data && !data.pending && data.weekly.length ? (
        <BarChart
          h={260}
          data={data.weekly}
          dataKey="week"
          series={[{ name: 'commits', label: 'Commits', color: semantic.commits }]}
          gridAxis="y"
          xAxisProps={{ tickFormatter: dayLabel, minTickGap: 40 }}
          barProps={{ radius: [3, 3, 0, 0] }}
        />
      ) : !data && !commits.isError ? (
        <Skeleton height={260} radius="md" />
      ) : (
        <NoData>
          {!data
            ? "Couldn't load the commit activity."
            : data.pending
              ? 'GitHub is still computing commit statistics.'
              : // Answered with no weeks at all: a repository with no commits.
                'No commits yet.'}
        </NoData>
      );
  }

  return (
    <Box>
      <Group justify="space-between" mb="lg" gap="sm">
        <Box>
          <Text fw={600}>{view === 'stars' ? 'Star growth' : 'Commit activity'}</Text>
          <Text size="sm" c="dimmed" mt={2}>
            {view === 'stars'
              ? stars.data && !stars.data.historyHidden && stars.data.total > 0
                ? `Total stars over time, +${num(stars.data.stats.last30Days)} in the last 30 days`
                : 'Total stars over time'
              : commits.data && !commits.data.pending && commits.data.weekly.length
                ? `Commits per week over the last year, ${num(commits.data.totals.lastYear)} in all`
                : 'Commits per week over the last year'}
          </Text>
        </Box>
        <Group gap="xs">
          <SegmentedControl
            size="xs"
            value={view}
            onChange={(v) => {
              setPicked({ repo: fullName, view: v as Growth });
              setSaved(v as Growth);
            }}
            data={[
              { label: 'Stars', value: 'stars' },
              { label: 'Commits', value: 'commits' },
            ]}
          />
          <DetailsLink to={view} />
        </Group>
      </Group>
      {chart}
    </Box>
  );
}

/** A section of the right-hand column: no frame, just a title and a hairline below. */
function Side({ title, right, children }: { title: string; right?: ReactNode; children: ReactNode }) {
  return (
    <Box className="side-section">
      <Group justify="space-between" mb="sm" mih={26}>
        <Text fw={600} size="sm">
          {title}
        </Text>
        {right}
      </Group>
      {children}
    </Box>
  );
}

/** The latest commits on the default branch, as quiet hairline rows under the chart. */
function LatestCommits() {
  const { data } = useSection<CommitsResponse>('commits');
  if (!data?.recent.length) return null;
  return (
    <Box mt={36}>
      <Group justify="space-between" mb="sm">
        <Text fw={600} size="sm">
          Latest commits
        </Text>
        <DetailsLink to="commits" label="All" />
      </Group>
      <div className="rank-list lines-between">
        {data.recent.slice(0, 7).map((c) => (
          <Anchor
            key={c.sha}
            href={c.url}
            target="_blank"
            underline="never"
            c="inherit"
            className="commit-row"
          >
            <Avatar src={c.avatarUrl} size={22} radius="xl" />
            <Text size="sm" truncate>
              {c.message}
            </Text>
            <Text size="xs" c="dimmed" truncate className="commit-author">
              {c.author}
            </Text>
            <Text size="xs" c="dimmed" ta="right" style={{ whiteSpace: 'nowrap' }}>
              {relative(c.date)}
            </Text>
          </Anchor>
        ))}
      </div>
    </Box>
  );
}

function Languages({ languages }: { languages: OverviewResponse['languages'] }) {
  if (!languages.length) {
    return (
      <Text size="sm" c="dimmed">
        No code detected.
      </Text>
    );
  }
  const top = languages.slice(0, 5);
  const rest = languages.slice(5).reduce((s, l) => s + l.share, 0);
  const items = [
    ...top.map((l) => ({ name: l.name, share: l.share })),
    ...(rest ? [{ name: 'Other', share: rest }] : []),
  ];
  const color = (name: string) => (name === 'Other' ? '#8c959f' : languageColor(name));
  return (
    <>
      <Progress.Root size={8} radius="xl">
        {items.map((l) => (
          <Tooltip key={l.name} label={`${l.name} ${percent(l.share, 1)}`}>
            <Progress.Section value={l.share * 100} color={color(l.name)} />
          </Tooltip>
        ))}
      </Progress.Root>
      <Box mt="sm">
        {items.map((l) => (
          <Group key={l.name} gap={8} wrap="nowrap" py={5}>
            <span className="lang-dot" style={{ background: color(l.name), margin: 0 }} />
            <Text size="sm" truncate>
              {l.name}
            </Text>
            <Text size="sm" c="dimmed" ml="auto" className="tabular">
              {percent(l.share, 1)}
            </Text>
          </Group>
        ))}
      </Box>
    </>
  );
}

function Health({ health }: { health: NonNullable<OverviewResponse['health']> }) {
  return (
    <Box>
      {health.files.map((f) => (
        <Group key={f.name} gap={8} wrap="nowrap" py={5} c={f.present ? undefined : 'dimmed'}>
          {f.present ? (
            <IconCheck size={16} stroke={2} color="var(--mantine-color-green-6)" />
          ) : (
            <IconMinus size={16} stroke={2} />
          )}
          <Text size="sm">{f.name}</Text>
        </Group>
      ))}
    </Box>
  );
}

/** One fact worth checking first, leading to the page that tells more about it. */
function GlanceRow({
  icon: Icon,
  label,
  value,
  to,
  hint,
}: {
  icon: Icon;
  label: string;
  value: string;
  to: string;
  hint: string;
}) {
  const { owner, repo } = useRepoParams();
  return (
    <Tooltip label={hint} multiline w={260} openDelay={400}>
      <Link to={`/r/${owner}/${repo}/${to}`} className="glance-row">
        <Icon size={16} stroke={1.7} />
        <Text size="sm" truncate>
          {label}
        </Text>
        <Text size="sm" fw={600} className="tabular">
          {value}
        </Text>
        <IconChevronRight size={14} stroke={1.8} className="glance-arrow" />
      </Link>
    </Tooltip>
  );
}

/**
 * The repository's health in a few lines: what's waiting (pull requests, issues) and what's moving
 * (stars, commits). Only numbers already read for this page, so it costs GitHub nothing more.
 */
function AtAGlance({ totals }: { totals: OverviewResponse['totals'] }) {
  const stars = useSection<StarsResponse>('stars');
  const commits = useSection<CommitsResponse>('commits');
  const recentStars = stars.data && !stars.data.historyHidden ? stars.data.stats.last30Days : null;
  const weekly = commits.data && !commits.data.pending ? commits.data.weekly : [];
  const recentCommits = weekly.length ? weekly.slice(-4).reduce((sum, w) => sum + w.commits, 0) : null;
  return (
    <Side title="At a glance">
      {totals.openPullRequests !== null && (
        <GlanceRow
          icon={IconGitPullRequest}
          label="Open pull requests"
          value={num(totals.openPullRequests)}
          to="pulls"
          hint="Changes proposed and not yet merged or closed: work waiting for a review or a decision"
        />
      )}
      {totals.openIssues !== null && (
        <GlanceRow
          icon={IconCircleDot}
          label="Open issues"
          value={num(totals.openIssues)}
          to="issues"
          hint="Bug reports and requests not yet resolved"
        />
      )}
      {recentStars !== null && (
        <GlanceRow
          icon={IconStar}
          label="New stars, last 30 days"
          value={`+${num(recentStars)}`}
          to="stars"
          hint="People who bookmarked the repository lately: a sign of how much it's being discovered"
        />
      )}
      {recentCommits !== null && (
        <GlanceRow
          icon={IconGitCommit}
          label="Commits, last 4 weeks"
          value={num(recentCommits)}
          to="commits"
          hint="Changes saved to the default branch lately: a sign of how active the work is"
        />
      )}
    </Side>
  );
}

/** What each page of a repository answers, in plain words, for whoever doesn't know where to look. */
const QUESTIONS: Record<string, string> = {
  stars: 'How fast people discover and bookmark it',
  traffic: 'Who visits and clones it, and where they come from',
  commits: 'When work happens, and how much changes',
  pulls: 'How quickly proposed changes are reviewed and merged',
  reviewers: 'Who reviews, and whom to ask for a review',
  issues: "What people report, and how fast it's resolved",
  contributors: 'Who writes the code, and who joined lately',
  code: 'The files and folders that change the most',
  actions: 'Whether automated checks pass, and how long they take',
  releases: 'How often it ships, and how much gets downloaded',
  deployments: 'Where it goes live, how often, and whether it worked',
};

/** Every page of the repository with the question it answers, as two columns of hairline rows. */
function Explore() {
  const { owner, repo } = useRepoParams();
  const pages = REPO_SECTIONS.flatMap((g) => g.items).filter((item) => item.to);
  return (
    <Box mt={44}>
      <Text fw={600} size="sm">
        Explore this repository
      </Text>
      <Text size="sm" c="dimmed" mt={2} mb="sm">
        Each page answers one question about it, with charts and lists to dig into.
      </Text>
      <div className="explore-grid">
        {pages.map((item) => (
          <Link key={item.to} to={`/r/${owner}/${repo}/${item.to}`} className="explore-row">
            {item.icon}
            <Box miw={0}>
              <Text size="sm" fw={500}>
                {item.label}
              </Text>
              {QUESTIONS[item.to] && (
                <Text size="xs" c="dimmed" mt={1}>
                  {QUESTIONS[item.to]}
                </Text>
              )}
            </Box>
          </Link>
        ))}
      </div>
    </Box>
  );
}

export function Overview() {
  const query = useSection<OverviewResponse>('overview');
  // Once it's here, with the Stars and Commits it shows (or their failure), the sections cheap to
  // read, so they open at once. Contributors also gets GitHub to start working out its statistics.
  const { owner, repo } = useRepoParams();
  const stars = useQuery({ ...sectionQuery(owner, repo, 'stars'), enabled: false });
  const commits = useQuery({ ...sectionQuery(owner, repo, 'commits'), enabled: false });
  usePrefetchWhenReady(query.isSuccess && stars.status !== 'pending' && commits.status !== 'pending', [
    sectionQuery(owner, repo, 'contributors'),
    sectionQuery(owner, repo, 'releases'),
  ]);
  return (
    <QueryView query={query}>
      {({ repo, totals, languages, health, latestRelease }) => (
        <>
          {/* Title row: only the name and two compact actions, so it never squeezes the text below. */}
          <Group justify="space-between" align="center" wrap="nowrap" gap="md">
            <Group gap="sm" wrap="nowrap" miw={0}>
              <IconBook2 size={26} stroke={1.6} style={{ flex: 'none' }} />
              <Title order={2} fz={26} lineClamp={1}>
                {repo.name}
              </Title>
              <Pill icon={repo.private ? IconLock : IconWorld}>
                {repo.visibility.charAt(0).toUpperCase() + repo.visibility.slice(1)}
              </Pill>
              {repo.fork && <Pill icon={IconGitFork}>Fork</Pill>}
              {repo.archived && (
                <Pill icon={IconArchive} tone="yellow">
                  Archived
                </Pill>
              )}
            </Group>
            <Group gap="xs" wrap="nowrap">
              <Tooltip label="Open on GitHub">
                <ActionIcon
                  component="a"
                  href={repo.htmlUrl}
                  target="_blank"
                  variant="default"
                  size={36}
                  aria-label="Open on GitHub"
                >
                  <MarkGithubIcon size={18} />
                </ActionIcon>
              </Tooltip>
              <RefreshButton onRefresh={query.refresh} refreshing={query.refreshing} />
            </Group>
          </Group>

          {/* Everything else uses the full width of the page. */}
          {repo.description && (
            <Text mt={8} maw={820} c="dimmed" fz={14}>
              {cleanText(repo.description)}
            </Text>
          )}
          <Box hiddenFrom="lg" mt="md">
            <Counters repo={repo} contributors={totals.contributors} />
          </Box>
          <Group gap="lg" mt="md" className="repo-meta">
            {repo.license && <Meta icon={IconScale}>{repo.license}</Meta>}
            <Meta icon={IconCalendar}>Created {date(repo.createdAt)}</Meta>
            <Meta icon={IconHistory}>Updated {relative(repo.pushedAt)}</Meta>
            {totals.commits !== null && <Meta icon={IconGitCommit}>{num(totals.commits)} commits</Meta>}
            {repo.sizeKb > 0 && (
              <Tooltip label="Its size on GitHub, with its whole history; files kept with Git LFS aside">
                <Box>
                  <Meta icon={IconDatabase}>{diskSize(repo.sizeKb)}</Meta>
                </Box>
              </Tooltip>
            )}
            {repo.homepage && (
              <Meta icon={IconLink}>
                <Anchor href={repo.homepage} target="_blank" size="xs" c="inherit" underline="hover">
                  {hostname(repo.homepage)}
                </Anchor>
              </Meta>
            )}
          </Group>
          {repo.topics.length > 0 && (
            <Group gap={6} mt="md">
              {repo.topics.slice(0, 10).map((t) => (
                <Badge key={t} radius="xl" variant="default" tt="none" fw={500}>
                  {t}
                </Badge>
              ))}
            </Group>
          )}

          <Grid gap={40} mt={36}>
            <Grid.Col span={{ base: 12, lg: 8 }}>
              <GrowthChart />
              <LatestCommits />
            </Grid.Col>
            <Grid.Col span={{ base: 12, lg: 4 }}>
              <Box visibleFrom="lg" className="side-section">
                <Counters repo={repo} contributors={totals.contributors} spread />
              </Box>
              <AtAGlance totals={totals} />
              <Side
                title="Latest release"
                right={latestRelease ? <DetailsLink to="releases" label="All" /> : undefined}
              >
                {latestRelease ? (
                  <Anchor href={latestRelease.url} target="_blank" c="inherit" underline="never">
                    <Text fw={600}>{latestRelease.tag}</Text>
                    <Text size="xs" c="dimmed" mt={2}>
                      {relative(latestRelease.publishedAt)} · {num(totals.releases)} releases in total
                    </Text>
                  </Anchor>
                ) : (
                  <Text size="sm" c="dimmed">
                    No releases published yet.
                  </Text>
                )}
              </Side>
              <Side title="Languages">
                <Languages languages={languages} />
              </Side>
              {health && (
                <Side
                  title="Community health"
                  right={
                    <Text
                      size="sm"
                      fw={600}
                      c={health.percentage >= 80 ? 'green' : health.percentage >= 50 ? 'yellow' : 'red'}
                    >
                      {health.percentage}%
                    </Text>
                  }
                >
                  <Health health={health} />
                </Side>
              )}
            </Grid.Col>
          </Grid>
          <Explore />
        </>
      )}
    </QueryView>
  );
}
