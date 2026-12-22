import {
  SEVERITIES,
  type AlertsRead,
  type CodeScanningAlert,
  type DependabotAlert,
  type RepoSecurityResponse,
  type SecretAlert,
  type Severity,
} from '../../shared/types.js';
import { GitHubError, type GitHubClient } from '../github.js';
import { buildAlertDetails } from './organizations.js';

/*
 * A repository's Security page: its open Dependabot, code scanning and secret scanning alerts, and
 * its security policy. Each kind is read through REST, which says when you can't see it (GraphQL
 * counts Dependabot's alerts as none for anyone who can't write to the repository), and each says
 * so on its own: one kept from you or turned off doesn't hide the others.
 */

/** Alerts read of each kind, at most: ten pages of a hundred. */
const MAX_PAGES = 10;

interface RawDependabot {
  number: number;
  html_url: string;
  created_at: string;
  dependency: { package: { ecosystem: string; name: string }; manifest_path: string | null };
  security_advisory: { ghsa_id: string | null; summary: string; severity: string };
  security_vulnerability: { severity: string; first_patched_version: { identifier: string } | null } | null;
}

interface RawCodeScanning {
  number: number;
  html_url: string;
  created_at: string;
  rule: {
    description?: string;
    name?: string;
    severity?: string | null;
    security_severity_level?: string | null;
  };
  tool: { name: string };
  most_recent_instance?: { location?: { path?: string } };
}

interface RawSecret {
  number: number;
  html_url: string;
  created_at: string;
  secret_type_display_name?: string;
  secret_type: string;
  validity?: string;
  publicly_leaked?: boolean;
}

const isSeverity = (value: string): value is Severity => SEVERITIES.some((s) => s === value);

/** Dependabot's REST says medium where its GraphQL, and the rest of the app, say moderate. */
const severityOf = (value: string | null | undefined): Severity => {
  const lower = (value ?? '').toLowerCase();
  const name = lower === 'medium' ? 'moderate' : lower;
  return isSeverity(name) ? name : 'low';
};

const CODE_LEVELS = ['critical', 'high', 'medium', 'low', 'error', 'warning', 'note'] as const;
const isCodeLevel = (value: string): value is CodeScanningAlert['severity'] =>
  CODE_LEVELS.some((l) => l === value);

const RANK: Record<string, number> = {
  critical: 0,
  high: 1,
  moderate: 2,
  medium: 2,
  error: 2,
  low: 3,
  warning: 3,
  note: 4,
};
/** The most severe first, then those open the longest. */
const bySeverity = <T extends { severity: string; createdAt: string }>(a: T, b: T) =>
  (RANK[a.severity] ?? 5) - (RANK[b.severity] ?? 5) || a.createdAt.localeCompare(b.createdAt);

/**
 * One kind of alert, read whole or as far as can be read; or why it can't be: `off` when GitHub says
 * it isn't set up or is turned off, `hidden` when it keeps it from you.
 */
async function readKind<Raw, T>(
  gh: GitHubClient,
  path: string,
  map: (raw: Raw) => T,
  why: (error: GitHubError) => 'off' | 'hidden' | null,
): Promise<AlertsRead<T>> {
  try {
    const { items, complete } = await gh.follow<Raw>(path, { state: 'open' }, MAX_PAGES);
    return { status: 'read', alerts: items.map(map), complete };
  } catch (error) {
    const status = error instanceof GitHubError ? why(error) : null;
    if (status) return { status };
    throw error;
  }
}

const POLICY = `
query ($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) { viewerPermission isSecurityPolicyEnabled securityPolicyUrl }
}`;

export async function getRepoSecurity(
  gh: GitHubClient,
  owner: string,
  name: string,
): Promise<RepoSecurityResponse> {
  const base = `/repos/${owner}/${name}`;
  // The policy, and your permission for what secret scanning won't say: a detail of the page, so its
  // failure (GraphQL's own budget spent, say) leaves them unknown rather than failing the alerts.
  const about = gh
    .graphql<{
      repository: {
        viewerPermission: string | null;
        isSecurityPolicyEnabled: boolean | null;
        securityPolicyUrl: string | null;
      } | null;
    }>(POLICY, { owner, name })
    .then((data) => data.repository)
    .catch(() => null);

  const [dependabot, codeScanning, secrets, info] = await Promise.all([
    readKind<RawDependabot, DependabotAlert>(
      gh,
      `${base}/dependabot/alerts`,
      (a) => ({
        number: a.number,
        url: a.html_url,
        severity: severityOf(a.security_vulnerability?.severity ?? a.security_advisory.severity),
        package: a.dependency.package.name,
        ecosystem: a.dependency.package.ecosystem.toUpperCase(),
        manifest: a.dependency.manifest_path || null,
        summary: a.security_advisory.summary,
        advisory: a.security_advisory.ghsa_id,
        fixedIn: a.security_vulnerability?.first_patched_version?.identifier ?? null,
        createdAt: a.created_at,
      }),
      // Turned off there, or shown only to those who can write to it.
      (e) =>
        e.status === 403 && /disabled/i.test(e.message)
          ? 'off'
          : e.status === 403 || e.status === 404
            ? 'hidden'
            : null,
    ),
    readKind<RawCodeScanning, CodeScanningAlert>(
      gh,
      `${base}/code-scanning/alerts`,
      (a) => {
        const level = (a.rule.security_severity_level ?? a.rule.severity ?? 'warning').toLowerCase();
        const severity = isCodeLevel(level) ? level : 'warning';
        return {
          number: a.number,
          url: a.html_url,
          severity,
          rule: a.rule.description || a.rule.name || 'Alert',
          tool: a.tool.name,
          path: a.most_recent_instance?.location?.path ?? null,
          createdAt: a.created_at,
        };
      },
      // Never analysed, or not available on it (Advanced Security off on a private one); or kept from you.
      (e) =>
        e.status === 404 || (e.status === 403 && /advanced security|not enabled|disabled/i.test(e.message))
          ? 'off'
          : e.status === 403
            ? 'hidden'
            : null,
    ),
    // The secret itself never taken: only its kind, and whether it still works or leaked.
    readKind<RawSecret, SecretAlert>(
      gh,
      `${base}/secret-scanning/alerts`,
      (a) => ({
        number: a.number,
        url: a.html_url,
        type: a.secret_type_display_name || a.secret_type,
        validity: a.validity === 'active' || a.validity === 'inactive' ? a.validity : 'unknown',
        leaked: Boolean(a.publicly_leaked),
        createdAt: a.created_at,
      }),
      // GitHub answers 404 both when it's off and when you may not see it: shown to admins, so for an
      // admin it's off, and for anyone else unknown, which is said as kept from them.
      () => null,
    ).catch(async (error): Promise<AlertsRead<SecretAlert>> => {
      if (!(error instanceof GitHubError) || (error.status !== 404 && error.status !== 403)) throw error;
      // Your permission unknown, it's said as kept from you, the safer of the two.
      const permission = (await about)?.viewerPermission;
      return { status: error.status === 404 && permission === 'ADMIN' ? 'off' : 'hidden' };
    }),
    about,
  ]);

  if (dependabot.status === 'read') dependabot.alerts.sort(bySeverity);
  if (codeScanning.status === 'read') codeScanning.alerts.sort(bySeverity);
  if (secrets.status === 'read') secrets.alerts.sort((a, b) => a.createdAt.localeCompare(b.createdAt));

  const repo = info;
  return {
    policy: repo ? { url: repo.isSecurityPolicyEnabled ? repo.securityPolicyUrl : null } : null,
    dependabot,
    dependabotDetails:
      dependabot.status === 'read' && dependabot.complete && dependabot.alerts.length
        ? buildAlertDetails(
            dependabot.alerts.map((a) => ({
              fullName: `${owner}/${name}`,
              createdAt: a.createdAt,
              severity: a.severity,
              package: a.package,
              ecosystem: a.ecosystem,
            })),
          )
        : null,
    codeScanning,
    secretScanning: secrets,
  };
}
