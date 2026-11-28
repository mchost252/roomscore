ALTER TABLE "User" ADD COLUMN "displayName" TEXT;
ALTER TABLE "User" ADD COLUMN "displayNameNormalized" TEXT;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "usernameChangedAt" TIMESTAMP(3);

UPDATE "User"
SET "displayName" = "username",
    "displayNameNormalized" = LOWER("username")
WHERE "displayName" IS NULL;

CREATE INDEX "User_displayNameNormalized_idx" ON "User"("displayNameNormalized");

DROP INDEX IF EXISTS "User_invitedById_key";
CREATE INDEX IF NOT EXISTS "User_invitedById_idx" ON "User"("invitedById");

ALTER TABLE "DirectMessage"
  ADD COLUMN IF NOT EXISTS "status" TEXT NOT NULL DEFAULT 'sent';

DROP INDEX IF EXISTS "DirectMessage_fromUserId_toUserId_clientMessageId_key";
CREATE UNIQUE INDEX IF NOT EXISTS "DirectMessage_fromUserId_clientMessageId_key"
  ON "DirectMessage"("fromUserId", "clientMessageId");
