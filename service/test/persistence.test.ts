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

test("groups, claim record and spent ledger survive a restart", async () => {
  const db = fakeSupabase();
  const treasury = new FakeTreasury();
  const store1 = await SupabaseStore.create("https://example.supabase.co", "test-key", db.fetchImpl);
  const first = new RabaService({ rail: new FakeRail(), store: store1, treasury });
  await first.claimTestDollar("ckt1ownerwallet");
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
  assert.equal(wallet.canClaim, false);
});
