-- Bumped to end every session issued before it ("log out everywhere"); the JWT carries the
-- value it was issued under and requireAuth rejects a mismatch.
ALTER TABLE "users" ADD COLUMN "tokenVersion" INTEGER NOT NULL DEFAULT 0;
