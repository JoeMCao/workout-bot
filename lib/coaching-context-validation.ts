import { z } from "zod";
import { DEFAULT_USER_TIMEZONE, getLocalDateKey } from "./time";

// Store date-only evidence as a date, without manufacturing a measurement time.
export const evidenceDate = z.iso.date().refine(
  (value) => value <= getLocalDateKey(new Date(), DEFAULT_USER_TIMEZONE),
  "Evidence date cannot be in the future"
);
const eventId = z.string().trim().min(1).max(200);
const note = z.string().trim().min(1).max(2000);
const positiveMass = z.number().positive().max(2000);
const nonnegativeMass = z.number().min(0).max(2000);
const regions = z.object({
  head: nonnegativeMass.optional(), arms: nonnegativeMass.optional(),
  trunk: nonnegativeMass.optional(), legs: nonnegativeMass.optional()
}).strict();

export const coachingContextContentSchema = z.object({
  objectives: z.array(z.string().trim().min(1).max(1500)).max(12),
  constraints: z.array(z.string().trim().min(1).max(1500)).max(16),
  briefing: z.string().trim().max(6000),
  approvedOn: evidenceDate,
  sourceNote: note
}).strict();

export const saveCoachingContextSchema = coachingContextContentSchema.extend({
  clientEventId: eventId,
  expectedVersion: z.number().int().min(0),
  confirm: z.literal(true)
}).strict();

export const bodyCompositionContentSchema = z.object({
  provider: z.string().trim().min(1).max(100),
  sourceRecordId: eventId,
  method: z.literal("DEXA"),
  measuredOn: evidenceDate,
  measuredTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable().optional(),
  timezone: z.string().max(100).refine((value) => {
    try { new Intl.DateTimeFormat("en", { timeZone: value }); return true; }
    catch { return false; }
  }, "Invalid IANA timezone").nullable().optional(),
  sourceUrl: z.url().max(2000).refine((value) => {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  }, "Use an HTTPS source URL without credentials").optional(),
  sourceNote: note,
  totalMassLb: positiveMass,
  bodyFatPercent: z.number().min(0).max(100),
  fatMassLb: nonnegativeMass,
  leanSoftTissueMassLb: nonnegativeMass,
  boneMineralContentLb: nonnegativeMass,
  boneMineralContentG: z.number().min(0).max(50000).optional(),
  visceralFatMassLb: nonnegativeMass.optional(),
  wholeBodyBoneDensityGPerCm2: z.number().positive().max(5).optional(),
  leanMassIndexKgPerM2: z.number().positive().max(100).optional(),
  appendicularLeanMassIndexKgPerM2: z.number().positive().max(100).optional(),
  regionalLeanSoftTissueMassLb: regions.optional(),
  regionalFatMassLb: regions.optional(),
  regionalTotalMassLb: regions.optional(),
  regionalBodyFatPercent: z.object({ head: z.number().min(0).max(100).optional(), arms: z.number().min(0).max(100).optional(), trunk: z.number().min(0).max(100).optional(), legs: z.number().min(0).max(100).optional() }).strict().optional(),
  limbLeanSoftTissueMassLb: z.object({ leftArm: nonnegativeMass, rightArm: nonnegativeMass, leftLeg: nonnegativeMass, rightLeg: nonnegativeMass }).strict().optional(),
  estimatedRestingMetabolicRateKcalPerDay: z.object({ HTW: z.number().positive().max(10000).optional(), CNH: z.number().positive().max(10000).optional(), DLZ: z.number().positive().max(10000).optional(), MSJ: z.number().positive().max(10000).optional() }).strict().optional(),
  notes: z.array(z.string().trim().min(1).max(1500)).max(16).optional()
}).strict();

export const saveBodyCompositionScanSchema = bodyCompositionContentSchema.extend({
  clientEventId: eventId,
  expectedVersion: z.number().int().min(0),
  confirm: z.literal(true)
}).strict().superRefine((scan, ctx) => {
  const sum = scan.fatMassLb + scan.leanSoftTissueMassLb + scan.boneMineralContentLb;
  if (Math.abs(sum - scan.totalMassLb) > Math.max(0.5, scan.totalMassLb * 0.005)) {
    ctx.addIssue({ code: "custom", path: ["totalMassLb"], message: "Component masses do not match total mass within displayed rounding" });
  }
  if (Math.abs(scan.fatMassLb / scan.totalMassLb * 100 - scan.bodyFatPercent) > 0.5) {
    ctx.addIssue({ code: "custom", path: ["bodyFatPercent"], message: "Body fat percentage does not match fat and total mass" });
  }
});
