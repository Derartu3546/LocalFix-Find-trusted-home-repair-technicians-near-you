/*
  Warnings:

  - You are about to drop the column `proofUrl` on the `TechnicianProfile` table. All the data in the column will be lost.

*/
-- AlterTable
ALTER TABLE "TechnicianProfile" DROP COLUMN "proofUrl",
ADD COLUMN     "proofFile" TEXT,
ADD COLUMN     "reviewNote" TEXT;
