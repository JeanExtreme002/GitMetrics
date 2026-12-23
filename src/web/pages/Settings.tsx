import {
  Anchor,
  Avatar,
  Box,
  Button,
  Code,
  Flex,
  Group,
  Paper,
  Progress,
  SegmentedControl,
  Select,
  Skeleton,
  Stack,
  Switch,
  Text,
  useMantineColorScheme,
  type MantineColorScheme,
} from '@mantine/core';
import { IconCheck, IconLogout, IconSettings, IconTrash } from '@tabler/icons-react';
import { MarkGithubIcon } from '@primer/octicons-react';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { PageHeader, Toast } from '../components/ui';
import { post } from '../lib/api';
import { date, num, relative } from '../lib/format';
import { useAuth, useDesktopNotifications, useRateLimit, useSetDesktopNotifications } from '../lib/queries';
import { systemTimeZone, timeZones, useTimeZone, zoneLabel } from '../lib/timezone';
import { LaunchSetting, QuitSetting } from '../components/launch';
import { NotificationSettings } from '../components/monitor';
import {
  forgetHomeForNow,
  type HomeChoice,
  useHomeChoices,
  useHomeFocus,
  useHomeSearchScope,
  useSetHome,
} from '../lib/home';

const SOURCES = { device: 'GitHub sign-in', token: 'a personal access token', gh: 'the GitHub CLI session' };

const REPO_URL = 'https://github.com/JeanExtreme002/GitMetrics';

/**
 * The time zone to tell days and hours in, picked by name: the computer's own until another is.
 * Picking the computer's own again goes back to following it.
 */
function TimeZoneSetting() {
  const { setPicked, zone } = useTimeZone();
  const system = systemTimeZone();
  const options = useMemo(() => {
    const zones = timeZones();
    // The computer's own may go by another name than the list's (an older alias): there all the same.
    return (zones.includes(system) ? zones : [system, ...zones]).map((z) => ({
      value: z,
      label: zoneLabel(z),
    }));
  }, [system]);
  return (
    <Select
      aria-label="Time zone"
      searchable
      allowDeselect={false}
      nothingFoundMessage="No time zone by that name"
      value={zone}
      onChange={(value) => setPicked(!value || value === system ? '' : value)}
      data={options}
      maxDropdownHeight={280}
      // About as wide as a long zone's name, not the whole column; the full width on a phone.
      w={{ base: '100%', sm: 300 }}
      comboboxProps={{ withinPortal: true }}
    />
  );
}

/** Whose work the home page is about: yours, or one of your organizations'. */
function HomeSetting() {
  const { data: auth } = useAuth();
  const choices = useHomeChoices();
  const choose = useSetHome();
  // What the home page shows: the organization chosen, or you, as when it's not among yours now.
  const focus = useHomeFocus();
  const current = focus ?? auth?.viewer?.login ?? null;
  const picked = choices.accounts.find((a) => a.login.toLowerCase() === current?.toLowerCase());
  const label = (a: HomeChoice) => (a.you ? `${a.login} (you)` : a.login);
  return (
    <Select
      aria-label="Workspace"
      data={choices.accounts.map((a) => ({ value: a.login, label: label(a) }))}
      value={picked?.login ?? null}
      // Against what's saved, not what's shown. The one saved: this visit's stand-in forgotten (an
      // organization refused for now, tried again). Any other: saved, yourself included when you're
      // shown already for an organization refused for now.
      onChange={(value) => {
        if (!value) return;
        if (value.toLowerCase() === auth?.home?.toLowerCase()) forgetHomeForNow();
        else choose.mutate(value);
      }}
      allowDeselect={false}
      checkIconPosition="right"
      disabled={!choices.ready || choose.isPending}
      placeholder={choices.ready ? undefined : 'Loading…'}
      leftSection={picked ? <Avatar src={picked.avatarUrl} size={18} radius="sm" /> : null}
      renderOption={({ option }) => {
        const a = choices.accounts.find((x) => x.login === option.value);
        return (
          <Group gap={8} wrap="nowrap">
            {a && <Avatar src={a.avatarUrl} size={18} radius="sm" />}
            <Text size="sm">{option.label}</Text>
          </Group>
        );
      }}
      w={{ base: '100%', sm: 300 }}
      comboboxProps={{ withinPortal: true }}
      error={choose.error?.message}
    />
  );
}

/**
 * Whether the search starts within the home page's organization, on pages with no scope of their own:
 * only with an organization chosen.
 */
function HomeSearchSetting() {
  const [scoped, setScoped] = useHomeSearchScope();
  const focus = useHomeFocus();
  if (!focus) return null;
  return (
    <Box>
      <Switch
        checked={scoped}
        onChange={(e) => setScoped(e.currentTarget.checked)}
        label="Search within its organization"
      />
      <Text size="xs" c="dimmed" mt={6} maw={420}>
        The search starts within it on pages that aren't a repository's or an account's.
      </Text>
    </Box>
  );
}

/**
 * Desktop notifications, on or off: shown by the computer itself, under GitMetrics' name. Turning
 * them on asks the system first (macOS asks you), then shows one so you see what they look like.
 * Blocked there, or not available, it says what to do. On, it can always be turned off, whatever
 * the system says: that takes off what was put on the computer for them.
 */
function DesktopNotificationsSetting() {
  const status = useDesktopNotifications();
  const turn = useSetDesktopNotifications();
  const data = status.data;
  if (!data)
    return status.isError ? (
      <Text size="sm" c="dimmed">
        Could not be read.
      </Text>
    ) : (
      <Skeleton h={24} w={90} />
    );
  const note = turn.isPending ? 'If your system asks whether to allow GitMetrics, answer there.' : data.note;
  return (
    <Box>
      <Switch
        checked={data.enabled}
        onChange={(e) => turn.mutate(e.currentTarget.checked)}
        disabled={(!data.available && !data.enabled) || turn.isPending}
        label={data.enabled ? 'On' : 'Off'}
        aria-label="Desktop notifications"
      />
      {note && (
        <Text size="xs" c="dimmed" mt={6} maw={420}>
          {note}
        </Text>
      )}
    </Box>
  );
}

/** One setting: what it is on the left, the control on the right, separated by hairlines. */
function Row({
  title,
  description,
  children,
  id,
}: {
  title: string;
  description: ReactNode;
  children: ReactNode;
  /** Where a link can take you to it. */
  id?: string;
}) {
  return (
    // Its title at the top, beside its control's top edge: a control that grows (Notifications,
    // opened) grows the row downwards, and the title stays where it is.
    <div className="setting-row" id={id}>
      <Box>
        <Text fw={600} size="md">
          {title}
        </Text>
        <Text size="sm" c="dimmed" mt={4} maw={400}>
          {description}
        </Text>
      </Box>
      <Box>{children}</Box>
    </div>
  );
}

export function Settings() {
  const { data } = useAuth();
  const rate = useRateLimit();
  const client = useQueryClient();
  const navigate = useNavigate();
  const { colorScheme, setColorScheme } = useMantineColorScheme();
  const viewer = data?.viewer;
  const homeChoices = useHomeChoices();
  const homeChoosable = homeChoices.ready && homeChoices.accounts.length > 1;
  // Come from the bell's Settings: its part of the page in view.
  const { hash } = useLocation();
  useEffect(() => {
    if (hash === '#notifications')
      document.getElementById('notifications')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [hash]);

  const signOut = async () => {
    await post('/auth/logout');
    client.clear();
    navigate('/login');
  };

  const [clearing, setClearing] = useState(false);
  const [toast, setToast] = useState(0);
  const clearCache = async () => {
    setClearing(true);
    try {
      await post('/cache/clear');
    } finally {
      setClearing(false);
    }
    // Said as soon as it's done: the pages reload in the background, and waiting on them (your
    // repositories take seconds) would leave the button looking like it did nothing.
    setToast(Date.now());
    void client.invalidateQueries();
  };

  const used = rate.data ? 1 - rate.data.remaining / rate.data.limit : 0;

  return (
    <Box maw={920}>
      <PageHeader
        title="Settings"
        icon={<IconSettings size={26} stroke={1.6} />}
        description="Your account, notifications, API usage and the data GitMetrics keeps on this computer."
      />

      {viewer && (
        <Paper p="lg" mb={40}>
          {/* Side by side on a wide screen; on a phone, who you are first and the buttons under it. */}
          <Flex
            direction={{ base: 'column', sm: 'row' }}
            justify="space-between"
            align={{ base: 'stretch', sm: 'center' }}
            gap="lg"
          >
            <Group gap="md" wrap="nowrap" align="flex-start">
              <Avatar src={viewer.avatarUrl} size={56} radius="xl" />
              <Box>
                <Text fw={600} size="lg">
                  {viewer.name ?? viewer.login}
                </Text>
                <Text size="sm" c="dimmed">
                  @{viewer.login} · member since {date(viewer.createdAt)}
                </Text>
                <Text size="sm" c="dimmed" mt={6}>
                  Signed in with {SOURCES[data?.source ?? 'token']}
                </Text>
                {Boolean(data?.scopes?.length) && (
                  <Text size="xs" c="dimmed" mt={2}>
                    Permissions: {data!.scopes!.join(', ')}
                  </Text>
                )}
              </Box>
            </Group>
            <Group gap="sm" wrap="nowrap" className="profile-actions">
              <Button
                variant="default"
                leftSection={<MarkGithubIcon size={16} />}
                component="a"
                href={viewer.htmlUrl}
                target="_blank"
              >
                Profile
              </Button>
              <Button
                variant="default"
                className="sign-out"
                leftSection={<IconLogout size={16} />}
                onClick={signOut}
              >
                Sign out
              </Button>
            </Group>
          </Flex>
        </Paper>
      )}

      <div className="settings-list">
        {/* Only with something to choose: an organization of yours. */}
        {homeChoosable && (
          <Row
            title="Workspace"
            description="The account GitMetrics opens on: yours, or one of your organizations."
          >
            <Stack gap="md">
              <HomeSetting />
              <HomeSearchSetting />
            </Stack>
          </Row>
        )}

        <Row title="Appearance" description="Follow your system, or pick a theme.">
          <SegmentedControl
            value={colorScheme}
            onChange={(v) => setColorScheme(v as MantineColorScheme)}
            data={[
              { label: 'System', value: 'auto' },
              { label: 'Light', value: 'light' },
              { label: 'Dark', value: 'dark' },
            ]}
          />
        </Row>

        <Row
          id="notifications"
          title="Notifications"
          description="What the bell tells you about, checked every minute while GitMetrics runs."
        >
          <NotificationSettings />
        </Row>

        <Row title="Desktop notifications" description="What the bell tells you, shown by your computer too.">
          <DesktopNotificationsSetting />
        </Row>

        <Row
          title="Time zone"
          description="The one days and hours are told in, as on Radar. Your computer's own, or another."
        >
          <TimeZoneSetting />
        </Row>

        <Row
          title="API usage"
          description="GitHub allows a fixed number of requests per hour. GitMetrics caches answers, so browsing costs little."
        >
          {rate.data ? (
            <Box>
              <Group justify="space-between" mb={8}>
                <Text size="sm">
                  <b className="tabular">{num(rate.data.remaining)}</b> of {num(rate.data.limit)} left
                </Text>
                <Text size="sm" c="dimmed">
                  Resets {relative(rate.data.resetAt)}
                </Text>
              </Group>
              <Progress value={(1 - used) * 100} color={used > 0.85 ? 'red' : 'gray'} size="sm" radius="xl" />
            </Box>
          ) : rate.isLoading ? (
            // Read at once: its place held, not "no usage yet" for a moment.
            <Box aria-busy="true">
              <Group justify="space-between" mb={8}>
                <Skeleton height={12} width={140} radius="xl" />
                <Skeleton height={12} width={90} radius="xl" />
              </Group>
              <Skeleton height={8} radius="xl" />
            </Box>
          ) : (
            <Text size="sm" c="dimmed">
              Usage appears after the first request to GitHub.
            </Text>
          )}
        </Row>

        <Row
          title="Open like an app"
          description="Open GitMetrics without a terminal: from a shortcut among your apps, or started with your computer."
        >
          <LaunchSetting />
        </Row>

        <Row
          title="Local data"
          description="Your token, pinned repositories, saved traffic history and caches. Clearing the cache keeps the traffic history."
        >
          <Group justify="space-between" wrap="nowrap">
            <Code>~/.gitmetrics</Code>
            <Button
              variant="default"
              size="sm"
              leftSection={<IconTrash size={16} />}
              onClick={clearCache}
              loading={clearing}
            >
              Clear cache
            </Button>
          </Group>
        </Row>

        <Row
          title="Quit"
          description="Stops GitMetrics on this computer, as Ctrl+C in its terminal would. Open it again from its shortcut."
        >
          <QuitSetting />
        </Row>

        <Row
          title="About"
          description={
            // Attribution required by the additional terms in NOTICE (AGPL-3.0, section 7(b)).
            <>
              Based on{' '}
              <Anchor href={REPO_URL} target="_blank" inherit underline="always">
                GitMetrics
              </Anchor>{' '}
              by Jean Loui Bernard Silva de Jesus. Free software under the{' '}
              <Anchor href={`${REPO_URL}/blob/main/LICENSE`} target="_blank" inherit underline="always">
                GNU AGPL-3.0
              </Anchor>
              , with no warranty.
            </>
          }
        >
          <Group justify="space-between" wrap="nowrap">
            <Text size="sm">Version {__APP_VERSION__}</Text>
            <Group gap="lg">
              <Anchor href={REPO_URL} target="_blank" size="sm">
                Source code
              </Anchor>
              <Anchor href={`${REPO_URL}/issues/new/choose`} target="_blank" size="sm">
                Report a problem
              </Anchor>
            </Group>
          </Group>
        </Row>
      </div>
      <Toast id={toast} icon={<IconCheck size={15} stroke={2.4} className="toast-icon" />}>
        Cache cleared
      </Toast>
    </Box>
  );
}
