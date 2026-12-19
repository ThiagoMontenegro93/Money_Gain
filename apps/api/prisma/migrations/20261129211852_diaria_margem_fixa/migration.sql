-- CreateEnum
CREATE TYPE "LoanSchedule" AS ENUM ('PRICE', 'FLAT');

-- AlterTable
ALTER TABLE "Loan" ADD COLUMN     "flatFullPayoff" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "schedule" "LoanSchedule" NOT NULL DEFAULT 'PRICE',
ADD COLUMN     "skipHolidays" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "skipSundays" BOOLEAN NOT NULL DEFAULT false;
