import { describe, expect, it } from 'vitest';
import { cleanText } from '../src/web/lib/format';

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
