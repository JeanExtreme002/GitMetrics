import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/server/app';
import { MonitorStore } from '../src/server/monitor';
import { ConfigStore } from '../src/server/store';
import {
  clickedPath,
  windowsStatusScript,
  windowsToasts,
  desktopBatch,
  desktopNotifier,
  gdbusNotify,
  invokedAction,
  macAvailability,
  notifiedId,
  notifierInfo,
  toastXml,
  windowsAvailability,
  windowsScript,
  type Runner,
} from '../src/server/notify';
import type { MonitorNotification } from '../src/shared/types';

const note = (id: string, at: string, more: Partial<MonitorNotification> = {}): MonitorNotification => ({
  id,
  login: 'ana',
  avatarUrl: '',
  kind: 'new-star',
  title: '',
  repo: 'acme/app',
  number: null,
  url: 'https://github.com/acme/app',
  detail: null,
  at,
  read: false,
  ...more,
});

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'gitmetrics-notify-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A stand-in for the system's tools: each call kept, each answered by `answer`. */
function fakeRun(answer: (file: string, args: string[]) => string) {
  const calls: { file: string; args: string[] }[] = [];
  const run: Runner = async (file, args) => {
    calls.push({ file, args });
    return answer(file, args);
  };
  return { run, calls };
}

describe('what the computer shows', () => {
  it('is the newest three, in the bell’s words, and one more saying how many others came', () => {
    const news = ['a', 'b', 'c', 'd', 'e'].map((id, i) => note(id, `2026-12-0${i + 1}T10:00:00Z`));
    const items = desktopBatch(news, 'http://localhost:4280', 'tok', 1);
    expect(items.map((i) => i.id)).toEqual(['e', 'd', 'c', 'gitmetrics-more-1']);
    expect(items[0]).toEqual({
      id: 'e',
      title: 'acme/app',
      body: 'ana starred app',
      url: 'http://localhost:4280/api/notification/e/open?t=tok',
    });
    expect(items[3]?.body).toBe('And 2 more in the bell.');
  });

  it('opens a page of GitMetrics, or GitHub’s, and nothing else that is stored', () => {
    expect(clickedPath(note('s', '2026-12-01T10:00:00Z'))).toBe('/r/acme/app/stars');
    expect(clickedPath(note('i', '2026-12-01T10:00:00Z', { kind: 'repo-issue' }))).toBe(
      'https://github.com/acme/app',
    );
    expect(
      clickedPath(note('x', '2026-12-01T10:00:00Z', { kind: 'repo-issue', url: 'https://evil.example' })),
    ).toBe('/');
  });
});

describe('on macOS', () => {
  it('names its app GitMetrics, files it under its own id, and keeps it out of the Dock', () => {
    const plist = notifierInfo();
    expect(plist).toContain('<string>GitMetrics</string>');
    expect(plist).toContain('<string>app.gitmetrics.notifier</string>');
    expect(plist).toContain('<key>LSUIElement</key>\n  <true/>');
  });

  it('tells what macOS lets it do, and what to change when it blocks them', () => {
    expect(macAvailability('authorized\n')).toEqual({ available: true, permission: 'granted', note: null });
    expect(macAvailability('not-determined').permission).toBe('default');
    expect(macAvailability('denied')).toMatchObject({
      permission: 'denied',
      note: expect.stringContaining('System Settings'),
    });
    expect(macAvailability('silenced')).toMatchObject({
      permission: 'denied',
      note: expect.stringContaining('Banners'),
    });
  });

  it('puts nothing on the computer before being turned on, and only says', async () => {
    const helper = path.join(dir, 'gitmetrics-notifier');
    writeFileSync(helper, 'helper v1');
    const { run, calls } = fakeRun(() => 'authorized');
    const notifier = desktopNotifier({ platform: 'darwin', dataDir: dir, icon: null, helper, run });
    expect(await notifier.availability()).toEqual({ available: true, permission: 'default', note: null });
    expect(calls).toEqual([]);
    expect(existsSync(path.join(dir, 'notifier'))).toBe(false);
  });

  it('turned on, puts its app together and signs it once, and again only when the helper changes', async () => {
    const helper = path.join(dir, 'gitmetrics-notifier');
    writeFileSync(helper, 'helper v1');
    const { run, calls } = fakeRun((_, args) =>
      args[0] === 'status' || args[0] === 'authorize' ? 'authorized' : '',
    );
    const notifier = desktopNotifier({ platform: 'darwin', dataDir: dir, icon: null, helper, run });
    const app = path.join(dir, 'notifier', 'GitMetrics.app');

    expect(await notifier.prepare()).toEqual({ available: true, permission: 'granted', note: null });
    expect(readFileSync(path.join(app, 'Contents', 'Info.plist'), 'utf8')).toContain(
      'app.gitmetrics.notifier',
    );
    expect(readFileSync(path.join(app, 'Contents', 'MacOS', 'gitmetrics-notifier'), 'utf8')).toBe(
      'helper v1',
    );
    const signed = () => calls.filter((c) => c.file === 'codesign').length;
    expect(signed()).toBe(1);
    expect(await notifier.availability()).toMatchObject({ permission: 'granted' });

    await notifier.show([
      { id: 'n1', title: 'acme/app', body: 'ana starred app', url: 'http://localhost:4280/' },
    ]);
    expect(signed()).toBe(1);
    const shown = calls.find((c) => c.args[0] === 'show');
    expect(JSON.parse(shown!.args[1]!)).toEqual([
      { id: 'n1', title: 'acme/app', body: 'ana starred app', url: 'http://localhost:4280/' },
    ]);

    writeFileSync(helper, 'helper v2');
    await notifier.show([]);
    expect(signed()).toBe(2);
  });

  it('on, puts its app back if it went, without asking', async () => {
    const helper = path.join(dir, 'gitmetrics-notifier');
    writeFileSync(helper, 'helper v1');
    const { run, calls } = fakeRun(() => 'authorized');
    const notifier = desktopNotifier({ platform: 'darwin', dataDir: dir, icon: null, helper, run });
    expect(await notifier.availability(() => true)).toEqual({
      available: true,
      permission: 'granted',
      note: null,
    });
    expect(existsSync(path.join(dir, 'notifier', 'GitMetrics.app'))).toBe(true);
    expect(calls.some((c) => c.args[0] === 'authorize')).toBe(false);
  });

  it('puts nothing back when turned off while a status read waited its turn', async () => {
    const helper = path.join(dir, 'gitmetrics-notifier');
    writeFileSync(helper, 'helper v1');
    const notifier = desktopNotifier({
      platform: 'darwin',
      dataDir: dir,
      icon: null,
      helper,
      run: fakeRun(() => 'authorized').run,
    });
    await notifier.prepare();
    let on = true;
    const reading = notifier.availability(() => on);
    on = false;
    await Promise.all([reading, notifier.remove()]);
    expect(existsSync(path.join(dir, 'notifier'))).toBe(false);
  });

  it('puts it together once when asked twice at the same time', async () => {
    const helper = path.join(dir, 'gitmetrics-notifier');
    writeFileSync(helper, 'helper v1');
    const { run, calls } = fakeRun(() => 'authorized');
    const notifier = desktopNotifier({ platform: 'darwin', dataDir: dir, icon: null, helper, run });
    await Promise.all([notifier.prepare(), notifier.show([]), notifier.show([])]);
    expect(calls.filter((c) => c.file === 'codesign')).toHaveLength(1);
  });

  it('turned off, unregisters its app and takes it off the computer', async () => {
    const helper = path.join(dir, 'gitmetrics-notifier');
    writeFileSync(helper, 'helper v1');
    const { run, calls } = fakeRun(() => 'authorized');
    const notifier = desktopNotifier({ platform: 'darwin', dataDir: dir, icon: null, helper, run });
    await notifier.prepare();
    await notifier.remove();
    const app = path.join(dir, 'notifier', 'GitMetrics.app');
    expect(calls.at(-1)).toEqual({ file: expect.stringContaining('lsregister'), args: ['-u', app] });
    expect(existsSync(path.join(dir, 'notifier'))).toBe(false);
  });

  it('says so where this copy was built without its helper', async () => {
    const notifier = desktopNotifier({
      platform: 'darwin',
      dataDir: dir,
      icon: null,
      helper: null,
      run: fakeRun(() => '').run,
    });
    expect(await notifier.availability()).toMatchObject({ available: false });
  });
});

describe('on Windows', () => {
  const item = {
    id: 'n1',
    title: "acme/app's",
    body: 'ana <b> & "co"',
    url: 'http://localhost:4280/api/notification/n1/open',
  };

  it('opens the page on a click, with what it says kept as text', () => {
    expect(toastXml(item)).toBe(
      '<toast activationType="protocol" launch="http://localhost:4280/api/notification/n1/open">' +
        '<visual><binding template="ToastGeneric">' +
        "<text>acme/app's</text><text>ana &lt;b&gt; &amp; &quot;co&quot;</text>" +
        '</binding></visual></toast>',
    );
  });

  it('registers GitMetrics’ name and icon for the current user, then shows each toast', () => {
    const icon = 'C:\\Users\\Ana’s\\.gitmetrics\\notifier\\gitmetrics.png';
    const script = windowsScript(icon, [item]);
    expect(script).toContain(
      "New-Item -Path 'HKCU:\\Software\\Classes\\AppUserModelId\\app.gitmetrics' -Force",
    );
    expect(script).toContain("-Name DisplayName -Value 'GitMetrics'");
    expect(script).toContain(Buffer.from(icon, 'utf8').toString('base64'));
    expect(script).toContain('foreach ($toast in $toasts) { $notifier.Show($toast) }');
    expect(script).toContain("CreateToastNotifier('app.gitmetrics')");
    expect(script.trim().endsWith('Write-Output $notifier.Setting')).toBe(true);
  });

  it('never puts a title in the script as text, whatever quotes it has', () => {
    const hostile = { ...item, title: 'x’); Start-Process calc; (’', body: 'Don’t crash ‘it’ ‚ ‛ \' "' };
    const script = windowsScript(null, [hostile]);
    expect(script).not.toContain('Start-Process');
    expect(script).not.toContain('Don');
    expect(script).not.toMatch(/[‘’‚‛]/);
  });

  it('on, registers again if the key went, as a send would', async () => {
    let registered = false;
    const { run } = fakeRun((_, args) => {
      const script = Buffer.from(args[args.indexOf('-EncodedCommand') + 1]!, 'base64').toString('utf16le');
      if (script.includes('New-Item')) registered = true;
      return registered ? 'Enabled' : 'NotRegistered';
    });
    const notifier = desktopNotifier({ platform: 'win32', dataDir: dir, icon: null, helper: null, run });
    expect(await notifier.availability()).toMatchObject({ permission: 'default' });
    expect(registered).toBe(false);
    expect(await notifier.availability(() => true)).toMatchObject({ permission: 'granted' });
    expect(registered).toBe(true);
  });

  it('turned off during a send, unregisters only after it', async () => {
    const order: string[] = [];
    let finishSend: () => void = () => {};
    const run: Runner = (_, args) => {
      const script = Buffer.from(args[args.indexOf('-EncodedCommand') + 1]!, 'base64').toString('utf16le');
      if (script.includes('Remove-Item')) {
        order.push('removed');
        return Promise.resolve('');
      }
      order.push('sending');
      return new Promise((resolve) => (finishSend = () => (order.push('sent'), resolve('Enabled'))));
    };
    const notifier = desktopNotifier({ platform: 'win32', dataDir: dir, icon: null, helper: null, run });
    const sent = notifier.show([item]);
    const removed = notifier.remove();
    await new Promise((resolve) => setTimeout(resolve, 10));
    finishSend();
    await Promise.all([sent, removed]);
    expect(order).toEqual(['sending', 'sent', 'removed']);
  });

  it('only reads before being turned on, registers once on, and unregisters when off', async () => {
    const { run, calls } = fakeRun(() => 'Enabled\r\n');
    const notifier = desktopNotifier({ platform: 'win32', dataDir: dir, icon: null, helper: null, run });
    const script = (i: number) => {
      const args = calls[i]!.args;
      return Buffer.from(args[args.indexOf('-EncodedCommand') + 1]!, 'base64').toString('utf16le');
    };
    expect(await notifier.availability()).toEqual({ available: true, permission: 'granted', note: null });
    expect(calls[0]!.file).toBe('powershell.exe');
    expect(script(0)).toContain('Test-Path');
    expect(script(0)).not.toContain('New-Item');

    await notifier.prepare();
    expect(script(1)).toContain('New-Item');
    await notifier.show([item]);
    expect(script(2)).toContain('$notifier.Show(');
    await notifier.remove();
    expect(script(3)).toContain(
      "Remove-Item -LiteralPath 'HKCU:\\Software\\Classes\\AppUserModelId\\app.gitmetrics'",
    );
  });

  it('tells what Windows lets it do', () => {
    expect(windowsAvailability('DisabledForApplication')).toMatchObject({
      permission: 'denied',
      note: expect.stringContaining('turn GitMetrics on'),
    });
    expect(windowsAvailability('DisabledByGroupPolicy').note).toContain('organization');
    expect(windowsAvailability('NotRegistered')).toEqual({
      available: true,
      permission: 'default',
      note: null,
    });
  });

  it.runIf(process.platform === 'win32')(
    'builds a toast Windows itself reads',
    () => {
      // The script up to showing: Windows' own types, and the toast's XML loaded by them.
      const script = [
        "$ErrorActionPreference = 'Stop'",
        '[void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]',
        '[void][Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom, ContentType = WindowsRuntime]',
        '$xml = New-Object Windows.Data.Xml.Dom.XmlDocument',
        `$xml.LoadXml('${toastXml(item).replace(/'/g, "''")}')`,
        '[void][Windows.UI.Notifications.ToastNotification]::new($xml)',
        "Write-Output 'read'",
      ].join('\n');
      const encoded = Buffer.from(script, 'utf16le').toString('base64');
      const said = execFileSync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
        {
          encoding: 'utf8',
        },
      );
      expect(said.trim()).toBe('read');
      // And the whole script, as GitMetrics sends it, is valid PowerShell.
      const parse = `$e = $null; [void][System.Management.Automation.Language.Parser]::ParseInput(${"'" + windowsScript(null, [item]).replace(/'/g, "''") + "'"}, [ref]$null, [ref]$e); $e.Count`;
      const errors = execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-EncodedCommand',
          Buffer.from(parse, 'utf16le').toString('base64'),
        ],
        { encoding: 'utf8' },
      );
      expect(errors.trim()).toBe('0');
      // Titles anyone on GitHub writes come back exactly as written, as text: none ends a string.
      const titles = [
        'x’); Start-Process calc; (’',
        'Don’t crash',
        'it\'s ‘quoted’ ‚low‛ "double" `tick` $(1+1)',
      ];
      for (const some of [titles.slice(0, 1), titles]) {
        const items = some.map((title, i) => ({ ...item, id: `t${i}`, title, body: title }));
        const read = [
          "$ErrorActionPreference = 'Stop'",
          '[void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]',
          '[void][Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom, ContentType = WindowsRuntime]',
          ...windowsToasts(items),
          '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
          "foreach ($t in $toasts) { Write-Output $t.Content.GetElementsByTagName('text').Item(0).InnerText }",
        ].join('\n');
        const out = execFileSync(
          'powershell.exe',
          [
            '-NoProfile',
            '-NonInteractive',
            '-EncodedCommand',
            Buffer.from(read, 'utf16le').toString('base64'),
          ],
          { encoding: 'utf8' },
        );
        expect(out.trim().split(/\r?\n/)).toEqual(some);
      }
      // Asked before being turned on, it only reads: nothing registered on this machine, it says so.
      const status = execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-EncodedCommand',
          Buffer.from(windowsStatusScript(), 'utf16le').toString('base64'),
        ],
        { encoding: 'utf8' },
      );
      expect(status.trim()).toBe('NotRegistered');
      // PowerShell, started three times: a few seconds each on a CI runner.
    },
    60_000,
  );
});

describe('on Linux', () => {
  const item = {
    id: 'n1',
    title: "acme/app's",
    body: 'ana <b> & co',
    url: 'http://localhost:4280/api/notification/n1/open',
  };

  it('asks the notification service over D-Bus, with what it says quoted and kept as text', () => {
    const args = gdbusNotify('/home/ana/icon.png', item);
    expect(args.slice(-8)).toEqual([
      "'GitMetrics'",
      'uint32 0',
      "'/home/ana/icon.png'",
      "'acme/app\\'s'",
      "'ana &lt;b&gt; &amp; co'",
      "@as ['default', 'Open']",
      "@a{sv} {'desktop-entry': <'gitmetrics'>}",
      'int32 -1',
    ]);
  });

  it('reads the id it was given, and a click on it', () => {
    expect(notifiedId('(uint32 42,)\n')).toBe(42);
    expect(
      invokedAction(
        "/org/freedesktop/Notifications: org.freedesktop.Notifications.ActionInvoked (uint32 42, 'default')",
      ),
    ).toEqual({ id: 42, action: 'default' });
    expect(
      invokedAction(
        '/org/freedesktop/Notifications: org.freedesktop.Notifications.NotificationClosed (uint32 42, uint32 2)',
      ),
    ).toBeNull();
  });

  it('opens the page when one is clicked, and only that one', async () => {
    let next = 7;
    const { run } = fakeRun((_, args) =>
      args.includes('org.freedesktop.Notifications.Notify') ? `(uint32 ${next++},)` : '',
    );
    let watched: ((line: string) => void) | null = null;
    const opened: string[] = [];
    const notifier = desktopNotifier({
      platform: 'linux',
      dataDir: dir,
      icon: null,
      helper: null,
      run,
      watch: (_, __, line) => (watched = line),
      open: (url) => opened.push(url),
    });
    expect(await notifier.availability()).toEqual({ available: true, permission: 'granted', note: null });
    await notifier.show([item, { ...item, id: 'n2', url: 'http://localhost:4280/api/notification/n2/open' }]);
    watched!(
      "/org/freedesktop/Notifications: org.freedesktop.Notifications.ActionInvoked (uint32 8, 'default')",
    );
    watched!(
      "/org/freedesktop/Notifications: org.freedesktop.Notifications.ActionInvoked (uint32 7, 'other')",
    );
    watched!(
      "/org/freedesktop/Notifications: org.freedesktop.Notifications.ActionInvoked (uint32 99, 'default')",
    );
    expect(opened).toEqual(['http://localhost:4280/api/notification/n2/open']);
  });

  it('watches the clicks again once the watch ended', async () => {
    const { run } = fakeRun((_, args) =>
      args.includes('org.freedesktop.Notifications.Notify') ? '(uint32 1,)' : '',
    );
    const ends: (() => void)[] = [];
    const notifier = desktopNotifier({
      platform: 'linux',
      dataDir: dir,
      icon: null,
      helper: null,
      run,
      watch: (_, __, ___, ended) => ends.push(ended),
    });
    await notifier.show([item]);
    await notifier.show([item]);
    expect(ends).toHaveLength(1);
    ends[0]!();
    await notifier.show([item]);
    expect(ends).toHaveLength(2);
  });

  it('looks again for a service not up yet, as when started with the computer', async () => {
    let up = false;
    const { run } = fakeRun(() => {
      if (!up) throw new Error('org.freedesktop.Notifications was not provided');
      return '';
    });
    const notifier = desktopNotifier({ platform: 'linux', dataDir: dir, icon: null, helper: null, run });
    expect(await notifier.availability()).toMatchObject({ available: false });
    up = true;
    expect(await notifier.availability()).toEqual({ available: true, permission: 'granted', note: null });
  });

  it('falls back to notify-send without gdbus, saying a click opens nothing, and to nothing without either', async () => {
    const { run, calls } = fakeRun((file) => {
      if (file === 'gdbus') throw new Error('ENOENT');
      return 'notify-send 0.8.3';
    });
    const notifier = desktopNotifier({ platform: 'linux', dataDir: dir, icon: '/i.png', helper: null, run });
    expect(await notifier.availability()).toMatchObject({
      available: true,
      note: expect.stringContaining('gdbus'),
    });
    await notifier.show([item]);
    expect(calls.at(-1)).toEqual({
      file: 'notify-send',
      args: ['--app-name', 'GitMetrics', '--icon', '/i.png', "acme/app's", 'ana &lt;b&gt; &amp; co'],
    });

    const none = desktopNotifier({
      platform: 'linux',
      dataDir: dir,
      icon: null,
      helper: null,
      run: fakeRun(() => {
        throw new Error('ENOENT');
      }).run,
    });
    expect(await none.availability()).toMatchObject({ available: false });
  });
});

describe('the setting on macOS, through GitMetrics', () => {
  const setup = (answer: (args: string[]) => string, helper: string) => {
    const fetchImpl = (async (input: string | URL | Request) =>
      new URL(String(input)).pathname === '/user'
        ? Response.json({ login: 'octo', name: 'octo', avatar_url: '', html_url: '', followers: 0 })
        : Response.json({ message: 'Not Found' }, { status: 404 })) as typeof fetch;
    const app = createApp({
      dataDir: dir,
      fetchImpl,
      ghToken: async () => 'gho_cli',
      collectTraffic: false,
      notify: {
        platform: 'darwin',
        icon: null,
        helper,
        run: fakeRun((_, args) => answer(args)).run,
        appUrl: 'http://localhost:4280',
      },
    });
    return (url: string, init: RequestInit = {}) =>
      app.request(url, {
        ...init,
        headers: {
          host: 'localhost:4280',
          'x-gitmetrics': '1',
          'content-type': 'application/json',
          ...init.headers,
        },
      });
  };
  const turn = async (send: ReturnType<typeof setup>, enabled: boolean) =>
    (await send('/api/notifications/desktop', { method: 'PUT', body: JSON.stringify({ enabled }) })).json();
  const app = () => path.join(dir, 'notifier', 'GitMetrics.app');

  it('refused by macOS, keeps its app, so it can be allowed in System Settings, and says so after', async () => {
    const helper = path.join(dir, 'gitmetrics-notifier');
    writeFileSync(helper, 'helper v1');
    const send = setup(() => 'denied', helper);
    await send('/api/auth/gh', { method: 'POST' });
    expect(await turn(send, true)).toMatchObject({
      enabled: false,
      permission: 'denied',
      note: expect.stringContaining('System Settings'),
    });
    expect(existsSync(app())).toBe(true);
    // Asked again (the window back in front): the note is still there.
    expect(await (await send('/api/notifications/desktop')).json()).toMatchObject({
      permission: 'denied',
      note: expect.stringContaining('System Settings'),
    });
  });

  it('on, can be turned off even once it can no longer be shown, taking its app off', async () => {
    const helper = path.join(dir, 'gitmetrics-notifier');
    writeFileSync(helper, 'helper v1');
    const send = setup(() => 'authorized', helper);
    await send('/api/auth/gh', { method: 'POST' });
    expect(await turn(send, true)).toMatchObject({ enabled: true });
    // A build without the helper: not available, but still on, so the switch can turn it off.
    rmSync(helper);
    expect(await (await send('/api/notifications/desktop')).json()).toMatchObject({
      available: false,
      enabled: true,
    });
    expect(await turn(send, false)).toMatchObject({ enabled: false });
    expect(existsSync(app())).toBe(false);
  });
});

describe('the setting and a click, through GitMetrics', () => {
  const setup = (run: Runner) => {
    const fetchImpl = (async (input: string | URL | Request) =>
      new URL(String(input)).pathname === '/user'
        ? Response.json({ login: 'octo', name: 'octo', avatar_url: '', html_url: '', followers: 0 })
        : Response.json({ message: 'Not Found' }, { status: 404 })) as typeof fetch;
    const app = createApp({
      dataDir: dir,
      fetchImpl,
      ghToken: async () => 'gho_cli',
      collectTraffic: false,
      notify: {
        platform: 'linux',
        icon: null,
        helper: null,
        run,
        watch: () => {},
        appUrl: 'http://localhost:4280',
      },
    });
    return (url: string, init: RequestInit = {}) =>
      app.request(url, {
        ...init,
        headers: {
          host: 'localhost:4280',
          'x-gitmetrics': '1',
          'content-type': 'application/json',
          ...init.headers,
        },
      });
  };

  it('is off until turned on; turned on, it shows one to see and is kept', async () => {
    const { run, calls } = fakeRun((_, args) =>
      args.includes('org.freedesktop.Notifications.Notify') ? '(uint32 1,)' : '',
    );
    const send = setup(run);
    expect((await send('/api/auth/gh', { method: 'POST' })).status).toBe(200);
    expect(await (await send('/api/notifications/desktop')).json()).toMatchObject({
      available: true,
      enabled: false,
    });

    const on = await send('/api/notifications/desktop', {
      method: 'PUT',
      body: JSON.stringify({ enabled: true }),
    });
    expect(await on.json()).toMatchObject({ enabled: true });
    expect(calls.some((c) => c.args.some((a) => a.includes('Notifications are on')))).toBe(true);
    expect(JSON.parse(readFileSync(path.join(dir, 'config.json'), 'utf8')).desktopNotifications).toBe(true);

    const off = await send('/api/notifications/desktop', {
      method: 'PUT',
      body: JSON.stringify({ enabled: false }),
    });
    expect(await off.json()).toMatchObject({ enabled: false });
    expect((await send('/api/notifications/desktop', { method: 'PUT', body: '{}' })).status).toBe(400);
  });

  it('stays off where nothing can show them', async () => {
    const send = setup(
      fakeRun(() => {
        throw new Error('ENOENT');
      }).run,
    );
    await send('/api/auth/gh', { method: 'POST' });
    const on = await send('/api/notifications/desktop', {
      method: 'PUT',
      body: JSON.stringify({ enabled: true }),
    });
    expect(await on.json()).toMatchObject({ available: false, enabled: false });
  });

  it('opens its page when clicked, marking it read only through its own link', async () => {
    const send = setup(fakeRun(() => '').run);
    await send('/api/auth/gh', { method: 'POST' });
    const store = new MonitorStore(dir, 'octo');
    store.write({ ...store.read(), notifications: [note('star:1', '2026-12-01T10:00:00Z')] });

    // Without the link's token (another site's page): its page opens, nothing is marked.
    const click = await send('/api/notification/star%3A1/open');
    expect(click.status).toBe(302);
    expect(click.headers.get('location')).toBe('/r/acme/app/stars');
    expect(store.read().notifications[0]?.read).toBe(false);
    expect((await send('/api/notification/star%3A1/open?t=guessed')).headers.get('location')).toBe(
      '/r/acme/app/stars',
    );
    expect(store.read().notifications[0]?.read).toBe(false);

    // Its own link, even from before a restart: the token is kept.
    const token = new ConfigStore(dir).notificationToken;
    expect(new ConfigStore(dir).notificationToken).toBe(token);
    await send(`/api/notification/star%3A1/open?t=${token}`);
    expect(store.read().notifications[0]?.read).toBe(true);
    expect((await send('/api/notification/nothing/open')).headers.get('location')).toBe('/');
  });
});
