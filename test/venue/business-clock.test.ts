import { describe, expect, it } from 'vitest';
import { isOpenAt, madridClock } from '../../src/venue/business-clock.js';

describe('madridClock', () => {
  it('reads the venue business date and minute of day in Europe/Madrid', () => {
    expect(madridClock(new Date('2026-10-19T21:30:00Z'))).toEqual({
      date: '2026-10-19',
      weekday: 1,
      minutes: 23 * 60 + 30,
    });
  });

  it('keeps the 23:30 order on the 19th even though UTC is already the 19th at night', () => {
    expect(madridClock(new Date('2026-10-19T21:30:00Z')).date).toBe('2026-10-19');
  });

  it('moves to the 20th just after Madrid midnight', () => {
    expect(madridClock(new Date('2026-10-19T22:05:00Z')).date).toBe('2026-10-20');
  });

  it('follows the winter offset after the clocks change', () => {
    expect(madridClock(new Date('2026-11-10T22:30:00Z')).minutes).toBe(23 * 60 + 30);
  });
});

describe('isOpenAt', () => {
  it('is open inside the hours of the day', () => {
    expect(isOpenAt('12:00', '23:00', 14 * 60)).toBe(true);
  });

  it('is closed before opening and at closing time', () => {
    expect(isOpenAt('12:00', '23:00', 11 * 60 + 59)).toBe(false);
    expect(isOpenAt('12:00', '23:00', 23 * 60)).toBe(false);
  });

  it('treats 00:00 as the end of the day', () => {
    expect(isOpenAt('12:00', '00:00', 23 * 60 + 59)).toBe(true);
  });

  it('keeps hours that run past midnight open in the small hours', () => {
    expect(isOpenAt('12:00', '02:00', 60)).toBe(true);
    expect(isOpenAt('12:00', '02:00', 3 * 60)).toBe(false);
  });
});
