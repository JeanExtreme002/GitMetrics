import { randomBytes } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import type { AuthSource } from '../shared/types.js';

export const defaultDataDir = () => process.env.GITMETRICS_HOME ?? path.join(homedir(), '.gitmetrics');

export interface StoredAuth {
  token: string;
  source: AuthSource;
  login: string;
  scopes: string[];
  createdAt: string;
}

interface StoredConfig {
  auth?: StoredAuth;
  favorites: string[];
  /**
   * Opening GitMetrics like an app, as offered on this computer: put off with Not now (how many
   * times, and when last), or settled, by a choice made in the offer or in Settings.
   */
  launchOffer?: { declined: number; at: string | null; settled: boolean };
  /** Whether what the bell tells is shown by the computer too, as its own notifications. */
  desktopNotifications?: boolean;
  /**
   * Carried by the link a click on one opens: only with it is a notification marked read, so no other
   * site can. Kept, so one shown before GitMetrics restarted still is.
   */
  notificationToken?: string;
  /**
   * Whose work each account's home page is about (by its login, lower case): its own or an
   * organization's. Kept for the session: a new sign-in asks again.
   */
  homes?: Record<string, string>;
  /** Before launchOffer: that it was offered, however it was answered. */
  launchOffered?: boolean;
}

/** After a first Not now, the offer comes once more, this long after. */
export const LAUNCH_OFFER_AGAIN = 24 * 86_400_000;

export function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

/**
 * Writes a file only its owner can read. It is written beside its place first and then moved in
 * one step, so another GitMetrics writing the same file, or a crash halfway, never leaves it cut.
 */
export function writePrivate(file: string, value: unknown) {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const content = JSON.stringify(value, null, 2);
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(temporary, content, { mode: 0o600 });
  try {
    renameSync(temporary, file);
  } catch {
    // Windows can refuse to replace a file another program has open (an antivirus scanning it):
    // write it in place then, as before.
    rmSync(temporary, { force: true });
    writeFileSync(file, content, { mode: 0o600 });
  }
}

/** Persists the token and preferences in ~/.gitmetrics/config.json (owner-only permissions). */
export class ConfigStore {
  private readonly file: string;

  constructor(readonly dir: string = defaultDataDir()) {
    this.file = path.join(dir, 'config.json');
  }

  private read(): StoredConfig {
    return { favorites: [], ...readJson<Partial<StoredConfig>>(this.file, {}) };
  }

  private update(patch: Partial<StoredConfig>) {
    writePrivate(this.file, { ...this.read(), ...patch });
  }

  get auth(): StoredAuth | undefined {
    return this.read().auth;
  }

  /**
   * A new session: whose work the home page is about is asked again, as it lasts a session (signed
   * out, a token refused, or signed in again, it's asked once more).
   */
  setAuth(auth: StoredAuth) {
    this.update({ auth, homes: this.withoutHome(auth.login) });
  }

  /** The session over: its home page choice goes with it. */
  clearAuth() {
    const login = this.read().auth?.login;
    this.update({ auth: undefined, homes: login ? this.withoutHome(login) : this.read().homes });
  }

  /** The choices kept, but this account's. */
  private withoutHome(login: string) {
    const homes = { ...this.read().homes };
    delete homes[login.toLowerCase()];
    return homes;
  }

  get desktopNotifications(): boolean {
    return this.read().desktopNotifications === true;
  }

  setDesktopNotifications(on: boolean) {
    this.update({ desktopNotifications: on || undefined });
  }

  get notificationToken(): string {
    const kept = this.read().notificationToken;
    if (kept) return kept;
    const token = randomBytes(16).toString('hex');
    this.update({ notificationToken: token });
    return token;
  }

  private get launchOffer(): NonNullable<StoredConfig['launchOffer']> {
    const stored = this.read();
    // Offered by an older version, its answer unknown: taken as a Not now, from when it's first read.
    if (!stored.launchOffer && stored.launchOffered) {
      const offer = { declined: 1, at: new Date().toISOString(), settled: false };
      this.update({ launchOffer: offer, launchOffered: undefined });
      return offer;
    }
    return stored.launchOffer ?? { declined: 0, at: null, settled: false };
  }

  /**
   * Whether to offer opening it like an app now: never offered, or put off once with Not now, long
   * enough ago, and nothing chosen in Settings since. Twice is enough.
   */
  launchOfferDue(now = Date.now()): boolean {
    const offer = this.launchOffer;
    if (offer.settled) return false;
    if (offer.declined === 0) return true;
    return offer.declined === 1 && now - Date.parse(offer.at ?? '') >= LAUNCH_OFFER_AGAIN;
  }

  /** Not now, for this time. */
  declineLaunchOffer(now = Date.now()) {
    const offer = this.launchOffer;
    this.update({ launchOffer: { ...offer, declined: offer.declined + 1, at: new Date(now).toISOString() } });
  }

  /** A choice was made, in the offer or in Settings, even switched on and back off: not offered again. */
  settleLaunchOffer() {
    this.update({ launchOffer: { ...this.launchOffer, settled: true } });
  }

  get favorites(): string[] {
    return this.read().favorites;
  }

  setFavorites(favorites: string[]) {
    this.update({ favorites: [...new Set(favorites)] });
  }

  /** Whose work this account's home page is about; null before it's chosen. */
  homeFor(login: string): string | null {
    return this.read().homes?.[login.toLowerCase()] ?? null;
  }

  setHome(login: string, focus: string) {
    this.update({ homes: { ...this.read().homes, [login.toLowerCase()]: focus } });
  }
}

/** Write-once JSON cache on disk, used for immutable data such as commit details. */
export class DiskCache {
  constructor(private readonly dir: string) {}

  private fileFor(key: string) {
    const hash = createHash('sha1').update(key).digest('hex');
    return path.join(this.dir, hash.slice(0, 2), `${hash}.json`);
  }

  get<T>(key: string): T | undefined {
    const file = this.fileFor(key);
    return existsSync(file) ? readJson<T | undefined>(file, undefined) : undefined;
  }

  set(key: string, value: unknown) {
    writePrivate(this.fileFor(key), value);
  }

  clear() {
    rmSync(this.dir, { recursive: true, force: true });
  }
}

/** How long past its time an answer may still be shown while a newer one is read, in times its time. */
export const STALE_FOR = 3;

interface Entry {
  /** Until when it's new enough to show as it is. */
  fresh: number;
  /** Until when it may still be shown while a newer one is read behind it. */
  usable: number;
  value: Promise<unknown>;
  /** Whether it came back, rather than still loading: only an answer can be shown while renewed. */
  settled: boolean;
  /** A newer one being read behind it, so only one is at a time, and whoever can't use this one waits on it. */
  renewing: Promise<unknown> | null;
}

/**
 * An in-memory cache of GitHub's answers that never makes anyone wait for one it has: past its time,
 * an answer is still shown at once, and a newer one is read behind it, for the next time it's asked
 * for. Only past {@link STALE_FOR} times its time, or for one it doesn't have, is the wait for GitHub.
 * Asked twice at once, it reads once.
 */
export class MemoryCache {
  private readonly entries = new Map<string, Entry>();

  /** `onRenewFailed` hears of a newer answer that couldn't be read behind an old one, which stays shown. */
  constructor(private readonly onRenewFailed: (error: unknown) => void = () => {}) {}

  /**
   * The answer for `key`, read with `load` when there's none to show. `worth` says whether an answer
   * is worth keeping: one GitHub is still working out isn't, and never takes the place of a full one.
   * `stale: false` never shows an old one: past its time, it waits for a new one, as for whether
   * you're still signed in.
   */
  async wrap<T>(
    key: string,
    ttlMs: number,
    load: () => Promise<T>,
    { worth = () => true, stale = true }: { worth?: (value: T) => boolean; stale?: boolean } = {},
  ): Promise<T> {
    const now = Date.now();
    const hit = this.entries.get(key);
    if (hit && hit.fresh > now) return hit.value as Promise<T>;
    // An old answer is never built on: while one is being read, what it's made of is read anew too,
    // or it could be built on another old one and kept as new.
    const old = stale && !this.building.getStore();
    if (old && hit && hit.settled && hit.usable > now) {
      this.renew(key, ttlMs, load, worth, hit);
      return hit.value as Promise<T>;
    }
    // Can't use the old one, but a newer one is already on its way: that one, rather than another read.
    if (hit?.renewing) return hit.renewing as Promise<T>;
    return this.read(key, ttlMs, load, worth);
  }

  /** Whether the code running is reading an answer, to build it on new ones only. */
  private readonly building = new AsyncLocalStorage<true>();

  /** `load`, run as the reading of an answer. */
  private run<T>(load: () => Promise<T>): Promise<T> {
    return this.building.run(true, load);
  }

  /** Read it now, everyone asking meanwhile waiting on the same read. */
  private read<T>(key: string, ttlMs: number, load: () => Promise<T>, worth: (value: T) => boolean) {
    const value = this.run(load);
    const entry: Entry = {
      fresh: Date.now() + ttlMs,
      usable: Date.now() + ttlMs * STALE_FOR,
      value,
      settled: false,
      renewing: null,
    };
    this.entries.set(key, entry);
    value.then(
      (answer) => {
        if (this.entries.get(key) !== entry) return;
        if (worth(answer)) entry.settled = true;
        else this.entries.delete(key);
      },
      // A failure isn't kept.
      () => {
        if (this.entries.get(key) === entry) this.entries.delete(key);
      },
    );
    return value;
  }

  /** A newer answer behind the one shown, put in its place once it's back; a failure keeps the old. */
  private renew<T>(
    key: string,
    ttlMs: number,
    load: () => Promise<T>,
    worth: (value: T) => boolean,
    hit: Entry,
  ) {
    if (hit.renewing) return;
    const renewing = this.run(load);
    hit.renewing = renewing;
    renewing.then(
      (answer) => {
        hit.renewing = null;
        if (this.entries.get(key) !== hit || !worth(answer)) return;
        this.entries.set(key, {
          fresh: Date.now() + ttlMs,
          usable: Date.now() + ttlMs * STALE_FOR,
          value: Promise.resolve(answer),
          settled: true,
          renewing: null,
        });
      },
      (error: unknown) => {
        hit.renewing = null;
        this.onRenewFailed(error);
      },
    );
  }

  delete(key: string) {
    this.entries.delete(key);
  }

  clear() {
    this.entries.clear();
  }
}

/** Accumulates the 14-day traffic windows GitHub returns so history grows over time. */
export class TrafficStore {
  constructor(private readonly dir: string) {}

  /** GitHub names are case-insensitive, so are these files: one per repository, however it's typed. */
  private fileFor(fullName: string) {
    return path.join(this.dir, `${fullName.toLowerCase().replace('/', '__')}.json`);
  }

  merge(fullName: string, kind: 'views' | 'clones', days: Record<string, [number, number]>) {
    const file = this.fileFor(fullName);
    const stored = readJson<Record<string, Record<string, [number, number]>>>(file, {});
    stored[kind] = { ...stored[kind], ...days };
    writePrivate(file, stored);
    return stored[kind];
  }
}
