ALTER TABLE "ChatMessage"
ADD COLUMN "expiresAt" TIMESTAMP(3);

ALTER TABLE "RoomTaskNode"
ADD COLUMN "expiresAt" TIMESTAMP(3);

CREATE INDEX "ChatMessage_roomId_expiresAt_idx"
ON "ChatMessage"("roomId", "expiresAt");

CREATE INDEX "RoomTaskNode_roomId_expiresAt_idx"
ON "RoomTaskNode"("roomId", "expiresAt");

UPDATE "ChatMessage" AS message
SET "expiresAt" = message."createdAt" + (
  LEAST(5, GREATEST(1, COALESCE(room."chatRetentionDays", 5))) * INTERVAL '1 day'
)
FROM "Room" AS room
WHERE message."roomId" = room."id"
  AND message."expiresAt" IS NULL;

UPDATE "RoomTaskNode" AS node
SET "expiresAt" = node."createdAt" + (
  LEAST(5, GREATEST(1, COALESCE(room."chatRetentionDays", 5))) * INTERVAL '1 day'
)
FROM "Room" AS room
WHERE node."roomId" = room."id"
  AND node."expiresAt" IS NULL;

CREATE TABLE "RoomRetentionChange" (
  "id" TEXT NOT NULL,
  "roomId" TEXT NOT NULL,
  "changedById" TEXT NOT NULL,
  "previousDays" INTEGER NOT NULL,
  "newDays" INTEGER NOT NULL,
  "changedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "RoomRetentionChange_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "RoomRetentionChange_roomId_fkey"
    FOREIGN KEY ("roomId") REFERENCES "Room"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "RoomRetentionChange_changedById_fkey"
    FOREIGN KEY ("changedById") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "RoomRetentionChange_roomId_changedAt_idx"
ON "RoomRetentionChange"("roomId", "changedAt");

CREATE INDEX "RoomRetentionChange_changedById_changedAt_idx"
ON "RoomRetentionChange"("changedById", "changedAt");
