import assert from "node:assert/strict";
import test from "node:test";
import { RabaService } from "../src/domain.ts";
import { FakeRail } from "../src/rail.ts";
import { MemoryStore } from "../src/store.ts";
import { BASE_UNITS_PER_RUSD as RUSD } from "../src/types.ts";

const T0 = 1_800_000_000_000;
const RECEIVER = "02" + "11".repeat(32);

function demoService() {
  let now = T0;
  const store = new MemoryStore();
  const service = new RabaService({
    rail: new FakeRail(),
    store,
    clock: () => now,
  });
  return {
    service,
    store,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

async function seedDemo(service: RabaService) {
  const view = service.createGroup({
    name: "Demo crew",
    employer: "cktpayer",
    allowShortPeriod: true,
    people: [
      { name: "Ada", payeeNodePubkey: RECEIVER, amountBaseUnits: 120_000_000n },
      { name: "Bola", payeeNodePubkey: RECEIVER, amountBaseUnits: 95_000_000n },
      { name: "Chidi", payeeNodePubkey: RECEIVER, amountBaseUnits: 80_000_000n },
      { name: "Dara", payeeNodePubkey: RECEIVER, amountBaseUnits: 55_000_000n },
    ],
    periodSeconds: 5,
    firstPaydayAt: T0 + 5_000,
    runnerTipBaseUnits: 5_000_000n,
  });
  await service.fund(view.group.id, "cktpayer", 355_355_000_000n);
  return view.group.id;
}

test("demo period is 5 seconds, user groups keep the 60 second floor", async () => {
  const { service } = demoService();
  const id = await seedDemo(service);
  assert.equal(service.getGroup(id).group.periodSeconds, 5);
  assert.throws(
    () =>
      service.createGroup({
        name: "Mine",
        employer: "ckt1owner",
        people: [{ name: "Ada", ckbAddress: "ckt1ada", amountBaseUnits: RUSD }],
        periodSeconds: 5,
        firstPaydayAt: T0,
        runnerTipBaseUnits: 0n,
      }),
    /at least 60 seconds/,
  );
});

test("demo history is pruned to the last 50 payslips and proof still adds up", async () => {
  const ctx = demoService();
  const id = await seedDemo(ctx.service);
  // 30 paydays at 5 seconds: 150 payslips written, 50 kept in full.
  for (let i = 0; i < 30; i++) {
    ctx.advance(5_000);
    const results = await ctx.service.autoRunDue();
    assert.equal(results.length, 1);
    assert.equal(results[0]?.run.paidCount, 4);
    assert.equal(results[0]?.run.heldCount, 0);
  }
  const slips = ctx.service.payslips(id);
  assert.equal(slips.length, 50);
  assert.equal(Math.max(...slips.map((s) => s.period)), 29);
  assert.equal(Math.min(...slips.map((s) => s.period)), 20);

  const proof = ctx.service.proof(id);
  assert.equal(proof.runs.length, 10);
  assert.equal(Math.min(...proof.runs.map((r) => r.period)), 20);
  assert.equal(Math.max(...proof.runs.map((r) => r.period)), 29);
  // Every cent: funded equals paid plus tips plus free balance.
  const funded = proof.totals.fundedBaseUnits - proof.totals.withdrawnBaseUnits;
  const paid = proof.totals.paidToPeopleBaseUnits + proof.totals.collectedBaseUnits;
  const tips = proof.totals.tipsPaidBaseUnits + proof.totals.tipsHeldBaseUnits;
  assert.equal(paid, 30n * 350_000_000n);
  assert.equal(tips, 30n * 5_000_000n);
  assert.equal(
    funded,
    paid + proof.totals.heldBaseUnits + tips + proof.view.freeBaseUnits,
  );
  // Stored state stays bounded too.
  const stored = ctx.store.peek();
  assert.equal(stored.payslips.filter((s) => s.groupId === id).length, 50);
  assert.equal(stored.runs.filter((r) => r.groupId === id).length, 10);
});

test("user group history is never pruned", async () => {
  const ctx = demoService();
  const view = ctx.service.createGroup({
    name: "Mine",
    employer: "owner",
    people: [{ name: "Ada", ckbAddress: "ckt1ada", amountBaseUnits: RUSD }],
    periodSeconds: 60,
    firstPaydayAt: T0 + 60_000,
    runnerTipBaseUnits: 0n,
  });
  const id = view.group.id;
  await ctx.service.fund(id, "owner", 1000n * RUSD);
  for (let i = 0; i < 60; i++) {
    ctx.advance(60_000);
    await ctx.service.autoRunDue();
  }
  assert.equal(ctx.service.payslips(id).length, 60);
  assert.equal(ctx.service.proof(id).runs.length, 60);
});

test("demo behind many periods runs only the latest due payday", async () => {
  const { service, advance } = demoService();
  const id = await seedDemo(service);
  advance(60_000);
  const results = await service.autoRunDue();
  assert.equal(results.length, 1);
  assert.equal(results[0]?.run.paidCount, 4);
  assert.equal(service.getGroup(id).unpaidStartedPeriods, 0);
});

test("closed demo groups are dropped on boot, user groups kept", async () => {
  const { service, store } = demoService();
  const demoId = await seedDemo(service);
  await service.close(demoId, "cktpayer");
  const mine = service.createGroup({
    name: "Mine",
    employer: "ckt1owner",
    people: [{ name: "Ada", ckbAddress: "ckt1ada", amountBaseUnits: RUSD }],
    periodSeconds: 3600,
    firstPaydayAt: T0,
    runnerTipBaseUnits: 0n,
  });
  await service.close(mine.group.id, "ckt1owner");
  const restarted = new RabaService({ rail: new FakeRail(), store, clock: () => T0 });
  assert.throws(() => restarted.getGroup(demoId));
  assert.equal(restarted.getGroup(mine.group.id).group.name, "Mine");
});

test("oldest held time is exposed so mid-payday held is not stale", async () => {
  let now = T0;
  const rail = new FakeRail();
  rail.failNext = 10;
  const service = new RabaService({
    rail,
    store: new MemoryStore(),
    clock: () => now,
  });
  const id = await seedDemo(service);
  assert.equal(service.getGroup(id).oldestHeldAt, undefined);
  now += 5_000;
  await service.autoRunDue();
  const view = service.getGroup(id);
  assert.ok(view.totalHeldBaseUnits >= 350_000_000n);
  assert.equal(view.oldestHeldAt, T0 + 5_000);
});
