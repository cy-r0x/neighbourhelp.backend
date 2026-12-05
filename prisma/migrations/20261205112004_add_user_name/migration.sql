-- AlterTable
ALTER TABLE "User" ADD COLUMN "name" TEXT NOT NULL DEFAULT '';

UPDATE "User"
SET "name" = split_part("email", '@', 1)
WHERE "name" = '';

ALTER TABLE "User" ALTER COLUMN "name" DROP DEFAULT;
