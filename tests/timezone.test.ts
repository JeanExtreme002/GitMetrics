import { describe, expect, it } from 'vitest';
import { dayAndHour, isTimeZone, timeZones, zoneLabel } from '../src/web/lib/timezone';

describe('a time zone', () => {
  it('tells the day and hour of a moment where it is', () => {
    // A Thursday at 6pm in Seattle is Friday 2am in UTC (winter, 8 hours behind).
    const moment = '2026-12-04T02:00:00Z';
    expect(dayAndHour(moment, 'America/Los_Angeles')).toEqual({ day: 4, hour: 18 });
    expect(dayAndHour(moment, 'UTC')).toEqual({ day: 5, hour: 2 });
    expect(dayAndHour('2026-12-06T00:30:00Z', 'Asia/Tokyo')).toEqual({ day: 0, hour: 9 });
  });

  it('knows the names it can use, and says them as people read them', () => {
    expect(isTimeZone('America/Los_Angeles')).toBe(true);
    expect(isTimeZone('Mars/Olympus_Mons')).toBe(false);
    expect(zoneLabel('America/Los_Angeles')).toBe('America/Los Angeles');
    // UTC too, which the browser's own list leaves out, and only once.
    expect(timeZones().filter((zone) => zone === 'UTC')).toHaveLength(1);
  });
});
