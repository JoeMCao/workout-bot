import assert from "node:assert/strict";
import test from "node:test";
import { saveCoachingContextSchema, saveBodyCompositionScanSchema } from "./coaching-context-validation";

const scan = {
  provider: "Example Lab", sourceRecordId: "scan-1", method: "DEXA", measuredOn: "2026-01-07",
  sourceNote: "Fictional test scan", totalMassLb: 180, bodyFatPercent: 20, fatMassLb: 36,
  leanSoftTissueMassLb: 137, boneMineralContentLb: 7, visceralFatMassLb: 0,
  clientEventId: "scan-test", expectedVersion: 0, confirm: true
};

test("scan dates and units preserve a date-only baseline, zero values and unknown timezone", () => {
  const parsed = saveBodyCompositionScanSchema.parse(scan);
  assert.equal(parsed.measuredOn, "2026-01-07");
  assert.equal(parsed.visceralFatMassLb, 0);
  assert.equal(parsed.timezone, undefined);
  for (const invalid of [
    { measuredOn: "2026-02-30" }, { measuredOn: "2099-01-01" }, { measuredTime: "25:00" },
    { timezone: "unknown" }, { sourceUrl: "https://user:password@example.com/scan" },
    { sourceUrl: "file:///tmp/private" }, { fatMassLb: -1 }, { totalMassLb: 100 },
    { bodyFatPercent: 50 }, { confirm: false }, { method: "home_scale" }
  ]) assert.equal(saveBodyCompositionScanSchema.safeParse({ ...scan, ...invalid }).success, false, JSON.stringify(invalid));
});

test("a briefing change requires explicit confirmation, version, approval date and provenance", () => {
  const input = { objectives: ["Example goal"], constraints: ["Example constraint"], briefing: "Current focus",
    approvedOn: "2026-01-07", sourceNote: "Owner approved exact wording", expectedVersion: 0,
    clientEventId: "context-test", confirm: true };
  assert.ok(saveCoachingContextSchema.safeParse(input).success);
  for (const key of ["confirm", "expectedVersion", "approvedOn", "sourceNote"]) {
    assert.equal(saveCoachingContextSchema.safeParse({ ...input, [key]: undefined }).success, false);
  }
  assert.equal(saveCoachingContextSchema.safeParse({ ...input, inferredGoal: "Not approved" }).success, false);
});
