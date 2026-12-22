import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/server/app';
import { GitHubClient } from '../src/server/github';
import { getRepoSecurity } from '../src/server/metrics/security';

const API = 'https://api.github.com';

const dependabot = (n: number, severity: string, created: string, ecosystem = 'npm') => ({
  number: n,
  html_url: `https://github.com/acme/app/security/dependabot/${n}`,
  created_at: created,
  dependency: { package: { ecosystem, name: `pkg-${n}` }, manifest_path: 'package-lock.json' },
  security_advisory: { ghsa_id: `GHSA-${n}`, summary: `Problem ${n}`, severity },
  security_vulnerability: { severity, first_patched_version: n === 1 ? { identifier: '2.0.0' } : null },
});

type Answer = { status: number; body: unknown; link?: string };

/** GitHub answering each path as told, the GraphQL query with the permission given. */
function gitHub(answers: Record<string, Answer>, permission: string | null = 'ADMIN', policy = true) {
  const asked: string[] = [];
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    asked.push(url.pathname + url.search);
    if (url.pathname === '/user')
      return Response.json({ login: 'ana', name: 'Ana', avatar_url: '', html_url: '' });
    if (url.pathname === '/graphql') {
      // GraphQL's own budget spent, say.
      if (permission === null) return Response.json({ message: 'API rate limit exceeded' }, { status: 403 });
      return Response.json({
        data: {
          repository: {
            viewerPermission: permission,
            isSecurityPolicyEnabled: policy,
            securityPolicyUrl: 'https://github.com/acme/app/security/policy',
          },
        },
      });
    }
    const answer =
      answers[
        url.pathname + (url.searchParams.get('after') ? `?after=${url.searchParams.get('after')}` : '')
      ];
    if (!answer) return Response.json({ message: 'Not Found' }, { status: 404 });
    return Response.json(answer.body, {
      status: answer.status,
      headers: answer.link ? { link: answer.link } : undefined,
    });
  }) as typeof fetch;
  return { gh: new GitHubClient('gho_test', fetchImpl), asked, fetchImpl };
}

const none: Answer = { status: 200, body: [] };

describe("a list read by following GitHub's next links", () => {
  it('reads every page, and stops where told, saying so', async () => {
    const page = (n: number, next?: string) => ({
      status: 200,
      body: [n],
      link: next ? `<${API}/things?after=${next}>; rel="next"` : undefined,
    });
    const { gh } = gitHub({
      '/things': page(1, 'b'),
      '/things?after=b': page(2, 'c'),
      '/things?after=c': page(3),
    });
    expect(await gh.follow<number>('/things')).toEqual({ items: [1, 2, 3], complete: true });
    expect(await gh.follow<number>('/things', {}, 2)).toEqual({ items: [1, 2], complete: false });
  });

  it('never follows a link away from GitHub, where the token would go', async () => {
    const { gh, asked } = gitHub({
      '/things': { status: 200, body: [1], link: '<https://elsewhere.example/things?after=b>; rel="next"' },
    });
    expect(await gh.follow<number>('/things')).toEqual({ items: [1], complete: false });
    expect(asked).toEqual(['/things?per_page=100']);
  });
});

describe("a repository's security", () => {
  it('reads each kind of alert, the most severe first, and never the secret itself', async () => {
    const { gh } = gitHub({
      '/repos/acme/app/dependabot/alerts': {
        status: 200,
        body: [
          dependabot(1, 'medium', '2026-01-02T00:00:00Z'),
          dependabot(2, 'critical', '2026-03-01T00:00:00Z', 'pip'),
          dependabot(3, 'medium', '2026-01-01T00:00:00Z'),
        ],
      },
      '/repos/acme/app/code-scanning/alerts': {
        status: 200,
        body: [
          {
            number: 5,
            html_url: 'https://github.com/acme/app/security/code-scanning/5',
            created_at: '2026-02-01T00:00:00Z',
            rule: { description: 'Unused variable', severity: 'note', security_severity_level: null },
            tool: { name: 'CodeQL' },
            most_recent_instance: { location: { path: 'src/a.ts' } },
          },
          {
            number: 6,
            html_url: 'https://github.com/acme/app/security/code-scanning/6',
            created_at: '2026-02-02T00:00:00Z',
            rule: { description: 'SQL injection', severity: 'error', security_severity_level: 'high' },
            tool: { name: 'CodeQL' },
          },
        ],
      },
      '/repos/acme/app/secret-scanning/alerts': {
        status: 200,
        body: [
          {
            number: 9,
            html_url: 'https://github.com/acme/app/security/secret-scanning/9',
            created_at: '2026-02-03T00:00:00Z',
            secret_type: 'github_personal_access_token',
            secret_type_display_name: 'GitHub Personal Access Token',
            secret: 'ghp_this-must-never-be-passed-on',
            validity: 'active',
            publicly_leaked: true,
          },
        ],
      },
    });
    const security = await getRepoSecurity(gh, 'acme', 'app');
    expect(security.policy).toEqual({ url: 'https://github.com/acme/app/security/policy' });
    expect(security.dependabot).toMatchObject({ status: 'read', complete: true });
    const alerts = security.dependabot.status === 'read' ? security.dependabot.alerts : [];
    // Critical first; then the moderate ones (GitHub's medium), the oldest first.
    expect(alerts.map((a) => [a.number, a.severity, a.ecosystem])).toEqual([
      [2, 'critical', 'PIP'],
      [3, 'moderate', 'NPM'],
      [1, 'moderate', 'NPM'],
    ]);
    expect(alerts[2]).toMatchObject({ fixedIn: '2.0.0', manifest: 'package-lock.json', advisory: 'GHSA-1' });
    expect(security.dependabotDetails?.ecosystems).toEqual([
      { name: 'NPM', alerts: 2 },
      { name: 'PIP', alerts: 1 },
    ]);
    expect(
      security.codeScanning.status === 'read' && security.codeScanning.alerts.map((a) => a.severity),
    ).toEqual(['high', 'note']);
    expect(security.secretScanning).toEqual({
      status: 'read',
      complete: true,
      alerts: [
        {
          number: 9,
          url: 'https://github.com/acme/app/security/secret-scanning/9',
          type: 'GitHub Personal Access Token',
          validity: 'active',
          leaked: true,
          createdAt: '2026-02-03T00:00:00Z',
        },
      ],
    });
    expect(JSON.stringify(security)).not.toContain('ghp_');
  });

  it("says which are turned off, for an admin, and which aren't shown, for anyone else", async () => {
    const off = gitHub({
      '/repos/acme/app/dependabot/alerts': {
        status: 403,
        body: { message: 'Dependabot alerts are disabled for this repository.' },
      },
      '/repos/acme/app/code-scanning/alerts': { status: 404, body: { message: 'no analysis found' } },
    });
    expect(await getRepoSecurity(off.gh, 'acme', 'app')).toMatchObject({
      dependabot: { status: 'off' },
      dependabotDetails: null,
      codeScanning: { status: 'off' },
      secretScanning: { status: 'off' },
    });

    const reader = gitHub(
      {
        '/repos/acme/app/dependabot/alerts': {
          status: 403,
          body: { message: 'You are not authorized to perform this operation.' },
        },
        '/repos/acme/app/code-scanning/alerts': {
          status: 403,
          body: { message: 'You are not authorized to read code scanning alerts.' },
        },
      },
      'READ',
      false,
    );
    expect(await getRepoSecurity(reader.gh, 'acme', 'app')).toMatchObject({
      policy: { url: null },
      dependabot: { status: 'hidden' },
      codeScanning: { status: 'hidden' },
      secretScanning: { status: 'hidden' },
    });
  });

  it('shows the alerts when only its policy and your permission could not be read', async () => {
    const { gh } = gitHub(
      {
        '/repos/acme/app/dependabot/alerts': {
          status: 200,
          body: [dependabot(1, 'high', '2026-01-02T00:00:00Z')],
        },
        '/repos/acme/app/code-scanning/alerts': none,
      },
      null,
    );
    expect(await getRepoSecurity(gh, 'acme', 'app')).toMatchObject({
      policy: null,
      dependabot: { status: 'read', alerts: [{ number: 1 }] },
      codeScanning: { status: 'read', alerts: [] },
      // A 404 with no permission to go by: said as kept from you, not as turned off.
      secretScanning: { status: 'hidden' },
    });
  });

  it('fails as a whole when GitHub fails, rather than saying none', async () => {
    const { gh } = gitHub({
      '/repos/acme/app/dependabot/alerts': { status: 502, body: { message: 'Bad Gateway' } },
      '/repos/acme/app/code-scanning/alerts': none,
      '/repos/acme/app/secret-scanning/alerts': none,
    });
    await expect(getRepoSecurity(gh, 'acme', 'app')).rejects.toMatchObject({ status: 502 });
  });
});

describe("a repository's security, asked of the app", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'gitmetrics-repo-security-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('is its own section, read once for ten minutes', async () => {
    const { fetchImpl, asked } = gitHub({
      '/repos/acme/app/dependabot/alerts': none,
      '/repos/acme/app/code-scanning/alerts': none,
      '/repos/acme/app/secret-scanning/alerts': none,
    });
    const app = createApp({ dataDir: dir, fetchImpl, collectTraffic: false });
    const send = (url: string, init: RequestInit = {}) =>
      app.request(url, {
        ...init,
        headers: { host: 'localhost:4280', 'x-gitmetrics': '1', 'content-type': 'application/json' },
      });
    await send('/api/auth/token', { method: 'POST', body: JSON.stringify({ token: 'gho_ana' }) });
    const response = await send('/api/repos/acme/app/security');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ dependabot: { status: 'read', alerts: [] } });
    await send('/api/repos/acme/app/security');
    expect(asked.filter((p) => p.startsWith('/repos/acme/app/dependabot'))).toHaveLength(1);
  });
});
