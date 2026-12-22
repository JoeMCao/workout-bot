CREATE TABLE "CoachingContext" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "version" INTEGER NOT NULL DEFAULT 1,
    "objectives" JSONB NOT NULL,
    "constraints" JSONB NOT NULL,
    "briefing" TEXT NOT NULL,
    "approvedOn" TEXT NOT NULL,
    "sourceNote" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CoachingContext_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "BodyCompositionScan" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "sourceRecordId" TEXT NOT NULL,
    "method" TEXT NOT NULL DEFAULT 'DEXA',
    "measuredOn" TEXT NOT NULL,
    "measuredTime" TEXT,
    "timezone" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "data" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "BodyCompositionScan_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "BodyCompositionScan_provider_sourceRecordId_key" ON "BodyCompositionScan"("provider", "sourceRecordId");
CREATE INDEX "BodyCompositionScan_measuredOn_measuredTime_idx" ON "BodyCompositionScan"("measuredOn", "measuredTime");
