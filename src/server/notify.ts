import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { describe, inAppPath } from '../shared/notifications.js';
import type { DesktopAvailability, MonitorNotification } from '../shared/types.js';

export type { DesktopAvailability };
import { writeIcns } from './launch.js';

/*
 * The computer's own notifications, under GitMetrics' name and icon, each done the way its system
 * does it, with nothing to install:
 *
 * - macOS: a small app of its own (GitMetrics.app, no Dock icon) put together in the data folder
 *   around the helper built from native/macos/notifier.swift, signed on this computer, posting
 *   through UserNotifications. macOS asks once whether to allow it. A click opens the page.
 * - Windows: a toast from PowerShell's Windows Runtime, under an app id registered for the current
 *   user with GitMetrics' name and icon. A click opens the page (protocol activation).
 * - Linux: the freedesktop notification service, over D-Bus with gdbus, which follows the clicks;
 *   notify-send instead where there's no gdbus, without clicks.
 *
 * Each system tool is run through `run`, and gdbus' watch through `watch`, so tests stand in for them.
 */

export interface DesktopItem {
  /** Unique: the notification's own id. */
  id: string;
  title: string;
  body: string;
  /** Opened on a click: a page of GitMetrics, or GitHub. */
  url: string;
}

export type Runner = (file: string, args: string[], timeout?: number) => Promise<string>;
/** Starts a long-running tool and hands over each line it prints; stops it when GitMetrics ends. */
export type Watcher = (
  file: string,
  args: string[],
  line: (text: string) => void,
  /** Called once when it ends or couldn't start. */
  ended: () => void,
) => void;

export interface NotifyEnvironment {
  platform: NodeJS.Platform;
  /** The data folder: the macOS app and the icon are kept there. */
  dataDir: string;
  /** GitMetrics' icon as a PNG. */
  icon: string | null;
  /** The macOS helper's executable, built from native/macos; null where it wasn't built. */
  helper: string | null;
  run?: Runner;
  watch?: Watcher;
  /** Opens a page in the browser (Linux, on a click). */
  open?: (url: string) => void;
}

const NAME = 'GitMetrics';
/** The macOS app's bundle id, and Windows' app id: notifications are filed under it. */
const MAC_ID = 'app.gitmetrics.notifier';
const WINDOWS_ID = 'app.gitmetrics';
const MAC_EXECUTABLE = 'gitmetrics-notifier';
const LSREGISTER =
  '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';
/** How long macOS may wait on you to answer whether to allow notifications. */
const ASKING_MS = 120_000;
/** How long showing some may take, from a check in the background. */
const SHOWING_MS = 20_000;
const NO_MAC_HELPER = 'This copy of GitMetrics was built without its macOS notifier.';

const runTool: Runner = (file, args, timeout = 30_000) =>
  new Promise((resolve, reject) => {
    execFile(file, args, { timeout, windowsHide: true }, (error, stdout) =>
      error ? reject(error) : resolve(String(stdout)),
    );
  });

const watchTool: Watcher = (file, args, line, ended) => {
  const child = spawn(file, args, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  const kill = () => child.kill();
  let over = false;
  const end = () => {
    if (over) return;
    over = true;
    // No longer to be stopped when GitMetrics ends: so a watch started again doesn't add another.
    process.off('exit', kill);
    ended();
  };
  child.on('error', end);
  child.on('exit', end);
  child.unref();
  createInterface({ input: child.stdout }).on('line', line);
  process.once('exit', kill);
};

const openTool = (url: string) => {
  const child = spawn('xdg-open', [url], { stdio: 'ignore', detached: true });
  child.on('error', () => {});
  child.unref();
};

const unavailable = (note: string): DesktopAvailability => ({
  available: false,
  permission: 'default',
  note,
});
const granted: DesktopAvailability = { available: true, permission: 'granted', note: null };

// macOS -------------------------------------------------------------------------------------------

const xml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The macOS app's Info.plist: its name and id, and no Dock icon, as it only shows notifications. */
export function notifierInfo(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key>
  <string>${xml(NAME)}</string>
  <key>CFBundleDisplayName</key>
  <string>${xml(NAME)}</string>
  <key>CFBundleIdentifier</key>
  <string>${MAC_ID}</string>
  <key>CFBundleExecutable</key>
  <string>${MAC_EXECUTABLE}</string>
  <key>CFBundleIconFile</key>
  <string>${NAME}</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>1.0</string>
  <key>LSMinimumSystemVersion</key>
  <string>11.0</string>
  <key>LSUIElement</key>
  <true/>
</dict>
</plist>
`;
}

/** What the helper says of its permission, as GitMetrics tells it. */
export function macAvailability(said: string): DesktopAvailability {
  switch (said.trim()) {
    case 'authorized':
      return granted;
    case 'not-determined':
      return { available: true, permission: 'default', note: null };
    case 'silenced':
      return {
        available: true,
        permission: 'denied',
        note: 'macOS lets GitMetrics notify but shows nothing: in System Settings › Notifications › GitMetrics, choose Banners or Alerts.',
      };
    default:
      return {
        available: true,
        permission: 'denied',
        note: 'macOS blocks them: allow GitMetrics in System Settings › Notifications.',
      };
  }
}

class MacNotifier {
  private readonly folder: string;
  private readonly app: string;
  private readonly executable: string;
  /** The helper the app was put together from, by its hash: signing changes the copy inside it. */
  private readonly built: string;
  /**
   * What changes the computer, one at a time and in the order asked: putting the app together, and
   * taking it off. So a removal and an install never cross.
   */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly e: NotifyEnvironment) {
    this.folder = path.join(e.dataDir, 'notifier');
    this.app = path.join(this.folder, `${NAME}.app`);
    this.executable = path.join(this.app, 'Contents', 'MacOS', MAC_EXECUTABLE);
    this.built = path.join(this.folder, 'helper.sha256');
  }

  private get run() {
    return this.e.run ?? runTool;
  }

  private get helper() {
    const helper = this.e.helper;
    return helper && existsSync(helper) ? helper : null;
  }

  private serial<T>(task: () => Promise<T>): Promise<T> {
    const next = this.queue.then(task, task);
    this.queue = next.catch(() => {});
    return next;
  }

  private install(): Promise<boolean> {
    return this.serial(() => this.putTogether());
  }

  /**
   * The app, put together once and again whenever the helper changes (a new version of GitMetrics),
   * then signed on this computer, as macOS wants of anything it runs, and made known to it, so a click
   * finds it.
   */
  private async putTogether(): Promise<boolean> {
    const helper = this.helper;
    if (!helper) return false;
    const hash = createHash('sha256').update(readFileSync(helper)).digest('hex');
    const fresh =
      existsSync(this.executable) && existsSync(this.built) && readFileSync(this.built, 'utf8') === hash;
    if (fresh) return true;
    rmSync(this.app, { recursive: true, force: true });
    rmSync(this.built, { force: true });
    const contents = path.join(this.app, 'Contents');
    mkdirSync(path.join(contents, 'MacOS'), { recursive: true });
    mkdirSync(path.join(contents, 'Resources'), { recursive: true });
    writeFileSync(path.join(contents, 'Info.plist'), notifierInfo());
    copyFileSync(helper, this.executable);
    chmodSync(this.executable, 0o755);
    if (this.e.icon) {
      await writeIcns(this.run, this.e.icon, this.folder, path.join(contents, 'Resources', `${NAME}.icns`));
    }
    await this.run('codesign', ['--force', '--sign', '-', this.app]);
    await this.run(LSREGISTER, ['-f', this.app]).catch(() => {});
    // Only once it's whole: one cut short is put together again next time.
    writeFileSync(this.built, hash);
    return true;
  }

  /**
   * Only says, while they're off: nothing is put on the computer before they're turned on. On, the
   * app is put together again if it went (a new version, or its folder deleted), never asking.
   */
  async availability(on?: () => boolean): Promise<DesktopAvailability> {
    if (!this.helper) return unavailable(NO_MAC_HELPER);
    // Still on when its turn comes: turned off meanwhile, nothing is put back.
    if (on?.()) await this.serial(async () => (on() ? this.putTogether() : false));
    if (!existsSync(this.executable)) return { available: true, permission: 'default', note: null };
    return macAvailability(await this.run(this.executable, ['status']));
  }

  async prepare(): Promise<DesktopAvailability> {
    if (!(await this.install())) return unavailable(NO_MAC_HELPER);
    return macAvailability(await this.run(this.executable, ['authorize'], ASKING_MS));
  }

  /** Never asks (the helper doesn't from show), and gives up soon: a check mustn't wait on it. */
  async show(items: DesktopItem[]) {
    if (!(await this.install())) return;
    await this.run(this.executable, ['show', JSON.stringify(items)], SHOWING_MS);
  }

  /** Turned off: the app unregistered and gone. What macOS keeps of its permission is the system's. */
  remove() {
    return this.serial(async () => {
      if (existsSync(this.app)) await this.run(LSREGISTER, ['-u', this.app]).catch(() => {});
      rmSync(this.folder, { recursive: true, force: true });
    });
  }
}

// Windows -----------------------------------------------------------------------------------------

/** A PowerShell single-quoted string: nothing in it is read as code. */
const ps = (text: string) => `'${text.replace(/['\u2018\u2019\u201a\u201b]/g, '$&$&')}'`;

/**
 * Text handed to PowerShell as data: base64 of its UTF-8, an alphabet with no quote of any kind, so
 * nothing in it (a title anyone on GitHub wrote) can end the string and be read as code.
 */
const psData = (text: string) =>
  `[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(text, 'utf8').toString('base64')}'))`;

/** A toast's XML: the title and body, and a click opening the page (protocol activation). */
export function toastXml(item: DesktopItem): string {
  return (
    `<toast activationType="protocol" launch="${xml(item.url)}">` +
    '<visual><binding template="ToastGeneric">' +
    `<text>${xml(item.title)}</text><text>${xml(item.body)}</text>` +
    '</binding></visual></toast>'
  );
}

/**
 * The PowerShell that shows the toasts: the app id registered for the current user, with its name
 * and icon, as Windows files a toast under the app that sent it; then each one; then whether the
 * system lets GitMetrics show them (Enabled, or why not).
 */
const WINDOWS_KEY = `HKCU:\\Software\\Classes\\AppUserModelId\\${WINDOWS_ID}`;

export function windowsScript(icon: string | null, items: DesktopItem[]): string {
  const key = WINDOWS_KEY;
  return [
    "$ErrorActionPreference = 'Stop'",
    `New-Item -Path ${ps(key)} -Force | Out-Null`,
    `Set-ItemProperty -Path ${ps(key)} -Name DisplayName -Value ${ps(NAME)}`,
    ...(icon ? [`Set-ItemProperty -Path ${ps(key)} -Name IconUri -Value (${psData(icon)})`] : []),
    '[void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]',
    '[void][Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom, ContentType = WindowsRuntime]',
    `$notifier = [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier(${ps(WINDOWS_ID)})`,
    ...windowsToasts(items),
    'foreach ($toast in $toasts) { $notifier.Show($toast) }',
    'Write-Output $notifier.Setting',
  ].join('\n');
}

/**
 * The toasts, made in PowerShell from their XML, which comes as data (`psData`): `$toasts`, one for
 * each, in order.
 */
export function windowsToasts(items: DesktopItem[]): string[] {
  return [
    // In parentheses: Windows PowerShell 5.1 hands a JSON list on whole, not one by one, otherwise.
    `$toasts = @((${psData(JSON.stringify(items.map(toastXml)))} | ConvertFrom-Json) | ForEach-Object {`,
    '  $xml = New-Object Windows.Data.Xml.Dom.XmlDocument',
    '  $xml.LoadXml($_)',
    '  [Windows.UI.Notifications.ToastNotification]::new($xml)',
    '})',
  ];
}

/**
 * Only reads: whether GitMetrics' app id is registered (it is once they're turned on), and then
 * whether Windows lets it show toasts. Nothing is written.
 */
export function windowsStatusScript(): string {
  return [
    "$ErrorActionPreference = 'Stop'",
    `if (-not (Test-Path -LiteralPath ${ps(WINDOWS_KEY)})) { Write-Output 'NotRegistered'; exit }`,
    '[void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]',
    `Write-Output ([Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier(${ps(WINDOWS_ID)})).Setting`,
  ].join('\n');
}

/** Turned off: GitMetrics' app id unregistered. */
export function windowsRemoveScript(): string {
  return `Remove-Item -LiteralPath ${ps(WINDOWS_KEY)} -Recurse -Force -ErrorAction SilentlyContinue`;
}

/** What Windows says of GitMetrics' toasts, as GitMetrics tells it. */
export function windowsAvailability(said: string): DesktopAvailability {
  const setting = said.trim().split(/\s+/).pop() ?? '';
  if (setting === 'Enabled') return granted;
  if (setting === 'NotRegistered') return { available: true, permission: 'default', note: null };
  if (setting === 'DisabledByGroupPolicy') {
    return {
      available: true,
      permission: 'denied',
      note: 'Notifications are turned off by your organization.',
    };
  }
  return {
    available: true,
    permission: 'denied',
    note:
      setting === 'DisabledForApplication'
        ? 'Windows blocks them: turn GitMetrics on in Settings › System › Notifications.'
        : 'Windows blocks them: turn notifications on in Settings › System › Notifications.',
  };
}

class WindowsNotifier {
  private readonly folder: string;
  private readonly icon: string | null;
  /** Registering, sending and removing, one at a time and in the order asked: they never cross. */
  private queue: Promise<unknown> = Promise.resolve();

  private serial<T>(task: () => Promise<T>): Promise<T> {
    const next = this.queue.then(task, task);
    this.queue = next.catch(() => {});
    return next;
  }

  constructor(private readonly e: NotifyEnvironment) {
    this.folder = path.join(e.dataDir, 'notifier');
    this.icon = e.icon ? path.join(this.folder, 'gitmetrics.png') : null;
  }

  /** Registers GitMetrics' name and icon, then shows these: only once they're turned on. */
  private register(items: DesktopItem[]) {
    if (this.e.icon && this.icon && !existsSync(this.icon)) {
      mkdirSync(this.folder, { recursive: true });
      copyFileSync(this.e.icon, this.icon);
    }
    return this.powershell(windowsScript(this.icon, items));
  }

  private powershell(script: string) {
    // Encoded, as PowerShell takes it: nothing in the text is read by a shell on the way.
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    return (this.e.run ?? runTool)('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-EncodedCommand',
      encoded,
    ]);
  }

  /**
   * Off, it only reads. On, it registers again if the key went (a registry cleanup), as a send would;
   * turned off meanwhile, it doesn't.
   */
  async availability(on?: () => boolean) {
    try {
      const said = windowsAvailability(await this.powershell(windowsStatusScript()));
      if (!on?.() || said.permission !== 'default') return said;
      const again = await this.serial(async () => (on() ? this.register([]) : null));
      return again === null ? said : windowsAvailability(again);
    } catch {
      return unavailable(NO_WINDOWS);
    }
  }

  async prepare() {
    try {
      return windowsAvailability(await this.serial(() => this.register([])));
    } catch {
      return unavailable(NO_WINDOWS);
    }
  }

  async show(items: DesktopItem[]) {
    await this.serial(() => this.register(items));
  }

  /** After anything under way, so a registration can't come back once this is gone. */
  remove() {
    return this.serial(async () => {
      await this.powershell(windowsRemoveScript()).catch(() => {});
      rmSync(this.folder, { recursive: true, force: true });
    });
  }
}

const NO_WINDOWS = 'Windows could not be asked to show notifications.';

// Linux -------------------------------------------------------------------------------------------

/** A GVariant string, as gdbus reads its arguments. */
const gstring = (text: string) => `'${text.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
/** The body may be read as markup by the notification service: what's text stays text. */
const markup = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const DBUS = [
  '--session',
  '--dest',
  'org.freedesktop.Notifications',
  '--object-path',
  '/org/freedesktop/Notifications',
];

/** gdbus' arguments for one notification: GitMetrics' name and icon, and a default action for a click. */
export function gdbusNotify(icon: string | null, item: DesktopItem): string[] {
  return [
    'call',
    ...DBUS,
    '--method',
    'org.freedesktop.Notifications.Notify',
    gstring(NAME),
    'uint32 0',
    gstring(icon ?? ''),
    gstring(item.title),
    gstring(markup(item.body)),
    `@as [${gstring('default')}, ${gstring('Open')}]`,
    `@a{sv} {${gstring('desktop-entry')}: <${gstring('gitmetrics')}>}`,
    'int32 -1',
  ];
}

/** The id the service gave a notification, from gdbus' answer: "(uint32 7,)". */
export function notifiedId(said: string): number | null {
  const found = /uint32 (\d+)/.exec(said);
  return found ? Number(found[1]) : null;
}

/** A click, from gdbus' watch: which notification, and on what. */
export function invokedAction(line: string): { id: number; action: string } | null {
  const found = /ActionInvoked \(uint32 (\d+), '((?:[^'\\]|\\.)*)'\)/.exec(line);
  return found ? { id: Number(found[1]), action: found[2] ?? '' } : null;
}

const LINUX_KEPT = 100;

class LinuxNotifier {
  /** What each shown notification opens, by the id the service gave it, while it may be clicked. */
  private readonly links = new Map<number, string>();
  private watching = false;
  private tool: 'gdbus' | 'notify-send' | null | undefined;

  constructor(private readonly e: NotifyEnvironment) {}

  private get run() {
    return this.e.run ?? runTool;
  }

  /**
   * gdbus where it is and a notification service answers; notify-send otherwise; or nothing. Only
   * gdbus answering is remembered: started with the computer, the desktop's service may not be up
   * yet, so anything less is asked again next time.
   */
  private async which(): Promise<'gdbus' | 'notify-send' | null> {
    if (this.tool === 'gdbus') return this.tool;
    try {
      await this.run('gdbus', [
        'call',
        ...DBUS,
        '--method',
        'org.freedesktop.Notifications.GetServerInformation',
      ]);
      this.tool = 'gdbus';
    } catch {
      try {
        await this.run('notify-send', ['--version']);
        this.tool = 'notify-send';
      } catch {
        this.tool = null;
      }
    }
    return this.tool;
  }

  async availability(): Promise<DesktopAvailability> {
    const tool = await this.which();
    if (!tool) return unavailable('No notification service was found on this desktop.');
    if (tool === 'notify-send') {
      return { ...granted, note: 'Clicking one opens nothing here: that needs gdbus (from GLib).' };
    }
    return granted;
  }

  prepare() {
    return this.availability();
  }

  /** Nothing of it is kept on the computer. */
  async remove() {}

  private watchClicks() {
    if (this.watching) return;
    this.watching = true;
    (this.e.watch ?? watchTool)(
      'gdbus',
      ['monitor', ...DBUS],
      (line) => {
        const click = invokedAction(line);
        const url = click && this.links.get(click.id);
        if (!url || click.action !== 'default') return;
        this.links.delete(click.id);
        (this.e.open ?? openTool)(url);
      },
      // Ended (the session's bus or the desktop restarted): watched again with the next one.
      () => (this.watching = false),
    );
  }

  async show(items: DesktopItem[]) {
    const tool = await this.which();
    if (tool === 'notify-send') {
      for (const item of items) {
        await this.run('notify-send', [
          '--app-name',
          NAME,
          ...(this.e.icon ? ['--icon', this.e.icon] : []),
          item.title,
          markup(item.body),
        ]);
      }
      return;
    }
    if (tool !== 'gdbus') return;
    this.watchClicks();
    for (const item of items) {
      const said = await this.run('gdbus', gdbusNotify(this.e.icon, item)).catch((error: unknown) => {
        // The service went away (the desktop restarted it): found again next time.
        this.tool = undefined;
        throw error;
      });
      const id = notifiedId(said);
      if (id === null) continue;
      this.links.set(id, item.url);
      // The oldest let go of: one that old won't be clicked.
      for (const old of this.links.keys()) {
        if (this.links.size <= LINUX_KEPT) break;
        this.links.delete(old);
      }
    }
  }
}

// What's shown -------------------------------------------------------------------------------------

/** At most this many at once; past it, one more says how many others came. */
export const DESKTOP_AT_ONCE = 3;

/**
 * What the computer shows of the bell's news: the newest few, each with the bell's words, under its
 * repository; a click goes through GitMetrics, which marks it read and opens its page. The link
 * carries `token`, this run's own: only with it is one marked read, so another site can't.
 */
export function desktopBatch(
  news: MonitorNotification[],
  appUrl: string,
  token: string,
  now = Date.now(),
): DesktopItem[] {
  const newest = [...news].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const items = newest.slice(0, DESKTOP_AT_ONCE).map((n) => {
    const said = describe(n);
    return {
      id: n.id,
      title: n.repo,
      body: [said.lead, said.verb, said.title].filter(Boolean).join(' '),
      url: `${appUrl}/api/notification/${encodeURIComponent(n.id)}/open?t=${token}`,
    };
  });
  const others = newest.length - items.length;
  if (others > 0) {
    items.push({
      id: `gitmetrics-more-${now}`,
      title: NAME,
      body: `And ${others} more in the bell.`,
      url: `${appUrl}/`,
    });
  }
  return items;
}

/**
 * Where a click on one goes, once GitMetrics has marked it read: its page in GitMetrics, or GitHub's;
 * nothing else that's stored is followed.
 */
export function clickedPath(n: MonitorNotification): string {
  return inAppPath(n) ?? (n.url.startsWith('https://github.com/') ? n.url : '/');
}

// -------------------------------------------------------------------------------------------------

export interface DesktopNotifier {
  /**
   * Only says, while they're off: nothing is put on the computer before they're turned on. On (`on`
   * asked again when it's time, so turning off meanwhile wins), what they need is put back if it
   * went, without asking.
   */
  availability(on?: () => boolean): Promise<DesktopAvailability>;
  /** Turned on: readies it, asking the system's permission where it asks (macOS). */
  prepare(): Promise<DesktopAvailability>;
  show(items: DesktopItem[]): Promise<void>;
  /** Turned off: what was put on the computer for them is taken off. */
  remove(): Promise<void>;
}

/** This system's notifier; on any other, one that says so. */
export function desktopNotifier(e: NotifyEnvironment): DesktopNotifier {
  if (e.platform === 'darwin') return new MacNotifier(e);
  if (e.platform === 'win32') return new WindowsNotifier(e);
  if (e.platform === 'linux') return new LinuxNotifier(e);
  const none = async () => unavailable('Not available on this system.');
  return { availability: none, prepare: none, show: async () => {}, remove: async () => {} };
}
