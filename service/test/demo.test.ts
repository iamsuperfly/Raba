import assert from "node:assert/strict";
import test from "node:test";
import { RabaService } from "../src/domain.ts";
import { FakeRail } from "../src/rail.ts";
import { MemoryStore } from "../src/store.ts";
import { FakeTreasury } from "../src/treasury.ts";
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
    treasury: new FakeTreasury(),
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
    periodSeconds: 120,
    firstPaydayAt: T0 + 120_000,
    runnerTipBaseUnits: 5_000_000n,
  });
  await service.fund(view.group.id, "cktpayer", 355_355_000_000n);
  return view.group.id;
}

test("demo counts down 2 minutes with auto-pay off, user groups keep the 60 second floor", async () => {
  const { service } = demoService();
  const id = await seedDemo(service);
  assert.equal(service.getGroup(id).group.periodSeconds, 120);
  assert.equal(service.getGroup(id).group.autoRun, false);
  assert.throws(
    () =>
      service.createGroup({
        name: "Mine",
        employer: "ckt1owner",
        people: [{ name: "Ada", ckbAddress: "ckt1ada", amountBaseUnits: RUSD }],
        periodSeconds: 30,
        firstPaydayAt: T0,
        runnerTipBaseUnits: 0n,
      }),
    /at least 60 seconds/,
  );
});

test("demo history is pruned to the last 50 payslips and proof still adds up", async () => {
  const ctx = demoService();
  const id = await seedDemo(ctx.service);
  // 30 manual paydays: 150 payslips written, 50 kept in full.
  for (let i = 0; i < 30; i++) {
    ctx.advance(120_000);
    const result = await ctx.service.runPayday(id, "ckt1runner");
    assert.equal(result.run.paidCount, 4);
    assert.equal(result.run.heldCount, 0);
    assert.equal(result.run.tipStatus, "paid");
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

test("demo due waits, never piles up, manual run pays once and restarts the countdown", async () => {
  const { service, advance } = demoService();
  const id = await seedDemo(service);
  // Countdown lands. Auto-pay must not run the demo.
  advance(120_000);
  assert.equal((await service.autoRunDue()).length, 0);
  let view = service.getGroup(id);
  assert.equal(view.unpaidStartedPeriods, 1);
  assert.equal(view.owedBaseUnits, 355_000_000n);
  // It waits for hours and still only one payday is due.
  advance(6 * 60 * 60_000);
  assert.equal((await service.autoRunDue()).length, 0);
  view = service.getGroup(id);
  assert.equal(view.unpaidStartedPeriods, 1);
  assert.equal(view.owedBaseUnits, 355_000_000n);
  assert.equal(service.payslips(id).length, 0);
  // Manual run pays 4 people plus the runner tip.
  const runAt = T0 + 120_000 + 6 * 60 * 60_000;
  const result = await service.runPayday(id, "ckt1runnerwallet");
  assert.equal(result.run.paidCount, 4);
  assert.equal(result.run.heldCount, 0);
  assert.equal(result.run.tipStatus, "paid");
  assert.equal(result.payslips.length, 5);
  // Second press refused exactly once, nobody paid twice.
  await assert.rejects(
    () => service.runPayday(id, "ckt1runner"),
    /already been paid/,
  );
  assert.equal(service.payslips(id).length, 5);
  // Next countdown starts from the run, a full 2 minutes away.
  view = service.getGroup(id);
  assert.equal(view.unpaidStartedPeriods, 0);
  assert.equal(view.nextPaydayAt, runAt + 120_000);
  advance(119_000);
  assert.equal(service.getGroup(id).unpaidStartedPeriods, 0);
  advance(1_000);
  assert.equal(service.getGroup(id).unpaidStartedPeriods, 1);
});

test("old 5 second auto demo migrates on boot, balance and receipts kept", async () => {
  const { service, store } = demoService();
  const id = await seedDemo(service);
  const group = service.getGroup(id).group;
  // Recreate the old shape in stored state, many periods behind.
  group.periodSeconds = 5;
  group.autoRun = true;
  group.firstPaydayAt = T0 - 10_000_000;
  group.processedPeriods = 234;
  service.markSignatureUsed("migration-test-save");
  const restarted = new RabaService({
    rail: new FakeRail(),
    store,
    clock: () => T0,
  });
  const view = restarted.getGroup(id);
  assert.equal(view.group.periodSeconds, 120);
  assert.equal(view.group.autoRun, false);
  assert.equal(view.group.balanceBaseUnits, 355_355_000_000n);
  // Opens due and ready to run, exactly one payday due.
  assert.equal(view.unpaidStartedPeriods, 1);
  assert.equal(view.nextPaydayAt, T0);
  assert.equal((await restarted.autoRunDue()).length, 0);
});

test("demo auto-pay cannot be turned back on", async () => {
  const { service } = demoService();
  const id = await seedDemo(service);
  await assert.rejects(
    () => service.setAutoRun(id, "cktpayer", true),
    /stays off for the demo/,
  );
  assert.equal(service.getGroup(id).group.autoRun, false);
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
  now += 120_000;
  await service.runPayday(id, "ckt1runner");
  const view = service.getGroup(id);
  assert.ok(view.totalHeldBaseUnits >= 350_000_000n);
  assert.equal(view.oldestHeldAt, T0 + 120_000);
});

test("demo countdown restarts at the press, not when slow payments finish", async () => {
  let now = T0;
  const rail = new FakeRail();
  rail.delayMs = 30;
  const service = new RabaService({
    rail,
    store: new MemoryStore(),
    clock: () => now,
    treasury: new FakeTreasury(),
  });
  const id = await seedDemo(service);
  now += 120_000;
  const pressAt = now;
  const running = service.runPayday(id, "ckt1runnerwallet");
  // Mid run, payments still settling: the page must already show
  // the next countdown, never Due now beside paid receipts.
  await new Promise((r) => setTimeout(r, 10));
  const mid = service.getGroup(id);
  assert.equal(mid.unpaidStartedPeriods, 0);
  assert.equal(mid.nextPaydayAt, pressAt + 120_000);
  const result = await running;
  assert.equal(result.run.paidCount, 4);
  const after = service.getGroup(id);
  assert.equal(after.unpaidStartedPeriods, 0);
  assert.equal(after.nextPaydayAt, pressAt + 120_000);
});
