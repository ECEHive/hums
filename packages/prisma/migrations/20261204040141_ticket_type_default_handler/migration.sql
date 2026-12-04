-- AlterTable
ALTER TABLE "TicketType" ADD COLUMN     "defaultHandlerId" INTEGER;

-- AddForeignKey
ALTER TABLE "TicketType" ADD CONSTRAINT "TicketType_defaultHandlerId_fkey" FOREIGN KEY ("defaultHandlerId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
