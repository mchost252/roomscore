const {
  getLegacyRetentionCutoff,
  getRetainedRoomRecordFilter,
  getRoomRecordExpiry,
  getRoomRecordExpiryWithParent,
  getRoomRecordTimestamps,
  isRoomRecordExpired,
} = require('../utils/roomRetention');

describe('room retention timestamps', () => {
  test('calculates expiry from creation time so later setting changes cannot extend it', () => {
    const createdAt = new Date('2026-10-01T12:00:00.000Z');

    expect(getRoomRecordExpiry(2, createdAt)).toEqual(
      new Date('2026-10-03T12:00:00.000Z'),
    );
  });

  test('uses one server timestamp for record creation and expiry snapshot', () => {
    const createdAt = new Date('2026-10-01T12:00:00.000Z');
    const timestamps = getRoomRecordTimestamps(2, createdAt);

    expect(timestamps.createdAt).toEqual(createdAt);
    expect(timestamps.expiresAt).toEqual(new Date('2026-10-03T12:00:00.000Z'));
  });

  test('caps a reply record expiry at its parent expiry', () => {
    const createdAt = new Date('2026-10-01T12:00:00.000Z');
    const parentExpiry = new Date('2026-10-02T12:00:00.000Z');

    expect(getRoomRecordExpiryWithParent(5, createdAt, {
      createdAt: new Date('2026-09-28T12:00:00.000Z'),
      expiresAt: parentExpiry,
    })).toEqual(parentExpiry);
    expect(getRoomRecordExpiryWithParent(5, createdAt, null)).toEqual(
      new Date('2026-10-06T12:00:00.000Z'),
    );
  });

  test('treats a record as expired at its immutable expiry instant', () => {
    const expiresAt = new Date('2026-10-03T12:00:00.000Z');

    expect(isRoomRecordExpired(
      { createdAt: new Date('2026-10-01T12:00:00.000Z'), expiresAt },
      5,
      expiresAt,
    )).toBe(true);
  });

  test('uses a legacy cutoff only for records without an expiry snapshot', () => {
    const now = new Date('2026-10-06T12:00:00.000Z');
    const cutoff = getLegacyRetentionCutoff(2, now);

    expect(isRoomRecordExpired({ createdAt: cutoff }, 2, now)).toBe(false);
    expect(isRoomRecordExpired({ createdAt: new Date(cutoff.getTime() - 1) }, 2, now)).toBe(true);
  });

  test('builds a retained-record filter scoped to one room and the current time', () => {
    const now = new Date('2026-10-06T12:00:00.000Z');
    const filter = getRetainedRoomRecordFilter('room-1', 3, now);

    expect(filter.roomId).toBe('room-1');
    expect(filter.OR).toEqual([
      { expiresAt: { gt: now } },
      { expiresAt: null, createdAt: { gte: new Date('2026-10-03T12:00:00.000Z') } },
    ]);
  });
});
