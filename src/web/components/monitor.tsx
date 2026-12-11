import {
  ActionIcon,
  Anchor,
  Avatar,
  Box,
  Button,
  CloseButton,
  Group,
  Indicator,
  Modal,
  Popover,
  ScrollArea,
  Select,
  SimpleGrid,
  Stack,
  Text,
  Tooltip,
  UnstyledButton,
} from '@mantine/core';
import {
  IconArrowLeft,
  IconBell,
  IconBellCheck,
  IconBellPlus,
  IconBook2,
  IconBuilding,
  IconWorld,
} from '@tabler/icons-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import type { ActivityScope, MonitorKind, MonitorNotification, Watched } from '../../shared/types';
import { relative } from '../lib/format';
import { KIND_GROUPS, KIND_VERB, useMonitor, useMonitorActions } from '../lib/monitor';
import { useOwners } from '../lib/queries';
import { Choice, Heading } from './report';
import { PRIMARY_ACTION } from './ui';

/*
 * Monitoring, from Radar: watch someone, be told in the bell what they do. The server checks every
 * minute while GitMetrics runs; this side only chooses and shows.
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
 * The bell in the top bar: how many are new, and the latest, a click away; and who you monitor, so
 * someone no longer needed can be let go of rather than forgotten.
 */
export function MonitorBell() {
  const { data } = useMonitor();
  const { read, clear } = useMonitorActions();
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<'notifications' | 'people'>('notifications');
  const unread = data?.unread ?? 0;
  const watched = data?.watched ?? [];
  // What the list showed while open: one that came in while it showed the people stays new.
  const shown = useRef(new Set<string>());
  useEffect(() => {
    if (open && view === 'notifications') for (const n of data?.notifications ?? []) shown.current.add(n.id);
  }, [open, view, data]);
  const close = () => {
    setOpen(false);
    // Back to what's new next time, once the box has gone.
    setTimeout(() => setView('notifications'), 200);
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
          <Tooltip label="Notifications from people you monitor" disabled={open}>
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
        {view === 'people' ? (
          <>
            <Group gap={8} px="md" py={10} wrap="nowrap">
              <ActionIcon
                variant="subtle"
                color="gray"
                size="sm"
                aria-label="Back to notifications"
                onClick={() => setView('notifications')}
              >
                <IconArrowLeft size={16} />
              </ActionIcon>
              <Text size="sm" fw={600}>
                Monitoring
              </Text>
            </Group>
            {watched.length ? (
              <ScrollArea.Autosize
                mah={380}
                type="scroll"
                scrollbars="y"
                classNames={{ content: 'monitor-scroll' }}
              >
                <Box className="monitor-list">
                  {watched.map((w) => (
                    <WatchedRow key={w.login} person={w} onOpen={close} />
                  ))}
                </Box>
              </ScrollArea.Autosize>
            ) : (
              <Text size="sm" c="dimmed" px="md" pb="md">
                You don’t monitor anyone now.
              </Text>
            )}
          </>
        ) : (
          <>
            <Group justify="space-between" px="md" py={10} wrap="nowrap">
              <Text size="sm" fw={600}>
                Notifications
              </Text>
              <Group gap="md" wrap="nowrap">
                {!!watched.length && (
                  <UnstyledButton className="group-action" onClick={() => setView('people')}>
                    Monitoring ({watched.length})
                  </UnstyledButton>
                )}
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
                {watched.length ? (
                  'Nothing new yet. You’ll be told here when someone you monitor does something.'
                ) : (
                  <>
                    Monitor someone from{' '}
                    <Anchor component={Link} to="/radar" size="sm" onClick={close}>
                      Radar
                    </Anchor>{' '}
                    to be told here what they do.
                  </>
                )}
              </Text>
            )}
          </>
        )}
      </Popover.Dropdown>
    </Popover>
  );
}

/** Someone you monitor: who and where; their page a click away, and a way to stop. */
function WatchedRow({ person, onOpen }: { person: Watched; onOpen: () => void }) {
  const { unwatch } = useMonitorActions();
  const where = person.scope.kind === 'all' ? 'All of GitHub' : person.scope.name;
  return (
    <Group gap={10} wrap="nowrap" px="md" py={8} className="monitor-row">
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
        onClick={() => unwatch.mutate(person.login)}
        disabled={unwatch.isPending}
        aria-label={`Stop monitoring ${person.login}`}
      >
        Stop
      </UnstyledButton>
    </Group>
  );
}

/** One thing someone did: who, what, on what, and when. Pull requests open in GitMetrics. */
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
  const inApp = n.kind.startsWith('pr-') && n.number != null;
  // The repository's name without its owner, to leave room on the line; the whole of it on hover.
  const name = n.repo.split('/').pop() ?? n.repo;
  const where = n.number != null ? `${name}#${n.number}` : name;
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
            {n.login}
          </Text>{' '}
          {KIND_VERB[n.kind]} <Text span>{n.title}</Text>
        </Text>
        {/* When stays whole: where and what give way first. */}
        <Group gap={0} wrap="nowrap">
          <Text size="xs" c="dimmed" truncate miw={0} title={n.repo}>
            {where}
            {n.detail ? ` · ${n.detail}` : ''}
          </Text>
          <Text size="xs" c="dimmed" style={{ flex: 'none', whiteSpace: 'pre' }}>
            {' · '}
            {relative(n.at)}
          </Text>
        </Group>
      </Box>
    </Group>
  );
  const link = inApp ? (
    <UnstyledButton
      component={Link}
      to={`/r/${n.repo}/pull/${n.number}`}
      onClick={onOpen}
      display="block"
      w="100%"
    >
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
            aria-label={`Dismiss: ${n.login} ${KIND_VERB[n.kind]} ${n.title}`}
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
