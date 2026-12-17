import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/server/app';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'gitmetrics-monitor-settings-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const raw = (push: boolean) => ({
  id: 1,
  name: 'app',
  full_name: 'acme/app',
  owner: { login: 'acme', avatar_url: 'https://avatars.example/acme' },
  description: null,
  private: false,
  fork: false,
  archived: false,
  stargazers_count: 0,
  forks_count: 0,
  watchers_count: 0,
  open_issues_count: 0,
  language: null,
  pushed_at: null,
  created_at: '2026-01-01T00:00:00Z',
  html_url: 'https://github.com/acme/app',
  default_branch: 'trunk',
  license: null,
  homepage: null,
  size: 1,
  permissions: { push },
});

function setup(push: boolean) {
  const asked: string[] = [];
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    asked.push(url.pathname);
    if (url.pathname === '/user')
      return Response.json({ login: 'octo', name: 'octo', avatar_url: '', html_url: '', followers: 0 });
    if (url.pathname === '/repos/acme/app') return Response.json(raw(push));
    return Response.json({ message: 'Not Found' }, { status: 404 });
  }) as typeof fetch;
  const app = createApp({ dataDir: dir, fetchImpl, ghToken: async () => 'gho_cli', collectTraffic: false });
  const send = (url: string, init: RequestInit = {}) =>
    app.request(url, { ...init, headers: { host: 'localhost:4280', 'x-gitmetrics': '1', ...init.headers } });
  return { send, asked };
}

describe("a monitored repository's choice, from Settings", () => {
  it('reads its default branch and whether traffic can be read, in one request, kept a while', async () => {
    const { send, asked } = setup(true);
    await send('/api/auth/gh', { method: 'POST' });
    const first = await send('/api/repos/acme/app/monitoring');
    expect(await first.json()).toEqual({
      fullName: 'acme/app',
      ownerAvatarUrl: 'https://avatars.example/acme',
      defaultBranch: 'trunk',
      canPush: true,
    });
    await send('/api/repos/acme/app/monitoring');
    expect(asked.filter((p) => p === '/repos/acme/app')).toHaveLength(1);
  });

  it('says traffic can’t be read without push access, and refuses what is no repository', async () => {
    const { send } = setup(false);
    await send('/api/auth/gh', { method: 'POST' });
    expect(await (await send('/api/repos/acme/app/monitoring')).json()).toMatchObject({ canPush: false });
    expect((await send('/api/repos/acme/nothing/monitoring')).status).toBe(404);
    expect((await send('/api/repos/acme/not%20a%20repo/monitoring')).status).toBe(400);
  });
});
