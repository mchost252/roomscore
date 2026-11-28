CREATE TABLE "DeletedAccountEmail" (
  "id" TEXT NOT NULL,
  "emailHash" TEXT NOT NULL,
  "deletedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DeletedAccountEmail_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "DeletedAccountEmail_emailHash_key"
ON "DeletedAccountEmail"("emailHash");
