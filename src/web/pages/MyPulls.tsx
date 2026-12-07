import {
  Avatar,
  Box,
  Button,
  CloseButton,
  Group,
  Loader,
  Popover,
  SegmentedControl,
  Select,
  Stack,
  Switch,
  Text,
  TextInput,
  Tooltip,
  UnstyledButton,
} from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import { MarkGithubIcon } from '@primer/octicons-react';
import {
  IconArrowUpRight,
  IconClockHour4,
  IconEye,
  IconFilter,
  IconGitPullRequest,
  IconMessageCircle,
  IconSearch,
  IconUserCheck,
  IconUsers,
} from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Link } from 'react-router';
import type { MyPull, MyPullsResponse, PullFilter } from '../../shared/types';
import {
  Counter,
  Counters,
  EmptyState,
  PageHeader,
  QueryView,
  ShowMore,
  useShowMore,
} from '../components/ui';
import { api } from '../lib/api';
import { num, relative } from '../lib/format';
import {
  cutShort,
  githubPullsUrl,
  hasStatus,
  inFilter,
  pullSignals,
  searchText,
  STATUSES,
  type PullStatus,
} from '../lib/pulls';
import { myPullsPath, useAuth, useBaseline, useMyPulls, useOwners } from '../lib/queries';
import '../styles/people.css';

/** Rows shown at first, and added by each "Show more". */
const PAGE = 20;

const FILTERS: { value: PullFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'authored', label: 'Authored' },
  { value: 'assigned', label: 'Assigned' },
  { value: 'involved', label: 'Involved' },
  { value: 'review', label: 'Waiting for you' },
  { value: 'owned', label: 'In your repositories' },
];

/** What each tab holds, said once over its list, so nobody has to guess what a tab means. */
const NOTES: Record<PullFilter, string> = {
  all: 'Yours, assigned to you, waiting for your review, or that you took part in',
  authored: 'The ones you opened',
  assigned: 'The ones assigned to you',
  involved: 'The ones you opened, were assigned, mentioned in or commented on',
  review: 'The ones waiting for your review, including requests to your teams',
  owned: "Other people's, in repositories you own",
};

/** Closed, the review tab holds the ones you reviewed: said so, rather than as waiting for you. */
const CLOSED_REVIEW_NOTE = 'The ones you reviewed';
const CLOSED_REVIEW_EMPTY = "You haven't reviewed any closed pull request here.";

const EMPTY: Record<PullFilter, string> = {
  all: 'Nothing here.',
  authored: 'You have no pull requests here.',
  assigned: 'No pull requests are assigned to you.',
  involved: 'You are not involved in any pull request here.',
  review: 'Nobody is waiting for your review. Nice.',
  owned: 'Nobody else has a pull request in your repositories.',
};

/** One pull request: where it lives, who opened it, and what it needs, in context. */
function PullRow({ pull }: { pull: MyPull }) {
  const baseline = useBaseline(pull.repo);
  const signals = pullSignals(pull, baseline.data);
  return (
    <Link to={`/r/${pull.owner}/${pull.name}/pull/${pull.number}`} className="my-pull-row">
      <Avatar src={pull.ownerAvatarUrl} size={26} radius="md" />
      <Box miw={0}>
        <Group gap={6} wrap="nowrap">
          <Text size="sm" fw={500} truncate>
            {pull.title}
          </Text>
          {pull.isDraft && (
            <Text size="xs" c="dimmed" style={{ flex: 'none' }}>
              Draft
            </Text>
          )}
        </Group>
        <Text size="xs" c="dimmed" truncate>
          {pull.repo}#{pull.number}
          {pull.author ? ` by ${pull.author}` : ''} · updated {relative(pull.updatedAt)}
        </Text>
      </Box>
      {/* What it needs, as quiet words with a colored dot: easier to scan down than filled badges. */}
      <Group gap={14} wrap="nowrap" justify="flex-end" className="my-pull-signals">
        {signals.map((s) => (
          <Tooltip key={s.label} label={s.hint} multiline w={260}>
            <Group gap={6} wrap="nowrap" className="people-signal">
              <span
                className="people-signal-dot"
                style={{ background: `var(--mantine-color-${s.color}-6)` }}
              />
              <Text size="xs" style={{ whiteSpace: 'nowrap' }}>
                {s.label}
              </Text>
            </Group>
          </Tooltip>
        ))}
      </Group>
      <Tooltip label="Comments in the conversation and on the code, plus written reviews">
        <Group gap={4} wrap="nowrap" className="tabular my-pull-comments" justify="flex-end" c="dimmed">
          <IconMessageCircle size={14} stroke={1.7} />
          <Text size="xs" c="dimmed">
            {num(pull.comments)}
          </Text>
        </Group>
      </Tooltip>
      <Group gap={6} wrap="nowrap" className="tabular my-pull-size" justify="flex-end">
        <Text size="xs" c="green">
          +{num(pull.additions)}
        </Text>
        <Text size="xs" c="red">
          −{num(pull.deletions)}
        </Text>
      </Group>
    </Link>
  );
}

/** A long list shows its first rows, the rest a click away. */
function PullList({ pulls }: { pulls: MyPull[] }) {
  const more = useShowMore(pulls.length, PAGE, PAGE);
  return (
    <>
      <div className="rank-list">
        {pulls.slice(0, more.shown).map((p) => (
          <PullRow key={`${p.repo}#${p.number}`} pull={p} />
        ))}
      </div>
      <ShowMore {...more} noun="pull requests" />
    </>
  );
}

interface Account {
  login: string;
  avatarUrl: string;
}

/**
 * Accounts to filter by: yours and your organizations first, then the owners of any repository
 * you have pull requests in (someone else's project you contributed to, for instance).
 */
function useAccounts(state: 'open' | 'closed', owner: string, data?: MyPullsResponse): Account[] {
  const owners = useOwners();
  // The list for every account, shared with the page's own query when no account is chosen.
  const everyone = useMyPulls(state).data;
  // Accounts seen during this visit stay listed, whatever is chosen or loaded right now.
  const seen = useRef(new Map<string, Account>()).current;
  for (const p of [...(everyone?.pulls ?? []), ...(data?.pulls ?? [])]) {
    if (!seen.has(p.owner.toLowerCase())) {
      seen.set(p.owner.toLowerCase(), { login: p.owner, avatarUrl: p.ownerAvatarUrl });
    }
  }
  const list = new Map<string, Account>();
  for (const o of owners) list.set(o.login.toLowerCase(), { login: o.login, avatarUrl: o.avatarUrl });
  for (const [key, account] of seen) if (!list.has(key)) list.set(key, account);
  // The chosen account stays in the list even before its pull requests load.
  if (owner && !list.has(owner.toLowerCase())) {
    list.set(owner.toLowerCase(), { login: owner, avatarUrl: `https://github.com/${owner}.png?size=40` });
  }
  return [...list.values()];
}

function AccountSelect({
  accounts,
  value,
  onChange,
}: {
  accounts: Account[];
  value: string;
  onChange: (login: string) => void;
}) {
  const avatar = (login: string) =>
    accounts.find((a) => a.login.toLowerCase() === login.toLowerCase())?.avatarUrl;
  return (
    <Select
      size="xs"
      w={190}
      placeholder="All accounts"
      aria-label="Account"
      clearable
      value={value || null}
      onChange={(v) => onChange(v ?? '')}
      data={accounts.map((a) => ({ value: a.login, label: a.login }))}
      leftSection={value ? <Avatar src={avatar(value)} size={16} radius="sm" /> : <IconUsers size={14} />}
      renderOption={({ option }) => (
        <Group gap={8} wrap="nowrap">
          <Avatar src={avatar(option.value)} size={18} radius="sm" />
          <Text size="xs">{option.label}</Text>
        </Group>
      )}
      comboboxProps={{ withinPortal: true }}
    />
  );
}

/**
 * The filters used now and then, drafts and status, folded into one button that says how many are
 * on, so the bar keeps to the account and open or closed.
 */
function MoreFilters({
  drafts,
  onDrafts,
  status,
  onStatus,
}: {
  drafts: boolean;
  onDrafts: (drafts: boolean) => void;
  status: PullStatus | '';
  onStatus: (status: PullStatus | '') => void;
}) {
  const on = (drafts ? 0 : 1) + (status ? 1 : 0);
  return (
    <Popover position="bottom-end" shadow="md" radius="md" width={240} withinPortal>
      <Popover.Target>
        <Button
          size="xs"
          variant="default"
          leftSection={<IconFilter size={14} stroke={1.7} />}
          aria-label={on ? `Filters: ${on} on` : 'Filters'}
        >
          Filters
          {on > 0 && (
            <Text span size="xs" c="dimmed" ml={6} className="tabular">
              {on}
            </Text>
          )}
        </Button>
      </Popover.Target>
      <Popover.Dropdown>
        <Stack gap="sm">
          <StatusSelect value={status} onChange={onStatus} />
          <Switch
            size="xs"
            label="Include drafts"
            checked={drafts}
            onChange={(e) => onDrafts(e.currentTarget.checked)}
          />
          {on > 0 && (
            <Button
              size="compact-xs"
              variant="subtle"
              color="gray"
              onClick={() => {
                onDrafts(true);
                onStatus('');
              }}
            >
              Clear filters
            </Button>
          )}
        </Stack>
      </Popover.Dropdown>
    </Popover>
  );
}

/** Approved, failing or unreviewed. */
function StatusSelect({
  value,
  onChange,
}: {
  value: PullStatus | '';
  onChange: (status: PullStatus | '') => void;
}) {
  return (
    <Select
      size="xs"
      placeholder="Any status"
      aria-label="Status"
      clearable
      value={value || null}
      onChange={(v) => onChange((v as PullStatus | null) ?? '')}
      data={STATUSES}
      comboboxProps={{ withinPortal: false }}
    />
  );
}

/** The header's totals, each a way into its open list. */
const TOTALS: {
  filter: Exclude<PullFilter, 'all' | 'owned'>;
  icon: typeof IconEye;
  label: string;
  hint: string;
}[] = [
  { filter: 'authored', icon: IconGitPullRequest, label: 'Authored', hint: 'Open pull requests you opened' },
  { filter: 'assigned', icon: IconUserCheck, label: 'Assigned', hint: 'Open pull requests assigned to you' },
  {
    filter: 'involved',
    icon: IconUsers,
    label: 'Involved',
    hint: 'Open pull requests you opened, were assigned, mentioned in or commented on',
  },
  {
    filter: 'review',
    icon: IconEye,
    label: 'Waiting for you',
    hint: 'Open pull requests waiting for your review, including requests to your teams',
  },
];

/** GitHub's totals of open pull requests, for the chosen account: a click opens that list. */
function Totals({
  owner,
  active,
  onPick,
}: {
  owner: string;
  /** The list on screen, when it's one of these, open. */
  active: PullFilter | null;
  onPick: (filter: PullFilter) => void;
}) {
  const { data } = useMyPulls('open', owner);
  if (!data) return null;
  return (
    <Counters>
      {TOTALS.map((t) => (
        // One stop per total: the button takes the focus and shows the hint, the counter in it doesn't.
        <Tooltip key={t.filter} label={t.hint} events={{ hover: true, focus: true, touch: false }}>
          <UnstyledButton
            className="people-counter"
            aria-pressed={active === t.filter}
            aria-label={`${t.label}: ${num(data.counts[t.filter])}. ${t.hint}. Show them`}
            onClick={() => onPick(t.filter)}
          >
            <Counter icon={t.icon} value={num(data.counts[t.filter])} label={t.label} />
          </UnstyledButton>
        </Tooltip>
      ))}
    </Counters>
  );
}

export function MyPulls() {
  const login = useAuth().data?.viewer?.login ?? '';
  const [state, setState] = useState<'open' | 'closed'>('open');
  // Every visit starts from the defaults: the filters only last while you are on the page.
  const [filter, setFilter] = useState<PullFilter>('all');
  const [owner, setOwner] = useState('');
  // Your repositories only exist under your account: the tab shows for all accounts or yours.
  const yoursShown = !owner || owner.toLowerCase() === login.toLowerCase();
  // Closed, the review tab holds the ones you reviewed (GitHub's reviewed-by:@me), not ones waiting.
  const closed = state === 'closed';
  const tabs = (yoursShown ? FILTERS : FILTERS.filter((f) => f.value !== 'owned')).map((f) =>
    closed && f.value === 'review' ? { ...f, label: 'Reviewed' } : f,
  );
  const chooseOwner = (next: string) => {
    setOwner(next);
    const stillYours = !next || next.toLowerCase() === login.toLowerCase();
    if (!stillYours && filter === 'owned') setFilter('all');
  };
  const [status, setStatus] = useState<PullStatus | ''>('');

  const [drafts, setDrafts] = useState(true);
  const [input, setInput] = useState('');
  const [typed] = useDebouncedValue(input, 400);
  const parsed = searchText(typed);
  const search = parsed && 'text' in parsed ? { text: parsed.text, tab: filter } : undefined;
  const now = searchText(input);
  const invalid = now !== null && 'invalid' in now;
  const query = useMyPulls(state, owner, search);
  /** The draft switch and the status picker, as one check, or null when neither narrows the list. */
  const narrowed =
    state === 'open' && (!drafts || status)
      ? (p: MyPull) => (drafts || !p.isDraft) && (!status || hasStatus(p, status))
      : null;
  const accounts = useAccounts(state, owner, query.data);
  const client = useQueryClient();
  const [refreshing, setRefreshing] = useState(false);

  const refresh = async () => {
    setRefreshing(true);
    try {
      const fresh = await api<MyPullsResponse>(`${myPullsPath(state, owner, search)}&refresh=1`);
      client.setQueryData(
        ['my-pulls', state, owner.toLowerCase(), search?.tab ?? '', search?.text.toLowerCase() ?? ''],
        fresh,
      );
      // The totals on top always come from the open ones.
      if (state === 'closed') await client.invalidateQueries({ queryKey: ['my-pulls', 'open'] });
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <>
      <PageHeader
        title="Pull requests"
        icon={<IconGitPullRequest size={26} stroke={1.6} />}
        description="Every pull request that involves you, and what each one needs."
        stats={
          <Totals
            owner={owner}
            active={state === 'open' ? filter : null}
            onPick={(next) => {
              setFilter(next);
              setState('open');
            }}
          />
        }
        statsFrom="xl"
        onRefresh={refresh}
        refreshing={refreshing}
      />

      <TextInput
        mb="md"
        value={input}
        onChange={(e) => setInput(e.currentTarget.value)}
        placeholder="Search titles, descriptions and comments on GitHub…"
        aria-label="Search pull requests"
        leftSection={<IconSearch size={16} stroke={1.6} />}
        rightSection={
          search && query.isFetching ? (
            <Loader size={14} />
          ) : input ? (
            <CloseButton size="sm" aria-label="Clear the search" onClick={() => setInput('')} />
          ) : null
        }
        error={invalid ? 'Only words: letters, digits, dots and hyphens.' : undefined}
      />

      <Group justify="space-between" mb="md" gap="sm">
        {/* Tabs side by side where they fit; a picker on narrow screens, where they would be cut off. */}
        <Box className="filter-scroll" visibleFrom="md">
          <SegmentedControl
            size="xs"
            value={filter}
            onChange={(v) => setFilter(v as PullFilter)}
            data={tabs}
          />
        </Box>
        <Select
          hiddenFrom="md"
          size="xs"
          w="100%"
          aria-label="Pull requests to show"
          value={filter}
          onChange={(v) => v && setFilter(v as PullFilter)}
          data={tabs}
          allowDeselect={false}
          comboboxProps={{ withinPortal: true }}
        />
        {/* On narrow screens the controls wrap onto more lines instead of running off the screen. */}
        <Group gap="sm" wrap="wrap">
          {state === 'open' && (
            <MoreFilters drafts={drafts} onDrafts={setDrafts} status={status} onStatus={setStatus} />
          )}
          <AccountSelect accounts={accounts} value={owner} onChange={chooseOwner} />
          <SegmentedControl
            size="xs"
            value={state}
            onChange={(v) => setState(v as 'open' | 'closed')}
            data={[
              { value: 'open', label: 'Open' },
              { value: 'closed', label: 'Closed' },
            ]}
          />
        </Group>
      </Group>

      <QueryView query={query}>
        {(data) => {
          const pulls = data.pulls.filter((p) => inFilter(p, filter) && (!narrowed || narrowed(p)));
          const matching = search ? ` matching “${search.text}”` : '';
          // Only when GitHub has more than the list brought: otherwise the list is already complete.
          const note = cutShort(data, filter) ? (
            <Stack align="center" gap={8} mt="md">
              <Text size="xs" c="dimmed" ta="center">
                {search
                  ? 'The most recently updated matches, up to 30 for each filter.'
                  : 'The most recently updated ones, up to 30 for each filter.'}
              </Text>
              <Button
                component="a"
                href={githubPullsUrl(state, filter, owner, search?.text, login)}
                target="_blank"
                variant="subtle"
                color="gray"
                size="compact-sm"
                leftSection={<MarkGithubIcon size={14} />}
                rightSection={<IconArrowUpRight size={14} />}
              >
                See all on GitHub
              </Button>
            </Stack>
          ) : null;
          if (!pulls.length) {
            return (
              <>
                <EmptyState
                  icon={<IconClockHour4 size={28} stroke={1.5} />}
                  title={
                    search
                      ? `No pull request${matching}.`
                      : state === 'open' && status
                        ? 'No pull request in this state.'
                        : closed && filter === 'review'
                          ? CLOSED_REVIEW_EMPTY
                          : EMPTY[filter]
                  }
                  description={
                    search
                      ? 'GitHub looks for every word in titles, descriptions and comments.'
                      : state === 'open'
                        ? undefined
                        : 'Recently closed pull requests show up here.'
                  }
                />
                {search && note}
              </>
            );
          }
          return (
            <>
              <div className="people-tab-note">
                <Text size="xs" fw={600} className="tabular">
                  {num(pulls.length)} {state === 'closed' ? 'closed ' : ''}
                  {pulls.length === 1 ? 'pull request' : 'pull requests'}
                  {matching}
                </Text>
                <Text size="xs" c="dimmed">
                  {closed && filter === 'review' ? CLOSED_REVIEW_NOTE : NOTES[filter]}
                  {narrowed ? ', narrowed by your filters' : ''}
                </Text>
              </div>
              {/* Keyed by the list, so another one starts from its first rows. */}
              <PullList
                key={`${state}:${filter}:${owner}:${status}:${String(drafts)}:${typed}`}
                pulls={pulls}
              />
              {note}
            </>
          );
        }}
      </QueryView>
    </>
  );
}
