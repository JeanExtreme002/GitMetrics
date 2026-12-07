import { describe, expect, it } from 'vitest';
import { cutoff } from '../src/web/lib/ranges';

describe('a time window', () => {
  const on = (day: string) => new Date(`${day}T12:00:00Z`);

  it('starts the same day that many months back', () => {
    expect(cutoff('3', on('2026-06-15'))).toBe('2026-03-15');
    expect(cutoff('12', on('2026-06-15'))).toBe('2025-06-15');
    expect(cutoff('24', on('2026-01-10'))).toBe('2024-01-10');
  });

  it("starts on that month's last day when it has fewer days, never in the next month", () => {
    expect(cutoff('3', on('2026-05-31'))).toBe('2026-02-28');
    expect(cutoff('6', on('2026-12-31'))).toBe('2026-06-30');
    expect(cutoff('12', on('2024-02-29'))).toBe('2023-02-28');
    expect(cutoff('3', on('2024-05-31'))).toBe('2024-02-29');
  });

  it('has no start for all of it', () => {
    expect(cutoff('all', on('2026-05-31'))).toBe('');
  });
});
