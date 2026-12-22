-- Marks a voucher as money paid ahead of the work, so it can settle job cards booked after its date.
ALTER TABLE "payments" ADD COLUMN "isAdvance" BOOLEAN NOT NULL DEFAULT false;
