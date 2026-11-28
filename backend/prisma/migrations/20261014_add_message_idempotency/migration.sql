ALTER TABLE "ChatMessage" ADD COLUMN IF NOT EXISTS "clientMessageId" TEXT;
ALTER TABLE "DirectMessage" ADD COLUMN IF NOT EXISTS "clientMessageId" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "ChatMessage_roomId_userId_clientMessageId_key"
ON "ChatMessage"("roomId", "userId", "clientMessageId");

CREATE UNIQUE INDEX IF NOT EXISTS "DirectMessage_fromUserId_toUserId_clientMessageId_key"
ON "DirectMessage"("fromUserId", "toUserId", "clientMessageId");
