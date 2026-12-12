import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

// All provider requests and database methods are stubbed; no production data is used.
process.env.DATABASE_URL = "postgresql://test:test@127.0.0.1:1/whoop_test";
process.env.WHOOP_TOKEN_ENCRYPTION_KEY = "health-context-test-only";
process.env.WHOOP_CLIENT_ID = "test-client";
process.env.WHOOP_CLIENT_SECRET = "test-secret";
process.env.WHOOP_REDIRECT_URI = "http://localhost/api/auth/whoop/callback";

function stubMethod<T extends object, K extends keyof T>(t: TestContext, target: T, key: K, replacement: unknown) {
  const original = target[key];
  target[key] = replacement as T[K];
  t.after(() => { target[key] = original; });
}

test("WHOOP health context sync and daily sleep selection", async (t) => {
  const { prisma } = await import("../lib/prisma");
  const { encryptWhoopToken } = await import("../lib/whoop/crypto");
  const { createWorkoutMcpHandler } = await import("../lib/mcp/server");
  const { READ_SCOPE, WRITE_SCOPE } = await import("../lib/plugin-auth");
  const { queryWhoopHealthContextDays } = await import("../lib/whoop/health-context-query");
  t.after(() => prisma.$disconnect());

  await t.test("MCP sync imports both sleeps and recoveries with the supplied date window", async (t) => {
    stubMethod(t, prisma.whoopConnection, "findUnique", async () => ({
      id: "test-connection", scope: "read:sleep read:recovery offline",
      accessTokenEncrypted: encryptWhoopToken("test-access"),
      expiresAt: new Date(Date.now() + 3_600_000),
      _count: { workoutMappings: 0 }
    }));
    stubMethod(t, prisma.activitySession, "count", async () => 0);
    stubMethod(t, prisma.whoopSleep, "findFirst", async () => null);
    stubMethod(t, prisma.whoopRecovery, "findFirst", async () => null);
    stubMethod(t, prisma.whoopSleep, "findUnique", async () => null);
    stubMethod(t, prisma.whoopRecovery, "findUnique", async () => null);
    const sleepWrites = t.mock.fn(async () => ({}));
    stubMethod(t, prisma.whoopSleep, "upsert", sleepWrites);
    const recoveryWrites = t.mock.fn(async () => ({}));
    stubMethod(t, prisma.whoopRecovery, "upsert", recoveryWrites);
    const start = "2026-12-01T00:00:00.000Z";
    const end = "2026-12-12T00:00:00.000Z";
    const paths: string[] = [];
    t.mock.method(globalThis, "fetch", async (input: URL, init: RequestInit) => {
      const url = new URL(input);
      assert.equal(url.origin, "https://api.prod.whoop.com");
      assert.equal(url.searchParams.get("start"), start);
      assert.equal(url.searchParams.get("end"), end);
      assert.equal(new Headers(init.headers).get("Authorization"), "Bearer test-access");
      paths.push(url.pathname);
      if (url.pathname.endsWith("/activity/sleep")) {
        return Response.json({ records: [{
          id: "main-sleep", start: "2026-12-11T07:00:00Z", end: "2026-12-11T15:00:00Z", nap: false
        }] });
      }
      assert.equal(url.pathname, "/developer/v2/recovery");
      return Response.json({ records: [{
        cycle_id: 1, sleep_id: "main-sleep", updated_at: "2026-12-11T15:00:00Z"
      }] });
    });

    const handler = createWorkoutMcpHandler([READ_SCOPE, WRITE_SCOPE]);
    const response = await handler(new Request("http://localhost/api/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: {
        name: "sync_whoop_recovery", arguments: { start, end, maxPages: 1 }
      } })
    }));
    assert.equal(response.status, 200);
    const body = await response.text();
    const rpc = JSON.parse(body.startsWith("{") ? body : body.split("\n").find(line => line.startsWith("data:"))!.slice(5));
    assert.ok(!rpc.result.isError, body);
    const result = JSON.parse(rpc.result.content[0].text).result;
    assert.deepEqual(paths, ["/developer/v2/activity/sleep", "/developer/v2/recovery"]);
    assert.equal(result.sleepsInserted, 1);
    assert.equal(result.recoveriesInserted, 1);
    assert.deepEqual(result.errors, []);
    assert.equal(sleepWrites.mock.callCount(), 1);
    assert.equal(recoveryWrites.mock.callCount(), 1);
  });

  for (const scenario of [
    { name: "prefers the recovery-linked sleep over a later sleep", sleepId: "main", rows: [
      { sourceSleepId: "later", rawPayloadJson: { nap: false } },
      { sourceSleepId: "main", rawPayloadJson: { nap: false } }
    ], expected: "main" },
    { name: "ignores a later nap when recovery is unavailable", sleepId: null, rows: [
      { sourceSleepId: "nap", rawPayloadJson: { nap: true } },
      { sourceSleepId: "main", rawPayloadJson: { nap: false } }
    ], expected: "main" },
    { name: "does not present a nap as main sleep when it is the only record", sleepId: null,
      rows: [{ sourceSleepId: "nap", rawPayloadJson: { nap: true } }], expected: null },
    { name: "retains older records without a nap flag", sleepId: null,
      rows: [{ sourceSleepId: "legacy", rawPayloadJson: {} }], expected: "legacy" },
    { name: "returns null for a missing day", sleepId: null, rows: [], expected: null }
  ]) {
    await t.test(scenario.name, async (t) => {
      stubMethod(t, prisma.whoopSleep, "findMany", async (args: { where: { localDate: string } }) => {
        assert.equal(args.where.localDate, "2026-12-11");
        return scenario.rows;
      });
      stubMethod(t, prisma.whoopRecovery, "findFirst", async () => scenario.sleepId ? { sleepId: scenario.sleepId } : null);
      const result = await queryWhoopHealthContextDays({ anchorDate: "2026-12-11", days: 1 });
      assert.equal(result.context[0].sleep?.sourceSleepId ?? null, scenario.expected);
    });
  }
});
