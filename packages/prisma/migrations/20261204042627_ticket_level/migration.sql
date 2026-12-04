-- AlterTable
ALTER TABLE "Ticket" ADD COLUMN     "level" INTEGER;

-- AlterTable
ALTER TABLE "TicketType" ADD COLUMN     "usesLevel" BOOLEAN NOT NULL DEFAULT false;
