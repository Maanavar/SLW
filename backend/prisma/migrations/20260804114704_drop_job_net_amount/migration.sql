-- Drop `jobs.netAmount`.
--
-- The column stored an exact copy of `amount` under a name that said "net". Nothing ever
-- read it: every net figure is derived at render time by getJobNetValue(). It was also
-- already wrong for agent work, where the app's net is the agent commission (e.g. 500)
-- while this column held the full billed amount (e.g. 10000) — a figure reachable through
-- Adminer, Prisma Studio, pg_dump and the documented /api/jobs response.
ALTER TABLE "jobs" DROP COLUMN "netAmount";
