-- CreateEnum
CREATE TYPE "OfferStatus" AS ENUM ('PENDING', 'ACCEPTED', 'DENIED', 'WITHDRAWN');

-- CreateTable
CREATE TABLE "HelpOffer" (
    "id" TEXT NOT NULL,
    "helpRequestId" TEXT NOT NULL,
    "helperId" TEXT NOT NULL,
    "status" "OfferStatus" NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HelpOffer_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "HelpOffer_helperId_status_idx" ON "HelpOffer"("helperId", "status");

-- CreateIndex
CREATE INDEX "HelpOffer_helpRequestId_status_idx" ON "HelpOffer"("helpRequestId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "HelpOffer_helpRequestId_helperId_key" ON "HelpOffer"("helpRequestId", "helperId");

-- AddForeignKey
ALTER TABLE "HelpOffer" ADD CONSTRAINT "HelpOffer_helpRequestId_fkey" FOREIGN KEY ("helpRequestId") REFERENCES "HelpRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HelpOffer" ADD CONSTRAINT "HelpOffer_helperId_fkey" FOREIGN KEY ("helperId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
