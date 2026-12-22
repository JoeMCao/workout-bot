import type { z } from "zod";
import { prisma } from "@/lib/prisma";
import { runIdempotentWrite, type WriteSource } from "@/lib/idempotency";
import { coachingContextContentSchema, bodyCompositionContentSchema, saveCoachingContextSchema, saveBodyCompositionScanSchema } from "@/lib/coaching-context-validation";
import { ConflictError } from "@/lib/services/errors";

export async function getCoachingContext() {
  const row = await prisma.coachingContext.findUnique({ where: { id: "default" } });
  return row ? {
    ...coachingContextContentSchema.parse({ objectives: row.objectives, constraints: row.constraints,
      briefing: row.briefing, approvedOn: row.approvedOn, sourceNote: row.sourceNote }),
    version: row.version, createdAt: row.createdAt, updatedAt: row.updatedAt
  } : null;
}

export async function getBodyCompositionScans() {
  const rows = await prisma.bodyCompositionScan.findMany({
    orderBy: [{ measuredOn: "desc" }, { measuredTime: { sort: "desc", nulls: "last" } }, { id: "desc" }], take: 3
  });
  const scans = rows.map((row) => ({ ...bodyCompositionContentSchema.parse(row.data),
    id: row.id, version: row.version, createdAt: row.createdAt, updatedAt: row.updatedAt }));
  return { latest: scans[0] ?? null, scans,
    note: "DEXA scans are dated baselines, separate from home-scale readings. Lean tissue is not muscle alone. RMR is estimated. Import time is not measurement time." };
}

export async function saveCoachingContext(input: z.infer<typeof saveCoachingContextSchema>, source: WriteSource = "mcp") {
  const body = saveCoachingContextSchema.parse(input);
  const { clientEventId, expectedVersion, confirm: _confirm, ...content } = body;
  return runIdempotentWrite({
    clientEventId, operation: "save_coaching_context", entityType: "CoachingContext", payload: body, source,
    write: async (tx) => {
      if (expectedVersion === 0) {
        const inserted = await tx.coachingContext.createMany({ data: { id: "default", ...content }, skipDuplicates: true });
        if (!inserted.count) throw new ConflictError("Read the current coaching context before replacing it.", "VERSION_CONFLICT");
      } else {
        const updated = await tx.coachingContext.updateMany({ where: { id: "default", version: expectedVersion },
          data: { ...content, version: { increment: 1 } } });
        if (!updated.count) throw new ConflictError("Coaching context changed. Re-read and reconcile before saving.", "VERSION_CONFLICT");
      }
      return { entityId: "default", value: await tx.coachingContext.findUniqueOrThrow({ where: { id: "default" } }) };
    },
    read: (tx, id) => tx.coachingContext.findUniqueOrThrow({ where: { id } })
  });
}

export async function saveBodyCompositionScan(input: z.infer<typeof saveBodyCompositionScanSchema>, source: WriteSource = "mcp") {
  const body = saveBodyCompositionScanSchema.parse(input);
  const { clientEventId, expectedVersion, confirm: _confirm, ...content } = body;
  const { provider, sourceRecordId, method, measuredOn, measuredTime, timezone } = content;
  const identity = { provider, sourceRecordId };
  const data = { method, measuredOn, measuredTime, timezone, data: content };
  return runIdempotentWrite({
    clientEventId, operation: "save_body_composition_scan", entityType: "BodyCompositionScan", payload: body, source,
    write: async (tx) => {
      if (expectedVersion === 0) {
        const inserted = await tx.bodyCompositionScan.createMany({ data: { ...identity, ...data }, skipDuplicates: true });
        if (!inserted.count) throw new ConflictError("This provider scan already exists. Read its version before correcting it.", "VERSION_CONFLICT");
      } else {
        const updated = await tx.bodyCompositionScan.updateMany({ where: { ...identity, version: expectedVersion }, data: { ...data, version: { increment: 1 } } });
        if (!updated.count) throw new ConflictError("Scan changed or was not found. Re-read before correcting it.", "VERSION_CONFLICT");
      }
      const value = await tx.bodyCompositionScan.findUniqueOrThrow({ where: { provider_sourceRecordId: identity } });
      return { entityId: value.id, value };
    },
    read: (tx, id) => tx.bodyCompositionScan.findUniqueOrThrow({ where: { id } })
  });
}
