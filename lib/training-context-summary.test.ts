import assert from "node:assert/strict";
import test from "node:test";
import { calendarAgeDays, measurementFreshness, readinessCoverage, weightTrend } from "./training-context-summary";

test("freshness uses the measurement's Los Angeles date, not its import time or UTC day", () => {
  assert.equal(measurementFreshness({ measuredAt: "2026-12-23T01:00:00Z" }, "2026-12-22", 2).ageDays, 0);
  assert.equal(measurementFreshness({ measuredAt: "2026-12-17T15:00:00Z" }, "2026-12-22", 2).status, "stale");
  assert.equal(measurementFreshness(null, "2026-12-22", 2).status, "missing");
  assert.equal(measurementFreshness(null, "2026-12-22", 2, false).status, "unavailable");
  assert.equal(measurementFreshness({ measuredAt: "2026-12-24T15:00:00Z" }, "2026-12-22", 2).status, "future_dated");
  assert.equal(calendarAgeDays("2026-03-07", "2026-03-09"), 2);
});

test("weight trend separates scales, bounds dates, and gives each observed day equal weight", () => {
  const row = (day: string, weightLb: number, sourceName = "Scale A") => ({ measuredAt: `${day}T15:00:00Z`, weightLb, sourceName });
  const trend = weightTrend([
    row("2026-12-22", 180), row("2026-12-22", 182), row("2026-12-21", 179),
    row("2026-12-21", 200, "Scale B"), row("2026-12-10", 190), row("2026-12-24", 210)
  ], "2026-12-22")!;
  assert.equal(trend.observedDays, 2);
  assert.equal(trend.sampleCount, 3);
  assert.equal(trend.meanDailyWeightLb, 180);
  assert.equal(trend.changeLb, 2);
  assert.equal(weightTrend([row("2026-12-22", 180)], "2026-12-22")!.changeLb, null);
  assert.equal(weightTrend([row("2026-12-10", 180)], "2026-12-22")!.meanDailyWeightLb, null);
  assert.equal(weightTrend([
    { measuredAt: "2026-12-22T15:00:00Z", weightLb: 180 },
    { measuredAt: "2026-12-21T15:00:00Z", weightLb: 175 }
  ], "2026-12-22")!.changeLb, null);
});

test("unscored WHOOP rows and yesterday's data do not establish today's readiness", () => {
  const today = "2026-12-22";
  const sleep = { scoreState: "SCORED", sleepDurationSeconds: 25000 };
  const recovery = { scoreState: "SCORED", recoveryScore: 0 };
  assert.equal(readinessCoverage([{ localDate: "2026-12-21", sleep, recovery }], today).status, "incomplete");
  assert.equal(readinessCoverage([{ localDate: today, sleep, recovery }], today).status, "available");
  assert.equal(readinessCoverage([{ localDate: today, sleep, recovery: { ...recovery, scoreState: "PENDING_SCORE" } }], today).recovery, "unscored");
  assert.equal(readinessCoverage([], today, false).status, "unavailable");
});
