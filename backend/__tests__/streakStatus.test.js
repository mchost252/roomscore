jest.mock('../config/database', () => ({ prisma: {} }));

const { getStreakStatus } = require('../utils/streak');

describe('getStreakStatus', () => {
  const now = new Date('2026-03-10T12:00:00.000Z');

  test('is checked in when the last activity was today', () => {
    expect(getStreakStatus({
      streak: 4,
      timezone: 'UTC',
      lastStreakDate: new Date('2026-03-10T08:00:00.000Z'),
    }, now)).toEqual({ streak: 4, checkedInToday: true });
  });

  test('keeps the streak alive the day after, but not checked in', () => {
    expect(getStreakStatus({
      streak: 4,
      timezone: 'UTC',
      lastStreakDate: new Date('2026-03-09T20:00:00.000Z'),
    }, now)).toEqual({ streak: 4, checkedInToday: false });
  });

  test('reports a lapsed streak as zero', () => {
    expect(getStreakStatus({
      streak: 9,
      timezone: 'UTC',
      lastStreakDate: new Date('2026-03-07T12:00:00.000Z'),
    }, now)).toEqual({ streak: 0, checkedInToday: false });
  });

  test('reports zero for a user who has never been active', () => {
    expect(getStreakStatus({ streak: 0, timezone: 'UTC', lastStreakDate: null }, now))
      .toEqual({ streak: 0, checkedInToday: false });
  });

  test('uses the user timezone to decide which day an activity belongs to', () => {
    // 03:00 UTC on the 10th is still the evening of the 9th in Los Angeles,
    // and "now" is early morning on the 10th there, so it was yesterday.
    expect(getStreakStatus({
      streak: 2,
      timezone: 'America/Los_Angeles',
      lastStreakDate: new Date('2026-03-10T03:00:00.000Z'),
    }, now)).toEqual({ streak: 2, checkedInToday: false });
  });

  test('leaves stored values alone when lastStreakDate was not loaded', () => {
    expect(getStreakStatus({ streak: 6, timezone: 'UTC' }, now))
      .toEqual({ streak: 6, checkedInToday: undefined });
  });
});
