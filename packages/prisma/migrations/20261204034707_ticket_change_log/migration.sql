-- CreateEnum
CREATE TYPE "TicketChangeField" AS ENUM ('handler', 'internalNotes', 'resolutionNotes');

-- CreateTable
CREATE TABLE "TicketChange" (
    "id" SERIAL NOT NULL,
    "ticketId" TEXT NOT NULL,
    "field" "TicketChangeField" NOT NULL,
    "previousValue" TEXT,
    "newValue" TEXT,
    "changedById" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TicketChange_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TicketChange_ticketId_createdAt_idx" ON "TicketChange"("ticketId", "createdAt");

-- AddForeignKey
ALTER TABLE "TicketChange" ADD CONSTRAINT "TicketChange_changedById_fkey" FOREIGN KEY ("changedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TicketChange" ADD CONSTRAINT "TicketChange_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "Ticket"("id") ON DELETE CASCADE ON UPDATE CASCADE;
