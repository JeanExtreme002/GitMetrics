#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import type { UpdateInfo } from '../shared/types.js';
import { createApp } from './app.js';
import { DEFAULT_PORT, launchCommand } from './launch.js';
import { defaultDataDir } from './store.js';
import {
  NO_UPDATE_CHECK,
  PACKAGE,
  RELAUNCHED,
  TAKE_OVER,
  installKind,
  isNewer,
  latestVersion,
  updateInfo,
} from './update.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const DEV_API_PORT = 4281;

function readVersion(): string {
  for (const candidate of ['../package.json', '../../package.json']) {
    const file = path.join(here, candidate);
    if (existsSync(file)) return (JSON.parse(readFileSync(file, 'utf8')) as { version: string }).version;
  }
  return 'unknown';
}

/**
 * The version this process runs, read once as it starts: `npm install -g` may replace package.json
 * while it runs, and it must not then take itself for the newer one.
 */
const RUNNING = readVersion();
const version = () => RUNNING;

const HELP = `
GitMetrics ${version()}
A local dashboard for your GitHub repositories.

Usage
  gitmetrics [options]

Options
  -p, --port <number>  Port to listen on (default: ${DEFAULT_PORT})
      --no-open        Do not open the browser automatically
  -v, --version        Print the version
  -h, --help           Show this message

Environment
  GITMETRICS_HOME       Where GitMetrics keeps its data (default: ~/.gitmetrics)
  GITMETRICS_CLIENT_ID  Your own GitHub OAuth App for "Sign in with GitHub", instead of GitMetrics' own
  GITMETRICS_NO_UPDATE_CHECK=1  Don't check npm for a newer version
`;

interface Args {
  port?: number;
  open: boolean;
  dev: boolean;
}

function parseArgs(argv: string[]): Args {
  const args: Args = { open: true, dev: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      console.log(HELP);
      process.exit(0);
    } else if (arg === '-v' || arg === '--version') {
      console.log(version());
      process.exit(0);
    } else if (arg === '-p' || arg === '--port') {
      const port = Number(argv[++i]);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        console.error('The port must be a number between 1 and 65535.');
        process.exit(1);
      }
      args.port = port;
    } else if (arg === '--no-open') {
      args.open = false;
    } else if (arg === '--dev') {
      args.dev = true;
    } else {
      console.error(`Unknown option: ${arg}\nRun "gitmetrics --help" to see the available options.`);
      process.exit(1);
    }
  }
  return args;
}

const isFree = (port: number) =>
  new Promise<boolean>((resolve) => {
    const probe = createServer()
      .once('error', () => resolve(false))
      .once('listening', () => probe.close(() => resolve(true)))
      .listen(port, '127.0.0.1');
  });

async function pickPort(preferred: number, strict: boolean): Promise<number> {
  for (let port = preferred; port < preferred + 20; port++) {
    if (await isFree(port)) return port;
    if (strict) break;
  }
  console.error(`Port ${preferred} is already in use. Try another one with --port.`);
  process.exit(1);
}

function openBrowser(url: string) {
  const [command, args] =
    process.platform === 'darwin'
      ? ['open', [url]]
      : process.platform === 'win32'
        ? ['cmd', ['/c', 'start', '', url]]
        : ['xdg-open', [url]];
  const child = spawn(command, args as string[], { stdio: 'ignore', detached: true });
  child.on('error', () => undefined);
  child.unref();
}

/**
 * Checks npm for a newer GitMetrics. Started through npx, it restarts into the newer version
 * right away (npx would otherwise keep running the copy it cached the first time); installed
 * with npm, it only reports the update, since reinstalling a global package may need admin
 * rights and Windows locks the running files.
 */
async function checkForUpdate(): Promise<UpdateInfo | undefined> {
  if (process.env[NO_UPDATE_CHECK] === '1') return undefined;
  const kind = installKind(fileURLToPath(import.meta.url));
  if (kind === 'source') return undefined;
  return updateInfo(version(), await latestVersion(defaultDataDir()), kind);
}

/**
 * Hands over to the newer version through npx; if that can't start, or fails (npx's registry, a
 * company mirror say, may not have it yet), runs this one instead. Stopped on purpose, or quit from
 * the app, it simply ends.
 */
function relaunch(args: Args, update: UpdateInfo, fallBackTo = () => start(args, update)) {
  console.log(`\n  Updating GitMetrics ${update.current} → ${update.latest}…`);
  const windows = process.platform === 'win32';
  // The arguments were validated by parseArgs, so they are safe to hand to the shell on Windows.
  const child = spawn(
    windows ? 'npx.cmd' : 'npx',
    ['--yes', `${PACKAGE}@${update.latest}`, ...process.argv.slice(2)],
    { stdio: 'inherit', shell: windows, env: { ...process.env, [RELAUNCHED]: '1' } },
  );
  let stopping = false;
  const forward = (signal: NodeJS.Signals) => () => {
    stopping = true;
    child.kill(signal);
  };
  const onInterrupt = forward('SIGINT');
  const onTerminate = forward('SIGTERM');
  process.on('SIGINT', onInterrupt);
  process.on('SIGTERM', onTerminate);
  let fellBack = false;
  const fallBack = () => {
    if (fellBack) return;
    fellBack = true;
    // This one runs now: Ctrl+C stops it again, as usual.
    process.off('SIGINT', onInterrupt);
    process.off('SIGTERM', onTerminate);
    console.log(`  Couldn't update, starting ${update.current} instead.`);
    void fallBackTo();
  };
  child.on('exit', (code) => {
    if (fellBack) return;
    if (code && !stopping) fallBack();
    else process.exit(code ?? 0);
  });
  child.on('error', fallBack);
}

/**
 * The version of the GitMetrics already answering on this port, or null when none does: a shortcut
 * clicked while it runs in the background should open it, not start a second one beside it.
 */
async function running(port: number): Promise<string | null> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/update`, {
      signal: AbortSignal.timeout(1500),
    });
    const body = (await response.json()) as { current?: unknown };
    return response.ok && typeof body.current === 'string' ? body.current : null;
  } catch {
    return null;
  }
}

/**
 * Takes the place of an older GitMetrics on this port: asks it to quit, as its Quit button does,
 * and waits for the port to be free. Whether it is.
 */
async function takeOver(port: number): Promise<boolean> {
  try {
    await fetch(`http://127.0.0.1:${port}/api/quit`, {
      method: 'POST',
      headers: { 'x-gitmetrics': '1' },
      signal: AbortSignal.timeout(3000),
    });
  } catch {
    // Already going, or gone.
  }
  // Not answering isn't enough: the port is only ours once it's actually free.
  for (let i = 0; i < 40; i++) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    if (await isFree(port)) return true;
  }
  return false;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  // The newer version, started to update the one already running here: it takes that one's place.
  const replacing = process.env[RELAUNCHED] === '1' || process.env[TAKE_OVER] === '1';
  const port = args.port ?? DEFAULT_PORT;
  // Whoever answers on the port, given or not: an older GitMetrics there is taken over, the same one
  // opened.
  const there = args.dev ? null : await running(port);
  if (there !== null) {
    if (replacing && isNewer(version(), there) && (await takeOver(port))) {
      console.log(`\n  Updated GitMetrics ${there} → ${version()}`);
      return start({ ...args, port }, await checkForUpdate());
    }
    // Clicked while an older one runs: its shortcut brings the newest in, which takes over. This one,
    // when it's already newer than the one running (npx fetched it, or a fresh install), takes over
    // itself, unless an even newer one is out, which then does.
    const update = replacing ? undefined : await checkForUpdate();
    const newest = update?.available && update.command?.startsWith('npx ') ? update.latest : null;
    if (!replacing && newest === null && isNewer(version(), there) && (await takeOver(port))) {
      console.log(`\n  Updated GitMetrics ${there} → ${version()}`);
      return start({ ...args, port }, update);
    }
    const url = `http://localhost:${port}`;
    if (update?.available && update.command?.startsWith('npx ') && update.latest !== there) {
      // If the newer one can't come in, the one running stays, opened as before: no second one.
      return relaunch(args, update, async () => {
        if (args.open) openBrowser(url);
      });
    }
    console.log(`\n  GitMetrics is already running at ${url}\n`);
    if (args.open) openBrowser(url);
    return;
  }
  const update = args.dev ? undefined : await checkForUpdate();
  const viaNpx = update?.command?.startsWith('npx ');
  if (update?.available && viaNpx && !replacing) relaunch(args, update);
  else await start(args, update);
}

/** How often a GitMetrics left running looks for a newer version: the registry is asked once an hour. */
const UPDATE_EVERY = 60 * 60_000;

/**
 * Starts the newer version in the background, on this one's port: once it's ready it asks this one
 * to quit and takes its place (main's take-over), so the page only waits and reloads. If it can't
 * start, this one simply keeps running.
 */
function restartInto(latest: string, port: number): Promise<boolean> {
  const windows = process.platform === 'win32';
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(
        windows ? 'npx.cmd' : 'npx',
        ['--yes', `${PACKAGE}@${latest}`, '--port', String(port), '--no-open'],
        {
          detached: true,
          stdio: 'ignore',
          shell: windows,
          windowsHide: true,
          env: { ...process.env, [RELAUNCHED]: '1', [TAKE_OVER]: '1' },
        },
      );
    } catch {
      return resolve(false);
    }
    // Whether it started is only known a moment later: npx missing, say, comes as an error event.
    child.once('spawn', () => {
      child.unref();
      resolve(true);
    });
    child.once('error', () => resolve(false));
  });
}

async function start(args: Args, initial: UpdateInfo | undefined) {
  const port = args.dev ? DEV_API_PORT : await pickPort(args.port ?? DEFAULT_PORT, args.port !== undefined);
  // Looked at again every hour: a GitMetrics left running for days still learns of a new version.
  let update = initial;
  if (!args.dev) {
    setInterval(() => {
      void checkForUpdate().then((fresh) => {
        if (fresh) update = fresh;
      });
    }, UPDATE_EVERY).unref();
  }
  const web = path.join(here, 'web');
  const cli = fileURLToPath(import.meta.url);
  const icon = path.join(web, 'icon-512.png');
  const app = createApp({
    webDir: args.dev ? null : web,
    // Its own version always told, checked or not: a newer one starting beside it reads it to take over.
    update: () => update ?? { current: version(), latest: null, available: false, command: null },
    restart: async () => Boolean(update?.latest && (await restartInto(update.latest, port))),
    // How to start this GitMetrics again: for its shortcut, and its start with the computer.
    ...(args.dev
      ? {}
      : {
          launch: {
            platform: process.platform,
            home: homedir(),
            command: launchCommand(installKind(cli), cli),
            icon: existsSync(icon) ? icon : null,
            env: process.env,
          },
        }),
    quit: () => process.exit(0),
    // The computer's own notifications. Built, the macOS helper sits beside the server; from the
    // source (npm run dev), it's wherever the last build put it, and the page is Vite's.
    notify: {
      platform: process.platform,
      icon:
        [icon, path.join(here, '..', 'web', 'public', 'icon-512.png')].find((file) => existsSync(file)) ??
        null,
      helper:
        [
          path.join(here, 'notifier', 'gitmetrics-notifier'),
          path.join(here, '..', '..', 'dist', 'notifier', 'gitmetrics-notifier'),
        ].find((file) => existsSync(file)) ?? null,
      appUrl: args.dev ? 'http://localhost:5173' : `http://localhost:${port}`,
    },
    // Checked every hour; it collects once a day.
    collectEvery: 60 * 60_000,
    // The people you monitor, checked every minute: one search query for everyone at once.
    monitorEvery: 60_000,
  });

  serve({ fetch: app.fetch, port, hostname: '127.0.0.1' }, () => {
    const url = `http://localhost:${port}`;
    if (args.dev) {
      console.log(`API ready on ${url} (open the Vite URL to use the app)`);
      return;
    }
    console.log(`\n  GitMetrics ${version()} is running at ${url}`);
    console.log(`  Data folder: ${defaultDataDir()}`);
    if (update?.available && update.command) {
      console.log(`  Update available: ${update.current} → ${update.latest}. Run: ${update.command}`);
    }
    console.log('  Press Ctrl+C to stop.\n');
    if (args.open) openBrowser(url);
  });

  process.on('SIGINT', () => process.exit(0));
  process.on('SIGTERM', () => process.exit(0));
}

void main();
