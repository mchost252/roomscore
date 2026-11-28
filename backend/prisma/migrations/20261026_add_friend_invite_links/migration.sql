-- CreateTable
CREATE TABLE "FriendInvite" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "inviterId" TEXT NOT NULL,
    "roomId" TEXT,
    "expiresAt" TIMESTAMP(3),
    "maxUses" INTEGER,
    "uses" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'active',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FriendInvite_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "FriendInvite_code_key" ON "FriendInvite"("code");

-- CreateIndex
CREATE INDEX "FriendInvite_inviterId_idx" ON "FriendInvite"("inviterId");

-- CreateIndex
CREATE INDEX "FriendInvite_roomId_idx" ON "FriendInvite"("roomId");

-- CreateIndex
CREATE INDEX "FriendInvite_status_idx" ON "FriendInvite"("status");

-- AddForeignKey
ALTER TABLE "FriendInvite" ADD CONSTRAINT "FriendInvite_inviterId_fkey"
    FOREIGN KEY ("inviterId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "FriendInvite" ADD CONSTRAINT "FriendInvite_roomId_fkey"
    FOREIGN KEY ("roomId") REFERENCES "Room"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Add relation fields to User and Room
ALTER TABLE "User" ADD COLUMN "friendInvites" TEXT; -- placeholder for relation tracking, Prisma handles relations via FriendInvite.inviterId

-- Actually, Prisma relations are handled via the foreign key on FriendInvite.inviterId
-- No changes needed to User or Room tables for the relation itself
