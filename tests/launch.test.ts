import { execFile } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/server/app';
import { ConfigStore, LAUNCH_OFFER_AGAIN } from '../src/server/store';
import {
  appInfo,
  appScript,
  refreshMacApp,
  desktopEntry,
  launchAgent,
  launchCommand,
  launchPaths,
  launchStatus,
  launcherScript,
  pngToIco,
  setAutostart,
  setShortcut,
  type LaunchEnvironment,
} from '../src/server/launch';

let home: string;
beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), 'gitmetrics-launch-'));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

/** A tiny real PNG header: width and height where a PNG keeps them. */
function png(size: number) {
  const data = Buffer.alloc(33);
  data.write('\x89PNG\r\n\x1a\n', 0, 'binary');
  data.writeUInt32BE(size, 16);
  data.writeUInt32BE(size, 20);
  return data;
}

function environment(
  platform: NodeJS.Platform,
  over: Partial<LaunchEnvironment> = {},
): LaunchEnvironment & { calls: string[][] } {
  const calls: string[][] = [];
  const icon = path.join(home, 'icon.png');
  writeFileSync(icon, png(512));
  return {
    platform,
    home,
    dataDir: path.join(home, '.gitmetrics'),
    command: { node: '/opt/node 20/bin/node', args: ["/srv/git's metrics/cli.js"] },
    icon,
    env: { APPDATA: path.join(home, 'AppData'), SystemRoot: 'C:\\Windows' },
    run: async (file, args) => {
      calls.push([file, ...args]);
    },
    calls,
    ...over,
  };
}

describe('the launcher', () => {
  it('starts the same Node and command quietly, on macOS and Linux, whatever the paths hold', () => {
    const script = launcherScript(environment('linux'));
    expect(script.startsWith('#!/bin/sh\n')).toBe(true);
    expect(script).toContain(`export PATH='/opt/node 20/bin':"$PATH"`);
    expect(script).toContain(`exec '/opt/node 20/bin/node' '/srv/git'\\''s metrics/cli.js' "$@" >>`);
    expect(script).toContain('gitmetrics.log');
  });

  it('starts it with no window on Windows', () => {
    const script = launcherScript(
      environment('win32', { command: { node: 'C:\\Node "x"\\node.exe', args: ['C:\\app\\cli.js'] } }),
    );
    expect(script).toContain('shell.Environment("Process")("PATH") = "C:\\Node ""x""" & ";"');
    expect(script).toContain(
      'shell.Run """C:\\Node """"x""""\\node.exe"" ""C:\\app\\cli.js""" & extra, 0, False',
    );
  });

  it('reads an Exec line and a plist as each format asks', () => {
    const entry = desktopEntry('/home/a "b"/$x/launch.sh', '/icon.png', false);
    expect(entry).toContain('Exec="/home/a \\"b\\"/\\$x/launch.sh"');
    expect(entry).toContain('Icon=/icon.png');
    expect(entry).toContain('Terminal=false');
    const quiet = desktopEntry('/l.sh', null, true);
    expect(quiet).toContain('Exec="/l.sh" --no-open');
    expect(quiet).toContain('NoDisplay=true');
    expect(launchAgent('/a & b/launch.sh')).toContain(
      '<string>/a &amp; b/launch.sh</string>\n    <string>--no-open</string>',
    );
  });

  it('wraps the PNG icon as a Windows .ico', () => {
    const ico = pngToIco(png(192));
    expect([...ico.subarray(0, 8)]).toEqual([0, 0, 1, 0, 1, 0, 192, 192]);
    expect(ico.readUInt32LE(14)).toBe(33);
    expect(ico.readUInt32LE(18)).toBe(22);
    expect(pngToIco(png(512)).readUInt8(6)).toBe(0);
  });
});

describe('the macOS app', () => {
  it('asks to open natively on Apple silicon, its script being no Intel app', () => {
    expect(appInfo()).toContain(
      '<key>LSArchitecturePriority</key>\n  <array>\n    <string>arm64</string>\n    <string>x86_64</string>\n  </array>',
    );
  });

  it('made by an older version, is brought up to date once, and macOS told to read it again', async () => {
    // None there: nothing is made.
    const none = environment('darwin', { home: path.join(home, 'none') });
    expect(await refreshMacApp(none)).toBe(false);
    expect(existsSync(launchPaths(none).shortcut)).toBe(false);
    expect(none.calls).toEqual([]);

    const e = environment('darwin');
    const info = path.join(launchPaths(e).shortcut, 'Contents', 'Info.plist');
    mkdirSync(path.dirname(info), { recursive: true });
    writeFileSync(info, appInfo().replace(/ {2}<key>LSArchitecturePriority<\/key>[\s\S]*?<\/array>\n/, ''));
    expect(await refreshMacApp(e)).toBe(true);
    expect(readFileSync(info, 'utf8')).toBe(appInfo());
    expect(e.calls).toEqual([[expect.stringContaining('lsregister'), '-f', launchPaths(e).shortcut]]);
    // Up to date: left alone.
    expect(await refreshMacApp(e)).toBe(false);
    expect(e.calls).toHaveLength(1);
    expect(await refreshMacApp(environment('linux'))).toBe(false);
    // Nothing left beside it.
    expect(readdirSync(path.dirname(info))).toEqual(['Info.plist']);
  });

  it('leaves alone one another version wrote with the key, so two versions never undo each other', async () => {
    const e = environment('darwin');
    const info = path.join(launchPaths(e).shortcut, 'Contents', 'Info.plist');
    mkdirSync(path.dirname(info), { recursive: true });
    const newer = appInfo().replace('</dict>', '  <key>SomethingNewer</key>\n  <true/>\n</dict>');
    writeFileSync(info, newer);
    expect(await refreshMacApp(e)).toBe(false);
    expect(readFileSync(info, 'utf8')).toBe(newer);
    expect(e.calls).toEqual([]);
  });

  it('puts the old one back when macOS can’t read the new, so the next start tries again', async () => {
    let fails = true;
    const e = environment('darwin', {
      run: async () => {
        if (fails) throw new Error('lsregister timed out');
      },
    });
    const info = path.join(launchPaths(e).shortcut, 'Contents', 'Info.plist');
    mkdirSync(path.dirname(info), { recursive: true });
    const old = appInfo().replace(/ {2}<key>LSArchitecturePriority<\/key>[\s\S]*?<\/array>\n/, '');
    writeFileSync(info, old);
    expect(await refreshMacApp(e)).toBe(false);
    expect(readFileSync(info, 'utf8')).toBe(old);
    fails = false;
    expect(await refreshMacApp(e)).toBe(true);
    expect(readFileSync(info, 'utf8')).toBe(appInfo());
  });

  it('starts GitMetrics in the background, then waits for it to answer, a while at most', () => {
    const script = appScript("/a b/git's/launch.sh");
    expect(script).toContain(`nohup '/a b/git'\\''s/launch.sh' >/dev/null 2>&1 &`);
    expect(script).toContain('curl -s -o /dev/null --max-time 1 http://127.0.0.1:4280/api/update && opened');
    expect(script).toContain('kill -0 "$started" 2>/dev/null || opened');
    expect(script).toContain('while [ "$tries" -lt 3 ]; do sleep 0.5;');
    expect(script).toContain('while [ "$tries" -lt 60 ]; do');
  });

  /** Runs the app's script with a launcher that runs `body`, and says how long the app stayed. */
  async function opening(body: string, options: { port?: number; seconds?: number; shown?: number }) {
    const launcher = path.join(home, 'launch.sh');
    writeFileSync(launcher, `#!/bin/sh\n${body}\n`);
    chmodSync(launcher, 0o755);
    const app = path.join(home, 'GitMetrics');
    writeFileSync(app, appScript(launcher, options));
    chmodSync(app, 0o755);
    const started = Date.now();
    await new Promise<void>((resolve, reject) =>
      execFile(app, { timeout: 20_000 }, (error) => (error ? reject(error) : resolve())),
    );
    return Date.now() - started;
  }

  /** A word as a POSIX shell reads it, whatever it holds. */
  const sh = (word: string) => `'${word.replace(/'/g, `'\\''`)}'`;

  /** A port nothing listens on. */
  const freePort = () =>
    new Promise<number>((resolve) => {
      const server = createServer().listen(0, '127.0.0.1', () => {
        const { port } = server.address() as AddressInfo;
        server.close(() => resolve(port));
      });
    });

  // Shell scripts: Windows, running these tests, can't run them.
  describe.skipIf(process.platform === 'win32')('when opened', () => {
    it('stays until GitMetrics answers, then goes', async () => {
      const port = await freePort();
      const answered = path.join(home, 'answered');
      // GitMetrics, played by a server that answers after a second: a file of its own, and what it
      // needs passed as arguments, so no code or shell line is built from them.
      const server = path.join(home, 'server.cjs');
      writeFileSync(
        server,
        [
          'const [answered, port] = process.argv.slice(2);',
          "setTimeout(() => require('http').createServer((q, r) => {",
          "  require('fs').writeFileSync(answered, '');",
          '  r.end();',
          '  setTimeout(() => process.exit(0), 50);',
          "}).listen(Number(port), '127.0.0.1'), 1000);",
        ].join('\n'),
      );
      const stayed = await opening(
        `exec ${[process.execPath, server, answered, String(port)].map(sh).join(' ')}`,
        {
          port,
          seconds: 10,
          shown: 0,
        },
      );
      expect(existsSync(answered)).toBe(true);
      expect(stayed).toBeGreaterThan(900);
      expect(stayed).toBeLessThan(5_000);
    });

    it("doesn't wait once what it started has ended, as when GitMetrics was already open", async () => {
      const stayed = await opening('exit 0', { port: await freePort(), seconds: 10, shown: 0 });
      expect(stayed).toBeLessThan(3_000);
    });

    it('stays a moment at least, so the bounce is seen', async () => {
      const stayed = await opening('exit 0', { port: await freePort(), seconds: 10, shown: 2 });
      expect(stayed).toBeGreaterThan(1_800);
      expect(stayed).toBeLessThan(5_000);
    });

    it('gives up after a while when nothing answers', async () => {
      const stayed = await opening('sleep 3', { port: await freePort(), seconds: 1 });
      expect(stayed).toBeGreaterThan(900);
      expect(stayed).toBeLessThan(5_000);
    });
  });
});

describe('a shortcut and the start with the computer', () => {
  it('on Linux: entries in the apps menu and the autostart folder, and gone again', async () => {
    const e = environment('linux');
    const paths = launchPaths(e);
    expect(launchStatus(e)).toEqual({
      supported: true,
      platform: 'linux',
      shortcut: false,
      autostart: false,
    });
    await setShortcut(e, true);
    await setAutostart(e, true);
    expect(launchStatus(e)).toMatchObject({ shortcut: true, autostart: true });
    expect(paths.shortcut).toBe(path.join(home, '.local', 'share', 'applications', 'gitmetrics.desktop'));
    expect(readFileSync(paths.shortcut, 'utf8')).toContain(
      // Its path as an Exec line writes it: a backslash, as in a Windows test folder, doubled.
      `Exec="${paths.launcher.replace(/\\/g, '\\\\')}"`,
    );
    expect(readFileSync(paths.autostart, 'utf8')).toContain('--no-open');
    // Executable, where files can be: Windows, running these tests, has no such bit.
    if (process.platform !== 'win32') expect(statSync(paths.launcher).mode & 0o111).toBeTruthy();
    expect(existsSync(path.join(e.dataDir, 'gitmetrics.png'))).toBe(true);
    await setShortcut(e, false);
    await setAutostart(e, false);
    expect(launchStatus(e)).toMatchObject({ shortcut: false, autostart: false });
  });

  it('on macOS: an app in ~/Applications with its icon, and a LaunchAgent', async () => {
    const e = environment('darwin');
    const paths = launchPaths(e);
    await setShortcut(e, true);
    await setAutostart(e, true);
    expect(paths.shortcut).toBe(path.join(home, 'Applications', 'GitMetrics.app'));
    const executable = path.join(paths.shortcut, 'Contents', 'MacOS', 'GitMetrics');
    expect(readFileSync(executable, 'utf8')).toBe(appScript(paths.launcher));
    // A regular app, so the Dock shows it opening.
    expect(readFileSync(path.join(paths.shortcut, 'Contents', 'Info.plist'), 'utf8')).not.toContain(
      'LSUIElement',
    );
    expect(e.calls.at(-1)?.slice(0, 2)).toEqual(['iconutil', '-c']);
    expect(readFileSync(paths.autostart, 'utf8')).toContain('<string>app.gitmetrics</string>');
    await setShortcut(e, false);
    expect(existsSync(paths.shortcut)).toBe(false);
  });

  it('on Windows: shortcuts made through PowerShell, in the Start menu and its Startup folder', async () => {
    const e = environment('win32');
    const paths = launchPaths(e);
    await setShortcut(e, true);
    await setAutostart(e, true);
    const [first, second] = e.calls;
    expect(first![0]).toBe('powershell.exe');
    expect(first!.at(-1)).toContain(`CreateShortcut('${paths.shortcut}')`);
    expect(first!.at(-1)).toContain(path.join('C:\\Windows', 'System32', 'wscript.exe'));
    expect(first!.at(-1)).toContain(`IconLocation = '${path.join(e.dataDir, 'gitmetrics.ico')}'`);
    expect(second!.at(-1)).toContain(`CreateShortcut('${paths.autostart}')`);
    expect(second!.at(-1)).toContain('--no-open');
    expect(paths.autostart).toContain(path.join('Programs', 'Startup'));
    // Its launcher in UTF-16 with a byte order mark, as Windows Script Host reads any path in it.
    const launcher = readFileSync(paths.launcher);
    expect([...launcher.subarray(0, 2)]).toEqual([0xff, 0xfe]);
    expect(launcher.toString('utf16le').slice(1)).toBe(launcherScript(e));
  });

  it('on Linux: on the desktop too, where there is one, launchable and trusted, and gone again', async () => {
    const desktop = path.join(home, 'Área de Trabalho');
    mkdirSync(desktop, { recursive: true });
    const e = environment('linux');
    e.run = async (file, args) => {
      e.calls.push([file, ...args]);
      return file === 'xdg-user-dir' ? `${desktop}\n` : undefined;
    };
    const onDesktop = path.join(desktop, 'gitmetrics.desktop');
    await setShortcut(e, true);
    expect(readFileSync(onDesktop, 'utf8')).toBe(readFileSync(launchPaths(e).shortcut, 'utf8'));
    if (process.platform !== 'win32') expect(statSync(onDesktop).mode & 0o111).toBeTruthy();
    expect(e.calls).toContainEqual(['gio', 'set', onDesktop, 'metadata::trusted', 'true']);
    await setShortcut(e, false);
    expect(existsSync(onDesktop)).toBe(false);
  });

  it.skipIf(process.platform === 'win32')(
    "on Linux: a desktop it can't write to never stops the apps menu entry from going",
    async () => {
      const desktop = path.join(home, 'Desktop');
      mkdirSync(desktop, { recursive: true });
      const e = environment('linux');
      e.run = async (file) => (file === 'xdg-user-dir' ? desktop : undefined);
      await setShortcut(e, true);
      chmodSync(desktop, 0o555);
      try {
        await expect(setShortcut(e, false)).resolves.toBeUndefined();
        expect(existsSync(launchPaths(e).shortcut)).toBe(false);
      } finally {
        chmodSync(desktop, 0o755);
      }
    },
  );

  it('on Linux: no desktop, no desktop shortcut, and the apps menu still has it', async () => {
    const e = environment('linux');
    // With no desktop set, xdg-user-dir names the home folder; without it at all, it fails.
    for (const answer of [async () => `${home}\n`, async () => Promise.reject(new Error('not found'))]) {
      e.run = async (file) => (file === 'xdg-user-dir' ? answer() : undefined);
      await setShortcut(e, true);
      expect(existsSync(launchPaths(e).shortcut)).toBe(true);
      expect(existsSync(path.join(home, 'gitmetrics.desktop'))).toBe(false);
      await setShortcut(e, false);
    }
  });

  it('on Windows: the Start menu shortcut copied to the desktop, and taken off it again', async () => {
    const e = environment('win32');
    const paths = launchPaths(e);
    await setShortcut(e, true);
    const made = e.calls.at(-1)!.at(-1)!;
    expect(made).toContain(`Copy-Item -LiteralPath '${paths.shortcut}'`);
    expect(made).toContain("[Environment]::GetFolderPath('Desktop')) 'GitMetrics.lnk'");
    // Caught in PowerShell, so a desktop it can't write to never fails the Start menu's.
    expect(made).toMatch(/try \{ Copy-Item [^}]* -ErrorAction Stop \} catch \{\}$/);
    await setShortcut(e, false);
    const removed = e.calls.at(-1)!;
    expect(removed[0]).toBe('powershell.exe');
    expect(removed.at(-1)).toMatch(/^try \{ Remove-Item [^}]* -ErrorAction Stop \} catch \{\}$/);
    expect(removed.at(-1)).toContain("GetFolderPath('Desktop')) 'GitMetrics.lnk'");
  });

  it("isn't offered where it can't be done", async () => {
    const e = environment('freebsd');
    expect(launchStatus(e)).toMatchObject({ supported: false });
    await expect(setShortcut(e, true)).rejects.toThrow();
  });
});

describe('the offer to open it like an app', () => {
  const DAY = 86_400_000;
  const now = Date.UTC(2026, 10, 27);

  it('comes once more 24 days after a Not now, and not after a second one', () => {
    const config = new ConfigStore(home);
    expect(config.launchOfferDue(now)).toBe(true);
    config.declineLaunchOffer(now);
    expect(config.launchOfferDue(now + 23 * DAY)).toBe(false);
    expect(config.launchOfferDue(now + 24 * DAY)).toBe(true);
    config.declineLaunchOffer(now + 24 * DAY);
    expect(config.launchOfferDue(now + 400 * DAY)).toBe(false);
  });

  it('comes no more once something is chosen, in the offer or in Settings, even undone', () => {
    const config = new ConfigStore(home);
    config.declineLaunchOffer(now);
    config.settleLaunchOffer();
    expect(config.launchOfferDue(now + 30 * DAY)).toBe(false);
  });

  it('takes an offer made by an older version as a first Not now, from when it is read', () => {
    writeFileSync(path.join(home, 'config.json'), JSON.stringify({ favorites: [], launchOffered: true }));
    const config = new ConfigStore(home);
    expect(config.launchOfferDue()).toBe(false);
    expect(config.launchOfferDue(Date.now() + 24 * DAY)).toBe(true);
    expect(JSON.parse(readFileSync(path.join(home, 'config.json'), 'utf8'))).not.toHaveProperty(
      'launchOffered',
    );
  });
});

describe('the command that starts it again', () => {
  it('goes through npx when it was started that way, and is this file otherwise', () => {
    const node = path.join(home, 'node', 'bin', 'node');
    const npx = path.join(home, 'node', 'lib', 'node_modules', 'npm', 'bin', 'npx-cli.js');
    mkdirSync(path.dirname(npx), { recursive: true });
    writeFileSync(npx, '');
    expect(launchCommand('npx', '/cache/cli.js', node)).toEqual({
      node,
      args: [npx, '--yes', '@gitmetrics/app'],
    });
    expect(launchCommand('installed', '/usr/lib/cli.js', node)).toEqual({ node, args: ['/usr/lib/cli.js'] });
    // No npx beside this Node: this file, then.
    expect(launchCommand('npx', '/cache/cli.js', '/nowhere/node')).toEqual({
      node: '/nowhere/node',
      args: ['/cache/cli.js'],
    });
  });
});

describe('the launch routes', () => {
  async function signedIn(options: Parameters<typeof createApp>[0]) {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ login: 'octo', name: null, avatar_url: '', html_url: '' }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'x-oauth-scopes': 'repo' },
      })) as typeof fetch;
    const app = createApp({
      dataDir: path.join(home, 'data'),
      fetchImpl,
      ghToken: async () => 'gho',
      collectTraffic: false,
      ...options,
    });
    const send = (url: string, method = 'GET', json?: unknown) =>
      app.request(url, {
        method,
        headers: { host: 'localhost:4280', 'x-gitmetrics': '1', 'content-type': 'application/json' },
        ...(json !== undefined ? { body: JSON.stringify(json) } : {}),
      });
    expect((await send('/api/auth/gh', 'POST')).status).toBe(200);
    return send;
  }

  it('sets up what was chosen, marks it offered, and refuses what it cannot do', async () => {
    const e = environment('linux');
    const send = await signedIn({
      launch: { platform: e.platform, home, command: e.command, icon: e.icon, env: e.env, run: e.run },
    });
    expect(await (await send('/api/launch')).json()).toEqual({
      supported: true,
      platform: 'linux',
      shortcut: false,
      autostart: false,
      offered: false,
    });
    expect((await send('/api/launch', 'PUT', { shortcut: 'yes' })).status).toBe(400);
    expect(await (await send('/api/launch', 'PUT', { shortcut: true })).json()).toMatchObject({
      shortcut: true,
      autostart: false,
      offered: true,
    });
    expect(
      await (await send('/api/launch', 'PUT', { autostart: true, shortcut: false })).json(),
    ).toMatchObject({ shortcut: false, autostart: true });
  });

  it('is offered only where it can be done, and put off with Not now', async () => {
    const send = await signedIn({});
    expect(await (await send('/api/launch')).json()).toMatchObject({ supported: false, offered: false });
    expect((await send('/api/launch', 'PUT', { shortcut: true })).status).toBe(400);
    expect(await (await send('/api/launch/offered', 'POST')).json()).toMatchObject({ offered: true });
  });

  it('is offered once more after a Not now, weeks on, and not at all once chosen in Settings', async () => {
    const e = environment('linux');
    const launch = { platform: e.platform, home, command: e.command, icon: e.icon, env: e.env, run: e.run };
    const send = await signedIn({ launch });
    const file = path.join(home, 'data', 'config.json');
    const putOff = (ago: number) => {
      const config = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
      const at = new Date(Date.now() - ago).toISOString();
      writeFileSync(file, JSON.stringify({ ...config, launchOffer: { declined: 1, at, settled: false } }));
    };
    const offered = async () => ((await (await send('/api/launch')).json()) as { offered: boolean }).offered;
    await send('/api/launch/offered', 'POST');
    expect(await offered()).toBe(true);
    // Put off long enough ago: offered again, then never after a second Not now.
    putOff(LAUNCH_OFFER_AGAIN);
    expect(await offered()).toBe(false);
    await send('/api/launch/offered', 'POST');
    expect(await offered()).toBe(true);
    // Switched on and back off in Settings, after a first Not now: not offered again; nor when an
    // older version, which kept no answer, had it set up and later undone.
    putOff(LAUNCH_OFFER_AGAIN);
    await send('/api/launch', 'PUT', { autostart: true });
    await send('/api/launch', 'PUT', { autostart: false });
    expect(await offered()).toBe(true);
    const config = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    writeFileSync(file, JSON.stringify({ ...config, launchOffer: undefined, launchOffered: true }));
    expect(existsSync(launchPaths({ ...e, dataDir: path.join(home, 'data') }).launcher)).toBe(true);
    expect(await offered()).toBe(true);
  });

  it('shows the app in the Finder on macOS when asked, never by itself', async () => {
    const e = environment('darwin');
    const launch = { platform: e.platform, home, command: e.command, icon: e.icon, env: e.env, run: e.run };
    const send = await signedIn({ launch });
    const shortcut = launchPaths({ ...e, dataDir: path.join(home, 'data') }).shortcut;
    const shown = () => e.calls.filter((c) => c[0] === 'open');
    // Nothing to show yet.
    expect((await send('/api/launch/reveal', 'POST')).status).toBe(400);
    expect((await send('/api/launch', 'PUT', { shortcut: true, autostart: true })).status).toBe(200);
    expect(shown()).toEqual([]);
    expect((await send('/api/launch/reveal', 'POST')).status).toBe(200);
    expect(shown()).toEqual([['open', '-R', shortcut]]);
  });

  it("doesn't show anything where there's no Finder", async () => {
    const e = environment('linux');
    const launch = { platform: e.platform, home, command: e.command, icon: e.icon, env: e.env, run: e.run };
    const send = await signedIn({ launch });
    await send('/api/launch', 'PUT', { shortcut: true });
    expect((await send('/api/launch/reveal', 'POST')).status).toBe(400);
    expect(e.calls.filter((c) => c[0] === 'open')).toEqual([]);
  });

  it('quits only when it can, after answering', async () => {
    expect((await (await signedIn({}))('/api/quit', 'POST')).status).toBe(400);
    let quit = false;
    const send = await signedIn({ quit: () => (quit = true) });
    expect((await send('/api/quit', 'POST')).status).toBe(200);
    expect(quit).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(quit).toBe(true);
  });
});
