import { prisma } from '../db/prisma';
import {
  deducteeTypeFromPan,
  type CreateAgentProfileInput,
  type UpdateAgentProfileInput,
} from '../domain/agentProfileSchemas';
import { HttpError } from '../middleware/httpError';
import { createActivityLog, type ActorContext } from './activityLogService';

/** Job cards carry the agent's name as typed, so names are compared trimmed and case-insensitively. */
export function agentNameKey(name: string): string {
  return name.trim().toLowerCase();
}

export async function listAgentProfiles() {
  return prisma.agentProfile.findMany({ orderBy: { name: 'asc' } });
}

async function assertNameFree(name: string, exceptId?: number) {
  const clash = await prisma.agentProfile.findFirst({
    where: { name: { equals: name, mode: 'insensitive' }, ...(exceptId ? { id: { not: exceptId } } : {}) },
    select: { id: true },
  });
  if (clash) {
    throw new HttpError(409, `An agent named "${name}" already exists.`);
  }
}

export async function createAgentProfile(payload: CreateAgentProfileInput, actor: ActorContext) {
  await assertNameFree(payload.name);

  const created = await prisma.agentProfile.create({
    data: {
      ...payload,
      deducteeType: payload.deducteeType ?? deducteeTypeFromPan(payload.pan) ?? 'individual',
    },
  });

  await createActivityLog({
    actor,
    entityType: 'AGENT_PROFILE',
    action: 'CREATE',
    entityId: String(created.id),
    message: `Agent profile created: ${created.name}`,
    after: created,
  });

  return created;
}

export async function updateAgentProfile(
  agentId: number,
  payload: UpdateAgentProfileInput,
  actor: ActorContext
) {
  const existing = await prisma.agentProfile.findUnique({ where: { id: agentId } });
  if (!existing) {
    throw new HttpError(404, 'Agent profile not found');
  }
  if (payload.name !== undefined) {
    await assertNameFree(payload.name, agentId);
  }

  // A new PAN re-derives the deductee type unless the caller names one explicitly.
  const derivedType =
    payload.deducteeType === undefined && payload.pan ? deducteeTypeFromPan(payload.pan) : null;
  const updated = await prisma.agentProfile.update({
    where: { id: agentId },
    data: { ...payload, ...(derivedType ? { deducteeType: derivedType } : {}) },
  });

  await createActivityLog({
    actor,
    entityType: 'AGENT_PROFILE',
    action: 'UPDATE',
    entityId: String(updated.id),
    message: `Agent profile updated: ${updated.name}`,
    before: existing,
    after: updated,
  });

  return updated;
}

export async function deleteAgentProfile(agentId: number, actor: ActorContext) {
  const existing = await prisma.agentProfile.findUnique({ where: { id: agentId } });
  if (!existing) {
    throw new HttpError(404, 'Agent profile not found');
  }

  await prisma.agentProfile.delete({ where: { id: agentId } });

  await createActivityLog({
    actor,
    entityType: 'AGENT_PROFILE',
    action: 'DELETE',
    entityId: String(existing.id),
    message: `Agent profile deleted: ${existing.name}`,
    before: existing,
  });
}
