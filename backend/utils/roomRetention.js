const DEFAULT_RETENTION_DAYS = 5;
const MAX_RETENTION_DAYS = 5;
const MIN_RETENTION_DAYS = 1;
const DAY_MS = 24 * 60 * 60 * 1000;

function normalizeRetentionDays(days) {
  const value = Number(days);
  if (!Number.isFinite(value)) return DEFAULT_RETENTION_DAYS;
  return Math.min(MAX_RETENTION_DAYS, Math.max(MIN_RETENTION_DAYS, Math.floor(value)));
}

function getRoomRecordExpiry(days, createdAt = new Date()) {
  return new Date(createdAt.getTime() + normalizeRetentionDays(days) * DAY_MS);
}

function getRoomRecordExpiryWithParent(days, createdAt, parentRecord) {
  const recordExpiry = getRoomRecordExpiry(days, createdAt);
  if (!parentRecord) return recordExpiry;
  const parentExpiry = parentRecord?.expiresAt
    ? new Date(parentRecord.expiresAt)
    : getRoomRecordExpiry(days, new Date(parentRecord?.createdAt));
  return parentExpiry < recordExpiry ? parentExpiry : recordExpiry;
}

function getRoomRecordTimestamps(days, createdAt = new Date()) {
  const creationTime = new Date(createdAt);
  return {
    createdAt: creationTime,
    expiresAt: getRoomRecordExpiry(days, creationTime),
  };
}

function getLegacyRetentionCutoff(days, now = new Date()) {
  return new Date(now.getTime() - normalizeRetentionDays(days) * DAY_MS);
}

function isRoomRecordExpired(record, days, now = new Date()) {
  if (record?.expiresAt) {
    const expiresAt = record.expiresAt instanceof Date ? record.expiresAt : new Date(record.expiresAt);
    return Number.isNaN(expiresAt.getTime()) || expiresAt <= now;
  }
  if (!record?.createdAt) {
    return false;
  }
  const createdAt = record.createdAt instanceof Date ? record.createdAt : new Date(record.createdAt);
  return Number.isNaN(createdAt.getTime()) || createdAt < getLegacyRetentionCutoff(days, now);
}

function getRetainedRoomRecordFilter(roomId, days, now = new Date()) {
  return {
    roomId,
    OR: [
      { expiresAt: { gt: now } },
      {
        expiresAt: null,
        createdAt: { gte: getLegacyRetentionCutoff(days, now) },
      },
    ],
  };
}

module.exports = {
  DEFAULT_RETENTION_DAYS,
  MAX_RETENTION_DAYS,
  MIN_RETENTION_DAYS,
  normalizeRetentionDays,
  getRoomRecordExpiry,
  getRoomRecordExpiryWithParent,
  getRoomRecordTimestamps,
  getLegacyRetentionCutoff,
  isRoomRecordExpired,
  getRetainedRoomRecordFilter,
};
