-- AlterTable
ALTER TABLE "HelpRequest" ADD COLUMN     "isEmergency" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "EmergencySimulation" (
    "id" TEXT NOT NULL,
    "helpRequestId" TEXT NOT NULL,
    "reporterId" TEXT NOT NULL,
    "notes" TEXT,
    "isTest" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmergencySimulation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "EmergencySimulation_helpRequestId_key" ON "EmergencySimulation"("helpRequestId");

-- CreateIndex
CREATE INDEX "EmergencySimulation_reporterId_idx" ON "EmergencySimulation"("reporterId");

-- AddForeignKey
ALTER TABLE "EmergencySimulation" ADD CONSTRAINT "EmergencySimulation_helpRequestId_fkey" FOREIGN KEY ("helpRequestId") REFERENCES "HelpRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmergencySimulation" ADD CONSTRAINT "EmergencySimulation_reporterId_fkey" FOREIGN KEY ("reporterId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
