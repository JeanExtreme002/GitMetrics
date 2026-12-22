import { Anchor, Avatar, Badge, Box, Button, Grid, Group, Text } from '@mantine/core';
import { MarkGithubIcon } from '@primer/octicons-react';
import {
  IconArrowUp,
  IconArrowUpRight,
  IconCircleCheck,
  IconClockHour4,
  IconInfoCircle,
  IconMessage,
  IconMessageQuestion,
  IconMessages,
} from '@tabler/icons-react';
import { useState, type ReactNode } from 'react';
import type { DiscussionItem, DiscussionsResponse, PersonCount } from '../../../shared/types';
import { MonthlyChart } from '../../components/monthly';
import { Explain } from '../../components/repo';
import {
  Counter,
  Counters,
  EmptyState,
  NoData,
  PageHeader,
  PersonAnchor,
  QueryView,
  SectionHeader,
  ViewSwitch,
} from '../../components/ui';
import { hours, num, percent, relative, sampleScope } from '../../lib/format';
import { useRepoParams, useSection } from '../../lib/queries';
import { semantic } from '../../theme';

/*
 * A repository's Discussions: how many, how many questions get an answer and how fast, by GitHub's
 * own counts; its categories, who answers, and what's waiting, over its latest discussions.
 */

/** Of the questions (in categories that take an answer), the share answered. */
const answeredShare = (data: DiscussionsResponse) => {
  const questions = data.answered + data.unanswered;
  return questions ? data.answered / questions : null;
};

function DiscussionStats({ data }: { data: DiscussionsResponse }) {
  const scope = sampleScope(data.sampleSize, data.total, 'discussions');
  // Each median is over those that got a reply or an answer: said, as the rest have none to count.
  const over = (n: number, what: string) => `over the ${num(n)} ${what} ${scope}`;
  return (
    <Counters>
      <Counter icon={IconMessages} value={num(data.total)} label="Discussions" hint="Every discussion" />
      <Counter
        icon={IconCircleCheck}
        value={percent(answeredShare(data))}
        label="Answered"
        hint="Share of the questions, in categories that take an answer, with one chosen, closed ones too"
      />
      <Counter
        icon={IconMessageQuestion}
        value={data.waiting === null ? '—' : num(data.waiting)}
        label="Unanswered"
        hint={
          data.waiting === null
            ? "GitHub search couldn't count them right now"
            : 'Open questions with no answer chosen yet'
        }
      />
      <Counter
        icon={IconMessage}
        value={hours(data.medianFirstReplyHours)}
        label="First reply"
        hint={`Median time until someone other than its author replies, ${over(data.replied, 'replied to')}`}
      />
      <Counter
        icon={IconClockHour4}
        value={hours(data.medianAnswerHours)}
        label="Time to answer"
        hint={`Median time until an answer is chosen, ${over(data.answeredInSample, 'answered')}`}
      />
    </Counters>
  );
}

/** A ranked row: its place, a name, a bar of its share, its count and share. */
function RankBars({
  rows,
  of,
  color,
}: {
  rows: { key: string; label: string; count: number; extra?: ReactNode }[];
  of: number;
  color: string;
}) {
  const max = Math.max(1, ...rows.map((r) => r.count));
  return (
    <div className="rank-list lines-between">
      {rows.map((r, i) => (
        <Box key={r.key} className="rank-row">
          <Text size="xs" c="dimmed" className="tabular rank-pos">
            {String(i + 1).padStart(2, '0')}
          </Text>
          <Group gap={8} wrap="nowrap" miw={0}>
            <Text size="sm" fw={500} truncate>
              {r.label}
            </Text>
            {r.extra}
          </Group>
          <div className="rank-track">
            <div className="rank-fill" style={{ width: `${(r.count / max) * 100}%`, background: color }} />
          </div>
          <Text size="sm" fw={600} ta="right" className="tabular">
            {num(r.count)}
          </Text>
          <Text size="xs" c="dimmed" ta="right" className="tabular">
            {percent(of ? r.count / of : 0)}
          </Text>
        </Box>
      ))}
    </div>
  );
}

function Categories({ data }: { data: DiscussionsResponse }) {
  if (!data.categories.length) return <NoData>No discussions to sort.</NoData>;
  return (
    <RankBars
      of={data.sampleSize}
      color="var(--mantine-color-blue-5)"
      rows={data.categories.slice(0, 8).map((c) => ({
        key: c.name,
        label: c.name,
        count: c.count,
        extra: c.answerable && (
          <Badge size="xs" variant="light" color="gray" radius="sm" tt="none" style={{ flex: 'none' }}>
            Q&amp;A
          </Badge>
        ),
      }))}
    />
  );
}

function Answerers({ people, answered }: { people: PersonCount[]; answered: number }) {
  if (!people.length) return <NoData>No answers chosen among them yet.</NoData>;
  // The five who answer most; their shares are of every answer chosen, all of them counted.
  const top = people.slice(0, 5);
  const max = Math.max(1, ...top.map((p) => p.count));
  return (
    <div className="rank-list lines-between">
      {top.map((p, i) => (
        <PersonAnchor
          key={`${p.bot ? 'app' : 'person'}:${p.login}`}
          login={p.login}
          bot={p.bot}
          underline="never"
          c="inherit"
          className="rank-row"
        >
          <Text size="xs" c="dimmed" className="tabular rank-pos">
            {String(i + 1).padStart(2, '0')}
          </Text>
          <Group gap={8} wrap="nowrap" miw={0}>
            <Avatar src={p.avatarUrl} size={20} radius="xl" />
            <Text size="sm" fw={500} truncate>
              {p.login}
            </Text>
          </Group>
          <div className="rank-track">
            <div
              className="rank-fill"
              style={{ width: `${(p.count / max) * 100}%`, background: 'var(--mantine-color-green-6)' }}
            />
          </div>
          <Text size="sm" fw={600} ta="right" className="tabular">
            {num(p.count)}
          </Text>
          <Text size="xs" c="dimmed" ta="right" className="tabular">
            {percent(answered ? p.count / answered : 0)}
          </Text>
        </PersonAnchor>
      ))}
    </div>
  );
}

/** Discussions as hairline rows: author, title, its category and age, and a count on the right. */
function DiscussionList({
  items,
  empty,
  count,
}: {
  items: DiscussionItem[];
  empty: string;
  count: 'comments' | 'upvotes';
}) {
  if (!items.length) return <NoData>{empty}</NoData>;
  const Icon = count === 'upvotes' ? IconArrowUp : IconMessage;
  return (
    <div className="rank-list lines-between">
      {items.map((d) => (
        <Anchor
          key={d.number}
          href={d.url}
          target="_blank"
          underline="never"
          c="inherit"
          className="pull-row"
        >
          <Avatar src={d.avatarUrl} size={22} radius="xl" />
          <Box miw={0}>
            <Text size="sm" fw={500} truncate>
              {d.title}
            </Text>
            <Text size="xs" c="dimmed" truncate mt={2}>
              #{d.number}
              {d.author ? ` by ${d.author}` : ''} · {d.category} · opened {relative(d.createdAt)}
            </Text>
          </Box>
          <Group gap={4} c="dimmed" wrap="nowrap" className="tabular">
            <Icon size={14} />
            <Text size="xs">{num(count === 'upvotes' ? d.upvotes : d.comments)}</Text>
          </Group>
        </Anchor>
      ))}
    </div>
  );
}

/**
 * What deserves a look: the questions still unanswered, or what people upvote most, one at a time,
 * as Contributors and Pull requests switch their lists. Both came with the page.
 */
function WorthALook({ data }: { data: DiscussionsResponse }) {
  const [view, setView] = useState<'unanswered' | 'upvoted'>('unanswered');
  // The same caption for both, so the header is as wide whichever is shown, and the switch never
  // moves; each list's order shows in it (when each was opened, its upvotes).
  const items = view === 'unanswered' ? data.unansweredOldest : data.mostUpvoted;
  return (
    <>
      <SectionHeader
        title={view === 'unanswered' ? 'Unanswered questions' : 'Most upvoted'}
        caption="Open ones, across all of its discussions"
        right={
          <ViewSwitch
            label="List"
            value={view}
            onChange={setView}
            data={[
              { value: 'unanswered', label: 'Unanswered' },
              { value: 'upvoted', label: 'Most upvoted' },
            ]}
          />
        }
      />
      {items === null ? (
        <NoData>GitHub search couldn&apos;t list them right now. Try again in a minute.</NoData>
      ) : view === 'unanswered' ? (
        <DiscussionList
          key="unanswered"
          items={items}
          empty="Every question has an answer."
          count="comments"
        />
      ) : (
        <DiscussionList key="upvoted" items={items} empty="None upvoted yet." count="upvotes" />
      )}
    </>
  );
}

export function Discussions() {
  const query = useSection<DiscussionsResponse>('discussions');
  const { fullName } = useRepoParams();

  return (
    <>
      <PageHeader
        title="Discussions"
        icon={<IconMessages size={26} stroke={1.6} />}
        description="The questions and ideas people bring, and how fast they get an answer."
        stats={query.data?.total ? <DiscussionStats data={query.data} /> : undefined}
      />
      <QueryView query={query}>
        {(data) => {
          if (!data.enabled) {
            return (
              <EmptyState
                icon={<IconMessages size={28} stroke={1.5} />}
                title="Discussions aren't turned on"
                description="This repository doesn't use GitHub Discussions, where people ask questions and share ideas apart from its issues."
              />
            );
          }
          if (!data.total) {
            return (
              <EmptyState
                icon={<IconMessages size={28} stroke={1.5} />}
                title="No discussions yet"
                description="When someone starts one, how many come in and how fast they get answered show up here."
              />
            );
          }
          // Only the latest are read in full; say so when that isn't all of them.
          const limited = data.sampleSize < data.total;
          const scope = sampleScope(data.sampleSize, data.total, 'discussions');
          return (
            <>
              <MonthlyChart
                kind="discussion"
                title="Discussions per month"
                caption={
                  <>
                    Started in each month, and how many of those questions got an answer
                    <Explain>
                      Only questions, in categories that take an answer, can be answered: a month with many
                      started and few answered has questions still waiting.
                    </Explain>
                  </>
                }
                initial={data.monthly}
                series={[
                  { name: 'opened', label: 'Started', color: semantic.open },
                  { name: 'answered', label: 'Answered', color: semantic.merged },
                ]}
              />

              {limited && (
                <Group gap={8} wrap="nowrap" mt={36} c="dimmed" align="flex-start">
                  <IconInfoCircle size={16} stroke={1.7} style={{ flex: 'none', marginTop: 2 }} />
                  <Text size="sm">
                    This repository has {num(data.total)} discussions. To keep things fast, its categories,
                    who answers and how fast look at the {num(data.sampleSize)} most recent ones; the rest
                    covers all of them.
                  </Text>
                </Group>
              )}

              <Grid gap={48} mt={limited ? 28 : 44}>
                <Grid.Col span={{ base: 12, lg: 6 }}>
                  <SectionHeader title="By category" caption={`Where they're started, ${scope}`} />
                  <Categories data={data} />
                  <Box mt={44}>
                    <SectionHeader
                      title="Who answers"
                      caption={`Whose replies were chosen as the answer, ${scope}`}
                    />
                    <Answerers people={data.topAnswerers} answered={data.answeredInSample} />
                  </Box>
                </Grid.Col>
                <Grid.Col span={{ base: 12, lg: 6 }}>
                  <WorthALook data={data} />
                </Grid.Col>
              </Grid>

              <Group justify="center" mt="xl">
                <Button
                  component="a"
                  href={`https://github.com/${fullName}/discussions`}
                  target="_blank"
                  variant="subtle"
                  color="gray"
                  size="compact-sm"
                  leftSection={<MarkGithubIcon size={14} />}
                  rightSection={<IconArrowUpRight size={14} />}
                >
                  See all discussions on GitHub
                </Button>
              </Group>
            </>
          );
        }}
      </QueryView>
    </>
  );
}
