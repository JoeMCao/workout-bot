import assert from "node:assert/strict";
import test from "node:test";
import { getLocalDateKey } from "../lib/time";

const testUrl = process.env.TEST_DATABASE_URL;
if (!testUrl) throw new Error("Set TEST_DATABASE_URL to a disposable local workout_bot_context_test database");
const url = new URL(testUrl);
if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || url.pathname !== "/workout_bot_context_test") throw new Error("Refusing non-test database");
process.env.DATABASE_URL = testUrl;

test("coaching context, DEXA and measurements reach the same read-only snapshot", async (t) => {
  const { prisma } = await import("../lib/prisma");
  const { saveCoachingContext, saveBodyCompositionScan } = await import("../lib/services/coaching-context");
  const { getTrainingContext } = await import("../lib/services/planning");
  async function clear() {
    await prisma.writeEvent.deleteMany(); await prisma.coachingContext.deleteMany();
    await prisma.bodyCompositionScan.deleteMany(); await prisma.bodyWeight.deleteMany();
    await prisma.bodyFat.deleteMany(); await prisma.bloodPressure.deleteMany(); await prisma.omronPulse.deleteMany();
    await prisma.whoopSleep.deleteMany(); await prisma.whoopRecovery.deleteMany();
  }
  await clear();
  t.after(async () => { await clear(); await prisma.$disconnect(); });
  t.mock.method(globalThis, "fetch", async () => { throw new Error("Context must not make provider requests"); });
  const profile = { objectives: ["Improve weekend endurance"], constraints: ["Preserve established movement restrictions"], briefing: "Prioritize recovery",
    approvedOn: "2026-01-07", sourceNote: "Fictional owner-approved fixture", clientEventId: "profile-1", expectedVersion: 0, confirm: true as const };
  const scan = { provider: "Example Lab", sourceRecordId: "scan-1", method: "DEXA" as const, measuredOn: "2026-01-07",
    sourceNote: "Fictional test report", totalMassLb: 180, bodyFatPercent: 20, fatMassLb: 36, leanSoftTissueMassLb: 137,
    boneMineralContentLb: 7, visceralFatMassLb: 0, expectedVersion: 0, clientEventId: "scan-1", confirm: true as const };

  await t.test("empty records produce explicit gaps, not invented goals or measurements", async () => {
    const result = await getTrainingContext({ sessionLimit: 1, activityLimit: 1, recoveryDays: 1 });
    assert.equal(result.coachingContext, null);
    assert.equal(result.bodyComposition?.latest, null);
    assert.equal(result.freshness.weight.status, "missing");
    assert.equal(result.freshness.readiness.sleep, "missing");
    assert.ok(result.warnings.some((w) => w.code === "CURRENT_WEEK_PLAN_MISSING"));
  });

  await t.test("saves survive retries and competing replacements cannot overwrite newer context", async () => {
    const first = await saveCoachingContext(profile);
    assert.equal(first.value.version, 1);
    assert.equal((await saveCoachingContext(profile)).receipt.status, "replayed");
    await assert.rejects(saveCoachingContext({ ...profile, clientEventId: "profile-other" }), /Read the current/);
    const races = await Promise.allSettled([
      saveCoachingContext({ ...profile, briefing: "Change A", expectedVersion: 1, clientEventId: "profile-2a" }),
      saveCoachingContext({ ...profile, briefing: "Change B", expectedVersion: 1, clientEventId: "profile-2b" })
    ]);
    assert.equal(races.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal((await prisma.coachingContext.findUniqueOrThrow({ where: { id: "default" } })).version, 2);
    assert.equal(await prisma.coachingContext.count(), 1);
    await assert.rejects(saveCoachingContext({ ...profile, briefing: "Changed payload" }), /already used/);
  });

  await t.test("scan identity, corrections and chronology remain independent of import time", async () => {
    const first = await saveBodyCompositionScan(scan);
    assert.equal((await saveBodyCompositionScan(scan)).receipt.status, "replayed");
    await assert.rejects(saveBodyCompositionScan({ ...scan, clientEventId: "scan-duplicate" }), /already exists/);
    const corrected = await saveBodyCompositionScan({ ...scan, clientEventId: "scan-correction", expectedVersion: 1, sourceNote: "Corrected provenance" });
    assert.equal(corrected.value.version, 2);
    assert.equal(corrected.value.createdAt.toISOString(), first.value.createdAt.toISOString());
    await saveBodyCompositionScan({ ...scan, sourceRecordId: "older", clientEventId: "older-scan", measuredOn: "2025-01-07" });
    await prisma.bodyWeight.create({ data: { source: "apple_health", sourceName: "Example Scale", measuredAt: new Date("2026-01-08T15:00:00Z"), weightKg: 80 } });
    const before = await prisma.writeEvent.count();
    const result = await getTrainingContext({ sessionLimit: 1, activityLimit: 1, recoveryDays: 1 });
    assert.equal(result.coachingContext?.version, 2);
    assert.deepEqual(result.coachingContext?.constraints, profile.constraints);
    assert.equal(result.bodyComposition?.latest?.sourceRecordId, "scan-1");
    assert.equal(result.bodyComposition?.latest?.timezone, undefined);
    assert.equal(result.bodyComposition?.latest?.visceralFatMassLb, 0);
    assert.equal(result.measurements?.weight.latest?.sourceName, "Example Scale");
    assert.equal(result.measurements?.weight.latest?.weightLb, 176.4);
    assert.equal(result.freshness.weight.status, "stale");
    assert.equal(result.freshness.bodyComposition.status, "dated_baseline");
    assert.equal(await prisma.writeEvent.count(), before);
  });

  await t.test("WHOOP rows require actual scored data for the current local date", async () => {
    const today = getLocalDateKey(new Date());
    await prisma.whoopSleep.create({ data: { sourceSleepId: "main-test", localDate: today, scoreState: "PENDING_SCORE" } });
    await prisma.whoopRecovery.create({ data: { sourceRecoveryId: "recovery-test", sleepId: "main-test", localDate: today, scoreState: "SCORED", recoveryScore: 0 } });
    const result = await getTrainingContext({ sessionLimit: 1, activityLimit: 1, recoveryDays: 1 });
    assert.equal(result.freshness.readiness.sleep, "unscored");
    assert.equal(result.freshness.readiness.recovery, "available");
    assert.equal(result.freshness.readiness.status, "incomplete");
  });

  await t.test("the MCP read tool exposes persisted coaching and scan data without writing", async () => {
    const { createWorkoutMcpHandler } = await import("../lib/mcp/server");
    const { READ_SCOPE } = await import("../lib/plugin-auth");
    const before = await prisma.writeEvent.count();
    const response = await createWorkoutMcpHandler([READ_SCOPE])(new Request("http://localhost/api/mcp", {
      method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: {
        name: "get_training_context", arguments: { sessionLimit: 1, activityLimit: 1, recoveryDays: 1 }
      } })
    }));
    assert.equal(response.status, 200);
    const text = await response.text();
    const rpc = JSON.parse(text.startsWith("{") ? text : text.split("\n").find((line) => line.startsWith("data:"))!.slice(5));
    assert.ok(!rpc.result.isError, text);
    const context = JSON.parse(rpc.result.content[0].text);
    assert.equal(context.coachingContext.version, 2);
    assert.equal(context.bodyComposition.latest.sourceRecordId, "scan-1");
    assert.equal(context.freshness.weight.status, "stale");
    assert.equal(await prisma.writeEvent.count(), before);
  });

  await t.test("a failed measurement source does not erase the briefing or scans", async (t) => {
    const original = prisma.bloodPressure.findMany;
    prisma.bloodPressure.findMany = (async () => { throw new Error("Simulated unavailable source"); }) as typeof original;
    t.after(() => { prisma.bloodPressure.findMany = original; });
    const result = await getTrainingContext({ sessionLimit: 1, activityLimit: 1, recoveryDays: 1 });
    assert.equal(result.availability.measurements, "unavailable");
    assert.equal(result.freshness.weight.status, "unavailable");
    assert.equal(result.measurements, null);
    assert.equal(result.bodyComposition?.latest?.sourceRecordId, "scan-1");
    assert.equal(result.coachingContext?.version, 2);
    assert.ok(result.warnings.some((w) => w.code === "SOURCE_UNAVAILABLE" && w.source === "measurements"));
  });
});
