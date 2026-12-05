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

  setAuth(auth: StoredAuth) {
    this.update({ auth });
  }

  clearAuth() {
    this.update({ auth: undefined });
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

/** In-memory TTL cache that also de-duplicates concurrent requests for the same key. */
export class MemoryCache {
  private readonly entries = new Map<string, { expires: number; value: Promise<unknown> }>();

  async wrap<T>(key: string, ttlMs: number, load: () => Promise<T>, force = false): Promise<T> {
    const hit = this.entries.get(key);
    if (!force && hit && hit.expires > Date.now()) return hit.value as Promise<T>;

    const value = load();
    this.entries.set(key, { expires: Date.now() + ttlMs, value });
    // A failure isn't kept, unless a refresh has put another load in its place meanwhile.
    value.catch(() => {
      if (this.entries.get(key)?.value === value) this.entries.delete(key);
    });
    return value;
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
