-- Photo and document attachments on room chat and direct messages.
-- Matches the idempotent style of the other repair migrations so this can be
-- applied to databases that were created before these columns existed.
ALTER TABLE "ChatMessage" ADD COLUMN IF NOT EXISTS "mediaUrl" TEXT;
ALTER TABLE "ChatMessage" ADD COLUMN IF NOT EXISTS "mediaType" TEXT;
ALTER TABLE "ChatMessage" ADD COLUMN IF NOT EXISTS "mediaName" TEXT;
ALTER TABLE "ChatMessage" ADD COLUMN IF NOT EXISTS "mediaSize" INTEGER;

ALTER TABLE "DirectMessage" ADD COLUMN IF NOT EXISTS "mediaUrl" TEXT;
ALTER TABLE "DirectMessage" ADD COLUMN IF NOT EXISTS "mediaType" TEXT;
ALTER TABLE "DirectMessage" ADD COLUMN IF NOT EXISTS "mediaName" TEXT;
ALTER TABLE "DirectMessage" ADD COLUMN IF NOT EXISTS "mediaSize" INTEGER;

-- Per-user read receipts, so a room message only ticks blue once every active
-- member has actually seen it.
CREATE TABLE IF NOT EXISTS "ChatMessageRead" (
  "id" TEXT PRIMARY KEY,
  "messageId" TEXT NOT NULL,
  "roomId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "readAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ChatMessageRead_messageId_fkey"
    FOREIGN KEY ("messageId") REFERENCES "ChatMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "ChatMessageRead_messageId_userId_key"
  ON "ChatMessageRead"("messageId", "userId");
CREATE INDEX IF NOT EXISTS "ChatMessageRead_roomId_messageId_idx"
  ON "ChatMessageRead"("roomId", "messageId");
CREATE INDEX IF NOT EXISTS "ChatMessageRead_userId_idx"
  ON "ChatMessageRead"("userId");

-- Replies to media have no text, so the quoted preview needs to know the type.
ALTER TABLE "ChatMessage" ADD COLUMN IF NOT EXISTS "replyToMediaType" TEXT;
ALTER TABLE "ChatMessage" ADD COLUMN IF NOT EXISTS "replyToMediaName" TEXT;
ALTER TABLE "DirectMessage" ADD COLUMN IF NOT EXISTS "replyToMediaType" TEXT;
ALTER TABLE "DirectMessage" ADD COLUMN IF NOT EXISTS "replyToMediaName" TEXT;

-- Separates "their device got it" from "they opened it", so the tick is honest.
ALTER TABLE "DirectMessage" ADD COLUMN IF NOT EXISTS "deliveredAt" TIMESTAMP(3);
