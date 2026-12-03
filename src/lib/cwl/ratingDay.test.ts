import { describe, it, expect } from 'vitest';
import { ratingDay, ratingsAsOfText } from './ratingDay';

describe('ratingDay', () => {
  it('starts a day at 06:00 UTC', () => {
    expect(ratingDay(Date.parse('2026-12-03T06:00:00Z'))).toEqual({ day: '2026-12-03', asOf: Date.parse('2026-12-03T06:00:00Z') });
    expect(ratingDay(Date.parse('2026-12-03T23:59:00Z')).day).toBe('2026-12-03');
  });

  it('puts the hours before 06:00 UTC in the previous day, across a month end', () => {
    expect(ratingDay(Date.parse('2026-12-03T05:59:59Z'))).toEqual({ day: '2026-12-02', asOf: Date.parse('2026-12-02T06:00:00Z') });
    expect(ratingDay(Date.parse('2027-01-01T02:00:00Z'))).toEqual({ day: '2026-12-31', asOf: Date.parse('2026-12-31T06:00:00Z') });
  });
});

describe('ratingsAsOfText', () => {
  it('names the day and hour in UTC', () => {
    expect(ratingsAsOfText('2026-12-03T06:00:00.000Z')).toBe('Ratings as of 3 Dec, 06:00 UTC.');
  });

  it('says nothing when unknown', () => {
    expect(ratingsAsOfText(null)).toBe('');
    expect(ratingsAsOfText('nonsense')).toBe('');
  });
});
