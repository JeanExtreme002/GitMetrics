import { describe, expect, it } from 'vitest';
import { cleanText, diskSize } from '../src/web/lib/format';

describe("a description's emoji shortcodes", () => {
  it('are dropped, alone or side by side', () => {
    expect(cleanText(':tada: Release 2.0')).toBe('Release 2.0');
    expect(cleanText('feat: add :sparkles: icons')).toBe('feat: add icons');
    expect(cleanText(':rocket::fire: Fast')).toBe('Fast');
    expect(cleanText('Fast :+1:.')).toBe('Fast.');
    expect(cleanText('Coverage :100:')).toBe('Coverage');
  });

  it("leave what only looks like one: an image tag, a time, a word's colons", () => {
    expect(cleanText('Bump base image to node:20:alpine')).toBe('Bump base image to node:20:alpine');
    expect(cleanText('Runs at 10:30:45 UTC')).toBe('Runs at 10:30:45 UTC');
    expect(cleanText('Fix nginx:stable:latest tag')).toBe('Fix nginx:stable:latest tag');
  });
});

describe("a repository's size", () => {
  it('in the unit that reads best, as Git counts them', () => {
    expect(diskSize(840)).toBe('840 KB');
    expect(diskSize(1024)).toBe('1 MB');
    expect(diskSize(12_700)).toBe('12.4 MB');
    expect(diskSize(1_164_580)).toBe('1.1 GB');
    expect(diskSize(250 * 1024)).toBe('250 MB');
  });

  it('rounds into the next unit rather than showing 1,024 of one', () => {
    expect(diskSize(1023.96)).toBe('1 MB');
    expect(diskSize(1024 * 1024 - 1)).toBe('1 GB');
  });
});
