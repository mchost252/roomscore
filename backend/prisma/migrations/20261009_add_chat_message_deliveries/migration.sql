CREATE TABLE "ChatMessageDelivery" (
    "id" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "roomId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "deliveredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ChatMessageDelivery_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ChatMessageDelivery_messageId_userId_key"
ON "ChatMessageDelivery"("messageId", "userId");

CREATE INDEX "ChatMessageDelivery_roomId_messageId_idx"
ON "ChatMessageDelivery"("roomId", "messageId");

CREATE INDEX "ChatMessageDelivery_userId_idx"
ON "ChatMessageDelivery"("userId");

ALTER TABLE "ChatMessageDelivery"
ADD CONSTRAINT "ChatMessageDelivery_messageId_fkey"
FOREIGN KEY ("messageId") REFERENCES "ChatMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE;
