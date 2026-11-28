-- Add room lifecycle state expected by the API and lifecycle worker.
ALTER TABLE "Room" ADD COLUMN IF NOT EXISTS "status" TEXT DEFAULT 'active';
ALTER TABLE "Room" ADD COLUMN IF NOT EXISTS "freezePeriodDays" INTEGER DEFAULT 0;
ALTER TABLE "Room" ADD COLUMN IF NOT EXISTS "freezeUntil" TIMESTAMP(3);
ALTER TABLE "Room" ADD COLUMN IF NOT EXISTS "autoRollover" BOOLEAN DEFAULT false;

-- Legacy inactive rooms predate lifecycle state and are already ended. Preserve
-- any explicit frozen/deleted state from a partial rollout.
UPDATE "Room"
SET "status" = 'ended'
WHERE "isActive" = false AND ("status" IS NULL OR "status" = 'active');

UPDATE "Room" SET "status" = 'active' WHERE "status" IS NULL OR "status" = '';
UPDATE "Room" SET "freezePeriodDays" = 0 WHERE "freezePeriodDays" IS NULL;
UPDATE "Room" SET "autoRollover" = false WHERE "autoRollover" IS NULL;

ALTER TABLE "Room" ALTER COLUMN "status" SET DEFAULT 'active';
ALTER TABLE "Room" ALTER COLUMN "status" SET NOT NULL;
ALTER TABLE "Room" ALTER COLUMN "freezePeriodDays" SET DEFAULT 0;
ALTER TABLE "Room" ALTER COLUMN "freezePeriodDays" SET NOT NULL;
ALTER TABLE "Room" ALTER COLUMN "autoRollover" SET DEFAULT false;
ALTER TABLE "Room" ALTER COLUMN "autoRollover" SET NOT NULL;

-- Existing invitations need a deterministic, collision-free code before the
-- schema can enforce the required unique field.
ALTER TABLE "RoomInvitation" ADD COLUMN IF NOT EXISTS "code" TEXT;
UPDATE "RoomInvitation"
SET "code" = 'legacy_' || "id"
WHERE "code" IS NULL OR "code" = '';

WITH duplicate_codes AS (
  SELECT "id", ROW_NUMBER() OVER (PARTITION BY "code" ORDER BY "id") AS duplicate_number
  FROM "RoomInvitation"
)
UPDATE "RoomInvitation" AS invitation
SET "code" = 'legacy_' || invitation."id"
FROM duplicate_codes
WHERE invitation."id" = duplicate_codes."id"
  AND duplicate_codes.duplicate_number > 1;

ALTER TABLE "RoomInvitation" ALTER COLUMN "code" SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "RoomInvitation_code_key"
ON "RoomInvitation"("code");

CREATE INDEX IF NOT EXISTS "RoomInvitation_code_idx"
ON "RoomInvitation"("code");
