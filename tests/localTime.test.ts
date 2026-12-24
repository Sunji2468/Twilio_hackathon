import { describe, expect, it } from 'vitest';
import { describeLocalNow, localDateParts, resolveLocalTime, speakLocalTime, zoneOffsetMinutes, zonedToInstant } from '../server/domain/localTime';

const NY = 'America/New_York';

describe('local time', () => {
  it('knows the zone offset in winter and summer', () => {
    expect(zoneOffsetMinutes(new Date('2027-01-15T12:00:00Z'), NY)).toBe(-300); // EST
    expect(zoneOffsetMinutes(new Date('2027-07-15T12:00:00Z'), NY)).toBe(-240); // EDT
    expect(zoneOffsetMinutes(new Date('2027-01-15T12:00:00Z'), 'UTC')).toBe(0);
  });
  it('converts a wall clock time to the right instant across daylight saving', () => {
    expect(zonedToInstant({ year: 2027, month: 1, day: 15, hour: 21, minute: 0 }, NY).toISOString()).toBe('2027-01-16T02:00:00.000Z');
    expect(zonedToInstant({ year: 2027, month: 7, day: 15, hour: 21, minute: 0 }, NY).toISOString()).toBe('2027-07-16T01:00:00.000Z');
    // the day the clocks go forward (2027-03-14): 1:30 AM is still EST, 3:30 AM is EDT
    expect(zonedToInstant({ year: 2027, month: 3, day: 14, hour: 1, minute: 30 }, NY).toISOString()).toBe('2027-03-14T06:30:00.000Z');
    expect(zonedToInstant({ year: 2027, month: 3, day: 14, hour: 3, minute: 30 }, NY).toISOString()).toBe('2027-03-14T07:30:00.000Z');
  });
  it('reads the wall clock in a zone', () => {
    expect(localDateParts(new Date('2027-01-16T02:05:00Z'), NY)).toEqual({ year: 2027, month: 1, day: 15, hour: 21, minute: 5 });
  });
  describe('resolveLocalTime', () => {
    const now = new Date('2027-01-16T00:30:00Z'); // 7:30 PM on Jan 15 in New York
    it('picks tonight when the time is still ahead', () => { expect(resolveLocalTime('21:00', undefined, now, NY)).toBe('2027-01-16T02:00:00.000Z'); });
    it('rolls over to tomorrow when the time has passed', () => { expect(resolveLocalTime('01:00', undefined, now, NY)).toBe('2027-01-16T06:00:00.000Z'); expect(resolveLocalTime('19:00', undefined, now, NY)).toBe('2027-01-17T00:00:00.000Z'); });
    it('finds the most recent time for something that already happened', () => {
      expect(resolveLocalTime('17:00', undefined, now, NY, 'previous')).toBe('2027-01-15T22:00:00.000Z'); // 5 PM today, 2.5 hours ago
      expect(resolveLocalTime('21:00', undefined, now, NY, 'previous')).toBe('2027-01-15T02:00:00.000Z'); // 9 PM is still ahead, so yesterday's
    });
    it('uses an explicit date', () => { expect(resolveLocalTime('9:15', '2027-02-01', now, NY)).toBe('2027-02-01T14:15:00.000Z'); });
    it('rejects invalid input', () => {
      for (const bad of ['25:00', '9pm', '', '12:60', 'noon']) expect(resolveLocalTime(bad, undefined, now, NY)).toBeNull();
      expect(resolveLocalTime('10:00', '01/02/2027', now, NY)).toBeNull();
    });
  });
  it('describes and speaks local time', () => {
    const d = describeLocalNow(new Date('2027-01-16T00:30:00Z'), NY);
    expect(d).toContain('Friday, January 15, 2027');
    expect(d).toContain('7:30 PM');
    expect(d).toContain('America/New_York');
    expect(speakLocalTime('2027-01-16T02:00:00Z', NY)).toBe('9:00 PM');
  });
});
