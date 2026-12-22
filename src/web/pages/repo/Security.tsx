import { Anchor, Badge, Box, Group, Text } from '@mantine/core';
import {
  IconCode,
  IconKey,
  IconLock,
  IconPackage,
  IconShieldCheck,
  IconShieldOff,
} from '@tabler/icons-react';
import type { ReactNode } from 'react';
import {
  type AlertsRead,
  type CodeScanningAlert,
  type DependabotAlert,
  type RepoSecurityResponse,
  type SecretAlert,
  type SeverityCounts,
} from '../../../shared/types';
import {
  AlertAgeAndEcosystems,
  cssColor,
  ecosystem,
  SEVERITY,
  SeverityBreakdown,
} from '../../components/security';
import { Counter, Counters, PageHeader, QueryView, ShowMore, useShowMore } from '../../components/ui';
import { SectionTitle } from '../../components/overview';
import { num, relative } from '../../lib/format';
import { useSection } from '../../lib/queries';

/*
 * A repository's Security page: its open Dependabot, code scanning and secret scanning alerts, each
 * on its own, saying when GitHub keeps it from you or it's turned off; and its security policy.
 */

const FIRST = 8;
const PAGE = 20;

/** How code scanning rates an alert: a security severity, or the rule's own level. */
const CODE_LEVEL: Record<CodeScanningAlert['severity'], { label: string; color: string }> = {
  critical: { label: 'Critical', color: 'red.8' },
  high: { label: 'High', color: 'orange.6' },
  medium: { label: 'Medium', color: 'yellow.5' },
  low: { label: 'Low', color: 'gray.5' },
  error: { label: 'Error', color: 'red.6' },
  warning: { label: 'Warning', color: 'yellow.5' },
  note: { label: 'Note', color: 'gray.5' },
};

const open = <T,>(read: AlertsRead<T>) => (read.status === 'read' ? read.alerts.length : null);

/** A header count: how many are open, or a dash where they can't be read. */
const countOf = <T,>(read: AlertsRead<T>) => {
  const n = open(read);
  return n === null ? '—' : read.status === 'read' && !read.complete ? `${num(n)}+` : num(n);
};

function Stats({ data }: { data: RepoSecurityResponse }) {
  const why = (read: AlertsRead<unknown>, what: string) =>
    read.status === 'hidden'
      ? `GitHub doesn't show you its ${what}`
      : read.status === 'off'
        ? `Its ${what} are turned off, or not set up`
        : `Its open ${what}`;
  return (
    <Counters>
      <Counter
        icon={IconPackage}
        value={countOf(data.dependabot)}
        label="Dependabot"
        hint={why(data.dependabot, 'Dependabot alerts')}
      />
      <Counter
        icon={IconCode}
        value={countOf(data.codeScanning)}
        label="Code scanning"
        hint={why(data.codeScanning, 'code scanning alerts')}
      />
      <Counter
        icon={IconKey}
        value={countOf(data.secretScanning)}
        label="Secrets"
        hint={why(data.secretScanning, 'secret scanning alerts')}
      />
    </Counters>
  );
}

/** Where a kind of alert can't be read: why, in a quiet line with a lock. */
function Unread({ children, off = false }: { children: ReactNode; off?: boolean }) {
  const Icon = off ? IconShieldOff : IconLock;
  return (
    <Group gap="sm" wrap="nowrap" align="flex-start">
      <Icon
        size={18}
        stroke={1.6}
        color="var(--mantine-color-dimmed)"
        style={{ flex: 'none', marginTop: 2 }}
      />
      <Text size="sm" c="dimmed">
        {children}
      </Text>
    </Group>
  );
}

function NoneOpen({ children }: { children: ReactNode }) {
  return (
    <Group gap="sm" wrap="nowrap">
      <IconShieldCheck size={22} stroke={1.6} color={cssColor('teal.5')} />
      <Text size="sm">{children}</Text>
    </Group>
  );
}

/** An alert as a hairline row: its severity as a dot, what it is, where, and how long it's open. */
function AlertRow({
  url,
  color,
  level,
  title,
  detail,
  badges,
  createdAt,
}: {
  url: string;
  color: string;
  level: string;
  title: string;
  detail: string;
  badges?: ReactNode;
  createdAt: string;
}) {
  return (
    <Anchor href={url} target="_blank" rel="noreferrer" underline="never" c="inherit" className="pull-row">
      <span
        className="lang-dot"
        title={level}
        style={{ background: cssColor(color), margin: '0 auto', width: 10, height: 10 }}
      />
      <Box miw={0}>
        <Group gap={8} wrap="nowrap" miw={0}>
          <Text size="sm" fw={500} truncate>
            {title}
          </Text>
          {badges}
        </Group>
        <Text size="xs" c="dimmed" truncate>
          {level} · {detail}
        </Text>
      </Box>
      <Text size="xs" c="dimmed" style={{ whiteSpace: 'nowrap' }}>
        {relative(createdAt)}
      </Text>
    </Anchor>
  );
}

/** A list of alerts, its first rows and more on asking, and a word when only part was read. */
function AlertList<T>({
  alerts,
  complete,
  noun,
  row,
}: {
  alerts: T[];
  complete: boolean;
  noun: string;
  row: (alert: T) => ReactNode;
}) {
  const more = useShowMore(alerts.length, FIRST, PAGE);
  return (
    <>
      <div className="rank-list lines-between">{alerts.slice(0, more.shown).map(row)}</div>
      <ShowMore {...more} noun={noun} />
      {!complete && (
        <Text size="xs" c="dimmed" mt="xs">
          Showing the first {num(alerts.length)}: there are more open on GitHub.
        </Text>
      )}
    </>
  );
}

function Dependabot({ data }: { data: RepoSecurityResponse }) {
  const read = data.dependabot;
  const header = (
    <SectionTitle title="Dependabot alerts" caption="Packages it depends on with a known vulnerability" />
  );
  if (read.status !== 'read') {
    return (
      <Box>
        {header}
        {read.status === 'hidden' ? (
          <Unread>
            GitHub doesn&apos;t show you this repository&apos;s Dependabot alerts. It shows them to people who
            can write to it, with a sign-in allowed to read them, and not on archived repositories.
          </Unread>
        ) : (
          <Unread off>Dependabot alerts are turned off for this repository.</Unread>
        )}
      </Box>
    );
  }
  if (!read.alerts.length) {
    return (
      <Box>
        {header}
        <NoneOpen>No open Dependabot alerts.</NoneOpen>
      </Box>
    );
  }
  const severity = read.alerts.reduce<SeverityCounts>(
    (counts, a) => ({ ...counts, [a.severity]: counts[a.severity] + 1 }),
    { critical: 0, high: 0, moderate: 0, low: 0 },
  );
  return (
    <Box>
      {header}
      {/* As on an organization's page: what they come to, then each one. */}
      {read.complete && <SeverityBreakdown severity={severity} open={read.alerts.length} />}
      {data.dependabotDetails && <AlertAgeAndEcosystems details={data.dependabotDetails} oneRepository />}
      <Box mt={read.complete ? 40 : 0}>
        <SectionTitle title="Open alerts" caption="The most severe first, each opening on GitHub" />
        <AlertList<DependabotAlert>
          alerts={read.alerts}
          complete={read.complete}
          noun="alerts"
          row={(a) => (
            <AlertRow
              key={a.number}
              url={a.url}
              color={SEVERITY[a.severity].color}
              level={SEVERITY[a.severity].label}
              title={`${a.package} · ${ecosystem(a.ecosystem)}`}
              detail={[a.summary, a.fixedIn && `fixed in ${a.fixedIn}`, a.manifest]
                .filter(Boolean)
                .join(' · ')}
              createdAt={a.createdAt}
            />
          )}
        />
      </Box>
    </Box>
  );
}

function CodeScanning({ read }: { read: AlertsRead<CodeScanningAlert> }) {
  const header = (
    <SectionTitle
      title="Code scanning"
      caption="Problems a tool such as CodeQL found in its code, the most severe first"
    />
  );
  return (
    <Box>
      {header}
      {read.status === 'hidden' ? (
        <Unread>
          GitHub doesn&apos;t show you this repository&apos;s code scanning alerts. It shows them to people
          who can write to it, with a sign-in allowed to read them.
        </Unread>
      ) : read.status === 'off' ? (
        <Unread off>
          Code scanning isn&apos;t set up here: no tool has analysed its code. CodeQL can be turned on from
          the repository&apos;s Security tab on GitHub.
        </Unread>
      ) : !read.alerts.length ? (
        <NoneOpen>No open code scanning alerts.</NoneOpen>
      ) : (
        <AlertList<CodeScanningAlert>
          alerts={read.alerts}
          complete={read.complete}
          noun="alerts"
          row={(a) => (
            <AlertRow
              key={a.number}
              url={a.url}
              color={CODE_LEVEL[a.severity].color}
              level={CODE_LEVEL[a.severity].label}
              title={a.rule}
              detail={[a.tool, a.path].filter(Boolean).join(' · ')}
              createdAt={a.createdAt}
            />
          )}
        />
      )}
    </Box>
  );
}

function Secrets({ read }: { read: AlertsRead<SecretAlert> }) {
  const header = (
    <SectionTitle
      title="Secret scanning"
      caption="Credentials found in its code, those open the longest first"
    />
  );
  return (
    <Box>
      {header}
      {read.status === 'hidden' ? (
        <Unread>
          GitHub doesn&apos;t show you this repository&apos;s secret scanning alerts. It shows them to its
          admins, where it scans it.
        </Unread>
      ) : read.status === 'off' ? (
        <Unread off>Secret scanning is turned off for this repository.</Unread>
      ) : !read.alerts.length ? (
        <NoneOpen>No open secret scanning alerts.</NoneOpen>
      ) : (
        <AlertList<SecretAlert>
          alerts={read.alerts}
          complete={read.complete}
          noun="alerts"
          row={(a) => (
            <AlertRow
              key={a.number}
              url={a.url}
              color={a.validity === 'active' || a.leaked ? 'red.6' : 'orange.5'}
              level={
                a.validity === 'active'
                  ? 'Still works'
                  : a.validity === 'inactive'
                    ? 'No longer works'
                    : 'Not checked'
              }
              title={a.type}
              detail={`#${a.number}`}
              badges={
                a.leaked && (
                  <Badge size="xs" variant="light" color="red" radius="sm" tt="none" style={{ flex: 'none' }}>
                    Leaked publicly
                  </Badge>
                )
              }
              createdAt={a.createdAt}
            />
          )}
        />
      )}
    </Box>
  );
}

function Policy({ policy }: { policy: RepoSecurityResponse['policy'] }) {
  const url = policy?.url;
  return (
    <Box>
      <SectionTitle title="Security policy" caption="How to report a vulnerability in it" />
      {!policy ? (
        <Text size="sm" c="dimmed">
          Couldn&apos;t read whether it has one. Refresh the page to try again.
        </Text>
      ) : url ? (
        <Group gap="sm" wrap="nowrap">
          <IconShieldCheck size={22} stroke={1.6} color={cssColor('teal.5')} />
          <Text size="sm">
            It has one:{' '}
            <Anchor href={url} target="_blank" rel="noreferrer">
              read its security policy
            </Anchor>
            .
          </Text>
        </Group>
      ) : (
        <Unread off>
          It has none: a SECURITY.md would tell people how to report a vulnerability privately, rather than in
          a public issue.
        </Unread>
      )}
    </Box>
  );
}

export function RepoSecurity() {
  const query = useSection<RepoSecurityResponse>('security');
  return (
    <>
      <PageHeader
        title="Security"
        icon={<IconShieldCheck size={26} stroke={1.6} />}
        description="What GitHub found in this repository: vulnerable dependencies, problems in its code and leaked secrets."
        stats={query.data ? <Stats data={query.data} /> : undefined}
      />
      <QueryView query={query}>
        {(data) => (
          <Box className="security-sections">
            <Dependabot data={data} />
            <CodeScanning read={data.codeScanning} />
            <Secrets read={data.secretScanning} />
            <Policy policy={data.policy} />
          </Box>
        )}
      </QueryView>
    </>
  );
}
