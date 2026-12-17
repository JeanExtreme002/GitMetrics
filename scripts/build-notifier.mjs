// Builds GitMetrics' macOS notifier (native/macos/notifier.swift) into dist/notifier, for Apple
// silicon and Intel in one file. The server puts it together into a small app on the user's Mac.
//
//   node scripts/build-notifier.mjs              skipped, with a note, off macOS or without Swift
//   node scripts/build-notifier.mjs --required   fails instead: the published package must have it
//
// Needs the Xcode Command Line Tools (xcode-select --install) for swiftc and lipo.

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const source = path.join(root, 'native', 'macos', 'notifier.swift');
const out = path.join(root, 'dist', 'notifier', 'gitmetrics-notifier');
const required = process.argv.includes('--required');
/** The oldest macOS it runs on: UserNotifications' banners as they are now. */
const MACOS = '11.0';

function skip(reason) {
  if (required) {
    console.error(`The macOS notifier could not be built: ${reason}`);
    process.exit(1);
  }
  console.log(`Skipped the macOS notifier: ${reason}`);
  process.exit(0);
}

if (process.platform !== 'darwin') skip('it builds on macOS only.');
if (spawnSync('xcrun', ['--find', 'swiftc'], { stdio: 'ignore' }).status !== 0) {
  skip('Swift was not found (xcode-select --install).');
}

const work = mkdtempSync(path.join(tmpdir(), 'gitmetrics-notifier-'));
// process.exit skips finally: the scratch folder goes first.
const fail = (reason) => {
  rmSync(work, { recursive: true, force: true });
  skip(reason);
};
try {
  const parts = [];
  for (const arch of ['arm64', 'x86_64']) {
    const part = path.join(work, arch);
    const built = spawnSync(
      'xcrun',
      ['swiftc', '-O', '-target', `${arch}-apple-macos${MACOS}`, '-o', part, source],
      { stdio: 'inherit' },
    );
    if (built.status !== 0) fail(`swiftc failed for ${arch}.`);
    parts.push(part);
  }
  mkdirSync(path.dirname(out), { recursive: true });
  const joined = spawnSync('xcrun', ['lipo', '-create', '-output', out, ...parts], { stdio: 'inherit' });
  if (joined.status !== 0) fail('lipo failed.');
  console.log(`macOS notifier: ${path.relative(root, out)}`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
