import { Box, Grid, Group, SimpleGrid, Text } from '@mantine/core';
import {
  SEVERITIES,
  type AlertDetailsResponse,
  type Severity,
  type SeverityCounts,
} from '../../shared/types';
import { num, percent, relative } from '../lib/format';
import { LanguagesDonut, SectionTitle } from './overview';

/*
 * What an organization's and a repository's Security pages show alike: alerts by severity, how
 * long they've been open, and where the vulnerable packages come from.
 */

export const cssColor = (color: string) => `var(--mantine-color-${color.replace('.', '-')})`;

export const SEVERITY: Record<Severity, { label: string; color: string }> = {
  critical: { label: 'Critical', color: 'red.8' },
  high: { label: 'High', color: 'orange.6' },
  moderate: { label: 'Moderate', color: 'yellow.5' },
  low: { label: 'Low', color: 'gray.5' },
};

/** A bar split by severity, each part as long as its share. */
export function SeverityBar({ severity, className }: { severity: SeverityCounts; className: string }) {
  return (
    <div className={className}>
      {SEVERITIES.filter((key) => severity[key] > 0).map((key) => (
        <span key={key} style={{ flexGrow: severity[key], background: cssColor(SEVERITY[key].color) }} />
      ))}
    </div>
  );
}

const ECOSYSTEMS: Record<string, string> = {
  NPM: 'npm',
  PIP: 'pip',
  MAVEN: 'Maven',
  NUGET: 'NuGet',
  RUBYGEMS: 'RubyGems',
  COMPOSER: 'Composer',
  GO: 'Go',
  RUST: 'Rust',
  ERLANG: 'Erlang',
  ACTIONS: 'Actions',
  PUB: 'Pub',
  SWIFT: 'Swift',
};
export const ecosystem = (name: string) => ECOSYSTEMS[name] ?? name.charAt(0) + name.slice(1).toLowerCase();

const ALERT_AGE: {
  key: keyof NonNullable<AlertDetailsResponse['details']>['age'];
  label: string;
  color: string;
}[] = [
  { key: 'month', label: 'Under a month', color: 'teal.5' },
  { key: 'quarter', label: '1–3 months', color: 'yellow.5' },
  { key: 'year', label: '3–12 months', color: 'orange.5' },
  { key: 'older', label: 'Over a year', color: 'red.6' },
];

/** Counts over time spans, in time order: a column each, its count just above it. */
export function Columns({
  items,
  label,
}: {
  items: { key: string; label: string; value: number; color: string }[];
  label: string;
}) {
  const total = items.reduce((sum, c) => sum + c.value, 0);
  const max = Math.max(1, ...items.map((c) => c.value));
  return (
    <div
      className="age-columns"
      style={{ gridTemplateColumns: `repeat(${items.length}, 1fr)` }}
      role="img"
      aria-label={label}
    >
      {items.map((c) => (
        <div key={c.key} className="age-column">
          <div className="age-track">
            <Text size="sm" fw={600} className="tabular" mb={6}>
              {num(c.value)}
            </Text>
            <div
              className="age-fill"
              style={{ height: `${(c.value / max) * 130}px`, background: cssColor(c.color) }}
            />
          </div>
          <Text size="xs" c="dimmed" mt={8} ta="center" lh={1.3}>
            {c.label}
            <br />
            {total ? percent(c.value / total) : '0%'}
          </Text>
        </div>
      ))}
    </div>
  );
}

const ECOSYSTEM_COLORS = ['red.5', 'blue.5', 'teal.5', 'grape.4', 'yellow.5'];

/** How long the alerts have been open, in time order, and where they come from. */
export function AlertAgeAndEcosystems({
  details,
  oneRepository = false,
}: {
  details: NonNullable<AlertDetailsResponse['details']>;
  /** On a repository's own page: the oldest critical alert is in it, so it isn't named. */
  oneRepository?: boolean;
}) {
  const names = details.ecosystems.map((e) => ecosystem(e.name));
  return (
    <Grid gap="md" mt={36}>
      <Grid.Col span={{ base: 12, md: 6 }} pr={{ md: 'xl' }}>
        <Box className="lines-between">
          <SectionTitle
            title="How long they've been open"
            caption={
              details.oldestCritical
                ? `The oldest critical one, in ${details.oldestCritical.package}${oneRepository ? '' : ` on ${details.oldestCritical.fullName.split('/')[1]}`}, was opened ${relative(details.oldestCritical.createdAt)}`
                : 'Since each alert was opened'
            }
          />
          <Columns
            label="Open alerts by how long they've been open"
            items={ALERT_AGE.map((a) => ({
              key: a.key,
              label: a.label,
              value: details.age[a.key],
              color: a.color,
            }))}
          />
        </Box>
      </Grid.Col>
      <Grid.Col span={{ base: 12, md: 6 }} pl={{ md: 'xl' }} className="split-col">
        <Box className="lines-between">
          <LanguagesDonut
            title="By ecosystem"
            caption="Where the vulnerable packages come from"
            counts={details.ecosystems.map((e) => [ecosystem(e.name), e.alerts])}
            colorOf={(name) => cssColor(ECOSYSTEM_COLORS[names.indexOf(name) % ECOSYSTEM_COLORS.length]!)}
            unit="alerts"
          />
        </Box>
      </Grid.Col>
    </Grid>
  );
}

/** The open alerts by severity: one bar, and each severity's count and share of `open`. */
export function SeverityBreakdown({ severity, open }: { severity: SeverityCounts; open: number }) {
  return (
    <Box mt={36}>
      <Text fw={600} size="sm" mb="xs">
        By severity
      </Text>
      <SeverityBar severity={severity} className="severity-split" />
      <SimpleGrid cols={4} spacing="md" mt="md">
        {SEVERITIES.map((key) => (
          <Box key={key}>
            <Group gap={7} wrap="nowrap">
              <span className="lang-dot" style={{ background: cssColor(SEVERITY[key].color), margin: 0 }} />
              <Text size="xs" c="dimmed" truncate>
                {SEVERITY[key].label}
              </Text>
            </Group>
            <Group gap={8} align="baseline" mt={6} wrap="nowrap">
              <Text fz={22} fw={650} lh={1} className="tabular">
                {num(severity[key])}
              </Text>
              <Text size="xs" c="dimmed" className="tabular" visibleFrom="xs">
                {percent(open ? severity[key] / open : 0)}
              </Text>
            </Group>
          </Box>
        ))}
      </SimpleGrid>
    </Box>
  );
}
