/*
  Warnings:

  - You are about to drop the column `photoUrl` on the `ServiceRequest` table. All the data in the column will be lost.

*/
-- AlterTable
ALTER TABLE "ServiceRequest" DROP COLUMN "photoUrl",
ADD COLUMN     "photoFile" TEXT;
