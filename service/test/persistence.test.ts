import assert from "node:assert/strict";
import test from "node:test";
import { RabaService } from "../src/domain.ts";
import { FakeRail } from "../src/rail.ts";
import { SupabaseStore } from "../src/store.ts";
import { FakeTreasury } from "../src/treasury.ts";
import { BASE_UNITS_PER_RUSD as RUSD } from "../src/types.ts";

// In-memory stand-in for the Supabase REST row, so restart survival is
// tested without a network or a real key.
function fakeSupabase() {
  let row: { state: unknown } | undefined;
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    if (!init?.method || init.method === "GET") {
      return new Response(JSON.stringify(row ? [row] : []), { status: 200 });
    }
    const body = JSON.parse(String(init.body)) as { state: unknown }[];
    row = { state: body[0]?.state };
    return new Response(null, { status: 201 });
  }) as typeof fetch;
  return { fetchImpl, hasRow: () => row !== undefined };
}

test("groups, top-up record and spent ledger survive a restart", async () => {
  const db = fakeSupabase();
  const treasury = new FakeTreasury();
  const store1 = await SupabaseStore.create("https://example.supabase.co", "test-key", db.fetchImpl);
  const first = new RabaService({ rail: new FakeRail(), store: store1, treasury });
  await first.autoTopUp("ckt1ownerwallet");
  const group = first.createGroup({
    name: "Survives",
    employer: "ckt1ownerwallet",
    walletOwned: true,
    people: [{ name: "Ada", ckbAddress: "ckt1payeewallet", amountBaseUnits: RUSD }],
    periodSeconds: 3600,
    firstPaydayAt: Date.now(),
    runnerTipBaseUnits: 0n,
  });
  await first.fund(group.group.id, "ckt1ownerwallet", 100n * RUSD);
  await first.flushPersistence();
  assert.equal(db.hasRow(), true);

  // Restart: a brand new store and service over the same row.
  const store2 = await SupabaseStore.create("https://example.supabase.co", "test-key", db.fetchImpl);
  const second = new RabaService({ rail: new FakeRail(), store: store2, treasury });
  const mine = second.myGroups("ckt1ownerwallet");
  assert.equal(mine.length, 1);
  assert.equal(mine[0]?.group.name, "Survives");
  assert.equal(mine[0]?.group.balanceBaseUnits, 100n * RUSD);
  const wallet = await second.walletView("ckt1ownerwallet");
  assert.equal(wallet.onChainBaseUnits, 10001n * RUSD);
  assert.equal(wallet.spentBaseUnits, 100n * RUSD);
  assert.equal(wallet.balanceBaseUnits, 10001n * RUSD - 100n * RUSD);
  assert.equal(wallet.topUpDue, false);
});

test("a Supabase write failure never crashes, keeps latest state, retries", async () => {
  // The 17 Dec 2026 crash: a write fetch died with a socket error
  // and the unhandled rejection exited the process. Now flush
  // resolves, the latest state stays pending, and a retry lands it.
  let row: { state: unknown } | undefined;
  let writes = 0;
  const fetchImpl = (async (_url: string, init?: RequestInit) => {
    if (!init?.method || init.method === "GET") {
      return new Response(JSON.stringify(row ? [row] : []), { status: 200 });
    }
    writes += 1;
    if (writes <= 2) {
      throw new TypeError("fetch failed: SocketError other side closed");
    }
    const body = JSON.parse(String(init.body)) as { state: unknown }[];
    row = { state: body[0]?.state };
    return new Response(null, { status: 201 });
  }) as typeof fetch;
  const logs: string[] = [];
  const store = await SupabaseStore.create(
    "https://example.supabase.co",
    "test-key",
    fetchImpl,
    { retryBaseMs: 10, log: (m) => logs.push(m) },
  );
  const service = new RabaService({ rail: new FakeRail(), store });
  const group = service.createGroup({
    name: "Survives a socket error",
    employer: "ckt1ownerwallet",
    walletOwned: false,
    people: [{ name: "Ada", ckbAddress: "ckt1payeewallet", amountBaseUnits: RUSD }],
    periodSeconds: 3600,
    firstPaydayAt: Date.now(),
    runnerTipBaseUnits: 0n,
  });
  // Flush resolves even though the write failed. No rejection.
  await service.flushPersistence(true);
  assert.equal(row, undefined);
  assert.ok(logs.some((m) => m.includes("will retry")));
  // A newer save during backoff is the state that lands.
  await service.fund(group.group.id, "anyone", 5n * RUSD);
  // Wait for the retry chain to land the pending latest state.
  const deadline = Date.now() + 5_000;
  while (row === undefined && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.ok(row !== undefined, "retry landed the pending state");
  assert.ok(writes >= 3);
  const store2 = await SupabaseStore.create(
    "https://example.supabase.co",
    "test-key",
    fetchImpl,
    { retryBaseMs: 10, log: () => undefined },
  );
  const restarted = new RabaService({ rail: new FakeRail(), store: store2 });
  assert.equal(restarted.myGroups("ckt1ownerwallet").length, 1);
  assert.equal(
    restarted.myGroups("ckt1ownerwallet")[0]?.group.balanceBaseUnits,
    5n * RUSD,
    "the newer save is the state that landed",
  );
});

test("health answers while storage writes are failing", async () => {
  const { createHttpServer } = await import("../src/http.ts");
  const fetchImpl = (async (_url: string, init?: RequestInit) => {
    if (!init?.method || init.method === "GET") {
      return new Response(JSON.stringify([]), { status: 200 });
    }
    throw new TypeError("fetch failed: SocketError other side closed");
  }) as typeof fetch;
  const store = await SupabaseStore.create(
    "https://example.supabase.co",
    "test-key",
    fetchImpl,
    { retryBaseMs: 60_000, log: () => undefined },
  );
  const service = new RabaService({ rail: new FakeRail(), store });
  service.createGroup({
    name: "Pending save",
    employer: "ckt1ownerwallet",
    people: [{ name: "Ada", ckbAddress: "ckt1payeewallet", amountBaseUnits: RUSD }],
    periodSeconds: 3600,
    firstPaydayAt: Date.now(),
    runnerTipBaseUnits: 0n,
  });
  await service.flushPersistence(true);
  const server = createHttpServer(service);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  try {
    const port = (server.address() as { port: number }).port;
    const started = Date.now();
    const health = await fetch(`http://127.0.0.1:${port}/health`);
    assert.equal(health.status, 200);
    assert.ok(Date.now() - started < 1_000, "health answered in under a second");
    const groups = await fetch(`http://127.0.0.1:${port}/groups`);
    assert.equal(groups.status, 200);
  } finally {
    server.close();
  }
});
