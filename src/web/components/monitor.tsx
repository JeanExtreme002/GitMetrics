import {
  ActionIcon,
  Anchor,
  Avatar,
  Box,
  Button,
  Checkbox,
  Group,
  Indicator,
  Modal,
  Popover,
  ScrollArea,
  Stack,
  Text,
  Tooltip,
  UnstyledButton,
} from '@mantine/core';
import { IconBell, IconBellCheck, IconBellPlus } from '@tabler/icons-react';
import { useState } from 'react';
import { Link } from 'react-router';
import type { ActivityScope, MonitorKind, MonitorNotification } from '../../shared/types';
import { relative } from '../lib/format';
import { KIND_GROUPS, KIND_VERB, useMonitor, useMonitorActions } from '../lib/monitor';
import { PRIMARY_ACTION } from './ui';

/*
 * Monitoring, from Radar: watch someone, be told in the bell what they do. The server checks every
 * minute while GitMetrics runs; this side only chooses and shows.
 */

/** What's offered ticked the first time: everything about their pull requests. */
const FIRST_CHOICE: MonitorKind[] = [
  'pr-opened',
  'pr-pushed',
  'pr-merged',
  'pr-closed',
  'pr-reviewed',
  'pr-commented',
];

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
  const where = scopeText(person.scope);
  const toggle = (kind: MonitorKind, on: boolean) =>
    setKinds((current) => (on ? [...current, kind] : current.filter((k) => k !== kind)));
  const save = () =>
    watch.mutate({ login, avatarUrl: person.avatarUrl, in: where, kinds }, { onSuccess: onClose });

  return (
    <Modal opened onClose={onClose} title={`Monitor ${login}`} size={440} radius="lg" centered>
      <Text size="sm" c="dimmed">
        Be told in the bell when they do any of these, {where ? `in ${where}` : 'anywhere you can see'}, from
        now on.
      </Text>
      <Stack gap="lg" mt="lg">
        {KIND_GROUPS.map((group) => (
          <Box key={group.title}>
            <Text size="xs" fw={600} c="dimmed" tt="uppercase" style={{ letterSpacing: 0.6 }}>
              {group.title}
            </Text>
            <Stack gap={10} mt={10}>
              {group.kinds.map(({ kind, label }) => (
                <Checkbox
                  key={kind}
                  color="teal"
                  label={label}
                  checked={kinds.includes(kind)}
                  onChange={(e) => toggle(kind, e.currentTarget.checked)}
                />
              ))}
            </Stack>
            {group.note && (
              <Text size="xs" c="dimmed" mt={8}>
                {group.note}
              </Text>
            )}
          </Box>
        ))}
      </Stack>
      {(watch.error || unwatch.error) && (
        <Text size="xs" c="red.6" mt="md">
          {((watch.error ?? unwatch.error) as Error).message}
        </Text>
      )}
      <Group justify={watched ? 'space-between' : 'flex-end'} mt={24}>
        {watched && (
          <Anchor
            component="button"
            size="sm"
            c="dimmed"
            onClick={() => unwatch.mutate(login, { onSuccess: onClose })}
          >
            Stop monitoring
          </Anchor>
        )}
        <Button {...PRIMARY_ACTION} disabled={!kinds.length} loading={watch.isPending} onClick={save}>
          {watched ? 'Save' : 'Start monitoring'}
        </Button>
      </Group>
    </Modal>
  );
}

/** The bell in the top bar: how many are new, and the latest, a click away. */
export function MonitorBell() {
  const { data } = useMonitor();
  const { read, clear } = useMonitorActions();
  const [open, setOpen] = useState(false);
  const unread = data?.unread ?? 0;
  const close = () => {
    setOpen(false);
    // Seen once the list closes, so what's new stays marked while it's open.
    if (unread) read.mutate();
  };
  return (
    <Popover
      opened={open}
      onChange={(o) => (o ? setOpen(true) : close())}
      position="bottom-end"
      width={380}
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
        <Group justify="space-between" px="md" py={10}>
          <Text size="sm" fw={600}>
            Notifications
          </Text>
          {!!data?.notifications.length && (
            <UnstyledButton className="group-action" onClick={() => clear.mutate()}>
              Clear
            </UnstyledButton>
          )}
        </Group>
        {data?.notifications.length ? (
          <ScrollArea.Autosize mah={380} type="scroll">
            <Box className="monitor-list">
              {data.notifications.map((n) => (
                <NotificationRow key={n.id} notification={n} onOpen={close} />
              ))}
            </Box>
          </ScrollArea.Autosize>
        ) : (
          <Text size="sm" c="dimmed" px="md" pb="md">
            {data?.watched.length ? (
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
      </Popover.Dropdown>
    </Popover>
  );
}

/** One thing someone did: who, what, on what, and when. Pull requests open in GitMetrics. */
function NotificationRow({
  notification: n,
  onOpen,
}: {
  notification: MonitorNotification;
  onOpen: () => void;
}) {
  const inApp = n.kind.startsWith('pr-') && n.number != null;
  const where = n.number != null ? `${n.repo}#${n.number}` : n.repo;
  const body = (
    <Group
      gap={10}
      wrap="nowrap"
      align="flex-start"
      px="md"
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
        <Text size="xs" c="dimmed" truncate>
          {where}
          {n.detail ? ` · ${n.detail}` : ''} · {relative(n.at)}
        </Text>
      </Box>
    </Group>
  );
  return inApp ? (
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
}
