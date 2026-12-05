-- DropIndex
DROP INDEX "Notification_userId_helpRequestId_type_key";

-- CreateIndex
CREATE INDEX "Notification_userId_helpRequestId_type_idx" ON "Notification"("userId", "helpRequestId", "type");
