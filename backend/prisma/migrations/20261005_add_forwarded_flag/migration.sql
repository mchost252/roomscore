-- Forwarded-message attribution.
--
-- `forwarded` marks a message that is someone else's content passed on to a new
-- destination. It is set by the SERVER from the source message's ownership, never
-- accepted from the client, so the label can be neither forged nor stripped.
--
-- A user forwarding their own message leaves this false: the message is still
-- theirs, so no "Forwarded" label is shown.
--
-- `forwardCount` is incremented each time a message is forwarded. Nothing reads it
-- yet, but having it from the start means a "Forwarded many times" label can be
-- added later without another migration.

-- AlterTable
ALTER TABLE "DirectMessage" ADD COLUMN "forwarded" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "ChatMessage" ADD COLUMN "forwarded" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "DirectMessage" ADD COLUMN "forwardCount" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "ChatMessage" ADD COLUMN "forwardCount" INTEGER NOT NULL DEFAULT 0;