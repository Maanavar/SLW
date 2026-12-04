import { prisma } from '../db/prisma';

export async function listActivityLogs(params: {
  limit: number;
  offset: number;
  entityType?: string;
  action?: string;
}) {
  const where = {
    ...(params.entityType ? { entityType: params.entityType } : {}),
    ...(params.action ? { action: params.action } : {}),
  };

  const [items, total] = await Promise.all([
    prisma.activityLog.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: params.offset,
      take: params.limit,
    }),
    prisma.activityLog.count({ where }),
  ]);

  return { total, limit: params.limit, offset: params.offset, items };
}
