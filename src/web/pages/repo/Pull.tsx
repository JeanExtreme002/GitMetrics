import { BarChart } from '@mantine/charts';
import {
  ActionIcon,
  Avatar,
  Badge,
  Box,
  Button,
  Code,
  CopyButton,
  Grid,
  Group,
  SegmentedControl,
  Select,
  Skeleton,
  Text,
  Title,
  Tooltip,
  VisuallyHidden,
} from '@mantine/core';
import { MarkGithubIcon } from '@primer/octicons-react';
import {
  IconArrowUpRight,
  IconCircleCheck,
  IconCircleDashed,
  IconCircleX,
  IconCheck,
  IconClockHour4,
  IconCopy,
  IconEye,
  IconFileDiff,
  IconGitCommit,
  IconGitMerge,
  IconGitPullRequest,
  IconGitPullRequestClosed,
  IconGitPullRequestDraft,
  IconHourglass,
  IconMessageCircle,
  IconPencil,
  IconUserPlus,
  IconUsers,
  type Icon,
} from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import { Fragment, useState, type ReactNode } from 'react';
import { useParams } from 'react-router';
import type { PullCheck, PullDetail, PullPhase, PullReviewMark, PullStage } from '../../../shared/types';
import {
  Counter,
  Counters,
  NoData,
  PersonAnchor,
  QueryView,
  RefreshButton,
  SectionHeader,
  ShowMore,
  useShowMore,
} from '../../components/ui';
import { api } from '../../lib/api';
import { date, dateTime, dayLabel, hours, num, percent, relative } from '../../lib/format';
import { reviewerActivity, sharedFolder, span, type ReviewerPoint } from '../../lib/pulls';
import { usePull, usePullChurn } from '../../lib/queries';
import { FindReviewers } from '../../components/suggest';
import { Explain } from '../../components/repo';
import { semantic } from '../../theme';
import { stackedBars } from '../../lib/charts';

const STATE: Record<string, { label: string; color: string; icon: ReactNode }> = {
  OPEN: { label: 'Open', color: 'green.7', icon: <IconGitPullRequest size={14} stroke={2.2} /> },
  MERGED: { label: 'Merged', color: 'violet.6', icon: <IconGitMerge size={14} stroke={2.2} /> },
  CLOSED: { label: 'Closed', color: 'red.7', icon: <IconGitPullRequestClosed size={14} stroke={2.2} /> },
  DRAFT: { label: 'Draft', color: 'gray.6', icon: <IconGitPullRequestDraft size={14} stroke={2.2} /> },
};

const STAGE_COLOR: Partial<Record<PullStage['kind'], string>> = {
  changes: 'orange.6',
  approved: 'green.6',
};

const STAGE: Record<PullStage['kind'], string> = {
  opened: 'Opened',
  ready: 'Ready for review',
  'first-review': 'First review',
  changes: 'Changes requested',
  approved: 'Final approval',
  merged: 'Merged',
  closed: 'Closed',
};

const CHECK_ICON: Record<PullCheck['conclusion'], ReactNode> = {
  success: <IconCircleCheck size={16} stroke={1.8} color="var(--mantine-color-green-6)" />,
  failure: <IconCircleX size={16} stroke={1.8} color="var(--mantine-color-red-6)" />,
  pending: <IconCircleDashed size={16} stroke={1.8} color="var(--mantine-color-yellow-6)" />,
  skipped: <IconCircleDashed size={16} stroke={1.8} color="var(--mantine-color-dimmed)" />,
  cancelled: <IconCircleDashed size={16} stroke={1.8} color="var(--mantine-color-dimmed)" />,
  neutral: <IconCircleDashed size={16} stroke={1.8} color="var(--mantine-color-dimmed)" />,
};

/** The stretches of a pull request's life, each with its color. */
const PHASE: Record<PullPhase['kind'], { label: string; color: string }> = {
  draft: { label: 'Draft', color: 'gray.5' },
  waiting: { label: 'Waiting for a first review', color: 'yellow.6' },
  review: { label: 'In review', color: 'blue.5' },
  approved: { label: 'After the final approval', color: 'green.6' },
};

const cssColor = (color: string) => `var(--mantine-color-${color.replace('.', '-')})`;

const people = (who: string[]) =>
  who.length <= 2 ? who.join(' and ') : `${who.slice(0, -1).join(', ')} and ${who.at(-1)}`;

const minutes = (value: number) => (value < 1 ? '<1 min' : `${Math.round(value)} min`);

/** How long it has been open (or took to merge) and how big it is, beside its description. */
function PullStats({ pull }: { pull: PullDetail }) {
  const open = pull.state === 'OPEN';
  return (
    <Counters>
      <Counter
        icon={IconClockHour4}
        value={pull.ageHours !== null ? span(pull.ageHours) : date(pull.closedAt)}
        label={pull.state === 'MERGED' ? 'Merged after' : open ? 'Open for' : 'Closed'}
        hint={
          pull.state === 'CLOSED'
            ? 'Closed without being merged'
            : `${pull.state === 'MERGED' ? 'Merged' : 'Open for'} ${hours(pull.ageHours)}${pull.state === 'MERGED' ? ' after it was opened' : ''}`
        }
      />
      <Counter
        icon={IconFileDiff}
        value={num(pull.additions + pull.deletions)}
        label="Lines changed"
        hint={`+${num(pull.additions)} −${num(pull.deletions)} in ${num(pull.changedFiles)} files`}
      />
    </Counters>
  );
}

/** What went into the pull request, as one compact line under the description. */
function ActivityLine({ pull }: { pull: PullDetail }) {
  // The files changed are in the lines-changed number's hint, and the review threads in the comments'.
  const items: [number, string, string, Icon, string?][] = [
    [pull.commits, 'commit', 'commits', IconGitCommit],
    [
      pull.comments,
      'comment',
      'comments',
      IconMessageCircle,
      `${num(pull.reviewThreads)} ${pull.reviewThreads === 1 ? 'review thread' : 'review threads'}`,
    ],
    [pull.participants, 'person involved', 'people involved', IconUsers],
  ];
  return (
    <Group gap="lg" wrap="wrap" miw={0} style={{ flex: '1 1 420px' }}>
      {items.map(([value, one, many, ItemIcon, hint]) => (
        <Group key={many} gap={6} wrap="nowrap">
          <ItemIcon size={15} stroke={1.7} color="var(--mantine-color-dimmed)" />
          <Tooltip label={hint} disabled={!hint} events={{ hover: true, focus: true, touch: true }}>
            <Text
              fz={13}
              c="dimmed"
              tabIndex={hint ? 0 : undefined}
              className={hint ? 'pr-fact-hint' : undefined}
            >
              <Text component="span" inherit fw={600} c="var(--mantine-color-text)" className="tabular">
                {num(value)}
              </Text>{' '}
              {value === 1 ? one : many}
              {hint && <VisuallyHidden>, {hint}</VisuallyHidden>}
            </Text>
          </Tooltip>
          {/* The most involved people's faces: who approved first, then most active first. */}
          {many === 'people involved' && pull.involved && pull.involved.length > 0 && (
            <Tooltip.Group openDelay={150} closeDelay={80}>
              <Avatar.Group spacing={6} ml={2}>
                {pull.involved.map((p) => (
                  <Tooltip
                    key={p.login}
                    label={`${p.login}${p.approved ? ' · approved' : ''} · ${num(p.actions)} ${p.actions === 1 ? 'action' : 'actions'}`}
                  >
                    {/* Each face opens that person's page. */}
                    <PersonAnchor login={p.login} underline="never" display="inline-flex">
                      <Avatar src={p.avatarUrl} alt={p.login} size={20} radius="xl" />
                    </PersonAnchor>
                  </Tooltip>
                ))}
              </Avatar.Group>
            </Tooltip.Group>
          )}
        </Group>
      ))}
    </Group>
  );
}

/** What the pull request needs next, as one quiet line under the header. */
function WaitingOn({ pull }: { pull: PullDetail }) {
  const w = pull.waitingOn;
  if (!w) return null;
  const waited = w.since ? (Date.now() - new Date(w.since).getTime()) / 3_600_000 : null;
  const forHow = waited === null ? '' : ` for ${span(waited)}`;
  const reviewed = pull.reviewers.filter((r) => r.state !== 'PENDING').length;

  const [IconFor, color, text, detail]: [Icon, string, string, string | null] =
    w.kind === 'review'
      ? [
          IconHourglass,
          'yellow',
          w.who.length
            ? `Waiting for a review from ${people(w.who)}${forHow}.`
            : `Waiting for a first review${forHow}.`,
          reviewed ? `Already reviewed by ${num(reviewed)} ${reviewed === 1 ? 'person' : 'people'}.` : null,
        ]
      : w.kind === 'author'
        ? [
            IconPencil,
            'orange',
            `Waiting for ${people(w.who) || 'the author'} to address the requested changes${forHow}.`,
            null,
          ]
        : w.kind === 'checks'
          ? [IconCircleX, 'red', 'Checks are failing on the latest commit.', null]
          : w.kind === 'merge'
            ? pull.conflicts
              ? [
                  IconGitMerge,
                  'red',
                  `Approved, but has conflicts with ${pull.baseRef} to resolve before merging.`,
                  null,
                ]
              : [IconGitMerge, 'green', `Approved and waiting to be merged${forHow}.`, null]
            : [IconGitPullRequestDraft, 'gray', 'Still a draft, not ready for review yet.', null];

  // Conflicts rarely hold a review back, so they're said after what the pull request waits on.
  const also =
    pull.conflicts && w.kind !== 'merge' && w.kind !== 'draft' ? `Has conflicts with ${pull.baseRef}.` : null;
  const extra = [detail, also].filter(Boolean).join(' ') || null;

  return (
    <Group gap={8} wrap="nowrap" align="flex-start" mb={36}>
      <IconFor
        size={18}
        stroke={1.8}
        color={`var(--mantine-color-${color}-6)`}
        style={{ flex: 'none', marginTop: 1 }}
      />
      <Text size="sm">
        <Text component="span" inherit fw={600}>
          {text}
        </Text>
        {extra && (
          <Text component="span" inherit c="dimmed">
            {' '}
            {extra}
          </Text>
        )}
      </Text>
    </Group>
  );
}

/** The whole life of the pull request as one bar, split into the stretches it went through. */
/** Review lanes under the time bar, top to bottom, each with its color. */
const LANES: { state: PullReviewMark['state']; label: string; verb: string; color: string }[] = [
  { state: 'APPROVED', label: 'Approvals', verb: 'approved', color: 'green.6' },
  { state: 'CHANGES_REQUESTED', label: 'Changes requested', verb: 'asked for changes', color: 'orange.6' },
  { state: 'COMMENTED', label: 'Commented reviews', verb: 'reviewed with comments', color: 'gray.5' },
  { state: 'DISMISSED', label: 'Dismissed', verb: 'reviewed (later dismissed)', color: 'gray.7' },
];

/** Review requests, in the "waiting for a review" color, on the time bar and the reviewer chart. */
const REQUESTS_COLOR = 'yellow.5';

/** The comments lane's color, also used for comments in the reviewer chart. */
const COMMENTS_COLOR = 'indigo.4';

/** Reviews this close together on the bar (in % of its width) share one dot, with their count. */
const CLUSTER = 1.5;

/** Marks of one lane grouped into dots, each at the average place of the marks in it. */
function clusters<T extends { hours: number }>(marks: T[], total: number) {
  const groups: T[][] = [];
  for (const m of [...marks].sort((a, b) => a.hours - b.hours)) {
    const last = groups.at(-1);
    const pct = (m.hours / total) * 100;
    if (last && pct - (last[0]!.hours / total) * 100 <= CLUSTER) last.push(m);
    else groups.push([m]);
  }
  return groups.map((g) => ({
    marks: g,
    left: Math.min(100, (g.reduce((sum, m) => sum + m.hours, 0) / g.length / total) * 100),
  }));
}

const clock = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });

/** Dates (or times, for a pull request shorter than two days) along the bar. */
function axisTicks(createdAt: string, total: number) {
  const start = new Date(createdAt).getTime();
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => {
    const at = new Date(start + f * total * 3_600_000);
    return { left: f * 100, label: total < 48 ? clock.format(at) : dayLabel(at.toISOString()) };
  });
  // A short pull request repeats the same minute or day along the bar: each label once is enough, and
  // the first and last ones always show.
  const end = ticks.at(-1)?.label;
  return ticks.map((t, i) =>
    i > 0 && i < ticks.length - 1 && (t.label === ticks[i - 1]?.label || t.label === end)
      ? { ...t, label: '' }
      : t,
  );
}

function TimeSpent({ pull }: { pull: PullDetail }) {
  const total = pull.phases.reduce((sum, p) => sum + p.hours, 0);
  if (!total) return null;
  const until = pull.state === 'MERGED' ? 'merged' : pull.state === 'CLOSED' ? 'closed' : 'now';
  const reviewed = pull.firstReviewHours !== null;
  const label = (kind: PullPhase['kind']) =>
    kind === 'approved'
      ? pull.state === 'OPEN'
        ? 'After the final approval, waiting to be merged'
        : `After the final approval, until ${until}`
      : kind === 'waiting' && pull.state !== 'OPEN' && !reviewed
        ? `No review, until ${until}`
        : kind === 'review'
          ? pull.phases.some((p) => p.kind === 'approved')
            ? 'In review, until the final approval'
            : pull.state === 'OPEN'
              ? 'In review'
              : `In review, until ${until}`
          : PHASE[kind].label;
  // The legend adds up each kind: a pull request can go back to draft, for instance.
  const kinds = [...new Set(pull.phases.map((p) => p.kind))].map((kind) => ({
    kind,
    hours: pull.phases.filter((p) => p.kind === kind).reduce((sum, p) => sum + p.hours, 0),
    ongoing: pull.phases.at(-1)!.ongoing && pull.phases.at(-1)!.kind === kind,
  }));
  const lanes: {
    key: string;
    label: string;
    verb: string;
    color: string;
    marks: { hours: number; login: string; at: string }[];
  }[] = [
    // The author's side: every commit, by the date written in it.
    {
      key: 'commits',
      label: 'Commits',
      verb: 'committed',
      color: semantic.commits,
      marks: pull.commitMarks ?? [],
    },
    // Every time someone was asked for a review (teams left out), as in the reviewer chart.
    {
      key: 'requests',
      label: 'Review requests',
      verb: 'was asked for a review',
      color: REQUESTS_COLOR,
      marks: pull.requestMarks,
    },
    ...LANES.map((lane) => ({
      key: lane.state,
      label: lane.label,
      verb: lane.verb,
      color: lane.color,
      marks: pull.reviewMarks.filter((m) => m.state === lane.state),
    })),
    // The discussion itself: every comment, in the conversation and on the code.
    {
      key: 'comments',
      label: 'Comments',
      verb: 'commented',
      color: COMMENTS_COLOR,
      marks: pull.commentMarks ?? [],
    },
  ].filter((lane) => lane.marks.length > 0);
  return (
    <Box mb={44}>
      <SectionHeader
        title="Activity over time"
        caption={
          <>
            Its {hours(total)} from opening to {until}, and everything on the way
            <Explain>
              Each stretch of time, and every commit, review request, review and comment. Commits go by the
              date written in them.
            </Explain>
          </>
        }
      />
      {/* One time scale for everything: the stretches on top, a lane per kind of review below. */}
      <div className="pr-time">
        <Text size="xs" c="dimmed">
          Stretches
        </Text>
        <div className="pr-time-bar">
          {pull.phases.map((p, i) => (
            <Tooltip key={i} label={`${label(p.kind)}: ${hours(p.hours)}`}>
              <div
                className="pr-time-segment"
                style={{ flexGrow: p.hours, background: cssColor(PHASE[p.kind].color) }}
              />
            </Tooltip>
          ))}
        </div>
        {lanes.map((lane) => (
          <Fragment key={lane.key}>
            <Text size="xs" c="dimmed" lh={1.3}>
              {lane.label}{' '}
              <Text component="span" inherit fw={600} c="var(--mantine-color-text)" className="tabular">
                {num(lane.marks.length)}
              </Text>
            </Text>
            <div className="pr-lane">
              {clusters(lane.marks, total).map((c, i) => (
                <Tooltip
                  key={i}
                  multiline
                  w={260}
                  label={c.marks
                    .slice(0, 6)
                    .map((m) => `${m.login} ${lane.verb} · ${dateTime(m.at)}`)
                    .concat(c.marks.length > 6 ? [`and ${c.marks.length - 6} more`] : [])
                    .join('\n')}
                  style={{ whiteSpace: 'pre-line' }}
                >
                  <span
                    className={c.marks.length > 1 ? 'pr-dot pr-dot-many' : 'pr-dot'}
                    style={{ left: `${c.left}%`, background: cssColor(lane.color) }}
                  >
                    {c.marks.length > 1 ? c.marks.length : null}
                  </span>
                </Tooltip>
              ))}
            </div>
          </Fragment>
        ))}
        <span />
        <div className="pr-axis">
          {axisTicks(pull.createdAt, total).map((t) => (
            <Text key={t.left} size="xs" c="dimmed" className="pr-axis-tick" style={{ left: `${t.left}%` }}>
              {t.label}
            </Text>
          ))}
        </div>
      </div>
      <Group gap="xl" mt="lg" wrap="wrap" style={{ rowGap: 'var(--mantine-spacing-sm)' }}>
        {kinds.map((k) => (
          <Group key={k.kind} gap={8} wrap="nowrap" align="flex-start">
            <span className="pr-time-dot" style={{ background: cssColor(PHASE[k.kind].color) }} />
            <Box>
              <Text size="sm" fw={500}>
                {label(k.kind)}
                {k.ongoing ? ' (now)' : ''}
              </Text>
              <Text size="xs" c="dimmed" className="tabular">
                {hours(k.hours)} · {percent(k.hours / total)}
              </Text>
            </Box>
          </Group>
        ))}
      </Group>
    </Box>
  );
}

/** One reviewer at a time: what they did each day (or week), in the review lanes' colors. */
function ReviewerChart({ pull }: { pull: PullDetail }) {
  const activity = reviewerActivity(pull);
  const [picked, setPicked] = useState<string | null>(null);
  if (!activity || activity.people.length === 0) return null;
  const person = activity.people.find((p) => p.login === picked) ?? activity.people[0]!;
  const used = (key: keyof Omit<ReviewerPoint, 'day'>) => person.points.some((p) => p[key] > 0);
  // How long they took to answer: from when they were asked (or it was ready for review) to their
  // first review or comment on the code.
  const asked = pull.reviewers.find((r) => r.login.toLowerCase() === person.login.toLowerCase());
  const sum = (...keys: (keyof Omit<ReviewerPoint, 'day'>)[]) =>
    person.points.reduce((total, p) => total + keys.reduce((n, k) => n + p[k], 0), 0);
  const series = [
    ...LANES.filter((l) => used(l.state)).map((l) => ({ name: l.state, label: l.label, color: l.color })),
    ...(used('comments') ? [{ name: 'comments', label: 'Comments', color: COMMENTS_COLOR }] : []),
    // When they were asked for a review, in the "waiting for a review" color.
    ...(used('requests') ? [{ name: 'requests', label: 'Review requests', color: REQUESTS_COLOR }] : []),
  ];
  const until = pull.state === 'MERGED' ? 'merge' : pull.state === 'CLOSED' ? 'closing' : 'today';
  return (
    <Box mb={44}>
      <SectionHeader
        title="Reviewer activity"
        caption={`What each reviewer did per ${pull.activity!.unit}, from opening to ${until}${
          activity.comments ? '' : '. Reviews only: GitHub could not list every comment'
        }`}
        right={
          <Select
            size="xs"
            w={200}
            allowDeselect={false}
            value={person.login}
            onChange={setPicked}
            data={activity.people.map((p) => ({ value: p.login, label: p.login }))}
            leftSection={<Avatar src={person.avatarUrl} name={person.login} size={18} />}
            renderOption={({ option }) => {
              const p = activity.people.find((x) => x.login === option.value)!;
              return (
                <Group gap={8} wrap="nowrap" w="100%">
                  <Avatar src={p.avatarUrl} name={p.login} size={18} />
                  <Text size="sm" truncate style={{ flex: 1 }}>
                    {p.login}
                  </Text>
                  <Text size="xs" c="dimmed" className="tabular">
                    {num(p.total)}
                  </Text>
                </Group>
              );
            }}
          />
        }
      />
      {/* What the picked reviewer did over the whole pull request, before the chart spreads it out. */}
      <Box mb="lg">
        <Counters>
          <Counter icon={IconCircleCheck} value={num(sum('APPROVED'))} label="Approvals" />
          {asked?.responseHours != null && (
            <Counter
              icon={IconClockHour4}
              value={span(asked.responseHours)}
              label="First answer"
              hint={`From when ${asked.requestedAt ? 'they were asked' : 'it was ready for review'} to their first review`}
            />
          )}
          {person.requests > 0 && (
            <Counter icon={IconUserPlus} value={num(person.requests)} label="Review requests" />
          )}
          {person.answer && (
            <Counter
              icon={IconHourglass}
              value={span(person.answer.hours)}
              label="Average answer"
              hint={`From each request to the next thing they did (a review or a comment), over ${num(person.answer.answered)} ${person.answer.answered === 1 ? 'request' : 'requests'}${person.answer.waiting ? `; ${num(person.answer.waiting)} not answered` : ''}`}
            />
          )}
          {person.answer && (
            <Counter
              icon={IconHourglass}
              value={span(person.answer.median)}
              label="Median answer"
              hint={`Half of their answers came faster than this, half slower, over ${num(person.answer.answered)} ${person.answer.answered === 1 ? 'request' : 'requests'}`}
            />
          )}
          <Counter icon={IconPencil} value={num(sum('CHANGES_REQUESTED'))} label="Changes requested" />
          <Counter
            icon={IconEye}
            value={num(sum('APPROVED', 'CHANGES_REQUESTED', 'COMMENTED', 'DISMISSED'))}
            label="Reviews"
            hint="Every review: approvals, requests for changes, with comments, and dismissed"
          />
          {activity.comments && (
            <Counter icon={IconMessageCircle} value={num(sum('comments'))} label="Comments" />
          )}
        </Counters>
      </Box>
      <BarChart
        h={220}
        data={person.points}
        dataKey="day"
        type="stacked"
        series={series}
        gridAxis="y"
        withLegend
        // No fixed height: on a phone the legend takes as many lines as it needs, above the bars.
        legendProps={{ verticalAlign: 'top', wrapperStyle: { paddingBottom: 12 } }}
        xAxisProps={{ tickFormatter: dayLabel, minTickGap: 24 }}
        yAxisProps={{ allowDecimals: false }}
        barProps={stackedBars(series.map((s) => s.name))}
      />
    </Box>
  );
}

function Timeline({ pull }: { pull: PullDetail }) {
  const last = pull.stages.at(-1)!;
  const open = pull.state === 'OPEN';
  return (
    <Box>
      <SectionHeader
        title="Timeline"
        caption={`Its key moments, from opening to ${
          pull.state === 'MERGED' ? 'merge' : pull.state === 'CLOSED' ? 'closing' : 'now'
        }`}
      />
      <div className="pr-timeline">
        {pull.stages.map((s, i) => (
          // A kind can come more than once: one approval per person.
          <div key={`${s.kind}-${i}`} className="pr-stage">
            {/* Reviews in the review lanes' colors, so the back and forth reads at a glance. */}
            <span
              className="pr-stage-dot"
              style={STAGE_COLOR[s.kind] ? { background: cssColor(STAGE_COLOR[s.kind]!) } : undefined}
            />
            <Box miw={0}>
              <Text size="sm" fw={500}>
                {/* An approval is final once merged; while open (or closed unmerged) it could still change. */}
                {s.kind === 'approved' && pull.state !== 'MERGED' ? 'Approved' : STAGE[s.kind]}
                {s.login && (
                  <Text component="span" inherit fw={400} c="dimmed">
                    {' '}
                    by{' '}
                    <PersonAnchor login={s.login} inherit fw={500} c="var(--mantine-color-text)">
                      {s.login}
                    </PersonAnchor>
                  </Text>
                )}
              </Text>
              <Text size="xs" c="dimmed">
                {dateTime(s.at)}
              </Text>
            </Box>
            {s.hours !== null && (
              <Text size="xs" c="dimmed" className="tabular">
                +{span(s.hours)}
              </Text>
            )}
          </div>
        ))}
        {open && (
          <div className="pr-stage pending">
            <span className="pr-stage-dot" />
            <Box>
              <Text size="sm" fw={500}>
                Now
              </Text>
              <Text size="xs" c="dimmed">
                Still open
              </Text>
            </Box>
            <Text size="xs" c="yellow" className="tabular">
              +{span((Date.now() - new Date(last.at).getTime()) / 3_600_000)}
            </Text>
          </div>
        )}
      </div>
    </Box>
  );
}

/** Lines changed per folder, with a bar split into additions and deletions. */
function Changes({ pull }: { pull: PullDetail }) {
  if (!pull.folders?.length) return null;
  // A long path every folder starts with is said once, in the caption, instead of on every row.
  const paths = pull.folders.map((f) => f.path).filter((p) => p !== 'Other' && p !== '(root)');
  const shared = sharedFolder(paths);
  const folders = pull.folders.map((f) => ({
    ...f,
    name: shared && f.path.startsWith(shared) ? f.path.slice(shared.length + 1) || '(this folder)' : f.path,
  }));
  const max = Math.max(...folders.map((f) => f.additions + f.deletions), 1);
  return (
    <Box mb={44}>
      <SectionHeader
        title="Where the change is"
        caption={`Lines changed per folder${shared ? ` under ${shared}` : ''}, across all ${num(pull.changedFiles)} ${pull.changedFiles === 1 ? 'file' : 'files'}`}
      />
      <div className="rank-list lines-between">
        {folders.map((f) => {
          const lines = f.additions + f.deletions;
          return (
            <div key={f.path} className="pr-folder">
              <Tooltip label={`${f.path} · ${num(f.files)} ${f.files === 1 ? 'file' : 'files'}`}>
                <Text size="sm" fw={500} truncate>
                  {f.name}
                </Text>
              </Tooltip>
              <div className="rank-track pr-folder-track">
                <div
                  style={{ width: `${(f.additions / max) * 100}%`, background: cssColor(semantic.additions) }}
                />
                <div
                  style={{ width: `${(f.deletions / max) * 100}%`, background: cssColor(semantic.deletions) }}
                />
              </div>
              <Group gap={6} wrap="nowrap" justify="flex-end" className="tabular">
                <Text size="xs" c="green">
                  +{num(f.additions)}
                </Text>
                <Text size="xs" c="red">
                  −{num(f.deletions)}
                </Text>
              </Group>
              <Text size="xs" c="dimmed" ta="right" className="tabular">
                {percent(lines / Math.max(pull.additions + pull.deletions, 1))}
              </Text>
            </div>
          );
        })}
      </div>
    </Box>
  );
}

/**
 * The files (or folders) the pull request's commits keep coming back to: how many of its commits
 * touched each one. Merge commits are left out, since they bring the base branch in.
 */
function Recurring({ owner, repo, number }: { owner: string; repo: string; number: string }) {
  const query = usePullChurn(owner, repo, number);
  const [by, setBy] = useState<'files' | 'folders'>('files');
  const churn = query.data?.churn;
  const churnRows = churn ? churn[by] : [];
  const more = useShowMore(churnRows.length, 6);
  const shown = churnRows.slice(0, more.shown);
  // Nothing recurs with a single commit, and past GitHub's limits there is no exact answer.
  if (query.isError || (query.data && (!churn || churn.commits < 2))) return null;
  const rows = churn ? churn[by] : [];
  // A long path every row starts with is said once, in the caption.
  const dirs = rows.map((r) =>
    by === 'files' ? r.path.slice(0, Math.max(0, r.path.lastIndexOf('/'))) : r.path,
  );
  const shared = rows.length > 1 && dirs.every((d) => d && d !== '(root)') ? sharedFolder(dirs) : '';
  const within = (dir: string) => (shared && dir.startsWith(shared) ? dir.slice(shared.length + 1) : dir);
  return (
    <Box mb={44}>
      <SectionHeader
        title="Changed again and again"
        caption={
          churn
            ? `How many of its ${num(churn.commits)} commits touched each ${by === 'files' ? 'file' : 'folder'}${shared ? ` under ${shared}` : ''}${churn.merges ? `, merge commits left out` : ''}`
            : 'Reading every commit…'
        }
        right={
          <SegmentedControl
            size="xs"
            value={by}
            onChange={(v) => setBy(v as 'files' | 'folders')}
            data={[
              { value: 'files', label: 'Files' },
              { value: 'folders', label: 'Folders' },
            ]}
          />
        }
      />
      <div className="rank-list lines-between">
        {!churn &&
          Array.from({ length: 4 }, (_, i) => (
            <div key={i} className="pr-recurring">
              <Skeleton h={12} w={`${70 - i * 10}%`} />
              <Skeleton h={4} />
              <Skeleton h={12} />
            </div>
          ))}
        {churn &&
          shown.map((r) => {
            const slash = r.path.lastIndexOf('/');
            const name = by === 'files' ? r.path.slice(slash + 1) : within(r.path) || '(this folder)';
            const folder = by === 'files' && slash > 0 ? within(r.path.slice(0, slash)) : '';
            return (
              <Box
                key={r.path}
                className={r.url ? 'pr-recurring pr-link' : 'pr-recurring'}
                {...(r.url
                  ? { component: 'a' as const, href: r.url, target: '_blank', rel: 'noreferrer' }
                  : {})}
              >
                <Tooltip label={`${r.path} · +${num(r.additions)} −${num(r.deletions)} over these commits`}>
                  <Box miw={0}>
                    <Text size="sm" fw={500} truncate>
                      {name}
                    </Text>
                    {folder && (
                      <Text size="xs" c="dimmed" truncate>
                        {folder}
                      </Text>
                    )}
                  </Box>
                </Tooltip>
                <div className="rank-track">
                  <div
                    className="rank-fill"
                    style={{ width: `${(r.commits / churn.commits) * 100}%`, background: cssColor('teal.5') }}
                  />
                </div>
                <Text size="xs" c="dimmed" ta="right" className="tabular">
                  <Text component="span" inherit fw={600} c="var(--mantine-color-text)">
                    {num(r.commits)}
                  </Text>{' '}
                  of {num(churn.commits)}
                </Text>
              </Box>
            );
          })}
      </div>
      {churn && <ShowMore {...more} />}
    </Box>
  );
}

/** How many checks show at first, and how many more each "Show more" adds. */
const CHECKS_PAGE = 6;

function Checks({ pull }: { pull: PullDetail }) {
  const c = pull.checks;
  const more = useShowMore(c.list.length, CHECKS_PAGE, CHECKS_PAGE);
  if (!c.list.length) {
    return (
      <Box>
        <SectionHeader title="Checks" />
        <NoData>No checks ran on this pull request.</NoData>
      </Box>
    );
  }
  const count = (...kinds: PullCheck['conclusion'][]) =>
    c.list.filter((x) => kinds.includes(x.conclusion)).length;
  const caption = [
    `${num(count('success'))} passed`,
    count('failure') ? `${num(count('failure'))} failing` : null,
    count('pending') ? `${num(count('pending'))} running` : null,
    count('skipped', 'cancelled', 'neutral')
      ? `${num(count('skipped', 'cancelled', 'neutral'))} skipped`
      : null,
    c.minutes !== null ? `longest ${minutes(c.minutes)}` : null,
    c.totalMinutes !== null ? `${minutes(c.totalMinutes)} in total` : null,
  ]
    .filter(Boolean)
    .join(' · ');
  // Failures first, then whatever still runs, then the rest.
  const order: PullCheck['conclusion'][] = [
    'failure',
    'pending',
    'success',
    'neutral',
    'skipped',
    'cancelled',
  ];
  const list = [...c.list].sort((a, b) => order.indexOf(a.conclusion) - order.indexOf(b.conclusion));
  return (
    <Box>
      <SectionHeader title="Checks" caption={`On the latest commit: ${caption}`} />
      <div className="rank-list lines-between">
        {list.slice(0, more.shown).map((x) => (
          // A check with a page opens it, where its log is: what you look for when one fails.
          <Box
            key={x.name}
            className={x.url ? 'pr-check pr-link' : 'pr-check'}
            {...(x.url ? { component: 'a' as const, href: x.url, target: '_blank', rel: 'noreferrer' } : {})}
          >
            {CHECK_ICON[x.conclusion]}
            <Text size="sm" truncate>
              {x.name}
            </Text>
            <Text size="xs" c="dimmed" className="tabular">
              {x.minutes === null ? '' : minutes(x.minutes)}
            </Text>
          </Box>
        ))}
      </div>
      {/* Failing checks come first, so what shows at first is what matters. */}
      <ShowMore {...more} noun="checks" />
    </Box>
  );
}

export function Pull() {
  const { owner = '', repo = '', number = '' } = useParams();
  const query = usePull(owner, repo, number);
  const client = useQueryClient();
  const [refreshing, setRefreshing] = useState(false);
  const pull = query.data;
  const state = pull ? STATE[pull.isDraft && pull.state === 'OPEN' ? 'DRAFT' : pull.state]! : null;

  const refresh = async () => {
    setRefreshing(true);
    try {
      const fresh = await api<PullDetail>(`/repos/${owner}/${repo}/pull/${number}?refresh=1`);
      client.setQueryData(['pull', owner.toLowerCase(), repo.toLowerCase(), number], fresh);
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <>
      {/* Title and actions, the state and a short description, what went into it, then the numbers. */}
      <Box mb={32}>
        <Group justify="space-between" align="flex-start" wrap="nowrap" gap="md">
          <Title order={2} fz={{ base: 18, sm: 20 }} fw={600} lh={1.4} style={{ overflowWrap: 'anywhere' }}>
            {pull?.title ?? 'Pull request'}{' '}
            <Text component="span" inherit fw={400} c="dimmed">
              #{number}
            </Text>
          </Title>
          <Group gap="xs" wrap="nowrap" style={{ flex: 'none' }}>
            {/* Whom to ask for a review, while it's open; on a phone, below the title, for room. */}
            {pull?.state === 'OPEN' && (
              <Box visibleFrom="sm">
                <FindReviewers owner={owner} repo={repo} number={number} />
              </Box>
            )}
            {pull && (
              <Tooltip label="Open on GitHub">
                <ActionIcon
                  component="a"
                  href={pull.url}
                  target="_blank"
                  variant="default"
                  size={36}
                  aria-label="Open on GitHub"
                >
                  <MarkGithubIcon size={18} />
                </ActionIcon>
              </Tooltip>
            )}
            <RefreshButton onRefresh={refresh} refreshing={refreshing} />
          </Group>
        </Group>
        {pull?.state === 'OPEN' && (
          <Box hiddenFrom="sm" mt="sm">
            <FindReviewers owner={owner} repo={repo} number={number} />
          </Box>
        )}
        {pull && state && (
          <Group gap={10} wrap="wrap" align="center" mt={10}>
            <Badge
              variant="filled"
              color={state.color}
              // White on every state: the theme would pick dark text on this green.
              autoContrast={false}
              c="white"
              radius="xl"
              size="lg"
              tt="none"
              fw={600}
              leftSection={state.icon}
              className="pr-state"
            >
              {state.label}
            </Badge>
            {pull.conflicts && (
              <Tooltip
                label={`Conflicts with ${pull.baseRef}, so it can't be merged until they are resolved.`}
              >
                <Badge variant="light" color="red" tt="none" radius="sm" size="lg" fw={600}>
                  Conflicts
                </Badge>
              </Tooltip>
            )}
            <Group gap={6} wrap="wrap" fz={13} c="dimmed" align="center">
              {pull.author ? (
                // The author's face and name, a way to their page.
                <PersonAnchor
                  login={pull.author}
                  bot={pull.authorBot}
                  inherit
                  fw={600}
                  c="var(--mantine-color-text)"
                  className="pr-author"
                >
                  <Avatar src={pull.authorAvatarUrl} size={18} radius="xl" />
                  {pull.author}
                </PersonAnchor>
              ) : (
                <>
                  <Avatar src={pull.authorAvatarUrl} size={18} radius="xl" />
                  <Text component="span" inherit fw={600} c="var(--mantine-color-text)">
                    ghost
                  </Text>
                </>
              )}
              <span>
                {pull.state === 'MERGED'
                  ? 'merged into'
                  : pull.state === 'CLOSED'
                    ? 'wanted to merge into'
                    : 'wants to merge into'}
              </span>
              <Code className="pr-branch">{pull.baseRef}</Code>
              <span>from</span>
              <Group gap={2} wrap="nowrap" miw={0}>
                <Code className="pr-branch" title={pull.headRef}>
                  {pull.headRef}
                </Code>
                {/* One click copies the branch, to check it out or point at it. */}
                <CopyButton value={pull.headRef} timeout={1500}>
                  {({ copied, copy }) => (
                    <Tooltip label={copied ? 'Copied' : 'Copy branch name'} withArrow>
                      <ActionIcon
                        variant="subtle"
                        color="gray"
                        size="sm"
                        onClick={copy}
                        aria-label="Copy branch name"
                      >
                        {copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
                      </ActionIcon>
                    </Tooltip>
                  )}
                </CopyButton>
              </Group>
              <span>· opened {relative(pull.createdAt)}</span>
            </Group>
          </Group>
        )}
        {/* What went into it, with the two numbers on the same line, centered with it; when they
            no longer fit beside it, they go to the next line. */}
        {pull && (
          <Group justify="space-between" align="center" wrap="wrap" gap="md" mt={12}>
            <ActivityLine pull={pull} />
            <PullStats pull={pull} />
          </Group>
        )}
      </Box>

      <QueryView query={query}>
        {(data) => (
          <>
            <WaitingOn pull={data} />
            <TimeSpent pull={data} />
            <ReviewerChart pull={data} />
            {/* Two independent columns, so a longer list never leaves a gap on the other side. */}
            <Grid gap={48}>
              <Grid.Col span={{ base: 12, lg: 6 }}>
                <Timeline pull={data} />
                <Box mt={44}>
                  <Checks pull={data} />
                </Box>
              </Grid.Col>
              <Grid.Col span={{ base: 12, lg: 6 }}>
                <Changes pull={data} />
                <Recurring owner={owner} repo={repo} number={number} />
              </Grid.Col>
            </Grid>

            <Group justify="center" mt="xl">
              <Button
                component="a"
                href={data.url}
                target="_blank"
                variant="subtle"
                color="gray"
                size="compact-sm"
                leftSection={<MarkGithubIcon size={14} />}
                rightSection={<IconArrowUpRight size={14} />}
              >
                See it on GitHub
              </Button>
            </Group>
          </>
        )}
      </QueryView>
    </>
  );
}
