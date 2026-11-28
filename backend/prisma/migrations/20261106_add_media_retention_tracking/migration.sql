CREATE TABLE IF NOT EXISTS "MediaFile" (
  "id" TEXT NOT NULL,
  "url" TEXT NOT NULL,
  "publicId" TEXT NOT NULL,
  "mimeType" TEXT,
  "bytes" INTEGER,
  "refCount" INTEGER NOT NULL DEFAULT 0,
  "uploadedById" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "MediaFile_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "MediaFile_uploadedById_fkey"
    FOREIGN KEY ("uploadedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

ALTER TABLE "MediaFile" ADD COLUMN IF NOT EXISTS "resourceType" TEXT NOT NULL DEFAULT 'image';
ALTER TABLE "MediaFile" ADD COLUMN IF NOT EXISTS "deleteAfter" TIMESTAMP(3);
ALTER TABLE "MediaFile" ADD COLUMN IF NOT EXISTS "fallbackDeleteAt" TIMESTAMP(3);
ALTER TABLE "MediaFile" ADD COLUMN IF NOT EXISTS "deletedAt" TIMESTAMP(3);

CREATE UNIQUE INDEX IF NOT EXISTS "MediaFile_url_key" ON "MediaFile"("url");
CREATE UNIQUE INDEX IF NOT EXISTS "MediaFile_publicId_key" ON "MediaFile"("publicId");
CREATE INDEX IF NOT EXISTS "MediaFile_publicId_idx" ON "MediaFile"("publicId");
CREATE INDEX IF NOT EXISTS "MediaFile_uploadedById_idx" ON "MediaFile"("uploadedById");
CREATE INDEX IF NOT EXISTS "MediaFile_deleteAfter_idx" ON "MediaFile"("deleteAfter");
CREATE INDEX IF NOT EXISTS "MediaFile_fallbackDeleteAt_idx" ON "MediaFile"("fallbackDeleteAt");

CREATE TABLE IF NOT EXISTS "MediaDeliveryReceipt" (
  "id" TEXT NOT NULL,
  "mediaFileId" TEXT NOT NULL,
  "messageId" TEXT NOT NULL,
  "messageType" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "downloadedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "MediaDeliveryReceipt_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "MediaDeliveryReceipt_mediaFileId_fkey"
    FOREIGN KEY ("mediaFileId") REFERENCES "MediaFile"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "MediaDeliveryReceipt_mediaFileId_messageId_userId_key"
  ON "MediaDeliveryReceipt"("mediaFileId", "messageId", "userId");
CREATE INDEX IF NOT EXISTS "MediaDeliveryReceipt_messageId_userId_idx"
  ON "MediaDeliveryReceipt"("messageId", "userId");
CREATE INDEX IF NOT EXISTS "MediaDeliveryReceipt_mediaFileId_downloadedAt_idx"
  ON "MediaDeliveryReceipt"("mediaFileId", "downloadedAt");

CREATE TABLE IF NOT EXISTS "MediaDeleteQueue" (
  "id" TEXT NOT NULL,
  "publicId" TEXT NOT NULL,
  "url" TEXT,
  "reason" TEXT NOT NULL DEFAULT 'retention_expired',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "maxAttempts" INTEGER NOT NULL DEFAULT 5,
  "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "MediaDeleteQueue_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "MediaDeleteQueue_publicId_key" ON "MediaDeleteQueue"("publicId");
CREATE INDEX IF NOT EXISTS "MediaDeleteQueue_nextAttemptAt_idx" ON "MediaDeleteQueue"("nextAttemptAt");
CREATE INDEX IF NOT EXISTS "MediaDeleteQueue_attempts_idx" ON "MediaDeleteQueue"("attempts");
