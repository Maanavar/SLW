-- "History of one record" lookups filter on (entityType, entityId) and otherwise scan the log.
CREATE INDEX "activity_logs_entityType_entityId_idx" ON "activity_logs"("entityType", "entityId");
