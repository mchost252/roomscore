ALTER TABLE "Room"
ADD COLUMN "membersCanInvite" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "chatLocked" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "RoomInvitation" (
    "id" TEXT NOT NULL,
    "roomId" TEXT NOT NULL,
    "inviterId" TEXT NOT NULL,
    "inviteeId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RoomInvitation_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "RoomInvitation_roomId_inviteeId_key"
ON "RoomInvitation"("roomId", "inviteeId");

CREATE INDEX "RoomInvitation_inviteeId_status_idx"
ON "RoomInvitation"("inviteeId", "status");

CREATE INDEX "RoomInvitation_roomId_status_idx"
ON "RoomInvitation"("roomId", "status");

ALTER TABLE "RoomInvitation"
ADD CONSTRAINT "RoomInvitation_roomId_fkey"
FOREIGN KEY ("roomId") REFERENCES "Room"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "RoomInvitation"
ADD CONSTRAINT "RoomInvitation_inviterId_fkey"
FOREIGN KEY ("inviterId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "RoomInvitation"
ADD CONSTRAINT "RoomInvitation_inviteeId_fkey"
FOREIGN KEY ("inviteeId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
