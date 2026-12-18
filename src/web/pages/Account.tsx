import { DonutChart } from '@mantine/charts';
import {
  ActionIcon,
  Anchor,
  Avatar,
  Badge,
  Box,
  Button,
  Grid,
  Group,
  SimpleGrid,
  Skeleton,
  Stack,
  Text,
  Title,
  Tooltip,
} from '@mantine/core';
import { MarkGithubIcon } from '@primer/octicons-react';
import {
  IconArrowRight,
  IconBook2,
  IconBrandX,
  IconBuilding,
  IconBuildingCommunity,
  IconCalendar,
  IconGitFork,
  IconLink,
  IconGitPullRequest,
  IconRadar,
  IconRobot,
  IconMapPin,
  IconRosetteDiscountCheck,
  IconStar,
  IconUsers,
} from '@tabler/icons-react';
import { useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import type { AccountResponse, AccountTotals } from '../../shared/types';
import { MonitorButton } from '../components/monitor';
import { LanguagesDonut, SectionTitle } from '../components/overview';
import { RepoCard, repoPath } from '../components/repo';
import { EmptyState, ErrorState, MiniStat, PageSkeleton } from '../components/ui';
import { ApiError } from '../lib/api';
import { cleanText, compact, date, num, percent, relative } from '../lib/format';
import { languageColor } from '../lib/languages';
import { orgPagesAhead, usePrefetchWhenReady } from '../lib/prefetch';
import { useAccount, useAccountTotals, useAuth } from '../lib/queries';

/** A theme color (like blue.5) as a CSS value. */
const cssColor = (color: string) => `var(--mantine-color-${color.replace('.', '-')})`;

/** A website as people write it: no scheme, no trailing slash. */
const site = (url: string) => url.replace(/^https?:\/\//i, '').replace(/\/$/, '');
const href = (url: string) => (/^https?:\/\//i.test(url) ? url : `https://${url}`);

/** One fact under the bio, with its icon. */
function Fact({ icon: Icon, children }: { icon: typeof IconMapPin; children: ReactNode }) {
  return (
    <Group gap={5} wrap="nowrap" miw={0}>
      <Icon size={15} stroke={1.7} style={{ flex: 'none' }} />
      <Text size="sm" c="dimmed" truncate>
        {children}
      </Text>
    </Group>
  );
}

/** The numbers beside the name, as on the home page. */
function Stats({ account, totals }: { account: AccountResponse; totals: AccountTotals | null | undefined }) {
  const user = account.kind === 'user';
  return (
    <Group gap={0} wrap="nowrap" className="mini-stats">
      {user ? (
        <MiniStat
          label="Followers"
          icon={IconUsers}
          value={compact(account.followers)}
          hint={`Following ${num(account.following)}`}
        />
      ) : (
        <MiniStat
          label="Members"
          icon={IconUsers}
          value={compact(account.members)}
          hint="Members your account can see"
        />
      )}
      <MiniStat
        label="Repositories"
        icon={IconBook2}
        value={num(account.repositories.total)}
        hint={
          account.restricted
            ? // Counted by search, as it lets only the apps it has approved list them.
              `${num(account.repositories.sources)} of its own, ${num(account.repositories.forks)} forks. Public ones only: it lets only apps it has approved see the rest, so sign in with the GitHub CLI or a token for those`
            : `${num(account.repositories.sources)} of its own, ${num(account.repositories.forks)} forks`
        }
      />
      {/* Added up over every repository: left out when there are too many to add up exactly. */}
      {totals !== null && (
        <>
          <MiniStat
            label="Stars"
            icon={IconStar}
            value={totals ? compact(totals.stars) : '…'}
            hint="Across the repositories it owns"
          />
          <MiniStat
            label="Forks"
            icon={IconGitFork}
            value={totals ? compact(totals.forks) : '…'}
            hint="People building on its work"
          />
        </>
      )}
    </Group>
  );
}

/**
 * What it owns, at a glance: a donut of its own repositories and forks (together, all of them),
 * then how many are archived and private, as bars of the whole (either can be its own or a fork).
 */
function Owns({ account }: { account: AccountResponse }) {
  const r = account.repositories;
  const [active, setActive] = useState<string | null>(null);
  const slices = [
    { name: 'Of its own', value: r.sources, color: 'blue.5', hint: 'Repositories that are not forks' },
    {
      name: 'Forks of others',
      value: r.forks,
      color: 'grape.4',
      hint: "Its copies of other people's repositories",
    },
  ];
  const share = (value: number) => (r.total ? value / r.total : 0);
  const visibility = [
    // Always shown, zero included: none of them is an answer too. Each counts those you can see.
    {
      name: 'Private',
      value: r.private,
      color: 'gray.5',
      hint: 'Only people given access see them; counted are those you can see',
    },
    {
      name: 'Internal',
      value: r.internal,
      color: 'indigo.4',
      hint: 'Everyone in its enterprise sees them; counted are those you can see',
    },
  ];
  const bars = [
    { name: 'Archived', value: r.archived, color: 'yellow.6', hint: 'Read-only, kept for reference' },
    // Not where the organization keeps them from this sign-in's app: there they're unknown, not none.
    ...(account.restricted ? [] : visibility),
  ];
  return (
    <Box>
      <SectionTitle
        title="What it owns"
        caption={r.total === 1 ? 'Its only repository' : `Its ${num(r.total)} repositories`}
      />
      <Group gap="lg" wrap="nowrap" align="center">
        <Box className="donut">
          <DonutChart
            data={slices.map((s) => ({
              name: s.name,
              value: s.value,
              color: active && active !== s.name ? 'var(--mantine-color-default-border)' : s.color,
            }))}
            size={120}
            thickness={11}
            paddingAngle={r.sources && r.forks ? 3 : 0}
            startAngle={90}
            endAngle={-270}
            pieProps={{ cornerRadius: 2, isAnimationActive: false }}
            strokeWidth={0}
            tooltipDataSource="segment"
            valueFormatter={(v) => `${num(v)} repositories`}
          />
          <div className="donut-label">
            <Text fz={22} fw={600} lh={1} className="tabular">
              {compact(r.total)}
            </Text>
            <Text size="xs" c="dimmed" mt={3}>
              in all
            </Text>
          </div>
        </Box>
        <div className="rank-list" style={{ flex: 1, minWidth: 0 }}>
          {slices.map((s) => (
            <Tooltip key={s.name} label={s.hint} position="top-start">
              <div
                className="legend-row"
                onMouseEnter={() => setActive(s.name)}
                onMouseLeave={() => setActive(null)}
              >
                <span className="lang-dot" style={{ background: cssColor(s.color), margin: 0 }} />
                <Text size="sm" truncate>
                  {s.name}
                </Text>
                <Group gap={10} wrap="nowrap" justify="flex-end" className="tabular">
                  <Text size="sm" fw={600}>
                    {num(s.value)}
                  </Text>
                  {/* A column of its own, so the shares line up under each other. */}
                  <Text size="sm" c="dimmed" w={38} ta="right">
                    {percent(share(s.value))}
                  </Text>
                </Group>
              </div>
            </Tooltip>
          ))}
        </div>
      </Group>
      {/* Archived and private cut across both, so each is a bar of the whole instead of a slice. */}
      <Box mt="lg">
        {bars.map((b) => (
          <Tooltip key={b.name} label={b.hint} position="top-start">
            <Box className="owns-bar">
              <Group justify="space-between" wrap="nowrap">
                <Text size="sm">{b.name}</Text>
                <Group gap={10} wrap="nowrap" justify="flex-end" className="tabular">
                  <Text size="sm" fw={600}>
                    {num(b.value)}
                  </Text>
                  {/* A column of its own, so the shares line up under each other. */}
                  <Text size="sm" c="dimmed" w={38} ta="right">
                    {percent(share(b.value))}
                  </Text>
                </Group>
              </Group>
              <div className="rank-track">
                <div
                  className="rank-fill"
                  style={{ width: `${share(b.value) * 100}%`, background: cssColor(b.color) }}
                />
              </div>
            </Box>
          </Tooltip>
        ))}
      </Box>
    </Box>
  );
}

/**
 * The organizations a user shows publicly, among the facts under the name: how many, and their
 * faces, each opening its own page.
 */
function Organizations({ account }: { account: AccountResponse }) {
  const orgs = account.organizations;
  return (
    <Group gap={8} wrap="nowrap" miw={0}>
      <IconBuildingCommunity size={15} stroke={1.7} style={{ flex: 'none' }} />
      <Text size="sm" c="dimmed" style={{ whiteSpace: 'nowrap' }}>
        <Text component="span" inherit fw={600} c="var(--mantine-color-text)" className="tabular">
          {num(orgs.length)}
        </Text>{' '}
        {orgs.length === 1 ? 'organization' : 'organizations'}
      </Text>
      <Tooltip.Group openDelay={150} closeDelay={80}>
        <Avatar.Group spacing={6}>
          {orgs.slice(0, 8).map((o) => (
            <Tooltip key={o.login} label={o.login}>
              <Avatar
                component={Link}
                to={`/a/${o.login}`}
                src={o.avatarUrl}
                alt={o.login}
                size={20}
                radius="xl"
              />
            </Tooltip>
          ))}
          {orgs.length > 8 && (
            <Avatar size={20} radius="xl">
              +{orgs.length - 8}
            </Avatar>
          )}
        </Avatar.Group>
      </Tooltip.Group>
    </Group>
  );
}

function Languages({
  account,
  totals,
}: {
  account: AccountResponse;
  totals: AccountTotals | null | undefined;
}) {
  if (totals === undefined) {
    return (
      <Box>
        <SectionTitle title="Languages" caption="Adding up its repositories…" />
        <Group gap="xl" wrap="nowrap" align="center">
          <Skeleton circle h={176} w={176} style={{ flex: 'none' }} />
          <Box style={{ flex: 1 }}>
            {Array.from({ length: 5 }, (_, i) => (
              <Skeleton key={i} h={12} my={14} w={`${80 - i * 10}%`} />
            ))}
          </Box>
        </Group>
      </Box>
    );
  }
  if (!totals) {
    return (
      <Box>
        <SectionTitle title="Languages" />
        <Text size="sm" c="dimmed">
          It owns more repositories than can be added up exactly, so its languages are left out.
        </Text>
      </Box>
    );
  }
  const counted = totals.languages.reduce((sum, l) => sum + l.count, 0);
  if (!counted) {
    return (
      <Box>
        <SectionTitle title="Languages" />
        <Text size="sm" c="dimmed">
          None of its repositories has code in a known language.
        </Text>
      </Box>
    );
  }
  return (
    <LanguagesDonut
      title="Languages"
      caption={
        // Said plainly when it's every one, or the only one.
        counted === account.repositories.sources
          ? counted === 1
            ? 'Its only repository with code, leaving out forks'
            : `All ${num(counted)} of its repositories with code, leaving out forks`
          : `${num(counted)} of its ${num(account.repositories.sources)} repositories, leaving out forks and those without code`
      }
      counts={totals.languages.map((l) => [l.name, l.count])}
    />
  );
}

/**
 * A user's or an organization's page, read the way the home page reads: who it is and its numbers,
 * its repositories in GitHub's order and its most starred, then its languages and how its repositories
 * split up. Its repositories open in the Repositories page.
 */
export function Account() {
  const { login = '' } = useParams();
  const query = useAccount(login);
  const totals = useAccountTotals(login);
  const { data: auth } = useAuth();

  // An organization's other pages, once its overview is here, so they open at once.
  const organization = query.data?.kind === 'organization' ? query.data : null;
  usePrefetchWhenReady(
    Boolean(organization) && !totals.isLoading,
    organization ? orgPagesAhead(login, organization) : [],
  );

  if (query.isLoading) return <PageSkeleton />;
  // What a failed check says only counts with nothing on the screen yet.
  const app =
    !query.data && query.error instanceof ApiError
      ? (query.error.body?.app as { login: string; url: string } | undefined)
      : undefined;
  if (app) {
    // An app, like Copilot: it acts on GitHub for people, with no account of its own to show here.
    return (
      <EmptyState
        icon={<IconRobot size={28} />}
        title={`${login} is an app`}
        description="Apps act on GitHub on people's behalf, opening and reviewing pull requests. They have no account to show here, but GitHub has a page for each."
        action={
          <Button
            component="a"
            href={app.url}
            target="_blank"
            rel="noreferrer"
            variant="default"
            leftSection={<MarkGithubIcon size={16} />}
          >
            Open on GitHub
          </Button>
        }
      />
    );
  }
  if (!query.data && query.error instanceof ApiError && query.error.status === 404) {
    return (
      <EmptyState
        icon={<IconUsers size={28} />}
        title="No account with this name"
        description={`GitHub has no user or organization called ${login}.`}
      />
    );
  }
  if (!query.data) return <ErrorState error={query.error} onRetry={() => query.refetch()} />;

  const account = query.data;
  const user = account.kind === 'user';
  // Undefined while adding up, null when there are too many repositories (or it failed).
  const sums = totals.isError ? null : totals.data === undefined ? undefined : totals.data.totals;
  const own = account.login.toLowerCase() === auth?.viewer?.login.toLowerCase();

  const facts: ReactNode[] = [
    account.company && (
      <Fact key="company" icon={IconBuilding}>
        {account.company}
      </Fact>
    ),
    account.location && (
      <Fact key="location" icon={IconMapPin}>
        {account.location}
      </Fact>
    ),
    account.websiteUrl && (
      <Fact key="site" icon={IconLink}>
        <Anchor href={href(account.websiteUrl)} target="_blank" rel="noreferrer" inherit c="dimmed">
          {site(account.websiteUrl)}
        </Anchor>
      </Fact>
    ),
    account.twitter && (
      <Fact key="x" icon={IconBrandX}>
        <Anchor href={`https://x.com/${account.twitter}`} target="_blank" rel="noreferrer" inherit c="dimmed">
          @{account.twitter}
        </Anchor>
      </Fact>
    ),
    <Fact key="joined" icon={IconCalendar}>
      On GitHub since {date(account.createdAt)}
    </Fact>,
    account.organizations.length > 0 && <Organizations key="orgs" account={account} />,
  ].filter(Boolean);

  // Few repositories: the page is laid out around them, so nothing is stretched or left empty.
  const few = account.repos.length > 0 && account.repos.length <= 2 && account.repositories.total <= 2;
  const repositories = (
    <>
      <SectionTitle
        title="Repositories"
        caption="The ones pushed to most recently"
        action={
          // Only when there are more than these: with every one here, the list would repeat them.
          account.repositories.total > Math.min(account.repos.length, 4) && (
            <Button
              component={Link}
              to={
                account.kind === 'organization'
                  ? `/a/${account.login}/repositories`
                  : `/repositories?owner=${encodeURIComponent(account.login)}`
              }
              variant="subtle"
              size="compact-sm"
              rightSection={<IconArrowRight size={14} />}
            >
              All {num(account.repositories.total)} repositories
            </Button>
          )
        }
      />
      {account.repos.length ? (
        <SimpleGrid cols={{ base: 1, sm: few ? 1 : 2 }} spacing="md">
          {account.repos.slice(0, 4).map((repo) => (
            <RepoCard key={repo.id} repo={repo} />
          ))}
        </SimpleGrid>
      ) : (
        <EmptyState icon={<IconBook2 size={28} />} title="No repositories yet" />
      )}
    </>
  );
  const owns = (
    <Box className="no-lines">
      <Owns account={account} />
    </Box>
  );
  const languages = (
    <Box className="lines-between">
      <Languages account={account} totals={sums} />
    </Box>
  );
  const starred = (
    <>
      {/* Its most starred, each opening its Stars page, as the home page's ranking does. */}
      <SectionTitle
        title="Most starred"
        caption="Its own work people starred the most: each opens its stars"
      />
      {account.top.length ? (
        <div className="rank-list">
          {account.top.map((repo) => (
            <Anchor
              key={repo.id}
              component={Link}
              to={`${repoPath(repo)}/stars`}
              underline="never"
              c="inherit"
              className="account-row account-link"
            >
              {/* Its name and what it is, then its language, forks and last push. */}
              <Box miw={0} style={{ flex: 1 }}>
                <Text size="sm" fw={500} truncate>
                  {repo.name}
                </Text>
                {repo.description && (
                  <Text size="xs" c="dimmed" truncate mt={2}>
                    {cleanText(repo.description)}
                  </Text>
                )}
                <Group gap="md" wrap="nowrap" mt={6}>
                  {repo.language && (
                    <Group gap={5} wrap="nowrap" miw={0}>
                      <span
                        className="lang-dot"
                        style={{ background: languageColor(repo.language), margin: 0 }}
                      />
                      <Text size="xs" c="dimmed" truncate>
                        {repo.language}
                      </Text>
                    </Group>
                  )}
                  <Group gap={4} wrap="nowrap">
                    <IconGitFork size={13} stroke={1.8} color="var(--mantine-color-dimmed)" />
                    <Text size="xs" c="dimmed" className="tabular">
                      {compact(repo.forks)}
                    </Text>
                  </Group>
                  {repo.pushedAt && (
                    <Text size="xs" c="dimmed" style={{ whiteSpace: 'nowrap' }}>
                      {relative(repo.pushedAt)}
                    </Text>
                  )}
                </Group>
              </Box>
              <Group gap={5} wrap="nowrap" style={{ flex: 'none', alignSelf: 'flex-start' }}>
                <IconStar size={14} stroke={1.8} color="var(--mantine-color-yellow-6)" />
                <Text size="sm" fw={600} className="tabular">
                  {compact(repo.stars)}
                </Text>
              </Group>
            </Anchor>
          ))}
        </div>
      ) : (
        <Text size="sm" c="dimmed" py="md">
          None of its repositories has a star yet.
        </Text>
      )}
    </>
  );

  return (
    <>
      {/* Who it is on the left, its numbers and actions on the right, as on the home page; under the name when narrow. */}
      <Group justify="space-between" align="center" gap="xl" className="account-head">
        <Group gap="lg" wrap="nowrap" align="center" miw={0} style={{ flex: '1 1 320px' }}>
          <Avatar src={account.avatarUrl} size={64} radius={user ? 'xl' : 'md'} />
          <Box miw={0} style={{ flex: 1 }}>
            <Group gap={8} wrap="wrap" align="center">
              <Title order={1} fz={30} fw={650} lts={-0.5}>
                {account.name ?? account.login}
              </Title>
              {account.verified && (
                <Tooltip label="GitHub verified this organization's domain">
                  <IconRosetteDiscountCheck size={22} stroke={1.8} color="var(--mantine-color-blue-5)" />
                </Tooltip>
              )}
            </Group>
            <Group gap={8} mt={2} wrap="wrap">
              <Text c="dimmed">{account.login}</Text>
              <Tooltip label="Open on GitHub">
                <ActionIcon
                  component="a"
                  href={account.url}
                  target="_blank"
                  rel="noreferrer"
                  variant="subtle"
                  color="gray"
                  size="sm"
                  aria-label="Open on GitHub"
                >
                  <MarkGithubIcon size={15} />
                </ActionIcon>
              </Tooltip>
              <Badge variant="light" color="gray" tt="none" radius="sm">
                {own ? 'You' : user ? 'User' : 'Organization'}
              </Badge>
            </Group>
          </Box>
        </Group>
        {/* The numbers, and under them what can be done: a row each, so neither crowds the other. */}
        <Stack gap="md" align="flex-end" className="account-side">
          <Stats account={account} totals={sums} />
          {/* On a line of their own when there's no room for all of them, rather than off the screen. */}
          <Group gap="xs" wrap="wrap" className="account-actions">
            {/* Their pull requests now, as on your own page: quick, one search a list. Yours is your page. */}
            {user && (
              <Button
                component={Link}
                to={own ? '/pulls' : `/a/${account.login}/pulls`}
                variant="default"
                leftSection={<IconGitPullRequest size={16} stroke={1.7} />}
              >
                Pull requests
              </Button>
            )}
            {/* A person's pull requests, opened and reviewed, where, when and with whom: Radar, on them. */}
            {user && (
              <Button
                component={Link}
                to={`/radar?user=${account.login}`}
                variant="default"
                leftSection={<IconRadar size={16} stroke={1.7} />}
                // The same soft glow as Radar in the sidebar: worth a look, without asking for it.
                rightSection={<span className="nav-dot" aria-hidden />}
              >
                Radar
              </Button>
            )}
            {/* Told in the bell what they do, anywhere on GitHub; Radar narrows it to a place. */}
            {user && (
              <MonitorButton
                person={{ login: account.login, avatarUrl: account.avatarUrl, scope: { kind: 'all' } }}
              />
            )}
          </Group>
        </Stack>
      </Group>
      {/* The bio and the facts under the name, across the page's width, so they don't wrap early. */}
      <Box pl={{ base: 0, sm: 84 }} mt={12} mb={36}>
        {account.bio && (
          <Text size="sm" maw={720}>
            {account.bio}
          </Text>
        )}
        <Group gap="lg" mt={10} wrap="wrap">
          {facts}
        </Group>
      </Box>

      {few ? (
        // One or two repositories: each card at its usual width, beside its languages, rather than a
        // wide row with an empty half; what it owns and its stars under them.
        <>
          <Grid gap="md">
            <Grid.Col span={{ base: 12, md: 6 }} pr={{ md: 'xl' }}>
              {repositories}
            </Grid.Col>
            <Grid.Col span={{ base: 12, md: 6 }} pl={{ md: 'xl' }} className="split-col lines-between">
              {languages}
            </Grid.Col>
          </Grid>
          <Grid gap="md" mt="xl">
            <Grid.Col span={{ base: 12, md: 6 }} pr={{ md: 'xl' }}>
              {owns}
            </Grid.Col>
            <Grid.Col span={{ base: 12, md: 6 }} pl={{ md: 'xl' }} className="split-col lines-between">
              {starred}
            </Grid.Col>
          </Grid>
        </>
      ) : (
        <>
          <Grid gap="md">
            <Grid.Col span={{ base: 12, lg: 8 }}>{repositories}</Grid.Col>
            <Grid.Col span={{ base: 12, lg: 4 }}>{owns}</Grid.Col>
          </Grid>
          <Grid gap="md" mt="xl">
            <Grid.Col span={{ base: 12, md: 7 }} pr={{ md: 'xl' }}>
              {languages}
            </Grid.Col>
            <Grid.Col span={{ base: 12, md: 5 }} pl={{ md: 'xl' }} className="split-col lines-between">
              {starred}
            </Grid.Col>
          </Grid>
        </>
      )}
    </>
  );
}
