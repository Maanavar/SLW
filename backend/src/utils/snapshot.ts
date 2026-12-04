import { Prisma } from '@prisma/client';

/**
 * Turns an activity-log `before` snapshot back into the data for `create`.
 *
 * Snapshots are JSON: dates arrive as ISO strings and a null Json column has no valid `create`
 * form. Keys are filtered through the live Prisma model so a column dropped since the snapshot
 * was taken cannot make the restore fail, and one added since simply takes its default.
 */
export function snapshotToCreateData(modelName: string, snapshot: unknown): Record<string, unknown> {
  const model = Prisma.dmmf.datamodel.models.find((candidate) => candidate.name === modelName);
  if (!model) {
    throw new Error(`Unknown model ${modelName}`);
  }
  if (typeof snapshot !== 'object' || snapshot === null || Array.isArray(snapshot)) {
    throw new Error('Snapshot is not an object');
  }

  const source = snapshot as Record<string, unknown>;
  const data: Record<string, unknown> = {};
  for (const field of model.fields) {
    if (field.kind !== 'scalar' || !(field.name in source)) continue;
    const value = source[field.name];
    if (field.type === 'Json' && value === null) continue;
    data[field.name] = field.type === 'DateTime' && typeof value === 'string' ? new Date(value) : value;
  }
  return data;
}
