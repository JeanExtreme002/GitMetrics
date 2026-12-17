import {
  ActionIcon,
  Anchor,
  Avatar,
  Box,
  Button,
  Checkbox,
  CloseButton,
  Collapse,
  Group,
  Indicator,
  Modal,
  Popover,
  ScrollArea,
  Select,
  SimpleGrid,
  Stack,
  TagsInput,
  Text,
  Tooltip,
  UnstyledButton,
} from '@mantine/core';
import {
  IconBell,
  IconBellCheck,
  IconBellPlus,
  IconBook2,
  IconBuilding,
  IconChevronDown,
  IconWorld,
} from '@tabler/icons-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import type {
  ActivityScope,
  MineSettings,
  MonitorKind,
  MonitorNotification,
  RepoMonitorKind,
  Watched,
  WatchedRepo,
} from '../../shared/types';
import { relative } from '../lib/format';
import {
  KIND_GROUPS,
  MINE_CHOICES,
  REPO_KIND_GROUPS,
  describe,
  inAppPath,
  useMonitor,
  useMonitorActions,
} from '../lib/monitor';
import { useOwners, useRepoMonitorTarget } from '../lib/queries';
import { Choice, Heading } from './report';
import { PRIMARY_ACTION } from './ui';

/*
 * Monitoring, from Radar, a profile or a repository's page: watch someone or a repository, be told
 * in the bell what happens. The server checks every minute while GitMetrics runs; this side only
 * chooses and shows.
 */

/** What's offered ticked the first time: their pull requests, but not each push, which can be many. */
const FIRST_CHOICE: MonitorKind[] = ['pr-opened', 'pr-merged', 'pr-closed', 'pr-reviewed', 'pr-commented'];

/** "All of GitHub" in the choice of where: not a name an account or repository can have. */
const ANYWHERE = '*';

/** Radar's scope, as its ?in= writes it: nothing for all of GitHub. */
const scopeText = (scope: ActivityScope) => (scope.kind === 'all' ? '' : scope.name);

/** Who to monitor, and where: Radar's "Where", or all of GitHub from their profile. */
interface Person {
  login: string;
  avatarUrl: string;
  scope: ActivityScope;
}

/** Monitor, on Radar and on a person's profile: opens the choice of what to be told about, or changes it. */
export function MonitorButton({ person }: { person: Person }) {
  const { data: monitor } = useMonitor();
  const watched = monitor?.watched.find((w) => w.login.toLowerCase() === person.login.toLowerCase());
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant="default"
        leftSection={
          watched ? <IconBellCheck size={16} stroke={1.7} /> : <IconBellPlus size={16} stroke={1.7} />
        }
        onClick={() => setOpen(true)}
      >
        {watched ? 'Monitoring' : 'Monitor'}
      </Button>
      {open && <MonitorChoice person={person} onClose={() => setOpen(false)} />}
    </>
  );
}

function MonitorChoice({ person, onClose }: { person: Person; onClose: () => void }) {
  const { data: monitor } = useMonitor();
  const { watch, unwatch } = useMonitorActions();
  const login = person.login;
  const watched = monitor?.watched.find((w) => w.login.toLowerCase() === login.toLowerCase());
  const [kinds, setKinds] = useState<MonitorKind[]>(watched?.kinds ?? FIRST_CHOICE);
  // Where: what was chosen before, or else where Radar was looking.
  const [where, setWhere] = useState(scopeText(watched?.scope ?? person.scope) || ANYWHERE);
  const places = usePlaces(where);
  const toggle = (kind: MonitorKind, on: boolean) =>
    setKinds((current) => (on ? [...current, kind] : current.filter((k) => k !== kind)));
  const save = () =>
    watch.mutate(
      { login, avatarUrl: person.avatarUrl, in: where === ANYWHERE ? '' : where, kinds },
      { onSuccess: onClose },
    );
  const place = places.find((p) => p.value === where);

  const error = watch.error ?? unwatch.error;

  return (
    <Modal
      opened
      onClose={onClose}
      size={470}
      radius="lg"
      centered
      padding={24}
      // Room enough on a short window, so it fits whole rather than scrolling.
      yOffset="2dvh"
      title={
        <Text fw={650} size="lg" lh={1.2}>
          Monitor {login}
        </Text>
      }
    >
      <Text size="sm" c="dimmed" mt={-4}>
        Told in the bell when they do any of these, from now on.
      </Text>
      <Stack gap={20} mt={18}>
        <Box>
          <Heading>Where</Heading>
          <Select
            mt={6}
            aria-label="Where"
            data={places}
            value={where}
            onChange={(value) => value && setWhere(value)}
            allowDeselect={false}
            checkIconPosition="right"
            leftSection={place ? <PlaceIcon place={place} /> : null}
            renderOption={({ option }) => {
              const p = places.find((x) => x.value === option.value);
              return (
                <Group gap={8} wrap="nowrap">
                  {p && <PlaceIcon place={p} />}
                  <Text size="sm">{option.label}</Text>
                </Group>
              );
            }}
          />
        </Box>
        {KIND_GROUPS.map((group) => (
          <Box key={group.title}>
            <Heading>{group.title}</Heading>
            {/* Two columns where there's room: the same choices, half as tall. */}
            <SimpleGrid cols={{ base: 1, xs: 2 }} spacing={16} verticalSpacing={0}>
              {group.kinds.map(({ kind, label }) => (
                <Choice
                  key={kind}
                  label={label}
                  checked={kinds.includes(kind)}
                  onChange={(on) => toggle(kind, on)}
                />
              ))}
            </SimpleGrid>
            {group.note && (
              <Text size="xs" c="dimmed" mt={4}>
                {group.note}
              </Text>
            )}
          </Box>
        ))}
      </Stack>
      {error && (
        <Text size="sm" c="red.6" mt="lg">
          {error.message}
        </Text>
      )}
      <Group justify="space-between" mt={22}>
        {/* Stopping, for someone monitored; otherwise another way out than the X, as in the report. */}
        {watched ? (
          <Anchor
            component="button"
            size="sm"
            c="dimmed"
            onClick={() => unwatch.mutate(login, { onSuccess: onClose })}
          >
            Stop monitoring
          </Anchor>
        ) : (
          <Anchor component="button" size="sm" c="dimmed" onClick={onClose}>
            Cancel
          </Anchor>
        )}
        <Button
          {...PRIMARY_ACTION}
          leftSection={
            watched ? <IconBellCheck size={16} stroke={1.7} /> : <IconBellPlus size={16} stroke={1.7} />
          }
          disabled={!kinds.length}
          loading={watch.isPending}
          onClick={save}
        >
          {watched ? 'Save' : 'Start monitoring'}
        </Button>
      </Group>
    </Modal>
  );
}

/** What's offered ticked the first time for a repository: all but releases and the bursts. */
const FIRST_REPO_CHOICE: RepoMonitorKind[] = [
  'first-contribution',
  'actions-failed',
  'repo-issue',
  'new-star',
  'new-referrer',
];
const TRAFFIC_KINDS: RepoMonitorKind[] = ['views-burst', 'new-referrer'];

/** The repository to monitor, as its page knows it. */
interface Repo {
  fullName: string;
  ownerAvatarUrl: string;
  defaultBranch: string;
  canPush: boolean;
}

/** Monitor, on a repository's page: opens the choice of what to be told about, or changes it. */
export function RepoMonitorButton({ repo }: { repo: Repo }) {
  const { data: monitor } = useMonitor();
  const watched = monitor?.repos.find((r) => r.repo.toLowerCase() === repo.fullName.toLowerCase());
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant="default"
        leftSection={
          watched ? <IconBellCheck size={16} stroke={1.7} /> : <IconBellPlus size={16} stroke={1.7} />
        }
        onClick={() => setOpen(true)}
      >
        {watched ? 'Monitoring' : 'Monitor'}
      </Button>
      {open && <RepoMonitorChoice repo={repo} watched={watched} onClose={() => setOpen(false)} />}
    </>
  );
}

function RepoMonitorChoice({
  repo,
  watched,
  onClose,
}: {
  repo: Repo;
  watched: WatchedRepo | undefined;
  onClose: () => void;
}) {
  const { watchRepo, unwatchRepo } = useMonitorActions();
  // Traffic only where it can be read: not offered ticked, nor kept, without push access.
  const offered = (kinds: RepoMonitorKind[]) =>
    repo.canPush ? kinds : kinds.filter((k) => !TRAFFIC_KINDS.includes(k));
  const [kinds, setKinds] = useState<RepoMonitorKind[]>(offered(watched?.kinds ?? FIRST_REPO_CHOICE));
  const [labels, setLabels] = useState<string[]>(watched?.labels ?? []);
  const toggle = (kind: RepoMonitorKind, on: boolean) =>
    setKinds((current) => (on ? [...current, kind] : current.filter((k) => k !== kind)));
  const name = repo.fullName.split('/').pop() ?? repo.fullName;
  const save = () =>
    watchRepo.mutate(
      {
        repo: repo.fullName,
        avatarUrl: repo.ownerAvatarUrl,
        kinds,
        labels: kinds.includes('repo-issue') ? labels : [],
      },
      { onSuccess: onClose },
    );
  const error = watchRepo.error ?? unwatchRepo.error;
  return (
    <Modal
      opened
      onClose={onClose}
      size={470}
      radius="lg"
      centered
      padding={24}
      yOffset="2dvh"
      title={
        <Text fw={650} size="lg" lh={1.2}>
          Monitor {name}
        </Text>
      }
    >
      <Text size="sm" c="dimmed" mt={-4}>
        Told in the bell when any of these happen, from now on.
      </Text>
      <Stack gap={20} mt={18}>
        {REPO_KIND_GROUPS.map((group) => {
          const locked = group.traffic && !repo.canPush;
          return (
            <Box key={group.title}>
              <Heading>{group.title}</Heading>
              <SimpleGrid cols={{ base: 1, xs: 2 }} spacing={16} verticalSpacing={0}>
                {group.kinds.map(({ kind, label }) => (
                  <Choice
                    key={kind}
                    label={kind === 'actions-failed' ? `Actions failing on ${repo.defaultBranch}` : label}
                    checked={kinds.includes(kind)}
                    disabled={locked}
                    onChange={(on) => toggle(kind, on)}
                  />
                ))}
              </SimpleGrid>
              {group.traffic && (
                <Text size="xs" c="dimmed" mt={4}>
                  {locked
                    ? 'GitHub shows traffic only to those who can push to the repository.'
                    : 'Checked once an hour, as GitHub updates it.'}
                </Text>
              )}
              {/* Which issues: only shown when they're asked for. */}
              {group.kinds.some((k) => k.kind === 'repo-issue') && kinds.includes('repo-issue') && (
                <TagsInput
                  mt={10}
                  size="sm"
                  label="Only issues with one of these labels"
                  description="Leave it empty for every new issue."
                  placeholder={labels.length ? '' : 'For example, bug'}
                  value={labels}
                  // Quotes and backslashes can't be searched for: such a label isn't taken.
                  onChange={(value) => setLabels(value.filter((l) => !/["\\]/.test(l)).slice(0, 10))}
                  maxTags={10}
                  clearable
                />
              )}
            </Box>
          );
        })}
      </Stack>
      {error && (
        <Text size="sm" c="red.6" mt="lg">
          {error.message}
        </Text>
      )}
      <Group justify="space-between" mt={22}>
        {watched ? (
          <Anchor
            component="button"
            size="sm"
            c="dimmed"
            onClick={() => unwatchRepo.mutate(repo.fullName, { onSuccess: onClose })}
          >
            Stop monitoring
          </Anchor>
        ) : (
          <Anchor component="button" size="sm" c="dimmed" onClick={onClose}>
            Cancel
          </Anchor>
        )}
        <Button
          {...PRIMARY_ACTION}
          leftSection={
            watched ? <IconBellCheck size={16} stroke={1.7} /> : <IconBellPlus size={16} stroke={1.7} />
          }
          disabled={!kinds.length}
          loading={watchRepo.isPending}
          onClick={save}
        >
          {watched ? 'Save' : 'Start monitoring'}
        </Button>
      </Group>
    </Modal>
  );
}

interface Place {
  value: string;
  label: string;
  avatarUrl?: string;
}

/**
 * Where to be told about: all of GitHub, or one of your accounts (you, and the organizations whose
 * repositories you see, as in the sidebar); and a repository, when that's what Radar was looking at.
 */
function usePlaces(current: string): Place[] {
  const owners = useOwners();
  return useMemo(() => {
    const places: Place[] = [
      { value: ANYWHERE, label: 'All of GitHub' },
      ...owners.map((o) => ({ value: o.login, label: o.login, avatarUrl: o.avatarUrl })),
    ];
    if (!places.some((p) => p.value.toLowerCase() === current.toLowerCase()))
      places.push({ value: current, label: current });
    return places;
  }, [owners, current]);
}

function PlaceIcon({ place }: { place: Place }) {
  if (place.avatarUrl) return <Avatar src={place.avatarUrl} size={18} radius="sm" />;
  if (place.value === ANYWHERE) return <IconWorld size={16} stroke={1.7} />;
  return place.value.includes('/') ? (
    <IconBook2 size={16} stroke={1.7} />
  ) : (
    <IconBuilding size={16} stroke={1.7} />
  );
}

/**
 * The bell in the top bar: how many are new, and the latest, a click away; and who and what you
 * monitor, so one no longer needed can be let go of rather than forgotten.
 */
export function MonitorBell() {
  const { data } = useMonitor();
  const { read, clear } = useMonitorActions();
  const [open, setOpen] = useState(false);
  const unread = data?.unread ?? 0;
  const monitoring = (data?.watched.length ?? 0) + (data?.repos.length ?? 0);
  // What the list showed while open.
  const shown = useRef(new Set<string>());
  useEffect(() => {
    if (open) for (const n of data?.notifications ?? []) shown.current.add(n.id);
  }, [open, data]);
  const close = () => {
    setOpen(false);
    // Seen once the list closes, so what's new stays marked while it's open.
    const seen = (data?.notifications ?? [])
      .filter((n) => !n.read && shown.current.has(n.id))
      .map((n) => n.id);
    shown.current.clear();
    if (seen.length) read.mutate(seen);
  };
  // Escape closes it, as a menu does. The popover only listens inside its box, which the bell's
  // button keeps the focus out of when clicked.
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) closeRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);
  return (
    <Popover
      opened={open}
      onChange={(o) => (o ? setOpen(true) : close())}
      position="bottom-end"
      // Never wider than the screen, with a little room on each side.
      width="min(380px, calc(100vw - 16px))"
      shadow="lg"
      radius="md"
    >
      <Popover.Target>
        <Indicator label={unread > 9 ? '9+' : unread} size={16} disabled={!unread} color="red.7" offset={4}>
          <Tooltip label="Notifications" disabled={open}>
            <ActionIcon
              variant="subtle"
              color="gray"
              size="lg"
              aria-label={unread ? `Notifications, ${unread} new` : 'Notifications'}
              onClick={() => (open ? close() : setOpen(true))}
            >
              <IconBell size={18} stroke={1.6} />
            </ActionIcon>
          </Tooltip>
        </Indicator>
      </Popover.Target>
      <Popover.Dropdown p={0}>
        <>
          <Group justify="space-between" px="md" py={10} wrap="nowrap">
            <Text size="sm" fw={600}>
              Notifications
            </Text>
            <Group gap="md" wrap="nowrap">
              {/* What it tells you about, and who and what you monitor, in Settings. */}
              <UnstyledButton
                component={Link}
                to="/settings#notifications"
                className="group-action"
                onClick={close}
              >
                Settings
              </UnstyledButton>
              {!!data?.notifications.length && (
                <UnstyledButton
                  className="group-action"
                  onClick={() => clear.mutate((data?.notifications ?? []).map((n) => n.id))}
                >
                  Clear all
                </UnstyledButton>
              )}
            </Group>
          </Group>
          {data?.notifications.length ? (
            <ScrollArea.Autosize
              mah={380}
              type="scroll"
              scrollbars="y"
              classNames={{ content: 'monitor-scroll' }}
            >
              <Box className="monitor-list">
                {data.notifications.map((n) => (
                  <NotificationRow
                    key={n.id}
                    notification={n}
                    onOpen={close}
                    onDismiss={() =>
                      clear.mutateAsync([n.id]).then(
                        () => true,
                        () => false,
                      )
                    }
                  />
                ))}
              </Box>
            </ScrollArea.Autosize>
          ) : (
            <Text size="sm" c="dimmed" px="md" pb="md">
              {monitoring
                ? 'Nothing new yet. You’ll be told here about your pull requests and what you monitor.'
                : 'Nothing new yet. You’ll be told here about your pull requests, and about any person or repository you monitor from their page.'}
            </Text>
          )}
        </>
      </Popover.Dropdown>
    </Popover>
  );
}

/** How long a review asked of you can wait before you're told, as the server allows. */
const REVIEW_WAITS = [
  { value: '1', label: '1 day' },
  { value: '2', label: '2 days' },
  { value: '3', label: '3 days' },
  { value: '7', label: '1 week' },
];

/**
 * Notifications, in Settings: what you're told about your pull requests, shown at once, and who
 * and what you monitor, folded to one line that says how many, so the page stays short.
 */
export function NotificationSettings() {
  const { data } = useMonitor();
  const { setMine } = useMonitorActions();
  // Shown as chosen at once, sent as it changes; the server's own once it answers.
  const [draft, setDraft] = useState<MineSettings | null>(null);
  const mine = draft ?? data?.mine;
  const [open, setOpen] = useState(false);
  // Its height folded, given to the row it's in: what's beside it stays centred on that, so opening
  // the list grows the row downwards and moves nothing else.
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = root.current;
    const row = el?.closest<HTMLElement>('.setting-row');
    if (!el || !row) return;
    // From its top to the foot of the last part's title: what it shows folded, open or not.
    const hold = () => {
      const title = el.querySelector<HTMLElement>('.notify-fold:last-child .notify-fold-head p');
      if (!title) return;
      const folded = title.getBoundingClientRect().bottom - el.getBoundingClientRect().top;
      row.style.setProperty('--folded', `${Math.round(folded)}px`);
    };
    hold();
    const watch = new ResizeObserver(hold);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  // Only the latest change, once saved, hands back to the server's: an earlier one answering first
  // would undo a later click on screen.
  const latest = useRef(0);
  const change = (next: MineSettings) => {
    const mine = ++latest.current;
    setDraft(next);
    setMine.mutate(next, { onSettled: () => mine === latest.current && setDraft(null) });
  };
  const has = (kind: MineSettings['kinds'][number]) => Boolean(mine?.kinds.includes(kind));
  const toggle = (kind: MineSettings['kinds'][number], on: boolean) =>
    mine && change({ ...mine, kinds: on ? [...mine.kinds, kind] : mine.kinds.filter((k) => k !== kind) });
  const people = data?.watched ?? [];
  const repos = data?.repos ?? [];
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const monitoring = [
    repos.length ? plural(repos.length, 'repository', 'repositories') : null,
    people.length ? plural(people.length, 'person', 'people') : null,
  ]
    .filter(Boolean)
    .join(', ');
  return (
    <Box className="notify-settings" ref={root}>
      {/* Your pull requests: a few choices, shown at once. */}
      <Box className="notify-fold">
        <Text size="sm" fw={600} className="notify-fold-head">
          Your pull requests
        </Text>
        <Box pt={10} className="notify-fold-body">
          <SimpleGrid cols={{ base: 1, xs: 2 }} spacing={16} verticalSpacing={0}>
            {MINE_CHOICES.map(({ kind, label }) => (
              <Choice key={kind} label={label} checked={has(kind)} onChange={(c) => toggle(kind, c)} />
            ))}
          </SimpleGrid>
          {/* A review asked of you, waiting: after how long, on the same line. */}
          <Group gap={8} wrap="nowrap" mt={8}>
            <Checkbox
              color="teal"
              size="sm"
              radius="sm"
              label="A review asked of you waits over"
              checked={has('review-waiting')}
              onChange={(e) => toggle('review-waiting', e.currentTarget.checked)}
            />
            <Select
              size="xs"
              w={96}
              aria-label="How long a review asked of you waits"
              data={REVIEW_WAITS}
              // On the right, as in the monitor's other choices: the days stay lined up.
              checkIconPosition="right"
              value={String(mine?.reviewDays ?? 2)}
              onChange={(v) => mine && v && change({ ...mine, reviewDays: Number(v) })}
              allowDeselect={false}
              disabled={!has('review-waiting')}
              comboboxProps={{ withinPortal: true }}
            />
          </Group>
        </Box>
      </Box>
      <Fold
        title="Monitoring"
        summary={monitoring || 'No one and nothing'}
        open={open}
        onToggle={() => setOpen(!open)}
      >
        {repos.length || people.length ? (
          <Box className="monitor-list notify-monitoring">
            {repos.map((r) => (
              <WatchedRepoRow key={r.repo} repo={r} pl={0} />
            ))}
            {people.map((w) => (
              <WatchedRow key={w.login} person={w} pl={0} />
            ))}
          </Box>
        ) : (
          <Text size="sm" c="dimmed">
            Monitor someone from their profile, or a repository from its page.
          </Text>
        )}
      </Fold>
      {setMine.error && (
        <Text size="sm" c="red.6" mt="xs">
          {setMine.error.message}
        </Text>
      )}
    </Box>
  );
}

/** One part of the notifications' settings: a line that says what it holds, unfolding to it. */
function Fold({
  title,
  summary,
  open,
  onToggle,
  children,
}: {
  title: string;
  summary: string;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <Box className="notify-fold">
      <UnstyledButton className="notify-fold-head" onClick={onToggle} aria-expanded={open} w="100%">
        <Group justify="space-between" wrap="nowrap" gap="sm">
          <Text size="sm" fw={600}>
            {title}
          </Text>
          <Group gap={6} wrap="nowrap" miw={0}>
            <Text size="sm" c="dimmed" truncate>
              {summary}
            </Text>
            <IconChevronDown
              size={16}
              stroke={1.7}
              className="notify-fold-chevron"
              data-open={open || undefined}
            />
          </Group>
        </Group>
      </UnstyledButton>
      <Collapse expanded={open} transitionDuration={180}>
        <Box pt={10} className="notify-fold-body">
          {children}
        </Box>
      </Collapse>
    </Box>
  );
}

/** Someone you monitor: who and where; their page a click away, what you're told changed, or stopped. */
function WatchedRow({
  person,
  onOpen,
  pl = 'md',
}: {
  person: Watched;
  onOpen?: () => void;
  /** Room on its left: none in Settings, so it lines up with the heading above it. */
  pl?: string | number;
}) {
  const { unwatch } = useMonitorActions();
  const [configuring, setConfiguring] = useState(false);
  const where = person.scope.kind === 'all' ? 'All of GitHub' : person.scope.name;
  return (
    <Group gap={14} wrap="nowrap" pl={pl} pr="md" py={8} className="monitor-row">
      <UnstyledButton component={Link} to={`/a/${person.login}`} onClick={onOpen} miw={0} style={{ flex: 1 }}>
        <Group gap={10} wrap="nowrap">
          <Avatar src={person.avatarUrl} size={24} radius="xl" />
          <Box miw={0}>
            <Text size="sm" fw={600} truncate>
              {person.login}
            </Text>
            <Text size="xs" c="dimmed" truncate>
              {where}
            </Text>
          </Box>
        </Group>
      </UnstyledButton>
      <UnstyledButton
        className="group-action"
        onClick={() => setConfiguring(true)}
        aria-label={`Configure monitoring ${person.login}`}
      >
        Configure
      </UnstyledButton>
      <UnstyledButton
        className="group-action"
        onClick={() => unwatch.mutate(person.login)}
        disabled={unwatch.isPending}
        aria-label={`Stop monitoring ${person.login}`}
      >
        Stop
      </UnstyledButton>
      {configuring && (
        <MonitorChoice
          person={{ login: person.login, avatarUrl: person.avatarUrl, scope: person.scope }}
          onClose={() => setConfiguring(false)}
        />
      )}
    </Group>
  );
}

/** A repository you monitor: its page a click away, what you're told changed, or stopped. */
function WatchedRepoRow({
  repo,
  onOpen,
  pl = 'md',
}: {
  repo: WatchedRepo;
  onOpen?: () => void;
  pl?: string | number;
}) {
  const { unwatchRepo } = useMonitorActions();
  const [owner, name] = repo.repo.split('/');
  // Its default branch and whether traffic can be read, asked once Configure is clicked.
  const [configuring, setConfiguring] = useState(false);
  const target = useRepoMonitorTarget(repo.repo, configuring);
  // Couldn't be read: the choice opens all the same, with what's known (traffic, if it's watched).
  const known: Repo | null = target.data
    ? target.data
    : target.isError
      ? {
          fullName: repo.repo,
          ownerAvatarUrl: repo.avatarUrl,
          defaultBranch: 'the default branch',
          canPush: repo.kinds.some((k) => TRAFFIC_KINDS.includes(k)),
        }
      : null;
  return (
    <Group gap={14} wrap="nowrap" pl={pl} pr="md" py={8} className="monitor-row">
      <UnstyledButton component={Link} to={`/r/${repo.repo}`} onClick={onOpen} miw={0} style={{ flex: 1 }}>
        <Group gap={10} wrap="nowrap">
          <Avatar src={repo.avatarUrl} size={24} radius="sm" />
          <Box miw={0}>
            <Text size="sm" fw={600} truncate>
              {name}
            </Text>
            <Text size="xs" c="dimmed" truncate>
              {owner}
            </Text>
          </Box>
        </Group>
      </UnstyledButton>
      <UnstyledButton
        className="group-action"
        onClick={() => setConfiguring(true)}
        disabled={configuring && !known}
        aria-label={`Configure monitoring ${repo.repo}`}
      >
        Configure
      </UnstyledButton>
      <UnstyledButton
        className="group-action"
        onClick={() => unwatchRepo.mutate(repo.repo)}
        disabled={unwatchRepo.isPending}
        aria-label={`Stop monitoring ${repo.repo}`}
      >
        Stop
      </UnstyledButton>
      {configuring && known && (
        <RepoMonitorChoice repo={known} watched={repo} onClose={() => setConfiguring(false)} />
      )}
    </Group>
  );
}

/**
 * One thing that happened: who or what, what, on what, and when. Those with a page in GitMetrics
 * (a pull request, a repository's stars or traffic) open there; the rest on GitHub.
 */
function NotificationRow({
  notification: n,
  onOpen,
  onDismiss,
}: {
  notification: MonitorNotification;
  onOpen: () => void;
  /** Removes this one alone, once it has folded away: whether it was. */
  onDismiss: () => Promise<boolean>;
}) {
  const [leaving, setLeaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const inApp = inAppPath(n);
  const said = describe(n);
  const sentence = [said.lead, said.verb, said.title].filter(Boolean).join(' ');
  // The repository's name without its owner, to leave room on the line; the whole of it on hover.
  const name = n.repo.split('/').pop() ?? n.repo;
  const where = n.number != null ? `${name}#${n.number}` : name;
  // Not said twice: a repository's own news already names it.
  const meta = [said.lead === name || said.title === name ? null : where, n.detail]
    .filter(Boolean)
    .join(' · ');
  const body = (
    <Group
      gap={10}
      wrap="nowrap"
      align="flex-start"
      pl="md"
      // Room on the right for the X beside it.
      pr={40}
      py={8}
      className="monitor-row"
      data-unread={!n.read || undefined}
    >
      <Avatar src={n.avatarUrl} size={24} radius="xl" mt={2} />
      <Box miw={0} style={{ flex: 1 }}>
        <Text size="sm" lh={1.4} lineClamp={2}>
          <Text span fw={600}>
            {said.lead}
          </Text>{' '}
          {said.verb}
          {said.title && <Text span>{` ${said.title}`}</Text>}
        </Text>
        {/* When stays whole: where and what give way first. */}
        <Group gap={0} wrap="nowrap">
          <Text size="xs" c="dimmed" truncate miw={0} title={n.repo}>
            {meta}
          </Text>
          <Text size="xs" c="dimmed" style={{ flex: 'none', whiteSpace: 'pre' }}>
            {meta ? ' · ' : ''}
            {relative(n.at)}
          </Text>
        </Group>
      </Box>
    </Group>
  );
  const link = inApp ? (
    <UnstyledButton component={Link} to={inApp} onClick={onOpen} display="block" w="100%">
      {body}
    </UnstyledButton>
  ) : (
    <UnstyledButton
      component="a"
      href={n.url}
      target="_blank"
      rel="noopener"
      onClick={onOpen}
      display="block"
      w="100%"
    >
      {body}
    </UnstyledButton>
  );
  // The way to remove this one beside the link, not in it: a button can't sit inside a link. It
  // folds away, then goes.
  return (
    // Leaving, out of reach of the keyboard and screen readers; back within it if it stays.
    <div className="monitor-item" data-leaving={leaving || undefined} inert={leaving || undefined}>
      <div className="monitor-item-inner">
        {link}
        <Tooltip label="Dismiss" openDelay={400}>
          <CloseButton
            size="sm"
            className="monitor-dismiss"
            aria-label={`Dismiss: ${sentence}`}
            onClick={(event) => {
              const button = event.currentTarget;
              // Used from the keyboard, the focus goes on to the next one's X (or the one before,
              // or the panel itself), rather than back to the top of the page with the row.
              if (button === document.activeElement) {
                const item = button.closest('.monitor-item');
                // The nearest that's staying, after this one or before it: not one already leaving.
                const staying = (
                  from: Element | null | undefined,
                  step: 'nextElementSibling' | 'previousElementSibling',
                ) => {
                  let at = from?.[step];
                  while (at?.hasAttribute('data-leaving')) at = at[step];
                  return at;
                };
                const sibling =
                  staying(item, 'nextElementSibling') ?? staying(item, 'previousElementSibling');
                const next =
                  sibling?.querySelector<HTMLElement>('.monitor-dismiss') ??
                  button.closest<HTMLElement>('[role="dialog"]');
                next?.focus();
              }
              setFailed(false);
              setLeaving(true);
              window.setTimeout(() => {
                void onDismiss().then((done) => {
                  // Not removed: back as it was, saying so, to try again.
                  if (!done) {
                    setLeaving(false);
                    setFailed(true);
                  }
                });
              }, 180);
            }}
          />
        </Tooltip>
        {failed && (
          // Said aloud too: the focus has moved on to another row by then.
          <Text size="xs" c="red" px="md" pb={8} role="alert">
            Couldn&apos;t dismiss it. Try again.
          </Text>
        )}
      </div>
    </div>
  );
}
