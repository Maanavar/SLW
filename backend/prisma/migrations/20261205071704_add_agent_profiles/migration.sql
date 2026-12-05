-- CreateTable
CREATE TABLE "agent_profiles" (
    "id" SERIAL NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "pan" VARCHAR(10),
    "deducteeType" VARCHAR(20) NOT NULL DEFAULT 'individual',
    "tdsSection" VARCHAR(20),
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "agent_profiles_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "agent_profiles_name_key" ON "agent_profiles"("name");
