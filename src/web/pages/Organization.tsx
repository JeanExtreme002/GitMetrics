import {
  Anchor,
  Avatar,
  Badge,
  Box,
  Button,
  Collapse,
  Grid,
  Group,
  Select,
  SimpleGrid,
  Stack,
  Skeleton,
  Text,
  TextInput,
  Tooltip,
  UnstyledButton,
} from '@mantine/core';
import {
  IconBook2,
  IconBuilding,
  IconChevronDown,
  IconCrown,
  IconEye,
  IconFilter,
  IconListCheck,
  IconPencil,
  IconTool,
  IconChecklist,
  IconCircleDot,
  IconFileDescription,
  IconFolders,
  IconHeart,
  IconLicense,
  IconLock,
  IconSearch,
  IconShieldCheck,
  IconTags,
  IconUsers,
  IconUsersGroup,
} from '@tabler/icons-react';
import { type UseQueryResult } from '@tanstack/react-query';
import { useMemo, useState, type ReactNode } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import {
  type AccountPerson,
  type AlertDetailsResponse,
  type AlertPackage,
  type QualityResponse,
  type SecurityResponse,
  type QualityMeasure,
  type SeverityCounts,
  type TeamMembersResponse,
  type TeamPermission,
  type TeamRepositoriesResponse,
  type TeamsResponse,
} from '../../shared/types';
import { LanguagesDonut, SectionTitle } from '../components/overview';
import {
  Counter,
  Counters,
  EmptyState,
  ErrorState,
  PageHeader,
  PageSkeleton,
  ViewSwitch,
} from '../components/ui';
import { compact, num, percent, relative } from '../lib/format';
import {
  useAccount,
  useAlertDetails,
  useMemberTeams,
  usePeople,
  useQuality,
  useSecurity,
  useSponsors,
  useTeamMembers,
  useTeamRepositories,
  useTeams,
} from '../lib/queries';
import { repoPath } from '../components/repo';
import {
  AlertAgeAndEcosystems,
  Columns,
  cssColor,
  ecosystem,
  SeverityBar,
  SeverityBreakdown,
} from '../components/security';
import { languageColor } from '../lib/languages';
import { OptionRow, Repositories } from './Repositories';
import '../styles/people.css';

/*
 * An organization's pages beyond its overview, each reached from its own sidebar: its
 * repositories, people, teams, security and quality, and sponsors.
 */

const PAGE = 60;

/** Loading, failing, or showing a page's data. */
function Loaded<T>({ query, children }: { query: UseQueryResult<T>; children: (data: T) => ReactNode }) {
  if (query.isLoading) return <PageSkeleton />;
  if (!query.data) return <ErrorState error={query.error} onRetry={() => query.refetch()} />;
  return <>{children(query.data)}</>;
}

/** A person or an organization, opening its own page. */
function PersonRow({ person, right }: { person: AccountPerson; right?: ReactNode }) {
  return (
    <Anchor
      component={Link}
      to={`/a/${person.login}`}
      underline="never"
      c="inherit"
      className="account-row account-link"
    >
      <Group gap={12} wrap="nowrap" miw={0}>
        <Avatar src={person.avatarUrl} alt={person.login} size={32} radius="xl" />
        <Box miw={0}>
          <Text size="sm" fw={500} truncate>
            {person.name ?? person.login}
          </Text>
          {person.name && (
            <Text size="xs" c="dimmed" truncate>
              {person.login}
            </Text>
          )}
        </Box>
      </Group>
      {right}
    </Anchor>
  );
}

/** A person as a tile: a round avatar, the name, and the login under it, with a tag if given. */
function PersonTile({ person, tag }: { person: AccountPerson; tag?: string }) {
  return (
    <Anchor component={Link} to={`/a/${person.login}`} underline="never" c="inherit" className="person-tile">
      <Avatar src={person.avatarUrl} alt={person.login} size={40} radius="xl" />
      <Box miw={0}>
        <Text size="sm" fw={500} truncate>
          {person.name ?? person.login}
        </Text>
        <Group gap={6} wrap="nowrap" miw={0}>
          <Text size="xs" c="dimmed" truncate>
            @{person.login}
          </Text>
          {tag && (
            <Badge size="xs" variant="light" color="gray" radius="sm" tt="none" style={{ flex: 'none' }}>
              {tag}
            </Badge>
          )}
        </Group>
      </Box>
    </Anchor>
  );
}

function PeopleGrid({
  people,
  tagOf,
}: {
  people: AccountPerson[];
  tagOf?: (login: string) => string | undefined;
}) {
  if (!people.length) return null;
  return (
    <SimpleGrid cols={{ base: 1, xs: 2, md: 3, xl: 4 }} spacing={4} verticalSpacing={4}>
      {people.map((p) => (
        <PersonTile key={p.login} person={p} tag={tagOf?.(p.login)} />
      ))}
    </SimpleGrid>
  );
}

/** A box to find something in a long list, and the count of what matches. */
function Finder({
  value,
  onChange,
  placeholder,
  shown,
  noun,
  extra,
}: {
  extra?: ReactNode;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  shown: number;
  noun: [string, string];
}) {
  return (
    <Group justify="space-between" align="center" mb="sm" gap="md">
      <TextInput
        placeholder={placeholder}
        leftSection={<IconSearch size={16} stroke={1.6} />}
        value={value}
        onChange={(e) => onChange(e.currentTarget.value)}
        style={{ flex: '1 1 260px' }}
        maw={420}
      />
      {extra}
      <Text size="sm" c="dimmed" ml="auto">
        {num(shown)} {shown === 1 ? noun[0] : noun[1]}
      </Text>
    </Group>
  );
}

function ShowMore({ left, onClick }: { left: number; onClick: () => void }) {
  if (left <= 0) return null;
  return (
    <Group justify="center" mt="md">
      <Button variant="default" onClick={onClick}>
        Show more ({num(left)} left)
      </Button>
    </Group>
  );
}

// Repositories ------------------------------------------------------------------------------------

/** The organization's repositories, in the Repositories page with the account fixed. */
export function AccountRepositories() {
  const { login = '' } = useParams();
  const account = useAccount(login);
  const data = account.data;
  // Until the account is known, its own list can't be asked for: wait rather than show another.
  if (account.isLoading) return <PageSkeleton />;
  if (!data) return <ErrorState error={account.error} onRetry={() => account.refetch()} />;
  // Keyed by account, so another one's list starts with its own filters, not this one's.
  return <Repositories key={data.login} owner={data.login} organization={data.kind === 'organization'} />;
}

// People ------------------------------------------------------------------------------------------

export function People() {
  const { login = '' } = useParams();
  const query = usePeople(login);
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const shown = useMemo(() => {
    const term = search.trim().toLowerCase();
    return (query.data?.people ?? []).filter(
      (p) => !term || p.login.toLowerCase().includes(term) || (p.name ?? '').toLowerCase().includes(term),
    );
  }, [query.data, search]);
  const admins = query.data?.people.filter((p) => p.role === 'admin').length ?? 0;
  const owners = query.data?.enterpriseOwners ?? [];
  const ownerLogins = new Set(owners.map((o) => o.login));
  const memberLogins = new Set(query.data?.people.map((p) => p.login));
  const term = search.trim().toLowerCase();
  // Everyone in their own section, tagged if they own the enterprise too; the enterprise owners apart
  // only when they aren't among its people, so no one shows twice and each count matches its section.
  const shownOwners = owners.filter(
    (p) =>
      !memberLogins.has(p.login) &&
      (!term || p.login.toLowerCase().includes(term) || (p.name ?? '').toLowerCase().includes(term)),
  );
  const shownAdmins = shown.filter((p) => p.role === 'admin');
  const shownMembers = shown.filter((p) => p.role !== 'admin');
  const ownerTag = (login: string) => (ownerLogins.has(login) ? 'Enterprise owner' : undefined);

  return (
    <>
      <PageHeader
        title="People"
        icon={<IconUsers size={26} stroke={1.6} />}
        description={
          query.data && !query.data.member
            ? 'Its public members, the ones who chose to show they belong to it. Its members see everyone.'
            : 'Who belongs to the organization, and the role each one has in it.'
        }
        stats={
          query.data && (
            <Counters>
              <Counter
                icon={IconUsers}
                value={num(query.data.total)}
                label={query.data.member ? 'Members' : 'Public members'}
                hint={
                  query.data.member
                    ? 'Everyone who belongs to the organization'
                    : 'Members who chose to show it on their profile; you see these because you are not a member'
                }
              />
              {query.data.member && (
                <Counter
                  icon={IconShieldCheck}
                  value={num(admins)}
                  label="Admins"
                  hint="Members who can manage the organization"
                />
              )}
              {owners.length > 0 && (
                <Counter
                  icon={IconBuilding}
                  value={num(owners.length)}
                  label="Enterprise owners"
                  hint="They own the enterprise account the organization belongs to"
                />
              )}
            </Counters>
          )
        }
      />
      <Loaded query={query}>
        {(data) => (
          <>
            <Finder
              value={search}
              onChange={(v) => {
                setSearch(v);
                setLimit(PAGE);
              }}
              placeholder="Find a person"
              shown={shown.length}
              noun={['person', 'people']}
            />
            {!data.complete && (
              <Text size="xs" c="dimmed" mb="sm">
                Showing the first {num(data.people.length)} of its {num(data.total)} members.
              </Text>
            )}
            {shownOwners.length > 0 && (
              <Box mb={36}>
                <SectionTitle
                  title="Enterprise owners"
                  caption={
                    data.member
                      ? "They own the enterprise account the organization belongs to, but aren't members of it"
                      : "They own the enterprise account the organization belongs to, and aren't among its public members"
                  }
                />
                <PeopleGrid people={shownOwners} />
              </Box>
            )}
            {shownAdmins.length > 0 && (
              <Box mb={36}>
                <SectionTitle title="Admins" caption="They manage the organization" />
                <PeopleGrid people={shownAdmins} tagOf={ownerTag} />
              </Box>
            )}
            {(shownMembers.length > 0 || shown.length === 0) && (
              <SectionTitle
                title={data.member ? 'Members' : 'Public members'}
                caption="Each one opens their page, with their repositories and their Radar"
              />
            )}
            <PeopleGrid people={shownMembers.slice(0, limit)} tagOf={ownerTag} />
            {shown.length === 0 && shownOwners.length === 0 && (
              <Text size="sm" c="dimmed" py="md">
                No one matches.
              </Text>
            )}
            <ShowMore left={shownMembers.length - limit} onClick={() => setLimit((l) => l + PAGE)} />
          </>
        )}
      </Loaded>
    </>
  );
}

// Teams -------------------------------------------------------------------------------------------

/** People shown at first in an opened team: six rows of four. */
const TEAM_PAGE = 24;

/** The people in an opened team, maintainers first, and the team on GitHub. */
type Team = TeamsResponse['teams'][number];

/** What a team may do on a repository, from the most to the least. */
const PERMISSIONS: TeamPermission[] = ['admin', 'maintain', 'write', 'triage', 'read'];
const isAccess = (value: string | null): value is TeamPermission | 'all' =>
  value === 'all' || PERMISSIONS.some((p) => p === value);

/** What a team may do on a repository, as a short tag, the strongest in the warmest color. */
const PERMISSION: Record<TeamPermission, { label: string; color: string; icon: typeof IconFilter }> = {
  admin: { label: 'Admin', color: 'red', icon: IconCrown },
  maintain: { label: 'Maintain', color: 'orange', icon: IconTool },
  write: { label: 'Write', color: 'blue', icon: IconPencil },
  triage: { label: 'Triage', color: 'grape', icon: IconListCheck },
  read: { label: 'Read', color: 'gray', icon: IconEye },
};

/**
 * An opened team: its people or the repositories it can reach, one at a time, each read the first
 * time it's shown; and the team on GitHub, once what's shown is here.
 */
function TeamPanel({ login, team }: { login: string; team: Team }) {
  const [view, setView] = useState<'people' | 'repositories'>('people');
  const people = useTeamMembers(login, team.slug, view === 'people');
  const repositories = useTeamRepositories(login, team.slug, view === 'repositories');
  const shown = view === 'people' ? people : repositories;
  // Its repositories by what it may do on them: only the kinds it has, each with its count, and none
  // to pick from where it has but one. Filtered here, as all of them were read.
  const [access, setAccess] = useState<TeamPermission | 'all'>('all');
  const kinds = useMemo(() => {
    const counts = new Map<TeamPermission, number>();
    for (const r of repositories.data?.repositories ?? [])
      counts.set(r.permission, (counts.get(r.permission) ?? 0) + 1);
    return PERMISSIONS.filter((p) => counts.has(p)).map((p) => ({
      permission: p,
      count: counts.get(p) ?? 0,
    }));
  }, [repositories.data]);
  // The access picked, while the team still has repositories with it: read again later, it may have
  // none (or but one kind, and no menu to clear it with), and then all of them show.
  const shownAccess = access !== 'all' && kinds.some((k) => k.permission === access) ? access : 'all';
  return (
    <Box className="team-fold-body">
      <Group justify="space-between" gap="sm" px={12} pt={6} pb={10}>
        <ViewSwitch
          label={`What to show of ${team.name}`}
          value={view}
          onChange={setView}
          data={[
            { value: 'people', label: `People · ${compact(team.members)}` },
            { value: 'repositories', label: `Repositories · ${compact(team.repositories)}` },
          ]}
        />
        {view === 'repositories' && kinds.length > 1 && (
          // A filter that says so: a funnel while it shows all, the access picked once it narrows them,
          // in the accent color then, so the grid reads as filtered; "All access" is a choice of its
          // own, in plain text, not a faded placeholder. Each kind's mark and count in the menu, as on
          // the repositories page.
          <Select
            size="xs"
            radius="md"
            aria-label={`Filter the repositories of ${team.name} by access`}
            value={shownAccess}
            onChange={(value) => setAccess(isAccess(value) ? value : 'all')}
            allowDeselect={false}
            styles={
              shownAccess === 'all'
                ? undefined
                : {
                    input: {
                      borderColor: 'var(--mantine-primary-color-filled)',
                      color: 'var(--mantine-primary-color-filled)',
                      fontWeight: 600,
                    },
                    section: { color: 'var(--mantine-primary-color-filled)' },
                  }
            }
            data={[
              { value: 'all', label: 'All access' },
              ...kinds.map((k) => ({ value: k.permission, label: PERMISSION[k.permission].label })),
            ]}
            leftSection={(() => {
              const Mark = shownAccess === 'all' ? IconFilter : PERMISSION[shownAccess].icon;
              return <Mark size={14} stroke={1.8} />;
            })()}
            renderOption={({ option }) => {
              const kind = kinds.find((k) => k.permission === option.value);
              const Mark = kind ? PERMISSION[kind.permission].icon : IconFilter;
              return (
                <OptionRow
                  mark={<Mark size={16} stroke={1.6} color="var(--mantine-color-dimmed)" />}
                  label={option.label}
                  count={kind?.count ?? repositories.data?.repositories.length ?? 0}
                />
              );
            }}
            w={190}
            comboboxProps={{ width: 220, position: 'bottom-end' }}
          />
        )}
      </Group>
      {view === 'people' ? (
        <TeamMembers team={team} query={people} />
      ) : (
        // Its first rows again on another filter.
        <TeamRepositories
          key={shownAccess}
          login={login}
          team={team}
          query={repositories}
          access={shownAccess}
        />
      )}
      {/* Once what's shown is here, or couldn't be read (the team on GitHub is then the way to it):
          not under a placeholder still loading. */}
      {!shown.isLoading && (
        <Anchor
          href={team.url}
          target="_blank"
          rel="noreferrer"
          size="sm"
          display="inline-block"
          px={12}
          pt={8}
        >
          Open {team.name} on GitHub
        </Anchor>
      )}
    </Box>
  );
}

/** A failure to read an opened team's people or repositories, and a way to try again. */
function TeamFailure({ what, onRetry }: { what: string; onRetry: () => void }) {
  return (
    <Group gap="sm" px={12} py={10}>
      <Text size="sm" c="red">
        Couldn&apos;t read {what}.
      </Text>
      <Button size="compact-sm" variant="default" onClick={onRetry}>
        Try again
      </Button>
    </Group>
  );
}

/** The repositories an opened team can reach, pushed to most recently first, as tiles like its people. */
function TeamRepositories({
  login,
  team,
  query,
  access,
}: {
  login: string;
  team: Team;
  query: UseQueryResult<TeamRepositoriesResponse>;
  /** Only those it may do this on; all of them otherwise. */
  access: TeamPermission | 'all';
}) {
  const [limit, setLimit] = useState(TEAM_PAGE);
  const data = query.data;
  const repositories =
    access === 'all'
      ? (data?.repositories ?? [])
      : (data?.repositories ?? []).filter((r) => r.permission === access);
  if (query.isLoading) {
    return (
      <Stack gap={14} px={12} py={10}>
        {Array.from({ length: Math.min(Math.max(team.repositories, 1), 4) }, (_, i) => (
          <Skeleton key={i} height={14} width={`${70 - i * 10}%`} />
        ))}
      </Stack>
    );
  }
  if (!data) return <TeamFailure what={`the repositories of ${team.name}`} onRetry={() => query.refetch()} />;
  if (!data.repositories.length) {
    return (
      <Text size="sm" c="dimmed" px={12} py={10}>
        {team.name} can reach no repository that you can see.
      </Text>
    );
  }
  return (
    <>
      {/* As its people show: a grid of tiles, each opening the repository's page. */}
      <SimpleGrid
        cols={{ base: 1, xs: 2, md: 3, xl: 4 }}
        spacing={4}
        verticalSpacing={4}
        className="team-repos"
      >
        {repositories.slice(0, limit).map((r) => (
          <Anchor
            key={r.fullName}
            component={Link}
            to={repoPath(r)}
            underline="never"
            c="inherit"
            className="person-tile"
            title={[r.description, r.pushedAt ? `Pushed ${relative(r.pushedAt)}` : 'Never pushed']
              .filter(Boolean)
              .join('\n')}
          >
            <span
              className="repo-mark"
              style={{ color: r.language ? languageColor(r.language) : 'var(--mantine-color-dimmed)' }}
            >
              <IconBook2 size={20} stroke={1.7} />
            </span>
            <Box miw={0}>
              <Text size="sm" fw={500} truncate>
                {
                  // Its own as the organization names them; any other's (a fork's parent, say) in full.
                  r.owner.toLowerCase() === login.toLowerCase() ? r.name : r.fullName
                }
              </Text>
              <Group gap={6} wrap="nowrap" miw={0}>
                <Text size="xs" c="dimmed" truncate>
                  {r.archived ? 'Archived' : (r.language ?? 'No language')}
                </Text>
                <Badge
                  size="xs"
                  variant="light"
                  color={PERMISSION[r.permission].color}
                  radius="sm"
                  tt="none"
                  style={{ flex: 'none' }}
                  title={`${team.name} has ${PERMISSION[r.permission].label.toLowerCase()} access here`}
                >
                  {PERMISSION[r.permission].label}
                </Badge>
              </Group>
            </Box>
          </Anchor>
        ))}
      </SimpleGrid>
      <ShowMore left={repositories.length - limit} onClick={() => setLimit((l) => l + TEAM_PAGE)} />
      {!data.complete && (
        <Text size="xs" c="dimmed" px={12} pt={4}>
          Showing the first {num(data.repositories.length)} of its {num(data.total)} repositories.
        </Text>
      )}
    </>
  );
}

function TeamMembers({ team, query }: { team: Team; query: UseQueryResult<TeamMembersResponse> }) {
  const data = query.data;
  // A big team opens with its first few rows of people, not hundreds of them.
  const [limit, setLimit] = useState(TEAM_PAGE);
  const maintainers = useMemo(
    () => new Set(data?.members.filter((m) => m.maintainer).map((m) => m.login)),
    [data],
  );
  return (
    <>
      {query.isLoading ? (
        <SimpleGrid cols={{ base: 1, xs: 2, md: 3, xl: 4 }} spacing={4} verticalSpacing={4}>
          {Array.from({ length: Math.min(Math.max(team.members, 1), 4) }, (_, i) => (
            <Group key={i} gap={12} wrap="nowrap" px={12} py={10}>
              <Skeleton circle height={40} />
              <Skeleton height={12} width="60%" />
            </Group>
          ))}
        </SimpleGrid>
      ) : !data ? (
        <TeamFailure what={`who is in ${team.name}`} onRetry={() => query.refetch()} />
      ) : data.members.length === 0 ? (
        <Text size="sm" c="dimmed" px={12} py={10}>
          No one in {team.name} that you can see.
        </Text>
      ) : (
        <>
          <PeopleGrid
            people={data.members.slice(0, limit)}
            tagOf={(member) => (maintainers.has(member) ? 'Maintainer' : undefined)}
          />
          <ShowMore left={data.members.length - limit} onClick={() => setLimit((l) => l + TEAM_PAGE)} />
          {!data.complete && (
            <Text size="xs" c="dimmed" px={12} pt={4}>
              Showing the first {num(data.members.length)} of its {num(data.total)} members.
            </Text>
          )}
        </>
      )}
    </>
  );
}

export function Teams() {
  const { login = '' } = useParams();
  const query = useTeams(login);
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(PAGE);
  // A member picked to see only their teams, kept in the address so it can be shared or linked to.
  const [params, setParams] = useSearchParams();
  const member = params.get('member');
  const people = usePeople(login);
  const memberTeams = useMemberTeams(login, member);
  const shown = useMemo(() => {
    const term = search.trim().toLowerCase();
    const of = member ? new Set(memberTeams.data?.teams ?? []) : null;
    return (query.data?.teams ?? []).filter(
      (t) =>
        (!of || of.has(t.slug)) &&
        (!term ||
          t.name.toLowerCase().includes(term) ||
          (t.description ?? '').toLowerCase().includes(term) ||
          (t.parent ?? '').toLowerCase().includes(term)),
    );
  }, [query.data, search, member, memberTeams.data]);
  const memberOptions = useMemo(
    () =>
      (people.data?.people ?? []).map((p) => ({
        value: p.login,
        label: p.name && p.name !== p.login ? `${p.name} (@${p.login})` : `@${p.login}`,
      })),
    [people.data],
  );
  const avatarOf = useMemo(
    () => new Map((people.data?.people ?? []).map((p) => [p.login, p.avatarUrl])),
    [people.data],
  );
  const secret = query.data?.teams.filter((t) => t.secret).length ?? 0;
  // The team opened to see its people: one at a time.
  const [open, setOpen] = useState<string | null>(null);

  return (
    <>
      <PageHeader
        title="Teams"
        icon={<IconUsersGroup size={26} stroke={1.6} />}
        description="Its teams you can see, biggest first, with their members and repositories."
        stats={
          query.data && (
            <Counters>
              <Counter icon={IconUsersGroup} value={num(query.data.total)} label="Teams" />
              <Counter
                icon={IconLock}
                value={num(secret)}
                label="Secret"
                hint="Visible to their members and the organization's owners only"
              />
            </Counters>
          )
        }
      />
      <Loaded query={query}>
        {(data) =>
          data.total === 0 ? (
            <EmptyState
              icon={<IconUsersGroup size={28} />}
              title="No teams to show"
              description="GitHub shows an organization's teams to its members only."
            />
          ) : (
            <>
              <Finder
                value={search}
                onChange={(v) => {
                  setSearch(v);
                  setLimit(PAGE);
                }}
                placeholder="Find a team"
                shown={shown.length}
                noun={['team', 'teams']}
                extra={
                  <Select
                    placeholder={people.isLoading ? 'Loading members…' : 'Teams of a member'}
                    data={
                      member && !memberOptions.some((o) => o.value === member)
                        ? [{ value: member, label: `@${member}` }, ...memberOptions]
                        : memberOptions
                    }
                    value={member}
                    onChange={(value) => {
                      setParams(value ? { member: value } : {}, { replace: true });
                      setLimit(PAGE);
                    }}
                    searchable
                    clearable
                    limit={50}
                    nothingFoundMessage="No member matches"
                    comboboxProps={{ width: 360, position: 'bottom-start' }}
                    leftSection={
                      member ? (
                        <Avatar
                          src={avatarOf.get(member) ?? `https://github.com/${member}.png`}
                          size={20}
                          radius="xl"
                        />
                      ) : (
                        <IconUsers size={16} stroke={1.6} />
                      )
                    }
                    renderOption={({ option }) => (
                      <Group gap={10} wrap="nowrap">
                        <Avatar src={avatarOf.get(option.value)} size={22} radius="xl" />
                        <Text size="sm" truncate>
                          {option.label}
                        </Text>
                      </Group>
                    )}
                    style={{ flex: '0 1 300px' }}
                    miw={220}
                  />
                }
              />
              {!data.complete && (
                <Text size="xs" c="dimmed" mb="sm">
                  Showing the first {num(data.teams.length)} of its {num(data.total)} teams.
                </Text>
              )}
              {member && memberTeams.isLoading && (
                <Text size="sm" c="dimmed" py="md">
                  Finding the teams of @{member}…
                </Text>
              )}
              {member && memberTeams.error && (
                <Text size="sm" c="red" py="md">
                  Couldn&apos;t read the teams of @{member}.
                </Text>
              )}
              <div className="rank-list lines-between">
                {shown.slice(0, limit).map((t) => (
                  <Box key={t.slug} className="team-fold">
                    <UnstyledButton
                      onClick={() => setOpen((o) => (o === t.slug ? null : t.slug))}
                      aria-expanded={open === t.slug}
                      className="account-row account-link"
                      w="100%"
                    >
                      <Box miw={0}>
                        <Group gap={8} wrap="nowrap">
                          <Text size="sm" fw={500} truncate>
                            {t.name}
                          </Text>
                          {t.secret && (
                            <Badge
                              variant="light"
                              color="gray"
                              tt="none"
                              radius="sm"
                              size="sm"
                              style={{ flex: 'none' }}
                            >
                              Secret
                            </Badge>
                          )}
                        </Group>
                        {(t.description || t.parent) && (
                          <Text size="xs" c="dimmed" truncate>
                            {[t.parent && `In ${t.parent}`, t.description].filter(Boolean).join(' · ')}
                          </Text>
                        )}
                      </Box>
                      <Group gap="lg" wrap="nowrap" style={{ flex: 'none' }}>
                        <Tooltip label="Members">
                          <Group gap={5} wrap="nowrap">
                            <IconUsers size={14} stroke={1.8} color="var(--mantine-color-dimmed)" />
                            <Text size="sm" fw={600} className="tabular" w={40}>
                              {compact(t.members)}
                            </Text>
                          </Group>
                        </Tooltip>
                        <Tooltip label="Repositories it can reach">
                          <Group gap={5} wrap="nowrap">
                            <IconBook2 size={14} stroke={1.8} color="var(--mantine-color-dimmed)" />
                            <Text size="sm" fw={600} className="tabular" w={40}>
                              {compact(t.repositories)}
                            </Text>
                          </Group>
                        </Tooltip>
                        <IconChevronDown
                          size={16}
                          stroke={1.7}
                          className="notify-fold-chevron"
                          data-open={open === t.slug || undefined}
                        />
                      </Group>
                    </UnstyledButton>
                    <Collapse expanded={open === t.slug} transitionDuration={180}>
                      {open === t.slug && <TeamPanel login={login} team={t} />}
                    </Collapse>
                  </Box>
                ))}
              </div>
              {shown.length === 0 && (!member || memberTeams.data) && (
                <Text size="sm" c="dimmed" py="md">
                  {member && !search.trim() && memberTeams.data
                    ? `@${member} isn't in any team you can see.`
                    : 'No team matches.'}
                </Text>
              )}
              <ShowMore left={shown.length - limit} onClick={() => setLimit((l) => l + PAGE)} />
            </>
          )
        }
      </Loaded>
    </>
  );
}

// Security and quality ----------------------------------------------------------------------------

const QUALITY: Record<QualityMeasure['key'], { label: string; hint: string; icon: typeof IconLicense }> = {
  license: { label: 'Licensed', hint: 'People know how they may use it', icon: IconLicense },
  description: {
    label: 'Described',
    hint: 'Its purpose, shown in lists and search',
    icon: IconFileDescription,
  },
  topics: { label: 'With topics', hint: 'Found when people browse a subject', icon: IconTags },
  issues: {
    label: 'Issues open',
    hint: 'People can report problems and ask for things',
    icon: IconCircleDot,
  },
};

const ACTIVITY: { key: keyof QualityResponse['activity']; label: string; color: string }[] = [
  { key: 'month', label: 'Past month', color: 'teal.5' },
  { key: 'quarter', label: '1–3 months', color: 'teal.3' },
  { key: 'year', label: '3–12 months', color: 'yellow.5' },
  { key: 'older', label: 'Over a year', color: 'orange.5' },
  { key: 'never', label: 'Never pushed', color: 'gray.5' },
];

/** How well a share reads: most of them, about half, or few. */
const levelColor = (ratio: number) => (ratio >= 0.75 ? 'teal.5' : ratio >= 0.4 ? 'yellow.5' : 'orange.5');

/** One quality measure: its share of the active repositories, large, and how many that is. */
function QualityStat({ measure, of }: { measure: QualityMeasure; of: number }) {
  const { label, hint, icon: Icon } = QUALITY[measure.key];
  const ratio = of ? measure.count / of : 0;
  return (
    <Tooltip label={hint} position="top-start" multiline maw={280}>
      <Box className="quality-stat">
        {/* Underlined in dots, as Radar's numbers: there's an explanation to read. */}
        <Group gap={6} wrap="nowrap" className="people-hint">
          <Icon size={15} stroke={1.7} color="var(--mantine-color-dimmed)" />
          <Text size="sm" c="dimmed">
            {label}
          </Text>
        </Group>
        <Text fz={34} fw={650} lh={1.1} mt={8} className="tabular">
          {percent(ratio)}
        </Text>
        <div className="rank-track" style={{ marginTop: 12 }}>
          <div
            className="rank-fill"
            style={{ width: `${ratio * 100}%`, background: cssColor(levelColor(ratio)) }}
          />
        </div>
        <Text size="xs" c="dimmed" mt={8}>
          {num(measure.count)} of {num(of)} repositories
        </Text>
      </Box>
    </Tooltip>
  );
}

const LICENSE_COLORS = ['blue.5', 'teal.5', 'grape.4', 'yellow.5', 'orange.5'];

/** Its active repositories by their last push, in time order. */
function Activity({ activity, of }: { activity: QualityResponse['activity']; of: number }) {
  const shown = ACTIVITY.filter((a) => a.key !== 'never' || activity.never > 0);
  return (
    <Box>
      <SectionTitle title="Activity" caption={`Its ${num(of)} active repositories by their last push`} />
      <Columns
        label="Active repositories by their last push"
        items={shown.map((a) => ({ key: a.key, label: a.label, value: activity[a.key], color: a.color }))}
      />
    </Box>
  );
}

/** The licenses its licensed repositories use, the most used first. */
function Licenses({ licenses, of }: { licenses: QualityResponse['licenses']; of: number }) {
  const used = licenses.filter((l) => l.name !== 'None');
  const licensed = used.reduce((sum, l) => sum + l.count, 0);
  if (!licensed) {
    return (
      <Box>
        <SectionTitle title="Licenses" caption={`Of its ${num(of)} active repositories`} />
        <Text size="sm" c="dimmed">
          None of them has a license GitHub can find.
        </Text>
      </Box>
    );
  }
  return (
    <LanguagesDonut
      title="Licenses"
      caption={`The ${num(licensed)} of its ${num(of)} active repositories that have one`}
      counts={used.map((l) => [l.name, l.count])}
      colorOf={(name) =>
        cssColor(LICENSE_COLORS[used.findIndex((l) => l.name === name) % LICENSE_COLORS.length]!)
      }
    />
  );
}

/** The open alerts by severity: one bar, and each severity's count and share. */
function Severities({ query, open }: { query: UseQueryResult<AlertDetailsResponse>; open: number }) {
  const severity = query.data?.severity;
  if (!severity) {
    return (
      <Text size="xs" c="dimmed" mt={36}>
        {query.error
          ? "Couldn't read the alerts' severities."
          : 'The alerts changed while their severities were read, so they are left out. Reload the page to read them again.'}
      </Text>
    );
  }
  return <SeverityBreakdown severity={severity} open={open} />;
}

/** A row of the alert lists: a name and its count over a bar, no lines between rows. */
function BarLink({
  label,
  detail,
  value,
  width,
  bar,
  href,
  title,
}: {
  label: string;
  detail?: string;
  value: number;
  /** The bar's length, from 0 to 1. */
  width: number;
  /** What fills the bar; plain red unless given. */
  bar?: ReactNode;
  href?: string;
  title?: string;
}) {
  const body = (
    <>
      <Group justify="space-between" wrap="nowrap" gap="sm">
        <Group gap={8} wrap="nowrap" miw={0} align="baseline">
          <Text size="sm" fw={500} truncate>
            {label}
          </Text>
          {detail && (
            <Text size="xs" c="dimmed" truncate>
              {detail}
            </Text>
          )}
        </Group>
        <Text size="sm" fw={600} className="tabular" style={{ flex: 'none' }}>
          {num(value)}
        </Text>
      </Group>
      <div className="rank-track">
        <div style={{ width: `${width * 100}%`, height: '100%' }}>
          {bar ?? <div className="rank-fill" style={{ width: '100%', background: cssColor('red.5') }} />}
        </div>
      </div>
    </>
  );
  return href ? (
    <Anchor
      href={href}
      target="_blank"
      rel="noreferrer"
      underline="never"
      c="inherit"
      className="bar-link"
      title={title}
    >
      {body}
    </Anchor>
  ) : (
    <Box className="bar-link bar-static">{body}</Box>
  );
}

/** Lists start this long, and grow by as much with each "Show more". */
const LIST_STEP = 6;

function ListMore({ shown, total, onMore }: { shown: number; total: number; onMore: () => void }) {
  if (shown >= total) return null;
  return (
    <Button variant="subtle" color="gray" size="xs" mt="xs" onClick={onMore}>
      Show more ({num(total - shown)} left)
    </Button>
  );
}

/** The repositories with the most alerts, each bar split by severity once those are read. */
function MostAlerts({
  repositories,
  severityOf,
}: {
  repositories: NonNullable<SecurityResponse['alerts']>['repositories'];
  severityOf: Map<string, SeverityCounts | null>;
}) {
  const [limit, setLimit] = useState(LIST_STEP);
  const max = Math.max(1, repositories[0]?.open ?? 1);
  return (
    <>
      <Text fw={600} size="sm">
        Most alerts
      </Text>
      <Text size="xs" c="dimmed" mt={2} mb="sm">
        The repositories with the most; each opens its alerts on GitHub
      </Text>
      <Stack gap={2}>
        {repositories.slice(0, limit).map((r) => (
          <BarLink
            key={r.fullName}
            href={`https://github.com/${r.fullName}/security/dependabot`}
            title={`Open the Dependabot alerts of ${r.fullName} on GitHub`}
            label={r.fullName.split('/')[1]!}
            value={r.open}
            width={r.open / max}
            bar={
              severityOf.get(r.fullName) ? (
                <SeverityBar severity={severityOf.get(r.fullName)!} className="severity-fill" />
              ) : undefined
            }
          />
        ))}
      </Stack>
      <ListMore shown={limit} total={repositories.length} onMore={() => setLimit((l) => l + LIST_STEP)} />
    </>
  );
}

/** The packages behind the most alerts: where an update does the most good. */
function VulnerablePackages({ packages }: { packages: AlertPackage[] }) {
  const [limit, setLimit] = useState(LIST_STEP);
  const max = packages[0]?.alerts ?? 1;
  return (
    <>
      <Text fw={600} size="sm">
        Most vulnerable packages
      </Text>
      <Text size="xs" c="dimmed" mt={2} mb="sm">
        The packages behind the most alerts: where an update does the most good
      </Text>
      <Stack gap={2}>
        {packages.slice(0, limit).map((p) => (
          <BarLink
            key={`${p.ecosystem}:${p.name}`}
            label={p.name}
            detail={`${ecosystem(p.ecosystem)} · ${num(p.repositories)} ${p.repositories === 1 ? 'repository' : 'repositories'}`}
            value={p.alerts}
            width={p.alerts / max}
          />
        ))}
      </Stack>
      <ListMore shown={limit} total={packages.length} onMore={() => setLimit((l) => l + LIST_STEP)} />
    </>
  );
}

const YEAR_MS = 365 * 86_400_000;

/** A date as its month and year, as "Feb 2022": exact where "2 years ago" rounds. */
const monthYear = (iso: string) =>
  new Date(iso).toLocaleDateString('en-US', { month: 'short', year: 'numeric' });

/** How long untouched, by whole years: the three groups the section is split in. */
const STALE_GROUPS = [
  { key: 'one', label: '1–2 years', color: 'yellow.5', test: (years: number) => years < 2 },
  { key: 'two', label: '2–3 years', color: 'orange.5', test: (years: number) => years >= 2 && years < 3 },
  { key: 'more', label: 'Over 3 years', color: 'red.6', test: (years: number) => years >= 3 },
] as const;

const yearsSince = (iso: string | null) =>
  iso ? (Date.now() - new Date(iso).getTime()) / YEAR_MS : Infinity;
const staleColor = (iso: string | null) =>
  STALE_GROUPS.find((g) => g.test(yearsSince(iso)))?.color ?? 'red.6';

/** Active repositories nobody has pushed to in over a year: candidates for archiving. */
function Stale({ stale, active }: { stale: QualityResponse['stale']; active: number }) {
  const [all, setAll] = useState(false);
  if (!stale.length) return null;
  const shown = all ? stale : stale.slice(0, 12);
  const counts = STALE_GROUPS.map((g) => ({
    ...g,
    count: stale.filter((r) => g.test(yearsSince(r.pushedAt))).length,
  }));
  return (
    <Box mt={48}>
      <SectionTitle
        title="Not pushed to in over a year"
        caption={`${num(stale.length)} of its ${num(active)} active repositories, ${percent(stale.length / active)}: candidates for archiving`}
      />
      <SimpleGrid cols={3} spacing={0} className="quality-strip alert-strip">
        {counts.map((g) => (
          <Box key={g.key} className="quality-stat">
            <Group gap={7} wrap="nowrap">
              <span className="lang-dot" style={{ background: cssColor(g.color), margin: 0 }} />
              <Text size="sm" c="dimmed" truncate>
                {g.label}
              </Text>
            </Group>
            <Text fw={650} lh={1.1} mt={8} className="tabular alert-value">
              {num(g.count)}
            </Text>
          </Box>
        ))}
      </SimpleGrid>
      <div
        className="severity-split"
        style={{ marginTop: 18 }}
        role="img"
        aria-label="Untouched repositories by years"
      >
        {counts
          .filter((g) => g.count > 0)
          .map((g) => (
            <Tooltip key={g.key} label={`${g.label}: ${num(g.count)}`}>
              <span style={{ flexGrow: g.count, background: cssColor(g.color) }} />
            </Tooltip>
          ))}
      </div>

      <Text fw={600} size="sm" mt={36} mb="sm">
        Longest untouched
      </Text>
      <SimpleGrid cols={{ base: 1, xs: 2, md: 3, xl: 4 }} spacing={4} verticalSpacing={4}>
        {shown.map((r) => {
          const [owner, name] = r.fullName.split('/') as [string, string];
          return (
            <Tooltip
              key={r.fullName}
              label={r.description ?? 'No description'}
              multiline
              maw={320}
              openDelay={300}
            >
              <Anchor
                component={Link}
                to={repoPath({ owner, name })}
                underline="never"
                c="inherit"
                className="stale-tile"
              >
                <span className="stale-mark" style={{ background: cssColor(staleColor(r.pushedAt)) }} />
                <Box miw={0}>
                  <Text size="sm" fw={500} truncate>
                    {name}
                  </Text>
                  <Group gap={6} wrap="nowrap" mt={2}>
                    <Text size="xs" c="dimmed" style={{ flex: 'none' }}>
                      {r.pushedAt ? monthYear(r.pushedAt) : 'Never pushed'}
                    </Text>
                    {r.language && (
                      <>
                        <span
                          className="lang-dot"
                          style={{ background: languageColor(r.language), margin: 0 }}
                        />
                        <Text size="xs" c="dimmed" truncate>
                          {r.language}
                        </Text>
                      </>
                    )}
                  </Group>
                </Box>
              </Anchor>
            </Tooltip>
          );
        })}
      </SimpleGrid>
      {stale.length > 12 && (
        <Group justify="center" mt="md">
          <Button variant="default" onClick={() => setAll((v) => !v)}>
            {all ? 'Show fewer' : `Show all ${num(stale.length)}`}
          </Button>
        </Group>
      )}
    </Box>
  );
}

/**
 * Where the details go while every alert is read: the same layout, empty, so the page fills in at
 * once rather than a section at a time.
 */
function AlertsLoading() {
  const block = (title: string, height: number) => (
    <Box>
      <Text fw={600} size="sm" mb="sm">
        {title}
      </Text>
      <Skeleton height={height} radius="md" />
    </Box>
  );
  return (
    <Box aria-busy="true">
      <Box mt={36}>
        <Text fw={600} size="sm" mb="xs">
          By severity
        </Text>
        <Skeleton height={10} radius="xl" />
        <Text size="xs" c="dimmed" mt="sm">
          Reading every alert, to tell how severe and how old they are…
        </Text>
      </Box>
      <SimpleGrid cols={{ base: 1, md: 2 }} spacing={48} mt={36}>
        {block("How long they've been open", 200)}
        {block('By ecosystem', 200)}
        {block('Most alerts', 260)}
        {block('Most vulnerable packages', 260)}
      </SimpleGrid>
    </Box>
  );
}

/** One figure of the alerts summary: a large number and what it counts. */
function AlertStat({
  value,
  label,
  color,
  of,
}: {
  value: number;
  label: string;
  color?: string;
  of?: number;
}) {
  return (
    <Box className="quality-stat">
      <Text size="sm" c="dimmed">
        {label}
      </Text>
      <Group gap={6} align="baseline" mt={8} wrap="nowrap">
        <Text fw={650} lh={1.1} c={color} className="tabular alert-value">
          {num(value)}
        </Text>
        {of != null && (
          <Text size="sm" c="dimmed" className="tabular">
            of {num(of)}
          </Text>
        )}
      </Group>
    </Box>
  );
}

function Alerts({ login, alerts }: { login: string; alerts: SecurityResponse['alerts'] }) {
  const severities = useAlertDetails(login, Boolean(alerts?.open));
  const severityOf = useMemo(
    () => new Map((severities.data?.repositories ?? []).map((r) => [r.fullName, r.severity])),
    [severities.data],
  );
  if (!alerts) {
    return (
      <Box>
        <SectionTitle title="Dependabot alerts" />
        <Group gap="sm" wrap="nowrap" align="flex-start">
          <IconLock
            size={18}
            stroke={1.6}
            color="var(--mantine-color-dimmed)"
            style={{ flex: 'none', marginTop: 2 }}
          />
          <Text size="sm" c="dimmed">
            GitHub shows a repository&apos;s Dependabot alerts only to people who can write to it, and you
            can&apos;t write to any of its active repositories.
          </Text>
        </Group>
      </Box>
    );
  }
  // You can write to some, but the organization keeps all their alerts from this sign-in's app.
  if (!alerts.readable) {
    return (
      <Box>
        <SectionTitle title="Dependabot alerts" />
        <Group gap="sm" wrap="nowrap" align="flex-start">
          <IconLock
            size={18}
            stroke={1.6}
            color="var(--mantine-color-dimmed)"
            style={{ flex: 'none', marginTop: 2 }}
          />
          <Text size="sm" c="dimmed">
            {login} lets only apps it has approved read the Dependabot alerts of the {num(alerts.kept)} active
            repositories you can write to. Sign in with the GitHub CLI or a token to see them.
          </Text>
        </Group>
      </Box>
    );
  }
  const affected = alerts.repositories.length;
  const clean = alerts.readable - affected;
  const packages = severities.data?.details?.packages;
  return (
    <Box>
      <SectionTitle
        title="Dependabot alerts"
        caption={
          `On the ${num(alerts.readable)} active repositories you can write to, the only ones GitHub shows alerts for` +
          // Those it keeps from this sign-in's app: left out, and said so.
          (alerts.kept
            ? `, leaving out ${num(alerts.kept)} whose alerts it lets only apps it has approved read`
            : '')
        }
      />
      <SimpleGrid cols={3} spacing={0} verticalSpacing="lg" className="quality-strip alert-strip">
        <AlertStat value={alerts.open} label="Open alerts" color={alerts.open ? 'red.5' : 'teal.5'} />
        <AlertStat value={affected} of={alerts.readable} label="Repositories with alerts" />
        <AlertStat
          value={clean}
          of={alerts.readable}
          label="Without alerts"
          color={clean ? 'teal.5' : undefined}
        />
      </SimpleGrid>

      {affected === 0 ? (
        <Group gap="sm" wrap="nowrap" mt="xl">
          <IconShieldCheck size={22} stroke={1.6} color={cssColor('teal.5')} />
          <Text size="sm">No open alerts on any of them.</Text>
        </Group>
      ) : severities.isLoading ? (
        <AlertsLoading />
      ) : (
        <>
          <Severities query={severities} open={alerts.open} />
          {severities.data?.details && <AlertAgeAndEcosystems details={severities.data.details} />}
          <Grid gap="md" mt={36}>
            <Grid.Col span={{ base: 12, md: packages?.length ? 6 : 12 }} pr={{ md: 'xl' }}>
              <MostAlerts repositories={alerts.repositories} severityOf={severityOf} />
            </Grid.Col>
            {packages && packages.length > 0 && (
              <Grid.Col span={{ base: 12, md: 6 }} pl={{ md: 'xl' }} className="split-col">
                <VulnerablePackages packages={packages} />
              </Grid.Col>
            )}
          </Grid>
        </>
      )}
    </Box>
  );
}

/** Shown when an organization owns more repositories than can be read exactly. */
const tooMany = (
  <EmptyState
    icon={<IconShieldCheck size={28} />}
    title="Too many repositories to measure"
    description="It owns more than 1,000 repositories, more than can be read exactly, so this page is left out."
  />
);

export function Quality() {
  const { login = '' } = useParams();
  const query = useQuality(login);
  const quality = query.data?.quality;

  return (
    <>
      <PageHeader
        title="Quality"
        icon={<IconChecklist size={26} stroke={1.6} />}
        description="How well kept its repositories are, how alive, and which ones nobody touches anymore."
        stats={
          quality && (
            <Counters>
              <Counter
                icon={IconFolders}
                value={num(quality.active)}
                label="Active"
                hint="Its own repositories, not forks, not archived: what this page measures"
              />
              <Counter
                icon={IconBook2}
                value={num(quality.archived)}
                label="Archived"
                hint="Read-only repositories, kept for reference: left out of what this page measures"
              />
            </Counters>
          )
        }
      />
      <Loaded query={query}>
        {({ quality: h }) =>
          !h ? (
            tooMany
          ) : h.active === 0 ? (
            <EmptyState icon={<IconChecklist size={28} />} title="No active repositories to measure" />
          ) : (
            <>
              <SectionTitle
                title="Quality"
                caption={`The share of its ${num(h.active)} active repositories that has each: point at one to see what it checks`}
              />
              <SimpleGrid
                cols={{ base: 2, md: 4 }}
                spacing={0}
                verticalSpacing="lg"
                className="quality-strip"
              >
                {h.quality.map((q) => (
                  <QualityStat key={q.key} measure={q} of={h.active} />
                ))}
              </SimpleGrid>

              <Grid gap="md" mt={48}>
                <Grid.Col span={{ base: 12, md: 6 }} pr={{ md: 'xl' }}>
                  <Box className="lines-between">
                    <Activity activity={h.activity} of={h.active} />
                  </Box>
                </Grid.Col>
                <Grid.Col span={{ base: 12, md: 6 }} pl={{ md: 'xl' }} className="split-col">
                  <Box className="lines-between">
                    <Licenses licenses={h.licenses} of={h.active} />
                  </Box>
                </Grid.Col>
              </Grid>

              <Stale stale={h.stale} active={h.active} />
            </>
          )
        }
      </Loaded>
    </>
  );
}

export function Security() {
  const { login = '' } = useParams();
  const query = useSecurity(login);

  return (
    <>
      <PageHeader
        title="Security"
        icon={<IconShieldCheck size={26} stroke={1.6} />}
        description="What Dependabot found in its repositories: how many alerts, how severe, how old, and in which packages."
      />
      <Loaded query={query}>
        {({ security }) =>
          !security ? (
            tooMany
          ) : security.active === 0 ? (
            <EmptyState icon={<IconShieldCheck size={28} />} title="No active repositories to measure" />
          ) : (
            <Alerts login={login} alerts={security.alerts} />
          )
        }
      </Loaded>
    </>
  );
}

// Sponsors ----------------------------------------------------------------------------------------

export function Sponsors() {
  const { login = '' } = useParams();
  const query = useSponsors(login);

  const list = (people: AccountPerson[], total: number, empty: string) => (
    <>
      {people.length ? (
        <div className="rank-list">
          {people.map((p) => (
            <PersonRow key={p.login} person={p} />
          ))}
        </div>
      ) : (
        total === 0 && (
          <Text size="sm" c="dimmed">
            {empty}
          </Text>
        )
      )}
      {total > people.length && (
        <Text size="xs" c="dimmed" mt="xs">
          {people.length ? 'And ' : ''}
          {num(total - people.length)} more GitHub doesn&apos;t list, private or past the first 100.
        </Text>
      )}
    </>
  );

  return (
    <>
      <PageHeader
        title="Sponsors"
        icon={<IconHeart size={26} stroke={1.6} />}
        description="Who it supports through GitHub Sponsors, and who supports it, as GitHub shows publicly."
        stats={
          query.data && (
            <Counters>
              <Counter icon={IconHeart} value={num(query.data.totals.sponsoring)} label="Sponsoring" />
              <Counter icon={IconUsers} value={num(query.data.totals.sponsors)} label="Sponsors" />
            </Counters>
          )
        }
      />
      <Loaded query={query}>
        {(data) => (
          <Grid gap="md">
            <Grid.Col span={{ base: 12, md: 6 }} pr={{ md: 'xl' }}>
              <SectionTitle title="Sponsoring" caption="The accounts it sponsors" />
              {list(data.sponsoring, data.totals.sponsoring, 'It sponsors no one publicly.')}
            </Grid.Col>
            <Grid.Col span={{ base: 12, md: 6 }} pl={{ md: 'xl' }} className="split-col">
              <SectionTitle title="Sponsored by" caption="The accounts that sponsor it" />
              {list(data.sponsors, data.totals.sponsors, 'No one sponsors it publicly.')}
            </Grid.Col>
          </Grid>
        )}
      </Loaded>
    </>
  );
}
