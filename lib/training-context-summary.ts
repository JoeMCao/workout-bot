import { DEFAULT_USER_TIMEZONE, getLocalDateKey } from "./time";

type DatedSample = { measuredAt: Date | string; sourceName?: string | null; weightLb?: number };
type ReadinessDay = {
  localDate: string;
  sleep: { scoreState: string | null; sleepDurationSeconds: number | null } | null;
  recovery: { scoreState: string | null; recoveryScore: number | null } | null;
};
export function calendarAgeDays(date: string, today: string) {
  return Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`)) / 86_400_000);
}

export function measurementFreshness(sample: DatedSample | null, today: string, staleAfterDays: number, available = true) {
  if (!available) return { status: "unavailable" as const, measuredAt: null, ageDays: null, staleAfterDays };
  if (!sample) return { status: "missing" as const, measuredAt: null, ageDays: null, staleAfterDays };
  const date = new Date(sample.measuredAt);
  const ageDays = calendarAgeDays(getLocalDateKey(date, DEFAULT_USER_TIMEZONE), today);
  return { status: ageDays < 0 ? "future_dated" as const : ageDays > staleAfterDays ? "stale" as const : "current" as const,
    measuredAt: date.toISOString(), ageDays, staleAfterDays };
}

export function weightTrend(samples: DatedSample[], today: string) {
  const latest = samples[0];
  if (!latest) return null;
  // A seven-day trend from the latest scale's samples only; DEXA never enters this series.
  const daily = new Map<string, number[]>();
  // Older imports may lack a scale identity. Do not treat all unknown sources
  // as the same device; retain only the latest sample in that case.
  for (const sample of latest.sourceName?.trim() ? samples : [latest]) {
    const day = getLocalDateKey(new Date(sample.measuredAt), DEFAULT_USER_TIMEZONE);
    const age = calendarAgeDays(day, today);
    if (sample.sourceName !== latest.sourceName || sample.weightLb == null || age < 0 || age > 6) continue;
    daily.set(day, [...(daily.get(day) ?? []), sample.weightLb]);
  }
  const days = [...daily].sort(([a], [b]) => a.localeCompare(b)).map(([date, weights]) => ({
    date, weightLb: weights.reduce((a, b) => a + b, 0) / weights.length, sampleCount: weights.length
  }));
  const round = (value: number) => Math.round(value * 10) / 10;
  return { sourceName: latest.sourceName ?? null, windowDays: 7, observedDays: days.length,
    sampleCount: days.reduce((sum, day) => sum + day.sampleCount, 0),
    startDate: days[0]?.date ?? null, endDate: days.at(-1)?.date ?? null,
    meanDailyWeightLb: days.length ? round(days.reduce((sum, day) => sum + day.weightLb, 0) / days.length) : null,
    changeLb: days.length >= 2 ? round(days.at(-1)!.weightLb - days[0].weightLb) : null,
    note: "Uses up to 30 retrieved samples from the latest source, averaged within each observed Los Angeles day. Missing days remain unknown; a one-day window has no change estimate. If scale identity is unknown, only the latest sample is used." };
}

export function readinessCoverage(context: ReadinessDay[], today: string, available = true) {
  if (!available) return { status: "unavailable" as const, today, sleep: "unavailable", recovery: "unavailable", missingSleepDates: [], missingRecoveryDates: [] };
  const day = context.find((row) => row.localDate === today);
  const sleep = !day?.sleep ? "missing" : day.sleep.scoreState === "SCORED" && day.sleep.sleepDurationSeconds != null ? "available" : "unscored";
  const recovery = !day?.recovery ? "missing" : day.recovery.scoreState === "SCORED" && day.recovery.recoveryScore != null ? "available" : "unscored";
  return { status: sleep === "available" && recovery === "available" ? "available" as const : "incomplete" as const,
    today, sleep, recovery,
    missingSleepDates: context.filter((row) => !row.sleep).map((row) => row.localDate),
    missingRecoveryDates: context.filter((row) => !row.recovery).map((row) => row.localDate) };
}
