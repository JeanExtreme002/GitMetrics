import { Avatar, Box, Group, SegmentedControl, Select, Text } from '@mantine/core';
import {
  IconClockHour4,
  IconGitPullRequest,
  IconInfoCircle,
  IconUserCheck,
  IconUsers,
} from '@tabler/icons-react';
import { useState, type ReactNode } from 'react';
import type { ReviewerStats, ReviewersResponse } from '../../../shared/types';
import {
  Counter,
  Counters,
  NoData,
  PageHeader,
  PersonAnchor,
  QueryView,
  SectionHeader,
} from '../../components/ui';
import { date, hours, num, percent, relative } from '../../lib/format';
import { useSection } from '../../lib/queries';

/*
 * Who reviews this repository's pull requests, and how, to know whom to ask for a review: ranked by
 * one measure at a time, each said plainly, from a sample of what was closed over the period.
 */

/** Reviews a person needs before a rate or a time ranks them: fewer would say little. */
const ENOUGH = 8;

interface Measure {
  value: string;
  label: string;
  caption: string;
  /** People ranked, best first, by the very number shown. */
  rank: (people: ReviewerStats[]) => ReviewerStats[];
  /** The number that puts them there, and what it's of. */
  show: (r: ReviewerStats) => { value: string; of: string };
}

const enough = (people: ReviewerStats[]) => people.filter((r) => r.reviewed >= ENOUGH);
const reviews = (count: number) => `${num(count)} ${count === 1 ? 'review' : 'reviews'}`;

/** A rate, ranked by itself; between equals, whoever it's from more reviews of first. */
const byRate = (part: (r: ReviewerStats) => number) => (people: ReviewerStats[]) =>
  enough(people).sort((a, b) => part(b) / b.reviewed - part(a) / a.reviewed || b.reviewed - a.reviewed);
const rate = (part: number, whole: number) => ({
  value: percent(part / whole),
  of: `${num(part)} of ${num(whole)}`,
});

export const MEASURES: Measure[] = [
  {
    value: 'most',
    label: 'Most reviews',
    caption:
      'Share of the reviewed pull requests they reviewed, each month weighing alike, so one busy stretch doesn’t decide it',
    rank: (people) => [...people].sort((a, b) => b.share - a.share || b.reviewed - a.reviewed),
    show: (r) => ({ value: percent(r.share), of: reviews(r.reviewed) }),
  },
  {
    value: 'fastest',
    label: 'Fastest',
    caption: 'Median time from being asked for a review (or from the opening) to the first one',
    rank: (people) =>
      enough(people)
        .filter((r) => r.medianHours != null)
        .sort((a, b) => a.medianHours! - b.medianHours! || b.reviewed - a.reviewed),
    show: (r) => ({ value: hours(r.medianHours), of: reviews(r.reviewed) }),
  },
  {
    value: 'approves',
    label: 'Approves most',
    caption: 'Share of the pull requests they review that they approve',
    rank: byRate((r) => r.approved),
    show: (r) => rate(r.approved, r.reviewed),
  },
  {
    value: 'thorough',
    label: 'Most thorough',
    caption: 'Review comments they leave in the code, per pull request they review, on average',
    rank: (people) =>
      enough(people).sort(
        (a, b) => b.comments / b.reviewed - a.comments / a.reviewed || b.reviewed - a.reviewed,
      ),
    show: (r) => ({
      value: `${(r.comments / r.reviewed).toFixed(1)} per PR`,
      of: `${num(r.comments)} ${r.comments === 1 ? 'comment' : 'comments'} on ${num(r.reviewed)}`,
    }),
  },
  {
    value: 'quickest',
    label: 'Quickest to approve',
    caption: 'Share of the pull requests they review that they approve with no comment and no change asked',
    rank: byRate((r) => r.approvedPlain),
    show: (r) => rate(r.approvedPlain, r.reviewed),
  },
];

const SHOWN = 12;
const PERIODS = [
  { label: '3M', value: '3' },
  { label: '6M', value: '6' },
  { label: '1Y', value: '12' },
];
const HALF_YEAR = 182 * 86_400_000;

function ReviewerStatsRow({ data }: { data: ReviewersResponse }) {
  const waits = data.reviewers
    .map((r) => r.medianHours)
    .filter((h): h is number => h != null)
    .sort((a, b) => a - b);
  const half = Math.floor(waits.length / 2);
  // The median: the middle one, or the two middle ones' mean.
  const middle = !waits.length
    ? null
    : waits.length % 2
      ? waits[half]!
      : (waits[half - 1]! + waits[half]!) / 2;
  return (
    <Counters>
      <Counter
        icon={IconUsers}
        value={num(data.reviewers.length)}
        label="Reviewers"
        hint="People who reviewed the pull requests read, bots left out"
      />
      <Counter
        icon={IconClockHour4}
        value={hours(middle)}
        label="Typical first review"
        hint="The middle of the reviewers' median times to a first review"
      />
      <Counter
        icon={IconGitPullRequest}
        value={num(data.pulls)}
        label="Pull requests read"
        hint="Closed pull requests whose reviews these numbers come from"
      />
    </Counters>
  );
}

/** What the numbers come from: how many, closed when; and, when that's long ago, that it is. */
function Scope({ data, months }: { data: ReviewersResponse; months: string }) {
  const span = `closed between ${date(data.from)} and ${date(data.to)}`;
  const period = months === '12' ? 'year' : `${months} months`;
  const lines: ReactNode[] = [];
  if (!data.recent) {
    lines.push(
      `Few or no pull requests were closed in the last ${period}, so these come from the ${num(data.pulls)} closed pull requests with the latest activity, ${span}.`,
    );
  } else if (data.closed != null && data.closed > data.pulls) {
    lines.push(
      `From ${num(data.pulls)} of the ${num(data.closed)} pull requests closed in the last ${period}, read evenly across it.`,
    );
  } else {
    lines.push(`From the ${num(data.pulls)} pull requests ${span}.`);
  }
  if (data.missed) {
    lines.push(
      `GitHub couldn't answer for ${data.missed} of the period's 13 stretches in time: they're left out. Refresh to try again.`,
    );
  }
  if (data.lastReviewAt && Date.now() - Date.parse(data.lastReviewAt) > HALF_YEAR) {
    lines.push(
      `The latest review was ${relative(data.lastReviewAt)}: these people may not be around anymore.`,
    );
  }
  return (
    <Group gap={8} wrap="nowrap" mb={32} c="dimmed" align="flex-start">
      <IconInfoCircle size={16} stroke={1.7} style={{ flex: 'none', marginTop: 2 }} />
      <Text size="sm">{lines.join(' ')}</Text>
    </Group>
  );
}

function Ranking({ data, measure }: { data: ReviewersResponse; measure: Measure }) {
  const ranked = measure.rank(data.reviewers).slice(0, SHOWN);
  if (!ranked.length) {
    return (
      <NoData>
        {data.reviewers.length
          ? `Nobody here has reviewed ${ENOUGH} pull requests yet, enough to rank by this.`
          : 'No reviews yet.'}
      </NoData>
    );
  }
  return (
    <div className="rank-list lines-between">
      {ranked.map((r, i) => (
        <PersonAnchor
          key={r.login}
          login={r.login}
          underline="never"
          c="inherit"
          className="pull-row reviewer-row"
        >
          <Text size="sm" c="dimmed" className="tabular" w={22} ta="right">
            {i + 1}
          </Text>
          <Avatar src={r.avatarUrl} size={26} radius="xl" />
          <Box miw={0}>
            <Text size="sm" fw={500} truncate>
              {r.login}
            </Text>
            <Text size="xs" c="dimmed" truncate>
              Active in {r.activeMonths} of {data.months} {data.months === 1 ? 'month' : 'months'} · last
              review {relative(r.lastReviewAt)}
            </Text>
          </Box>
          {/* The number it's ranked by, and what it comes from. */}
          <Box ta="right">
            <Text size="sm" fw={600} className="tabular" style={{ whiteSpace: 'nowrap' }}>
              {measure.show(r).value}
            </Text>
            <Text size="xs" c="dimmed" className="tabular" style={{ whiteSpace: 'nowrap' }}>
              {measure.show(r).of}
            </Text>
          </Box>
        </PersonAnchor>
      ))}
    </div>
  );
}

export function Reviewers() {
  const [months, setMonths] = useState('6');
  const [measureValue, setMeasureValue] = useState('most');
  const query = useSection<ReviewersResponse>('reviewers', { months });
  const measure = MEASURES.find((m) => m.value === measureValue) ?? MEASURES[0]!;

  return (
    <>
      <PageHeader
        title="Reviewers"
        icon={<IconUserCheck size={26} stroke={1.6} />}
        description="Who reviews pull requests here, and how: to know whom to ask for a review."
        stats={query.data ? <ReviewerStatsRow data={query.data} /> : undefined}
        onRefresh={query.refresh}
        refreshing={query.refreshing}
      />
      <QueryView query={query}>
        {(data) => (
          <>
            <Scope data={data} months={months} />
            <SectionHeader
              title={measure.label}
              caption={`${measure.caption}${measure.value === 'most' ? '' : `. People with ${ENOUGH} reviews or more`}`}
              right={<SegmentedControl size="xs" value={months} onChange={setMonths} data={PERIODS} />}
            />
            {/* Every measure at a glance where there's room; a menu on a phone. */}
            <SegmentedControl
              visibleFrom="sm"
              fullWidth
              mb="md"
              value={measure.value}
              onChange={setMeasureValue}
              data={MEASURES.map((m) => ({ value: m.value, label: m.label }))}
            />
            <Select
              hiddenFrom="sm"
              aria-label="Rank reviewers by"
              mb="md"
              allowDeselect={false}
              value={measure.value}
              onChange={(v) => v && setMeasureValue(v)}
              data={MEASURES.map((m) => ({ value: m.value, label: m.label }))}
            />
            <Ranking data={data} measure={measure} />
          </>
        )}
      </QueryView>
    </>
  );
}
