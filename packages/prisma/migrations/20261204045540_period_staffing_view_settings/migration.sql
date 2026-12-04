-- AlterTable
ALTER TABLE "Period" ADD COLUMN     "hideUnstaffed" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "isDefault" BOOLEAN NOT NULL DEFAULT false;
