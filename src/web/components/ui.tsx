import {
  ActionIcon,
  Anchor,
  Box,
  Button,
  Center,
  Code,
  Group,
  Loader,
  Paper,
  Popover,
  SegmentedControl,
  SimpleGrid,
  Skeleton,
  Stack,
  Text,
  ThemeIcon,
  Title,
  Tooltip,
  VisuallyHidden,
  type AnchorProps,
} from '@mantine/core';
import {
  IconAlertTriangle,
  IconChevronDown,
  IconChevronUp,
  IconCloudOff,
  IconDots,
  IconHourglassHigh,
  IconInfoCircle,
  IconLinkOff,
  IconLock,
  IconLogin2,
  IconMoodEmpty,
  IconPlugConnectedX,
  IconRefresh,
  type Icon,
} from '@tabler/icons-react';
import { createContext, useContext, useId, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router';
import { LOGIN } from '../lib/accounts';
import { ApiError } from '../lib/api';
import { num } from '../lib/format';

/** Brand red of the logo; the same in light and dark mode. */
export const LOGO_RED = '#E5383B';

/**
 * The main step of a feature that's easy to miss: a button in the text's own color, light on dark
 * and dark on light, standing out from every other button by contrast alone, with no color that
 * could read as a warning.
 */
export const PRIMARY_ACTION = {
  variant: 'filled',
  style: {
    '--button-bg': 'var(--mantine-color-text)',
    '--button-hover': 'color-mix(in srgb, var(--mantine-color-text) 86%, var(--mantine-color-body))',
    '--button-color': 'var(--mantine-color-body)',
    '--button-bd': 'none',
  } as CSSProperties,
} as const;

/**
 * The GitMetrics mark: a rounded red diamond with a chart cut out of it, rising bars with a
 * trend line above them.
 */
export function Logo({ size = 32 }: { size?: number }) {
  const mask = `logo-${useId()}`;
  return (
    <svg width={size} height={size} viewBox="0 0 128 128" aria-hidden>
      <mask id={mask}>
        <rect x="20" y="20" width="88" height="88" rx="16" transform="rotate(45 64 64)" fill="#fff" />
        <path d="M44 88 V76 M60 88 V68 M76 88 V60" stroke="#000" strokeWidth="9" strokeLinecap="round" />
        <path
          d="M42 60 L58 50 L70 54 L88 38"
          stroke="#000"
          strokeWidth="8"
          strokeLinecap="round"
          strokeLinejoin="round"
          fill="none"
        />
        <circle cx="88" cy="38" r="6.5" fill="#000" />
      </mask>
      <rect width="128" height="128" fill={LOGO_RED} mask={`url(#${mask})`} />
    </svg>
  );
}

/**
 * How a number's explanation opens: on hover as usual, and also on keyboard focus and on a tap, so
 * people without a mouse can read it too.
 */
const HINT_EVENTS = { hover: true, focus: true, touch: true } as const;

/**
 * Where a Counter sits: in the header's row, as usual, or as a line in the menu of the numbers
 * that didn't make the row (see `Counters`' `more`).
 */
const CounterInMenu = createContext(false);

/**
 * A quiet number for page headers: icon and value, label underneath. With a hint, the label is
 * underlined with dots, the usual sign that hovering it, focusing it or tapping it says more.
 */
export function Counter({
  icon: Icon,
  value,
  label,
  hint,
}: {
  icon: Icon;
  value: ReactNode;
  label: string;
  hint?: string;
}) {
  const inMenu = useContext(CounterInMenu);
  if (inMenu) {
    // In the menu there's room for the explanation itself, under its label, instead of a tooltip.
    return (
      <div className="counter-line">
        <Icon size={15} stroke={1.7} className="counter-icon" />
        <Box miw={0}>
          <Text size="sm" lh={1.35}>
            {label}
          </Text>
          {hint && (
            <Text size="xs" c="dimmed" lh={1.4} mt={2}>
              {hint}
            </Text>
          )}
        </Box>
        <Text size="sm" fw={600} className="tabular counter-value">
          {value}
        </Text>
      </div>
    );
  }
  return (
    <Tooltip label={hint ?? label} disabled={!hint} events={HINT_EVENTS}>
      <Box
        className="repo-counter"
        data-hint={hint ? true : undefined}
        tabIndex={hint ? 0 : undefined}
        ta="center"
        style={{ flex: 'none', whiteSpace: 'nowrap' }}
      >
        <Group gap={6} wrap="nowrap" justify="center">
          <Icon size={15} stroke={1.7} className="counter-icon" />
          <Text fw={600} fz={18} lh={1.15} className="tabular counter-value">
            {value}
          </Text>
        </Group>
        <Text size="xs" c="dimmed" mt={4} className="counter-label">
          {label}
        </Text>
        {hint && <VisuallyHidden>{hint}</VisuallyHidden>}
      </Box>
    </Tooltip>
  );
}

/**
 * A small info mark beside a title, explaining it in plain words. It opens on hover, focus and tap,
 * and screen readers read the explanation as its name.
 */
export function InfoHint({
  children,
  size = 15,
  className,
}: {
  children: string;
  size?: number;
  /** Extra classes, to place it (inline in a caption, say). */
  className?: string;
}) {
  return (
    <Tooltip label={children} events={HINT_EVENTS}>
      <button
        type="button"
        className={className ? `info-hint ${className}` : 'info-hint'}
        aria-label={children}
      >
        <IconInfoCircle size={size} stroke={1.7} />
      </button>
    </Tooltip>
  );
}

/**
 * "Refresh" keeps its label while it works; only the icon spins. On phones it is the icon alone,
 * so the page title beside it keeps its line. If it fails, a toast says why; what was on the
 * screen stays.
 */
export function RefreshButton({ onRefresh, refreshing }: { onRefresh: () => unknown; refreshing?: boolean }) {
  const icon = <IconRefresh size={16} stroke={1.8} className={refreshing ? 'spin' : undefined} />;
  const [failed, setFailed] = useState<{ id: number; why: string } | null>(null);
  const refresh = () => {
    if (refreshing) return;
    Promise.resolve(onRefresh()).catch((error: unknown) =>
      setFailed({ id: Date.now(), why: failure(error).title }),
    );
  };
  return (
    <>
      {failed && (
        <Toast
          id={failed.id}
          failed
          icon={<IconAlertTriangle size={15} stroke={2.2} className="toast-icon" />}
        >
          Couldn&apos;t refresh. {failed.why}.
        </Toast>
      )}
      <Button variant="default" leftSection={icon} onClick={refresh} aria-busy={refreshing} visibleFrom="sm">
        Refresh
      </Button>
      <Tooltip label="Refresh">
        <ActionIcon
          variant="default"
          size={36}
          onClick={refresh}
          aria-busy={refreshing}
          aria-label="Refresh"
          hiddenFrom="sm"
        >
          {icon}
        </ActionIcon>
      </Tooltip>
    </>
  );
}

/**
 * Title, caption and optional controls for a block that sits directly on the page, without a card.
 * The caption is optional and stays a step back: leave it out when it would only repeat the title.
 */
export function SectionHeader({
  title,
  caption,
  right,
  hint,
}: {
  title: string;
  caption?: ReactNode;
  right?: ReactNode;
  /** What the block shows and why it matters, in plain words, behind an info mark beside the title. */
  hint?: string;
}) {
  return (
    <Group justify="space-between" align="flex-start" mb="md" gap="sm" className="section-header">
      <Box miw={0}>
        <Group gap={6} wrap="nowrap">
          <Text component="h3" fw={600} fz="md" lh={1.4} m={0} className="section-title">
            {title}
          </Text>
          {hint && <InfoHint size={14}>{hint}</InfoHint>}
        </Group>
        {caption && (
          <Text size="sm" c="dimmed" mt={2} className="section-caption">
            {caption}
          </Text>
        )}
      </Box>
      {right && (
        <Group gap="xs" wrap="nowrap">
          {right}
        </Group>
      )}
    </Group>
  );
}

/**
 * A block of a page: its SectionHeader and what it shows. Sections in a row keep one rhythm, the
 * same room between each pair on every page (less on phones), without each page picking a margin.
 * A page can still lay sections out itself; this only saves it the spacing.
 */
export function Section({
  title,
  caption,
  hint,
  right,
  children,
  className,
}: {
  title?: string;
  caption?: ReactNode;
  hint?: string;
  right?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={className ? `page-section ${className}` : 'page-section'}>
      {title && <SectionHeader title={title} caption={caption} hint={hint} right={right} />}
      {children}
    </section>
  );
}

/**
 * The counters of a page header. Beside the title they sit on one line; under the description,
 * on narrow screens, they wrap onto more lines instead of running off the screen. On a phone four
 * or more line up two by two, as the home page's do, rather than leaving one alone on a line.
 *
 * Keep the row to the three or four numbers that matter; pass the others as `more`, and they open
 * from a quiet "More numbers" button at the end of the row, one per line with their hints spelled out.
 */
export function Counters({ children, more }: { children: ReactNode; more?: ReactNode }) {
  return (
    <Group gap="xl" wrap="wrap" className="counters">
      {children}
      {more && <MoreCounters>{more}</MoreCounters>}
    </Group>
  );
}

function MoreCounters({ children }: { children: ReactNode }) {
  return (
    <Popover position="bottom-end" width={280} shadow="md" withArrow>
      <Popover.Target>
        <Tooltip label="More numbers">
          <ActionIcon
            variant="subtle"
            color="gray"
            size={32}
            aria-label="More numbers"
            className="counters-more"
          >
            <IconDots size={18} stroke={1.7} />
          </ActionIcon>
        </Tooltip>
      </Popover.Target>
      <Popover.Dropdown p={6}>
        <CounterInMenu.Provider value={true}>
          <div className="counter-menu">{children}</div>
        </CounterInMenu.Provider>
      </Popover.Dropdown>
    </Popover>
  );
}

/**
 * How many rows of a long list to show: a few at first, `step` more with each "Show more", and
 * back to the first few with "Show fewer". Pair it with `ShowMore` under the list:
 *
 *   const more = useShowMore(rows.length, 5);
 *   rows.slice(0, more.shown).map(...)
 *   <ShowMore {...more} />
 */
export function useShowMore(total: number, first: number, step = 10) {
  // The rows asked for beyond the first: kept apart, so a `first` that changes (wider screen, more
  // rows) applies at once, and only a "Show more" makes something for "Show fewer" to undo.
  const [extra, setExtra] = useState(0);
  const limit = first + extra;
  return {
    shown: Math.min(limit, total),
    total,
    onMore: () => setExtra((e) => e + step),
    onFewer: () => setExtra(0),
    /** Whether "Show more" was used, so "Show fewer" has something to undo. */
    expanded: extra > 0 && total > first,
    /** How many the next "Show more" adds. */
    next: Math.min(step, Math.max(0, total - limit)),
  };
}

/**
 * The quiet, centered "Show more" under a list cut short, and "Show fewer" beside it once the list
 * has grown. It shows nothing when the whole list is there from the start.
 */
export function ShowMore({
  shown,
  total,
  onMore,
  onFewer,
  expanded = false,
  next,
  noun,
}: {
  shown: number;
  total: number;
  onMore: () => void;
  /** Offers "Show fewer" while `expanded`. */
  onFewer?: () => void;
  /** Whether more than the first rows show. */
  expanded?: boolean;
  /** How many the next click adds; without it, the button says how many are left. */
  next?: number;
  /** What the rows are, to say "Show 10 more commits"; plural, lowercase. */
  noun?: string;
}) {
  const left = total - shown;
  const fewer = expanded && onFewer !== undefined;
  if (left <= 0 && !fewer) return null;
  return (
    <Group justify="center" gap={4} mt="sm" className="show-more">
      {left > 0 && (
        <Button
          variant="subtle"
          color="gray"
          size="compact-sm"
          rightSection={<IconChevronDown size={14} />}
          onClick={onMore}
        >
          {next === undefined
            ? `Show more (${num(left)} left)`
            : `Show ${num(Math.min(next, left))} more${noun ? ` ${noun}` : ''}`}
        </Button>
      )}
      {fewer && (
        <Button
          variant="subtle"
          color="gray"
          size="compact-sm"
          rightSection={<IconChevronUp size={14} />}
          onClick={onFewer}
        >
          Show fewer
        </Button>
      )}
    </Group>
  );
}

/**
 * A compact switch for showing one of a few sibling views at a time (a chart by stars or by
 * commits, say) instead of stacking them all. Typed by its values, so `onChange` gets one of them.
 */
export function ViewSwitch<T extends string>({
  value,
  onChange,
  data,
  label,
}: {
  value: T;
  onChange: (value: T) => void;
  data: readonly { label: ReactNode; value: T }[];
  /** What the switch picks, for screen readers ("Chart", "Period"). */
  label?: string;
}) {
  return (
    <SegmentedControl
      size="xs"
      radius="md"
      className="view-switch"
      aria-label={label}
      value={value}
      data={data.map((d) => ({ label: d.label, value: d.value }))}
      onChange={(picked) => {
        const option = data.find((d) => d.value === picked);
        if (option) onChange(option.value);
      }}
    />
  );
}

/**
 * Detail that most people don't need every time, one quiet click away: a "Show details" line that
 * opens what's inside, and closes it again. The content isn't drawn until it opens.
 */
export function Disclosure({
  label = 'Show details',
  openLabel = 'Hide details',
  defaultOpen = false,
  children,
}: {
  label?: string;
  openLabel?: string;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const id = useId();
  return (
    <div className="disclosure">
      <Button
        variant="subtle"
        color="gray"
        size="compact-sm"
        aria-expanded={open}
        aria-controls={id}
        rightSection={open ? <IconChevronUp size={14} /> : <IconChevronDown size={14} />}
        onClick={() => setOpen((o) => !o)}
        className="disclosure-toggle"
      >
        {open ? openLabel : label}
      </Button>
      <div id={id} hidden={!open}>
        {open && children}
      </div>
    </div>
  );
}

export function PageHeader({
  title,
  icon,
  description,
  actions,
  stats,
  onRefresh,
  refreshing,
  statsFrom = 'lg',
}: {
  title: ReactNode;
  icon?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  /** Small numbers shown beside the title on wide screens and under the description otherwise. */
  stats?: ReactNode;
  onRefresh?: () => unknown;
  refreshing?: boolean;
  /** From which breakpoint the stats sit beside the title; pages with many stats need more room. */
  statsFrom?: 'lg' | 'xl';
}) {
  return (
    <Box mb={36} className="page-header">
      {/* The title shares its row with the stats and actions; the description gets the full width below. */}
      <Group justify="space-between" align="flex-start" wrap="nowrap" gap="md">
        <Group gap={10} wrap="nowrap" miw={0}>
          {icon && <span className="page-icon">{icon}</span>}
          <Title order={2} fz={26} lh={1.2} className="page-title">
            {title}
          </Title>
        </Group>
        <Group gap="xs" wrap="nowrap" style={{ flex: 'none' }}>
          {stats && (
            <Box visibleFrom={statsFrom} mr="xl">
              {stats}
            </Box>
          )}
          {actions}
          {onRefresh && <RefreshButton onRefresh={onRefresh} refreshing={refreshing} />}
        </Group>
      </Group>
      {description && (
        <Text c="dimmed" mt={6} maw={760} fz={14} lh={1.55} className="page-description">
          {description}
        </Text>
      )}
      {stats && (
        <Box hiddenFrom={statsFrom} mt="md">
          {stats}
        </Box>
      )}
    </Box>
  );
}

/** One metric inside a StatGrid: a quiet label, a big number and an optional hint. */
export function StatCard({ label, value, hint }: { label: string; value: ReactNode; hint?: ReactNode }) {
  return (
    <div className="stat">
      <Text size="xs" fw={500} c="dimmed" tt="uppercase" className="stat-label">
        {label}
      </Text>
      <Text className="stat-value tabular">{value}</Text>
      {hint && (
        <Text size="xs" c="dimmed" mt={6} lineClamp={2}>
          {hint}
        </Text>
      )}
    </div>
  );
}

/** A single strip of metrics separated by hairlines, instead of a wall of separate cards. */
export function StatGrid({ children, cols = 4 }: { children: ReactNode; cols?: number }) {
  return (
    <div className="stat-strip" style={{ '--cols': cols } as CSSProperties}>
      {children}
    </div>
  );
}

export function ChartCard({
  title,
  description,
  right,
  children,
  h,
}: {
  title: string;
  description?: ReactNode;
  right?: ReactNode;
  children: ReactNode;
  h?: number | string;
}) {
  return (
    <Paper p="lg" h={h}>
      <Group justify="space-between" align="flex-start" mb="lg" gap="sm">
        <Box>
          <Text fw={600}>{title}</Text>
          {description && (
            <Text size="sm" c="dimmed" mt={2}>
              {description}
            </Text>
          )}
        </Box>
        {right}
      </Group>
      {children}
    </Paper>
  );
}

/** The page while it loads: a title, a line, the numbers and a chart, in place. */
export function PageSkeleton() {
  return (
    <Stack gap="md">
      {/* Capped at the screen width, so the loading page never runs off a phone. */}
      <Skeleton h={34} w={260} maw="100%" />
      <Skeleton h={18} w={420} maw="100%" mb="md" />
      <SimpleGrid cols={{ base: 1, xs: 2, md: 4 }}>
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} h={110} radius="lg" />
        ))}
      </SimpleGrid>
      <Skeleton h={340} radius="lg" />
    </Stack>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon: ReactNode;
  title: string;
  description?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <Paper p={{ base: 32, sm: 48 }} className="empty-state">
      <Stack align="center" gap="xs" ta="center">
        <ThemeIcon variant="light" size={56} radius="xl" color="gray">
          {icon}
        </ThemeIcon>
        <Text fw={600} mt="sm" size="lg" lh={1.35}>
          {title}
        </Text>
        {description && (
          <Text c="dimmed" maw={460} lh={1.55}>
            {description}
          </Text>
        )}
        {action && <Box mt="sm">{action}</Box>}
      </Stack>
    </Paper>
  );
}

/**
 * A person's name or row, leading to their page in GitMetrics. An account with no page here (an app
 * like dependabot[bot], or a commit author GitHub doesn't know) opens on GitHub instead. `bot` says
 * it's an app GitHub named without its [bot], as dependabot: its page is GitHub's for apps.
 */
export function PersonAnchor({
  login,
  url,
  bot = false,
  children,
  ...props
}: AnchorProps & { login: string; url?: string; bot?: boolean; children: ReactNode; title?: string }) {
  if (bot) url ??= `https://github.com/apps/${encodeURIComponent(login)}`;
  return !bot && LOGIN.test(login) ? (
    <Anchor component={Link} to={`/a/${login}`} {...props}>
      {children}
    </Anchor>
  ) : (
    <Anchor href={url || `https://github.com/${login}`} target="_blank" rel="noreferrer" {...props}>
      {children}
    </Anchor>
  );
}

/** What went wrong, told plainly, with what to do about it. */
interface Failure {
  icon: Icon;
  title: string;
  description: ReactNode;
  /** GitHub's or the server's own words, when they add to the description. */
  detail?: string;
  /** Another way out than trying again. */
  link?: { label: string; to: string };
  /** Whether trying again can help. */
  retry: boolean;
}

/** Sorts a failed request by its cause, as far as its status and message tell. */
function failure(error: unknown): Failure {
  const message = error instanceof Error ? error.message : '';
  // fetch failing outright: nothing answered at all, so GitMetrics itself isn't running.
  if (!(error instanceof ApiError)) {
    return error instanceof TypeError
      ? {
          icon: IconPlugConnectedX,
          title: "GitMetrics isn't running",
          description: (
            <>
              This page couldn&apos;t reach GitMetrics on your computer. Start it again in a terminal with{' '}
              <Code>npx @gitmetrics/app</Code>, then try again.
            </>
          ),
          retry: true,
        }
      : {
          icon: IconAlertTriangle,
          title: "This page couldn't load",
          description: 'Something unexpected went wrong. Trying again often works.',
          detail: message || undefined,
          retry: true,
        };
  }
  switch (true) {
    case error.status === 401:
      return {
        icon: IconLogin2,
        title: "You're signed out of GitHub",
        description: 'Your GitHub session ended or its access was taken back. Sign in again to keep going.',
        link: { label: 'Sign in', to: '/login' },
        retry: false,
      };
    case error.status === 429:
      return {
        icon: IconHourglassHigh,
        title: "GitHub's hourly limit is used up",
        description:
          'GitHub allows a fixed number of requests an hour, and they ran out. They come back on their own: try again in a few minutes.',
        link: { label: 'See API usage', to: '/settings' },
        retry: true,
      };
    case error.status === 403:
      return {
        icon: IconLock,
        title: "GitHub didn't allow this",
        description:
          "Your access doesn't reach it: it may be private, or its organization may restrict what apps can read.",
        detail: message,
        retry: false,
      };
    case error.status === 404:
      return {
        icon: IconMoodEmpty,
        title: 'Nothing here',
        // The server's own words when they name what's missing; a bare "Not found" adds nothing.
        description: `${/^not found\.?$/i.test(message) ? '' : `${message.replace(/\.?$/, '.')} `}It may have been renamed or deleted, or be out of your access.`,
        retry: false,
      };
    case error.status === 400:
      return {
        icon: IconLinkOff,
        title: "This address isn't right",
        description: `${message.replace(/\.?$/, '.')} Check the link, or start again from the sidebar.`,
        retry: false,
      };
    case error.status === 502 || error.status === 503 || error.status === 504:
      return {
        icon: IconCloudOff,
        title: 'GitHub is having trouble',
        description: "GitHub didn't answer in time. That's usually brief: try again in a moment.",
        detail: message,
        retry: true,
      };
    case error.status === 500:
      return {
        icon: IconAlertTriangle,
        title: 'GitMetrics ran into a problem',
        description:
          'Its server on your computer hit an error. Trying again often works; if it keeps happening, the terminal running GitMetrics says what went wrong.',
        retry: true,
      };
    default:
      return {
        icon: IconAlertTriangle,
        title: "This page couldn't load",
        description: 'GitHub answered with an error. Trying again often works.',
        detail: message,
        retry: true,
      };
  }
}

/** A request that failed: what happened, in plain words, and a way on. */
export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => unknown }) {
  const { icon: FailureIcon, title, description, detail, link, retry } = failure(error);
  const [retrying, setRetrying] = useState(false);
  const again = async () => {
    setRetrying(true);
    try {
      await onRetry?.();
    } finally {
      setRetrying(false);
    }
  };
  return (
    <Paper p={{ base: 32, sm: 48 }} role="alert" className="empty-state">
      <Stack align="center" gap="xs" ta="center">
        <ThemeIcon variant="light" size={56} radius="xl" color="gray">
          <FailureIcon size={28} stroke={1.5} />
        </ThemeIcon>
        <Text fw={600} mt="sm" size="lg" lh={1.35}>
          {title}
        </Text>
        <Text c="dimmed" maw={480} lh={1.55}>
          {description}
        </Text>
        {detail && (
          <Text size="xs" c="dimmed" maw={480} className="error-detail">
            {detail}
          </Text>
        )}
        {((retry && onRetry) || link) && (
          <Group gap="xs" mt="sm" justify="center">
            {retry && onRetry && (
              <Button
                variant="default"
                leftSection={<IconRefresh size={16} />}
                loading={retrying}
                onClick={again}
              >
                Try again
              </Button>
            )}
            {link && (
              <Button
                component={Link}
                to={link.to}
                variant={retry && onRetry ? 'subtle' : 'default'}
                color="gray"
              >
                {link.label}
              </Button>
            )}
          </Group>
        )}
      </Stack>
    </Paper>
  );
}

export function PendingState() {
  return (
    <EmptyState
      icon={<IconHourglassHigh size={28} stroke={1.5} />}
      title="GitHub is crunching the numbers"
      description="Statistics for this repository are being computed on GitHub's side. This page refreshes on its own in a few seconds."
      action={<Loader size="sm" type="dots" />}
    />
  );
}

export function FullPageLoader() {
  return (
    <Center h="100vh">
      <Stack align="center" gap="md">
        <Logo size={40} />
        <Loader size="sm" type="dots" />
      </Stack>
    </Center>
  );
}

/**
 * Wraps a query result: shows the skeleton, error or pending states before the page. What's on the
 * screen stays when checking it again fails: the error shows only with nothing to show.
 */
export function QueryView<T>({
  query,
  children,
  skeleton,
}: {
  query: {
    data?: T;
    error: unknown;
    isLoading: boolean;
    isPlaceholderData?: boolean;
    refetch: () => unknown;
  };
  children: (data: T) => ReactNode;
  /** What shows while it loads, instead of the page's skeleton. */
  skeleton?: ReactNode;
}) {
  if (query.isLoading) return <>{skeleton ?? <PageSkeleton />}</>;
  // Another search's results, kept while this one loaded, aren't this one's: its error shows.
  if (!query.data || (query.error && query.isPlaceholderData))
    return <ErrorState error={query.error} onRetry={() => query.refetch()} />;
  if ((query.data as { pending?: boolean }).pending) return <PendingState />;
  return <>{children(query.data)}</>;
}

export function NoData({ children = 'Nothing to show yet.' }: { children?: ReactNode }) {
  return (
    <Center h={160}>
      <Text c="dimmed" size="sm">
        {children}
      </Text>
    </Center>
  );
}

/**
 * A small headline number for the page header, with its context in a tooltip that opens on hover,
 * focus and tap; the dotted label says there is one.
 */
export function MiniStat({
  label,
  value,
  hint,
  icon: Icon,
}: {
  label: string;
  value: string;
  hint: string;
  icon: Icon;
}) {
  return (
    <Tooltip label={hint} events={HINT_EVENTS}>
      <Box className="mini-stat" data-hint tabIndex={0} ta="center">
        <Group gap={6} wrap="nowrap" justify="center">
          <Icon size={17} stroke={1.7} className="mini-stat-icon" />
          <Text fz={20} fw={600} lh={1.1} className="tabular">
            {value}
          </Text>
        </Group>
        <Text size="xs" c="dimmed" mt={4} className="counter-label">
          {label}
        </Text>
        <VisuallyHidden>{hint}</VisuallyHidden>
      </Box>
    </Tooltip>
  );
}

/**
 * A small toast at the bottom of the screen: a fill runs across it while it shows, and when the
 * fill ends the toast goes. Give it a new `id` to show it again, the fill starting over.
 */
export function Toast({
  id,
  icon,
  failed = false,
  children,
}: {
  id: number;
  icon?: ReactNode;
  /** Something didn't work: in red. */
  failed?: boolean;
  children: ReactNode;
}) {
  const [gone, setGone] = useState<number | null>(null);
  const [leaving, setLeaving] = useState<number | null>(null);
  if (!id || gone === id) return null;
  return createPortal(
    <div
      key={id}
      role="status"
      className={['toast', failed && 'failed', leaving === id && 'leaving'].filter(Boolean).join(' ')}
      onAnimationEnd={(e) => {
        if (e.animationName === 'toast-out') setGone(id);
      }}
    >
      <span className="toast-fill" onAnimationEnd={() => setLeaving(id)} />
      {icon}
      <span>{children}</span>
    </div>,
    document.body,
  );
}
