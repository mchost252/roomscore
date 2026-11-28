CREATE TABLE "DirectChatTag" (
  "id" TEXT NOT NULL,
  "userAId" TEXT NOT NULL,
  "userBId" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "dueAt" TIMESTAMP(3),
  "pinnedById" TEXT NOT NULL,
  "pinnedByName" TEXT NOT NULL,
  "sourceMessageId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "DirectChatTag_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "DirectChatTag_pair_order_check" CHECK ("userAId" < "userBId"),
  CONSTRAINT "DirectChatTag_label_check" CHECK (char_length("label") BETWEEN 1 AND 24),
  CONSTRAINT "DirectChatTag_type_check" CHECK ("type" IN ('note', 'deadline', 'rule')),
  CONSTRAINT "DirectChatTag_userAId_fkey" FOREIGN KEY ("userAId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "DirectChatTag_userBId_fkey" FOREIGN KEY ("userBId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "DirectChatTag_pinnedById_fkey" FOREIGN KEY ("pinnedById") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "DirectChatTag_sourceMessageId_fkey" FOREIGN KEY ("sourceMessageId") REFERENCES "DirectMessage"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX "DirectChatTag_userAId_userBId_createdAt_idx"
  ON "DirectChatTag"("userAId", "userBId", "createdAt");
CREATE INDEX "DirectChatTag_sourceMessageId_idx"
  ON "DirectChatTag"("sourceMessageId");

CREATE OR REPLACE FUNCTION enforce_direct_chat_tag_limit()
RETURNS TRIGGER AS $$
BEGIN
  IF (
    SELECT COUNT(*)
    FROM "DirectChatTag"
    WHERE "userAId" = NEW."userAId" AND "userBId" = NEW."userBId"
  ) >= 3 THEN
    RAISE EXCEPTION 'DIRECT_CHAT_TAG_LIMIT';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "DirectChatTag_limit_trigger"
BEFORE INSERT ON "DirectChatTag"
FOR EACH ROW EXECUTE FUNCTION enforce_direct_chat_tag_limit();

ALTER TABLE "DirectMessage"
  ADD COLUMN IF NOT EXISTS "type" TEXT NOT NULL DEFAULT 'user',
  ADD COLUMN IF NOT EXISTS "kind" TEXT NOT NULL DEFAULT 'text',
  ADD COLUMN IF NOT EXISTS "payload" JSONB,
  ADD COLUMN IF NOT EXISTS "scheduledFor" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "DirectMessage_status_scheduledFor_idx"
  ON "DirectMessage"("status", "scheduledFor");

ALTER TABLE "ChatMessage"
  ADD COLUMN IF NOT EXISTS "kind" TEXT NOT NULL DEFAULT 'text',
  ADD COLUMN IF NOT EXISTS "payload" JSONB;
