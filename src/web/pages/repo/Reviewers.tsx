import { Anchor, Avatar, Badge, Box, Button, Group, SegmentedControl, Select, Text } from '@mantine/core';
import {
  IconClockHour4,
  IconFilter,
  IconGitPullRequest,
  IconInfoCircle,
  IconUserCheck,
  IconUserQuestion,
  IconUserSearch,
  IconUsers,
} from '@tabler/icons-react';
import { useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import type { ReviewerStats, ReviewersResponse, SuggestionsResponse } from '../../../shared/types';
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
import { usePull, useRepoParams, useSection } from '../../lib/queries';
import { api } from '../../lib/api';
import { useQueryClient } from '@tanstack/react-query';
import { useSuggestions } from '../../components/suggest';
import { Explain } from '../../components/repo';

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
  /** The column of the number it ranks by. */
  column: string;
  /** People ranked, best first, by the very number shown. */
  rank: (people: ReviewerStats[]) => ReviewerStats[];
  /** The number that puts them there, and what it's of. */
  show: (r: ReviewerStats) => { value: string; of: string };
  /** How far along the bar: 1 for the best of those ranked. */
  bar: (r: ReviewerStats, ranked: ReviewerStats[]) => number;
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
    column: 'Share',
    rank: (people) => [...people].sort((a, b) => b.share - a.share || b.reviewed - a.reviewed),
    show: (r) => ({ value: percent(r.share), of: reviews(r.reviewed) }),
    bar: (r, ranked) => r.share / Math.max(ranked[0]?.share ?? 0, 1e-9),
  },
  {
    value: 'fastest',
    label: 'Fastest',
    caption: 'Median time from being asked for a review (or from the opening) to the first one',
    rank: (people) =>
      enough(people)
        .filter((r) => r.medianHours != null)
        .sort((a, b) => a.medianHours! - b.medianHours! || b.reviewed - a.reviewed),
    column: 'Median',
    show: (r) => ({ value: hours(r.medianHours), of: reviews(r.reviewed) }),
    // The fastest fills it; twice as slow, half.
    bar: (r, ranked) => Math.max(ranked[0]?.medianHours ?? 0, 0.05) / Math.max(r.medianHours ?? 0, 0.05),
  },
  {
    value: 'approves',
    label: 'Approves most',
    caption: 'Share of the pull requests they review that they approve',
    column: 'Approved',
    rank: byRate((r) => r.approved),
    show: (r) => rate(r.approved, r.reviewed),
    bar: (r) => r.approved / r.reviewed,
  },
  {
    value: 'thorough',
    label: 'Most thorough',
    caption: 'Review comments they leave in the code, per pull request they review, on average',
    rank: (people) =>
      enough(people).sort(
        (a, b) => b.comments / b.reviewed - a.comments / a.reviewed || b.reviewed - a.reviewed,
      ),
    column: 'Comments',
    show: (r) => ({
      value: `${(r.comments / r.reviewed).toFixed(1)} per PR`,
      of: `${num(r.comments)} on ${num(r.reviewed)}`,
    }),
    bar: (r, ranked) =>
      r.comments / r.reviewed / Math.max((ranked[0]?.comments ?? 0) / (ranked[0]?.reviewed || 1), 1e-9),
  },
  {
    value: 'quickest',
    label: 'Quickest to approve',
    caption: 'Share of the pull requests they review that they approve with no comment and no change asked',
    column: 'Without a word',
    rank: byRate((r) => r.approvedPlain),
    show: (r) => rate(r.approvedPlain, r.reviewed),
    bar: (r) => r.approvedPlain / r.reviewed,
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
        hint="How long a pull request usually waits for its first review: the middle of the reviewers' median times"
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
  if (!data.pulls) {
    // Nothing closed yet: no stretch of days to name.
    lines.push('No pull request has been closed here yet.');
  } else if (!data.recent) {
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

function Ranking({
  data,
  measure,
  marks,
}: {
  data: ReviewersResponse;
  measure: Measure;
  /** For a pull request: who was already asked, or already reviewed it. */
  marks?: Map<string, { asked: boolean; reviewed: boolean }>;
}) {
  const ranked = measure.rank(data.reviewers).slice(0, SHOWN);
  if (!ranked.length) {
    return (
      <NoData>
        {data.reviewers.length
          ? `Nobody here has reviewed ${ENOUGH} pull requests yet, enough to rank by this.`
          : data.pulls
            ? `None of the ${num(data.pulls)} pull requests read had a review from a person: they were merged without one, or reviewed only by bots.`
            : 'No reviews yet.'}
      </NoData>
    );
  }
  return (
    <div className="rank-list lines-between">
      <div className="rank-row reviewer-rank rank-head">
        <span />
        <div className="rank-head-label">Reviewer</div>
        <span />
        <div className="rank-head-label reviewer-extra">Active</div>
        <div className="rank-head-label rank-head-right">{measure.column}</div>
        <div className="rank-head-label rank-head-right reviewer-extra">From</div>
      </div>
      {ranked.map((r, i) => {
        const shown = measure.show(r);
        const mark = marks?.get(r.login.toLowerCase());
        return (
          <PersonAnchor
            key={r.login}
            login={r.login}
            underline="never"
            c="inherit"
            className="rank-row reviewer-rank"
          >
            <Text size="xs" c="dimmed" className="tabular rank-pos">
              {String(i + 1).padStart(2, '0')}
            </Text>
            <Group gap={8} wrap="nowrap" miw={0}>
              <Avatar src={r.avatarUrl} size={22} radius="xl" />
              <Text size="sm" fw={500} truncate>
                {r.login}
              </Text>
              {mark?.asked && (
                <Badge size="xs" variant="light" color="blue" tt="none" style={{ flex: 'none' }}>
                  Asked
                </Badge>
              )}
              {mark?.reviewed && (
                <Badge size="xs" variant="light" color="teal" tt="none" style={{ flex: 'none' }}>
                  Reviewed
                </Badge>
              )}
            </Group>
            <div className="rank-track">
              <div
                className="rank-fill"
                style={{
                  width: `${Math.min(1, Math.max(0, measure.bar(r, ranked))) * 100}%`,
                  background: 'var(--mantine-color-teal-5)',
                }}
              />
            </div>
            <Text size="xs" c="dimmed" truncate className="reviewer-extra">
              {r.activeMonths} of {data.months} {data.months === 1 ? 'month' : 'months'} ·{' '}
              {relative(r.lastReviewAt)}
            </Text>
            <Text size="sm" fw={600} ta="right" className="tabular" style={{ whiteSpace: 'nowrap' }}>
              {shown.value}
            </Text>
            <Text
              size="xs"
              c="dimmed"
              ta="right"
              className="tabular reviewer-extra"
              style={{ whiteSpace: 'nowrap' }}
            >
              {shown.of}
            </Text>
          </PersonAnchor>
        );
      })}
    </div>
  );
}

/**
 * Whom a pull request's ranking keeps: the code owners of its files; or, when none of them have
 * owners, those who changed its code lately. Teams GitHub doesn't show the members of stay out.
 */
export function forPull(data: SuggestionsResponse) {
  const users = data.suggestions.filter((s) => s.kind === 'user');
  const owners = users.filter((s) => s.ownsFiles > 0);
  const kept = owners.length ? owners : users;
  return {
    owners: owners.length > 0,
    logins: new Set(kept.map((s) => s.login.toLowerCase())),
    teams: data.suggestions.filter((s) => s.kind === 'team').map((s) => s.login),
    // Already asked to review it, or already reviewed it: said beside their name.
    marks: new Map(
      kept.map((s) => [s.login.toLowerCase(), { asked: s.requested, reviewed: s.alreadyReviewed }]),
    ),
  };
}

/** For a pull request: whom the ranking is among, and anything worth knowing about who's missing. */
function PullContext({
  data,
  reviewers,
}: {
  data: SuggestionsResponse | undefined;
  reviewers: ReviewersResponse;
}) {
  const kept = data ? forPull(data) : null;
  const shown = kept ? reviewers.reviewers.filter((r) => kept.logins.has(r.login.toLowerCase())).length : 0;
  const away = kept ? kept.logins.size - shown : 0;
  const lines: string[] = [];
  if (!kept) lines.push('Finding the code owners of its files…');
  else if (kept.owners)
    lines.push('Ranked among the code owners of its files, by how they have reviewed here.');
  else if (kept.teams.length)
    lines.push(
      `Its files belong to ${kept.teams.map((t) => `@${t}`).join(', ')}, whose members GitHub doesn't show you: ranked among who changed its code lately instead.`,
    );
  else lines.push('No code owners for its files: ranked among who changed its code lately.');
  if (kept?.owners && kept.teams.length)
    lines.push(
      `${kept.teams.map((t) => `@${t}`).join(', ')} own files too, but GitHub doesn't show you the members.`,
    );
  // Owners missing from the ranking are worth knowing of; of all who changed the code, it's expected.
  if (kept?.owners && away > 0)
    lines.push(`${num(away)} of them aren't among the reviewers of the pull requests read.`);
  return (
    <Group gap={8} wrap="nowrap" mb={12} align="flex-start">
      <IconFilter size={16} stroke={1.7} style={{ flex: 'none', marginTop: 2 }} />
      <Text size="sm">{lines.join(' ')}</Text>
    </Group>
  );
}

/** A pull request's own numbers, in place of the repository's: who's suggested, asked, reviewed. */
function PullStatsRow({ data }: { data: SuggestionsResponse }) {
  const kept = forPull(data);
  const among = data.suggestions.filter((s) => s.kind === 'user' && kept.logins.has(s.login.toLowerCase()));
  return (
    <Counters>
      <Counter
        icon={IconUsers}
        value={num(kept.logins.size)}
        label={kept.owners ? 'Code owners' : 'Changed its code'}
        hint={
          kept.owners ? 'People who own its files in CODEOWNERS' : 'Who changed its code in the last 6 months'
        }
      />
      <Counter
        icon={IconUserQuestion}
        value={num(among.filter((s) => s.requested).length)}
        label="Asked"
        hint="Of them, already asked to review it"
      />
      <Counter
        icon={IconUserCheck}
        value={num(among.filter((s) => s.alreadyReviewed).length)}
        label="Reviewed"
        hint="Of them, already reviewed it"
      />
    </Counters>
  );
}

export function Reviewers() {
  const [months, setMonths] = useState('6');
  const [measureValue, setMeasureValue] = useState('most');
  const query = useSection<ReviewersResponse>('reviewers', { months });
  const measure = MEASURES.find((m) => m.value === measureValue) ?? MEASURES[0]!;
  // From a pull request's suggestions: its code owners only.
  const [params] = useSearchParams();
  const pr = /^\d{1,9}$/.test(params.get('pr') ?? '') ? params.get('pr')! : '';
  const { owner, repo } = useRepoParams();
  const suggestions = useSuggestions(owner, repo, pr, Boolean(pr));
  const kept = pr && suggestions.data ? forPull(suggestions.data) : null;
  const narrow = (data: ReviewersResponse): ReviewersResponse =>
    kept
      ? { ...data, reviewers: data.reviewers.filter((r) => kept.logins.has(r.login.toLowerCase())) }
      : data;

  const pull = usePull(owner, repo, pr);
  // Refresh reads both again: the ranking, and for a pull request its code owners and who was asked.
  const client = useQueryClient();
  const [refreshingOwners, setRefreshingOwners] = useState(false);
  const refresh = async () => {
    if (!pr) return query.refresh();
    setRefreshingOwners(true);
    try {
      await Promise.all([
        query.refresh(),
        api<SuggestionsResponse>(`/repos/${owner}/${repo}/pull/${pr}/reviewers?refresh=1`).then((fresh) =>
          client.setQueryData(['pull-reviewers', owner.toLowerCase(), repo.toLowerCase(), pr], fresh),
        ),
      ]);
    } finally {
      setRefreshingOwners(false);
    }
  };

  return (
    <>
      {pr ? (
        // For one pull request: its own title, numbers and way back, so it can't pass for the whole repository's.
        <PageHeader
          title={`Reviewers for #${pr}`}
          icon={<IconUserSearch size={26} stroke={1.6} />}
          description={
            <>
              <Anchor component={Link} to={`/r/${owner}/${repo}/pull/${pr}`} c="dimmed" inherit>
                {pull.data?.title ?? `Pull request #${pr}`}
              </Anchor>
              {/* On a phone, the way back to everyone is here, for the title's room. */}
              <Anchor component={Link} to="?" inherit display="block" mt={4} hiddenFrom="sm">
                All reviewers
              </Anchor>
            </>
          }
          stats={suggestions.data ? <PullStatsRow data={suggestions.data} /> : undefined}
          actions={
            <Box visibleFrom="sm">
              <Button
                component={Link}
                to="?"
                variant="default"
                leftSection={<IconUsers size={16} stroke={1.7} />}
              >
                All reviewers
              </Button>
            </Box>
          }
          onRefresh={refresh}
          refreshing={query.refreshing || refreshingOwners}
        />
      ) : (
        <PageHeader
          title="Reviewers"
          icon={<IconUserCheck size={26} stroke={1.6} />}
          description="Who reviews pull requests here, and how: to know whom to ask for a review. From an open pull request, Find reviewers suggests who fits it best."
          stats={query.data ? <ReviewerStatsRow data={query.data} /> : undefined}
          onRefresh={query.refresh}
          refreshing={query.refreshing}
        />
      )}
      <QueryView query={query}>
        {(data) => (
          <>
            {pr && <PullContext data={suggestions.data} reviewers={data} />}
            <Scope data={data} months={months} />
            <SectionHeader
              title={measure.label}
              caption={
                <>
                  {`${measure.caption}${measure.value === 'most' ? '' : `. People with ${ENOUGH} reviews or more`}`}
                  <Explain>
                    A review is a teammate reading a pull request before it&apos;s merged, to approve it, ask
                    for changes or comment. Fast, regular reviewers keep work moving; thorough ones catch more
                    problems.
                  </Explain>
                </>
              }
              right={<SegmentedControl size="xs" value={months} onChange={setMonths} data={PERIODS} />}
            />
            {/* Every measure at a glance where there's room; a menu where five wouldn't fit. */}
            <SegmentedControl
              visibleFrom="lg"
              fullWidth
              mb="md"
              value={measure.value}
              onChange={setMeasureValue}
              data={MEASURES.map((m) => ({ value: m.value, label: m.label }))}
            />
            <Select
              hiddenFrom="lg"
              aria-label="Rank reviewers by"
              mb="md"
              allowDeselect={false}
              value={measure.value}
              onChange={(v) => v && setMeasureValue(v)}
              data={MEASURES.map((m) => ({ value: m.value, label: m.label }))}
            />
            {pr && !kept ? (
              // Not the whole repository's list in the meantime: it would pass for the pull request's.
              <NoData>
                {suggestions.error
                  ? "Couldn't find its code owners. Refresh to try again."
                  : 'Finding its code owners…'}
              </NoData>
            ) : (
              <Ranking data={narrow(data)} measure={measure} marks={kept?.marks} />
            )}
          </>
        )}
      </QueryView>
    </>
  );
}
