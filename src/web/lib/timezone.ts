import { useLocalStorage } from '@mantine/hooks';

/**
 * The time zone days and hours are told in, as on Radar's "Day and hour": the computer's own unless
 * one is picked in Settings. Kept on this computer, like the theme.
 */
export const TIME_ZONE_KEY = 'gitmetrics:time-zone';

/** The computer's own time zone, as the browser knows it. */
export const systemTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** Every time zone the browser knows, for the choice in Settings. */
export function timeZones(): string[] {
  const known = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
  // UTC isn't among the browser's own list, though any of it accepts it: listed too, once.
  return [...new Set([...known, 'UTC'])];
}

/** Whether the browser knows this time zone: one picked long ago may no longer be. */
export function isTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** A time zone as people read it: "America/Los_Angeles" as "America/Los Angeles". */
export const zoneLabel = (zone: string) => zone.replace(/_/g, ' ');

/**
 * The picked time zone ('' for the computer's own), its setter, and the one in use. Every part of the
 * app reading it changes with it at once.
 */
export function useTimeZone() {
  const [picked, setPicked] = useLocalStorage<string>({
    key: TIME_ZONE_KEY,
    defaultValue: '',
    getInitialValueInEffect: false,
  });
  const zone = picked && isTimeZone(picked) ? picked : systemTimeZone();
  return { picked, setPicked, zone };
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** One formatter per time zone: a person's months can be thousands of moments. */
const formatters = new Map<string, Intl.DateTimeFormat>();

/** The day of the week (0 for Sunday) and the hour (0 to 23) of a moment, in a time zone. */
export function dayAndHour(iso: string, zone: string): { day: number; hour: number } {
  let format = formatters.get(zone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      weekday: 'short',
      hour: 'numeric',
      hourCycle: 'h23',
    });
    formatters.set(zone, format);
  }
  const parts = format.formatToParts(new Date(iso));
  const weekday = parts.find((p) => p.type === 'weekday')?.value ?? '';
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? 0);
  return { day: Math.max(0, WEEKDAYS.indexOf(weekday)), hour: hour % 24 };
}
