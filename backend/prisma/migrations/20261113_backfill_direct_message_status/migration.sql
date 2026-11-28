-- The status column originally defaulted every legacy row to `sent`. Rebuild it
-- from the older receipt fields without touching scheduled or failed messages.
UPDATE "DirectMessage"
SET "status" = CASE
  WHEN "read" = true THEN 'seen'
  WHEN "deliveredAt" IS NOT NULL THEN 'delivered'
  ELSE 'sent'
END
WHERE "status" IS NULL OR "status" IN ('sent', 'read');

UPDATE "DirectMessage"
SET "read" = true
WHERE "status" = 'seen' AND "read" = false;
