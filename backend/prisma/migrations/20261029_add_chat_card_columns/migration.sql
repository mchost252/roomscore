-- Chat cards that travel as structured JSON. `IF NOT EXISTS` keeps this safe
-- on databases that already received a column through `prisma db push`
-- (the local/dev path), while `prisma migrate deploy` catches databases that
-- only ever ran migrations.

-- AlterTable
ALTER TABLE "ChatMessage" ADD COLUMN IF NOT EXISTS "habitShare" JSONB;
ALTER TABLE "ChatMessage" ADD COLUMN IF NOT EXISTS "linkPreview" JSONB;

-- AlterTable
ALTER TABLE "DirectMessage" ADD COLUMN IF NOT EXISTS "habitShare" JSONB;
ALTER TABLE "DirectMessage" ADD COLUMN IF NOT EXISTS "linkPreview" JSONB;
