-- CreateTable
CREATE TABLE "job_card_photos" (
    "jobCardId" VARCHAR(30) NOT NULL,
    "mimeType" VARCHAR(40) NOT NULL,
    "data" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "job_card_photos_pkey" PRIMARY KEY ("jobCardId")
);

