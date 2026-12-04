-- Agent payouts (cash paid to an agent on agent work) are stored alongside worker payouts, and a
-- commission worker can be flagged as an external agent. Both were sent by the UI but dropped.
ALTER TABLE "commission_workers" ADD COLUMN "isAgent" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "commission_payments" ADD COLUMN "paymentType" VARCHAR(10) NOT NULL DEFAULT 'worker';
ALTER TABLE "commission_payments" ADD COLUMN "agentName" VARCHAR(120);
