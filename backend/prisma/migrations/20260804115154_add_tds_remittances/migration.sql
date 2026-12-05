-- CreateTable
CREATE TABLE "tds_remittances" (
    "id" SERIAL NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "date" VARCHAR(10) NOT NULL,
    "periodFrom" VARCHAR(10) NOT NULL,
    "periodTo" VARCHAR(10) NOT NULL,
    "challanNumber" VARCHAR(60),
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "tds_remittances_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "tds_remittances_date_idx" ON "tds_remittances"("date");

-- CreateIndex
CREATE INDEX "tds_remittances_periodFrom_periodTo_idx" ON "tds_remittances"("periodFrom", "periodTo");

