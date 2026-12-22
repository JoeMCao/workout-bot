import "dotenv/config";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import { saveCoachingContextSchema, saveBodyCompositionScanSchema } from "../lib/coaching-context-validation";

// Private evidence is supplied at runtime, never embedded in public source or migrations.
const importSchema = z.object({
  coachingContext: saveCoachingContextSchema.optional(),
  scans: z.array(saveBodyCompositionScanSchema).max(50).default([])
}).strict();

async function main() {
  const args = process.argv.slice(2);
  const file = args.find((arg) => arg.startsWith("--file="))?.slice(7);
  if (!file) throw new Error("Provide --file=/absolute/path/to/private-baseline.json. Defaults to validation only; --apply also requires --expect-host=HOST.");
  const input = importSchema.parse(JSON.parse(await readFile(file, "utf8")));
  if (!input.coachingContext && !input.scans.length) throw new Error("Import contains no records.");
  const identities = input.scans.map((scan) => JSON.stringify([scan.provider, scan.sourceRecordId]));
  const ids = [input.coachingContext?.clientEventId, ...input.scans.map((scan) => scan.clientEventId)].filter(Boolean);
  if (new Set(identities).size !== identities.length || new Set(ids).size !== ids.length) throw new Error("Duplicate scan identities or event IDs in import.");
  console.log(JSON.stringify({ validated: true, coachingContext: Boolean(input.coachingContext), scans: input.scans.length, mode: args.includes("--apply") ? "apply" : "validation_only" }));
  if (!args.includes("--apply")) return;
  const expectedHost = args.find((arg) => arg.startsWith("--expect-host="))?.slice(14);
  const databaseUrl = new URL(process.env.DATABASE_URL ?? "");
  if (!expectedHost || databaseUrl.hostname !== expectedHost) throw new Error("Database host does not match explicit --expect-host. No records written.");
  const { saveCoachingContext, saveBodyCompositionScan } = await import("../lib/services/coaching-context");
  const { prisma } = await import("../lib/prisma");
  try {
    if (input.coachingContext) {
      const result = await saveCoachingContext(input.coachingContext, "import");
      console.log(JSON.stringify({ entity: "CoachingContext", id: result.receipt.entityId, version: result.value.version, status: result.receipt.status }));
    }
    for (const scan of input.scans) {
      const result = await saveBodyCompositionScan(scan, "import");
      console.log(JSON.stringify({ entity: "BodyCompositionScan", id: result.receipt.entityId, version: result.value.version, status: result.receipt.status }));
    }
  } finally { await prisma.$disconnect(); }
}
main().catch((error) => {
  // Each record is independently transactional. Re-running the SAME file safely
  // resumes after partial failure using its stable event IDs and original payloads.
  console.error(error instanceof z.ZodError ? "Invalid private import file; no import started." : error instanceof Error ? error.message : "Import failed.");
  process.exitCode = 1;
});
