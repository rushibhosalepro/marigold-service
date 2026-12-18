/*
  Warnings:

  - You are about to drop the `user` table. If the table is not empty, all the data it contains will be lost.

*/
-- CreateEnum
CREATE TYPE "Consent" AS ENUM ('granted', 'revoked', 'unknown');

-- CreateEnum
CREATE TYPE "EnrollmentStatus" AS ENUM ('active', 'pending', 'deceased');

-- CreateEnum
CREATE TYPE "RiskLevel" AS ENUM ('Low', 'Moderate', 'High', 'Very High');

-- CreateEnum
CREATE TYPE "ContactOutcome" AS ENUM ('reached', 'voicemail', 'no_answer', 'wrong_number');

-- CreateEnum
CREATE TYPE "IngestStatus" AS ENUM ('running', 'succeeded', 'failed');

-- DropTable
DROP TABLE "user";

-- CreateTable
CREATE TABLE "Tenant" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Tenant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Member" (
    "tenantId" TEXT NOT NULL,
    "memberKey" TEXT NOT NULL,
    "firstName" TEXT NOT NULL,
    "lastName" TEXT NOT NULL,
    "sex" TEXT,
    "birthYear" INTEGER,
    "preferredLanguage" TEXT,
    "phone" TEXT,
    "careManager" TEXT,
    "riskLevel" "RiskLevel",
    "consent" "Consent" NOT NULL DEFAULT 'unknown',
    "enrollmentStatus" "EnrollmentStatus" NOT NULL,
    "sourceGaps" TEXT[],
    "openGaps" TEXT[],
    "snapshotDate" DATE NOT NULL,
    "lastContactAt" TIMESTAMP(3),
    "lastContactOutcome" "ContactOutcome",
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Member_pkey" PRIMARY KEY ("tenantId","memberKey")
);

-- CreateTable
CREATE TABLE "Claim" (
    "tenantId" TEXT NOT NULL,
    "memberKey" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "serviceDate" DATE NOT NULL,
    "receivedDate" DATE NOT NULL,
    "note" TEXT NOT NULL,

    CONSTRAINT "Claim_pkey" PRIMARY KEY ("tenantId","memberKey","code","serviceDate")
);

-- CreateTable
CREATE TABLE "Outcome" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "memberKey" TEXT NOT NULL,
    "outcome" "ContactOutcome" NOT NULL,
    "contactedAt" TIMESTAMP(3) NOT NULL,
    "recordedBy" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Outcome_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IngestRun" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "status" "IngestStatus" NOT NULL DEFAULT 'running',
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "membersRead" INTEGER NOT NULL DEFAULT 0,
    "membersNew" INTEGER NOT NULL DEFAULT 0,
    "membersUpdated" INTEGER NOT NULL DEFAULT 0,
    "claimsRead" INTEGER NOT NULL DEFAULT 0,
    "rejected" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,

    CONSTRAINT "IngestRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Member_tenantId_careManager_idx" ON "Member"("tenantId", "careManager");

-- CreateIndex
CREATE INDEX "Member_tenantId_careManager_riskLevel_idx" ON "Member"("tenantId", "careManager", "riskLevel");

-- CreateIndex
CREATE INDEX "Claim_tenantId_code_idx" ON "Claim"("tenantId", "code");

-- CreateIndex
CREATE INDEX "Outcome_tenantId_memberKey_contactedAt_idx" ON "Outcome"("tenantId", "memberKey", "contactedAt");

-- CreateIndex
CREATE UNIQUE INDEX "Outcome_tenantId_idempotencyKey_key" ON "Outcome"("tenantId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "IngestRun_tenantId_startedAt_idx" ON "IngestRun"("tenantId", "startedAt");

-- AddForeignKey
ALTER TABLE "Member" ADD CONSTRAINT "Member_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Claim" ADD CONSTRAINT "Claim_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Claim" ADD CONSTRAINT "Claim_tenantId_memberKey_fkey" FOREIGN KEY ("tenantId", "memberKey") REFERENCES "Member"("tenantId", "memberKey") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Outcome" ADD CONSTRAINT "Outcome_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Outcome" ADD CONSTRAINT "Outcome_tenantId_memberKey_fkey" FOREIGN KEY ("tenantId", "memberKey") REFERENCES "Member"("tenantId", "memberKey") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IngestRun" ADD CONSTRAINT "IngestRun_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
