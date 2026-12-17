import { execFile } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import type { LaunchStatus } from '../shared/types.js';

/*
 * Opening GitMetrics without a terminal: a shortcut among the computer's apps, and starting it
 * when the computer does, each done the way its system does it.
 *
 * - macOS: an app in ~/Applications (Launchpad and Spotlight find it), and a LaunchAgent.
 * - Linux: a .desktop entry in the apps menu, and one in the XDG autostart folder.
 * - Windows: a shortcut in the Start menu, and one in its Startup folder.
 *
 * On Linux and Windows, the shortcut among the apps also goes on the desktop, where there is one.
 *
 * Both run a small launcher script kept in the data folder, which starts GitMetrics with the same
 * Node and the same command it was started with, quietly, with no terminal window.
 */

export type Platform = 'darwin' | 'linux' | 'win32';

/** How this GitMetrics was started: its Node, and the arguments that start it again. */
export interface LaunchCommand {
  node: string;
  args: string[];
}

export interface LaunchEnvironment {
  platform: NodeJS.Platform;
  home: string;
  /** The data folder, where the launcher scripts and the icon are kept. */
  dataDir: string;
  command: LaunchCommand;
  /** The app's icon as a PNG, to give the shortcut a face. */
  icon: string | null;
  env: NodeJS.ProcessEnv;
  /** Runs a system tool (PowerShell, sips, iconutil...), and gives what it printed: a stand-in in tests. */
  run?: (file: string, args: string[]) => Promise<string | void>;
}

/** Where GitMetrics answers when nothing else asks for a port: where a shortcut finds it. */
export const DEFAULT_PORT = 4280;

/** How long the macOS app waits for GitMetrics to answer, its icon bouncing meanwhile. */
const OPENING_SECONDS = 30;

/** How long it stays at least, so the bounce is seen even when GitMetrics answers at once. */
const SHOWN_SECONDS = 1.5;

const NAME = 'GitMetrics';
const LABEL = 'app.gitmetrics';
const COMMENT = 'Every number behind your GitHub repositories';

const supported = (platform: NodeJS.Platform): platform is Platform =>
  platform === 'darwin' || platform === 'linux' || platform === 'win32';

const runTool = (file: string, args: string[]) =>
  new Promise<string>((resolve, reject) => {
    execFile(file, args, { timeout: 20_000, windowsHide: true }, (error, stdout) =>
      error ? reject(error) : resolve(stdout),
    );
  });

/** Where each piece goes, on this system. */
export function launchPaths(e: LaunchEnvironment) {
  if (e.platform === 'darwin') {
    return {
      launcher: path.join(e.dataDir, 'launch.sh'),
      shortcut: path.join(e.home, 'Applications', `${NAME}.app`),
      autostart: path.join(e.home, 'Library', 'LaunchAgents', `${LABEL}.plist`),
    };
  }
  if (e.platform === 'win32') {
    const programs = path.join(
      e.env.APPDATA ?? path.join(e.home, 'AppData', 'Roaming'),
      'Microsoft',
      'Windows',
      'Start Menu',
      'Programs',
    );
    return {
      launcher: path.join(e.dataDir, 'launch.vbs'),
      shortcut: path.join(programs, `${NAME}.lnk`),
      autostart: path.join(programs, 'Startup', `${NAME}.lnk`),
    };
  }
  const data = e.env.XDG_DATA_HOME || path.join(e.home, '.local', 'share');
  const config = e.env.XDG_CONFIG_HOME || path.join(e.home, '.config');
  return {
    launcher: path.join(e.dataDir, 'launch.sh'),
    shortcut: path.join(data, 'applications', 'gitmetrics.desktop'),
    autostart: path.join(config, 'autostart', 'gitmetrics.desktop'),
  };
}

/** Whether each is set up now. */
export function launchStatus(e: LaunchEnvironment): Omit<LaunchStatus, 'offered'> {
  if (!supported(e.platform)) return { supported: false, platform: null, shortcut: false, autostart: false };
  const paths = launchPaths(e);
  return {
    supported: true,
    platform: e.platform,
    shortcut: existsSync(paths.shortcut),
    autostart: existsSync(paths.autostart),
  };
}

// The launcher -------------------------------------------------------------------------------------

/** A word as a POSIX shell reads it, whatever it holds. */
const sh = (word: string) => `'${word.replace(/'/g, `'\\''`)}'`;
/** A string as VBScript reads it. */
const vbs = (text: string) => `"${text.replace(/"/g, '""')}"`;

/** The script both the shortcut and the start with the computer run. */
export function launcherScript(e: LaunchEnvironment): string {
  const { node, args } = e.command;
  // The folder Node is in, read the way the system writes its paths.
  const bin = (e.platform === 'win32' ? path.win32 : path.posix).dirname(node);
  if (e.platform === 'win32') {
    const line = [node, ...args].map((part) => `""${part.replace(/"/g, '""""')}""`).join(' ');
    return [
      "' Starts GitMetrics with no window, as its shortcut and its start with Windows do.",
      'Set shell = CreateObject("WScript.Shell")',
      `shell.Environment("Process")("PATH") = ${vbs(bin)} & ";" & shell.Environment("Process")("PATH")`,
      'extra = ""',
      'For Each argument In WScript.Arguments',
      '  extra = extra & " " & argument',
      'Next',
      `shell.Run "${line}" & extra, 0, False`,
      '',
    ].join('\r\n');
  }
  return [
    '#!/bin/sh',
    '# Starts GitMetrics, as its shortcut and its start with the computer do, with its output kept in a log.',
    `export PATH=${sh(bin)}:"$PATH"`,
    `exec ${[node, ...args].map(sh).join(' ')} "$@" >>${sh(path.join(e.dataDir, 'gitmetrics.log'))} 2>&1`,
    '',
  ].join('\n');
}

function writeLauncher(e: LaunchEnvironment) {
  const { launcher } = launchPaths(e);
  mkdirSync(path.dirname(launcher), { recursive: true });
  // Windows Script Host reads a script in the system's old code page unless it's UTF-16 with its byte
  // order mark: so written, a path with an accent (C:\Users\José) reads as it is.
  if (e.platform === 'win32') writeFileSync(launcher, `\ufeff${launcherScript(e)}`, 'utf16le');
  else writeFileSync(launcher, launcherScript(e));
  if (e.platform !== 'win32') chmodSync(launcher, 0o755);
  return launcher;
}

// Each system's pieces ---------------------------------------------------------------------------

/** A value as a .desktop file's Exec line reads it. */
const desktopArg = (text: string) => `"${text.replace(/(["`$\\])/g, '\\$1')}"`;

export function desktopEntry(launcher: string, icon: string | null, autostart: boolean): string {
  return [
    '[Desktop Entry]',
    'Type=Application',
    `Name=${NAME}`,
    `Comment=${COMMENT}`,
    `Exec=${desktopArg(launcher)}${autostart ? ' --no-open' : ''}`,
    ...(icon ? [`Icon=${icon}`] : []),
    'Terminal=false',
    'Categories=Development;',
    ...(autostart ? ['X-GNOME-Autostart-enabled=true', 'NoDisplay=true'] : []),
    '',
  ].join('\n');
}

const xml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function launchAgent(launcher: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xml(launcher)}</string>
    <string>--no-open</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>ProcessType</key>
  <string>Background</string>
</dict>
</plist>
`;
}

/**
 * The macOS app's Info.plist. Its executable is a script, whose architecture macOS can't read: it
 * would open it under Rosetta, as an Intel app, on Apple silicon (and say Intel apps are going
 * away). arm64 first opens it natively there; Intel Macs have only x86_64, which is theirs.
 */
export function appInfo(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key>
  <string>${NAME}</string>
  <key>CFBundleDisplayName</key>
  <string>${NAME}</string>
  <key>CFBundleIdentifier</key>
  <string>${LABEL}.launcher</string>
  <key>CFBundleExecutable</key>
  <string>${NAME}</string>
  <key>CFBundleIconFile</key>
  <string>${NAME}</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>LSArchitecturePriority</key>
  <array>
    <string>arm64</string>
    <string>x86_64</string>
  </array>
</dict>
</plist>
`;
}

/** macOS' own tool to have Launch Services read an app (again), or forget it. */
export const LSREGISTER =
  '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';

/** What an Info.plist says once it asks to open natively: only one without it is brought up to date. */
const NATIVE_KEY = '<key>LSArchitecturePriority</key>';

/**
 * A macOS app made before it asked to open natively, brought up to date: its Info.plist rewritten,
 * and macOS told to read it again. Only one without the key: another version's (newer, or older
 * with it) is left as it is, so two never undo each other. Done only once macOS has read it: if
 * it couldn't, the old one is put back, and the next start tries again. Only an app that's there,
 * which you chose to have; whether it was brought up to date.
 */
export async function refreshMacApp(e: LaunchEnvironment): Promise<boolean> {
  if (e.platform !== 'darwin') return false;
  const { shortcut } = launchPaths(e);
  const info = path.join(shortcut, 'Contents', 'Info.plist');
  let current: string;
  try {
    current = readFileSync(info, 'utf8');
  } catch {
    // None there (no app): nothing is made.
    return false;
  }
  if (current.includes(NATIVE_KEY)) return false;
  // Written beside it, then swapped in whole: cut short, it never leaves the app without one.
  const swap = (text: string) => {
    const temporary = `${info}.${process.pid}.tmp`;
    writeFileSync(temporary, text);
    renameSync(temporary, info);
  };
  swap(appInfo());
  try {
    await (e.run ?? runTool)(LSREGISTER, ['-f', shortcut]);
  } catch {
    swap(current);
    return false;
  }
  return true;
}

/**
 * What the macOS app runs: GitMetrics, started in the background, and the app itself staying until
 * it answers, so the Dock shows it opening with a bounce, as any app. It goes once GitMetrics
 * answers, or ends (one was already running, and it only opened the browser), but not before a
 * moment, so the bounce is seen; and it gives up after a while.
 */
export function appScript(
  launcher: string,
  { port = DEFAULT_PORT, seconds = OPENING_SECONDS, shown = SHOWN_SECONDS } = {},
): string {
  // Counted in half seconds, the step it checks at.
  const steps = (time: number) => Math.round(time * 2);
  return [
    '#!/bin/sh',
    `nohup ${sh(launcher)} >/dev/null 2>&1 &`,
    'started=$!',
    'tries=0',
    'opened() {',
    `  while [ "$tries" -lt ${steps(shown)} ]; do sleep 0.5; tries=$((tries + 1)); done`,
    '  exit 0',
    '}',
    `while [ "$tries" -lt ${steps(seconds)} ]; do`,
    `  curl -s -o /dev/null --max-time 1 http://127.0.0.1:${port}/api/update && opened`,
    '  kill -0 "$started" 2>/dev/null || opened',
    '  sleep 0.5',
    '  tries=$((tries + 1))',
    'done',
    '',
  ].join('\n');
}

/** The PNG icon as a Windows .ico, which holds a PNG as it is. */
export function pngToIco(png: Buffer): Buffer {
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  const header = Buffer.alloc(22);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(1, 4);
  header.writeUInt8(width >= 256 ? 0 : width, 6);
  header.writeUInt8(height >= 256 ? 0 : height, 7);
  header.writeUInt16LE(1, 10);
  header.writeUInt16LE(32, 12);
  header.writeUInt32LE(png.length, 14);
  header.writeUInt32LE(22, 18);
  return Buffer.concat([header, png]);
}

/** A PowerShell string, single-quoted. */
const ps = (text: string) => `'${text.replace(/'/g, "''")}'`;

/** The desktop's own shortcut on Windows, wherever the system keeps the desktop (OneDrive too). */
const WINDOWS_DESKTOP = `(Join-Path ([Environment]::GetFolderPath('Desktop')) '${NAME}.lnk')`;

/** Runs a PowerShell command, quietly. */
const powershell = (e: LaunchEnvironment, script: string) =>
  (e.run ?? runTool)('powershell.exe', [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-Command',
    script,
  ]);

async function windowsShortcut(
  e: LaunchEnvironment,
  file: string,
  launcher: string,
  extra: string,
  desktop = false,
) {
  let icon = '';
  if (e.icon) {
    icon = path.join(e.dataDir, 'gitmetrics.ico');
    writeFileSync(icon, pngToIco(readFileSync(e.icon)));
  }
  const wscript = path.join(e.env.SystemRoot ?? e.env.WINDIR ?? 'C:\\Windows', 'System32', 'wscript.exe');
  mkdirSync(path.dirname(file), { recursive: true });
  const script = [
    `$s = (New-Object -ComObject WScript.Shell).CreateShortcut(${ps(file)})`,
    `$s.TargetPath = ${ps(wscript)}`,
    `$s.Arguments = ${ps(`"${launcher}"${extra}`)}`,
    `$s.WorkingDirectory = ${ps(e.dataDir)}`,
    `$s.Description = ${ps(COMMENT)}`,
    ...(icon ? [`$s.IconLocation = ${ps(icon)}`] : []),
    '$s.Save()',
    // A copy on the desktop too, its failure caught there so it never fails the rest: the Start menu's is enough.
    ...(desktop
      ? [
          `try { Copy-Item -LiteralPath ${ps(file)} -Destination ${WINDOWS_DESKTOP} -Force -ErrorAction Stop } catch {}`,
        ]
      : []),
  ].join('; ');
  await powershell(e, script);
}

async function macApp(e: LaunchEnvironment, app: string, launcher: string) {
  const contents = path.join(app, 'Contents');
  mkdirSync(path.join(contents, 'MacOS'), { recursive: true });
  mkdirSync(path.join(contents, 'Resources'), { recursive: true });
  writeFileSync(path.join(contents, 'Info.plist'), appInfo());
  const executable = path.join(contents, 'MacOS', NAME);
  writeFileSync(executable, appScript(launcher));
  chmodSync(executable, 0o755);
  if (!e.icon) return;
  // Its icon, made the way macOS wants it; without one, it still opens.
  await writeIcns(e.run ?? runTool, e.icon, e.dataDir, path.join(contents, 'Resources', `${NAME}.icns`));
}

/**
 * A macOS icon (.icns) made from a PNG, with the system's own sips and iconutil, in a scratch folder
 * under `work`; nothing written if they fail, as an app still opens without one.
 */
export async function writeIcns(
  run: (file: string, args: string[]) => Promise<string | void>,
  png: string,
  work: string,
  out: string,
) {
  const set = path.join(work, `${NAME}.iconset`);
  try {
    mkdirSync(set, { recursive: true });
    for (const size of [16, 32, 128, 256, 512]) {
      await run('sips', [
        '-z',
        String(size),
        String(size),
        png,
        '--out',
        path.join(set, `icon_${size}x${size}.png`),
      ]);
      await run('sips', [
        '-z',
        String(size * 2),
        String(size * 2),
        png,
        '--out',
        path.join(set, `icon_${size}x${size}@2x.png`),
      ]);
    }
    await run('iconutil', ['-c', 'icns', set, '-o', out]);
  } catch {
    // No icon, then.
  } finally {
    rmSync(set, { recursive: true, force: true });
  }
}

/**
 * The desktop's folder on Linux, as the system names it in its language, from the XDG user dirs; null
 * where there's none (a desktop that shows no icons, or no xdg-user-dir to ask).
 */
async function linuxDesktop(e: LaunchEnvironment): Promise<string | null> {
  try {
    const dir = ((await (e.run ?? runTool)('xdg-user-dir', ['DESKTOP'])) ?? '').trim();
    // With no desktop set, it names the home folder itself.
    return dir && path.resolve(dir) !== path.resolve(e.home) && existsSync(dir) ? dir : null;
  } catch {
    return null;
  }
}

/** On the Linux desktop: launchable, and trusted the way GNOME's own "Allow Launching" does. */
async function linuxDesktopShortcut(e: LaunchEnvironment, entry: string) {
  const dir = await linuxDesktop(e);
  if (!dir) return;
  const file = path.join(dir, 'gitmetrics.desktop');
  try {
    writeFileSync(file, entry);
    chmodSync(file, 0o755);
  } catch {
    return;
  }
  await (e.run ?? runTool)('gio', ['set', file, 'metadata::trusted', 'true']).catch(() => {});
}

/** Takes its shortcut off the desktop, if it's there: never in the way of the rest. */
async function removeDesktopShortcut(e: LaunchEnvironment) {
  if (e.platform === 'win32') {
    await powershell(
      e,
      `try { Remove-Item -LiteralPath ${WINDOWS_DESKTOP} -Force -ErrorAction Stop } catch {}`,
    ).catch(() => {});
  } else if (e.platform === 'linux') {
    const dir = await linuxDesktop(e);
    try {
      if (dir) rmSync(path.join(dir, 'gitmetrics.desktop'), { force: true });
    } catch {
      // A desktop it can't write to: the rest is done all the same.
    }
  }
}

/** Adds GitMetrics to the computer's apps, and its desktop on Linux and Windows, or takes it away. */
export async function setShortcut(e: LaunchEnvironment, enabled: boolean) {
  if (!supported(e.platform)) throw new Error('Not supported on this system.');
  const { shortcut } = launchPaths(e);
  if (!enabled) {
    rmSync(shortcut, { recursive: true, force: true });
    await removeDesktopShortcut(e);
    return;
  }
  const launcher = writeLauncher(e);
  if (e.platform === 'darwin') return macApp(e, shortcut, launcher);
  if (e.platform === 'win32') return windowsShortcut(e, shortcut, launcher, '', true);
  let icon: string | null = null;
  if (e.icon) {
    icon = path.join(e.dataDir, 'gitmetrics.png');
    copyFileSync(e.icon, icon);
  }
  const entry = desktopEntry(launcher, icon, false);
  mkdirSync(path.dirname(shortcut), { recursive: true });
  writeFileSync(shortcut, entry);
  await linuxDesktopShortcut(e, entry);
}

/**
 * Shows the app in the Finder, selected, on macOS: one drag from there keeps it in the Dock, which
 * isn't ours to change.
 */
export async function revealShortcut(e: LaunchEnvironment) {
  const { shortcut } = launchPaths(e);
  if (e.platform !== 'darwin' || !existsSync(shortcut)) throw new Error('No app to show.');
  await (e.run ?? runTool)('open', ['-R', shortcut]);
}

/** Starts GitMetrics with the computer, quietly, or stops doing so. From the next start on. */
export async function setAutostart(e: LaunchEnvironment, enabled: boolean) {
  if (!supported(e.platform)) throw new Error('Not supported on this system.');
  const { autostart } = launchPaths(e);
  if (!enabled) {
    rmSync(autostart, { force: true });
    return;
  }
  const launcher = writeLauncher(e);
  mkdirSync(path.dirname(autostart), { recursive: true });
  if (e.platform === 'darwin') writeFileSync(autostart, launchAgent(launcher));
  else if (e.platform === 'win32') await windowsShortcut(e, autostart, launcher, ' --no-open');
  else writeFileSync(autostart, desktopEntry(launcher, null, true));
}

/**
 * The command that starts this GitMetrics again: through npx when it was started that way (its
 * cached copy can be cleared, and npx finds the newest), otherwise this very file.
 */
export function launchCommand(
  kind: 'npx' | 'installed' | 'source',
  cli: string,
  node = process.execPath,
): LaunchCommand {
  if (kind !== 'npx') return { node, args: [cli] };
  const bin = path.dirname(node);
  const npx = [
    path.join(bin, '..', 'lib', 'node_modules', 'npm', 'bin', 'npx-cli.js'),
    path.join(bin, 'node_modules', 'npm', 'bin', 'npx-cli.js'),
  ].find((file) => existsSync(file));
  return npx ? { node, args: [path.resolve(npx), '--yes', '@gitmetrics/app'] } : { node, args: [cli] };
}
