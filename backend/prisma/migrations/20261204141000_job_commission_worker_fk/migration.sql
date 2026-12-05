-- Jobs pointed at their commission worker by a bare id, so a deleted worker (or a bad import)
-- left jobs attributing commission to nobody. Clear ids that already point at nothing — the job
-- keeps "commissionWorkerName", which the reports fall back to — then enforce it going forward.
UPDATE "jobs" SET "commissionWorkerId" = NULL
WHERE "commissionWorkerId" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "commission_workers" w WHERE w."id" = "jobs"."commissionWorkerId");

ALTER TABLE "jobs"
  ADD CONSTRAINT "jobs_commissionWorkerId_fkey"
  FOREIGN KEY ("commissionWorkerId") REFERENCES "commission_workers"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
