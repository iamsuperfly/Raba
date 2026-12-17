import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { RabaService, type CreateGroupInput } from "../src/domain.ts";
import { FakeRail } from "../src/rail.ts";
import { MemoryStore, SqliteStore } from "../src/store.ts";
import { BASE_UNITS_PER_RUSD as RUSD } from "../src/types.ts";

const EMPLOYER = "ckt1employer";
const RUNNER = "ckt1runner";
const T0 = 1_800_000_000_000;

function setup() {
  let now = T0;
  const rail = new FakeRail();
  const store = new MemoryStore();
  const service = new RabaService({ rail, store, clock: () => now });
  return {
    rail,
    store,
    service,
    setNow(value: number) {
      now = value;
    },
    advance(ms: number) {
      now += ms;
    },
  };
}

function groupInput(overrides: Partial<CreateGroupInput> = {}): CreateGroupInput {
  return {
    name: "Crew",
    employer: EMPLOYER,
    people: [
      { name: "Ada", ckbAddress: "ckt1ada", amountBaseUnits: 2n * RUSD },
      { name: "Bola", ckbAddress: "ckt1bola", amountBaseUnits: 3n * RUSD },
    ],
    periodSeconds: 3600,
    firstPaydayAt: T0,
    runnerTipBaseUnits: RUSD / 2n,
    ...overrides,
  };
}

async function fundedGroup(
  ctx: ReturnType<typeof setup>,
  fundAmount = 100n * RUSD,
  overrides: Partial<CreateGroupInput> = {},
) {
  const view = ctx.service.createGroup(groupInput(overrides));
  await ctx.service.fund(view.group.id, "anyone", fundAmount);
  return view.group.id;
}

test("payday pays each person exactly once, in order, with payslips", async () => {
  const ctx = setup();
  const id = await fundedGroup(ctx);
  const result = await ctx.service.runPayday(id, RUNNER);
  assert.equal(result.run.period, 0);
  assert.equal(result.run.paidCount, 2);
  assert.equal(result.run.heldCount, 0);
  assert.deepEqual(
    result.payslips.filter((s) => s.kind === "person").map((s) => s.personName),
    ["Ada", "Bola"],
  );
  assert.ok(result.payslips.every((s) => s.status === "paid" && s.paymentHash));
  // Balance: 100 - 2 - 3 - 0.5 tip.
  assert.equal(result.view.group.balanceBaseUnits, 100n * RUSD - 11n * RUSD / 2n);
});

test("second run for the same period is refused in plain words", async () => {
  const ctx = setup();
  const id = await fundedGroup(ctx);
  await ctx.service.runPayday(id, RUNNER);
  await assert.rejects(ctx.service.runPayday(id, RUNNER), /already been paid/);
  assert.equal(ctx.service.payslips(id).filter((s) => s.kind === "person").length, 2);
});

test("run before the first payday is refused", async () => {
  const ctx = setup();
  ctx.setNow(T0 - 1000);
  const id = await fundedGroup(ctx);
  await assert.rejects(ctx.service.runPayday(id, RUNNER), /No payday is due yet/);
});

test("period counter advances before any payment is attempted", async () => {
  const ctx = setup();
  const id = await fundedGroup(ctx);
  const seen: number[] = [];
  ctx.rail.onPay = () => {
    seen.push(ctx.store.peek().groups[0]?.processedPeriods ?? -1);
  };
  await ctx.service.runPayday(id, RUNNER);
  assert.ok(seen.length >= 2);
  assert.ok(seen.every((value) => value === 1));
});

test("missed periods are paid oldest first, one period per run", async () => {
  const ctx = setup();
  const id = await fundedGroup(ctx);
  ctx.advance(3 * 3600 * 1000); // periods 0, 1, 2, 3 have started
  assert.equal(ctx.service.getGroup(id).unpaidStartedPeriods, 4);
  for (const expected of [0, 1, 2, 3]) {
    const result = await ctx.service.runPayday(id, RUNNER);
    assert.equal(result.run.period, expected);
  }
  await assert.rejects(ctx.service.runPayday(id, RUNNER), /already been paid/);
  const periods = ctx.service
    .payslips(id)
    .filter((s) => s.kind === "person")
    .map((s) => s.period);
  assert.deepEqual(periods, [3, 3, 2, 2, 1, 1, 0, 0]);
});

test("payslips read latest payday first, people in group order, tip last", async () => {
  const ctx = setup();
  const id = await fundedGroup(ctx);
  await ctx.service.runPayday(id, RUNNER);
  ctx.advance(3600 * 1000);
  await ctx.service.runPayday(id, RUNNER);
  assert.deepEqual(
    ctx.service.payslips(id).map((s) => `${s.period}:${s.kind === "tip" ? "tip" : s.personName}`),
    ["1:Ada", "1:Bola", "1:tip", "0:Ada", "0:Bola", "0:tip"],
  );
});

test("committed balance syncs from group funding records", async () => {
  const ctx = setup();
  const employer = "ckt1qrejnmlar3r452tcg57gvq8patctcgy8acync0hxfnyka35ywafvkqgjasqvyszp4y9sap8k7lsw8el49tz4w89lqqxcnn2n";
  const view = ctx.service.createGroup(groupInput({ employer, walletOwned: false }));
  const wallet = ctx.service.walletAccount(employer);
  wallet.balanceBaseUnits = 10001n * RUSD;
  wallet.totalClaimedBaseUnits = 10001n * RUSD;
  wallet.spentBaseUnits = 0n;
  await ctx.service.fund(view.group.id, employer, 1500n * RUSD);
  const after = await ctx.service.walletView(employer);
  assert.equal(after.spentBaseUnits, 1500n * RUSD);
  assert.equal(ctx.service.getGroup(view.group.id).group.walletOwned, true);
});

test("a failed payment is held, everyone else is paid, only that person can collect", async () => {
  const ctx = setup();
  const id = await fundedGroup(ctx);
  ctx.rail.failFor.add("ckt1ada");
  const result = await ctx.service.runPayday(id, RUNNER);
  assert.equal(result.run.paidCount, 1);
  assert.equal(result.run.heldCount, 1);
  const held = result.payslips.find((s) => s.status === "held");
  assert.ok(held);
  assert.equal(held.personName, "Ada");
  // Held money stays in the balance and counts as owed.
  assert.equal(result.view.totalHeldBaseUnits, 2n * RUSD);
  assert.equal(result.view.owedBaseUnits, 2n * RUSD);

  await assert.rejects(
    ctx.service.collectHeld(id, held.id, "ckt1bola"),
    /Only the person this share belongs to/,
  );
  await assert.rejects(
    ctx.service.collectHeld(id, held.id, EMPLOYER),
    /Only the person this share belongs to/,
  );
  // Collect while the rail still fails: share stays held.
  await assert.rejects(ctx.service.collectHeld(id, held.id, "ckt1ada"), /stays held/);
  assert.equal(ctx.service.payslips(id).find((s) => s.id === held.id)?.status, "held");

  ctx.rail.failFor.clear();
  const collected = await ctx.service.collectHeld(id, held.id, "ckt1ada");
  assert.equal(collected.status, "claimed");
  assert.ok(collected.paymentHash);
  await assert.rejects(ctx.service.collectHeld(id, held.id, "ckt1ada"), /already been collected/);
});

test("owed, free and runway maths", async () => {
  const ctx = setup();
  const id = await fundedGroup(ctx, 22n * RUSD);
  // Period total 5, tip 0.5, one started period unpaid.
  let view = ctx.service.getGroup(id);
  assert.equal(view.owedBaseUnits, 11n * RUSD / 2n);
  assert.equal(view.freeBaseUnits, 22n * RUSD - 11n * RUSD / 2n);
  assert.equal(view.runwayPeriods, 3n); // 16.5 / 5.5
  await ctx.service.runPayday(id, RUNNER);
  view = ctx.service.getGroup(id);
  assert.equal(view.owedBaseUnits, 0n);
  assert.equal(view.freeBaseUnits, 22n * RUSD - 11n * RUSD / 2n);
  assert.equal(view.runwayPeriods, 3n);
  // Two more periods start unpaid: owed grows, free floors at zero logic.
  ctx.advance(2 * 3600 * 1000);
  view = ctx.service.getGroup(id);
  assert.equal(view.unpaidStartedPeriods, 2);
  assert.equal(view.owedBaseUnits, 11n * RUSD);
  assert.equal(view.freeBaseUnits, 11n * RUSD / 2n);
  assert.equal(view.runwayPeriods, 1n);
});

test("free balance floors at zero when the group is underfunded", async () => {
  const ctx = setup();
  const id = await fundedGroup(ctx, 1n * RUSD);
  const view = ctx.service.getGroup(id);
  assert.equal(view.freeBaseUnits, 0n);
  assert.equal(view.runwayPeriods, 0n);
  const owedRun = await ctx.service.runPayday(id, RUNNER);
  assert.equal(owedRun.run.paidCount, 0);
  assert.equal(owedRun.run.heldCount, 2);
  assert.ok(owedRun.payslips.every((slip) => slip.status === "held"));
  assert.match(owedRun.payslips[0]?.failureReason ?? "", /waiting safely/);
  await ctx.service.fund(id, "anyone", 10n * RUSD);
  const paid = await ctx.service.payHeld(id, EMPLOYER);
  assert.equal(paid.length, 3);
  assert.ok(ctx.service.payslips(id).every((slip) => slip.status === "claimed"));
});

test("withdraw is refused above free balance and allowed up to it", async () => {
  const ctx = setup();
  const id = await fundedGroup(ctx, 11n * RUSD);
  // Owed 5.5, free 5.5.
  await assert.rejects(
    ctx.service.withdraw(id, EMPLOYER, 6n * RUSD),
    /more than the spare money/,
  );
  await assert.rejects(ctx.service.withdraw(id, RUNNER, 1n * RUSD), /Only the group owner/);
  const view = await ctx.service.withdraw(id, EMPLOYER, 11n * RUSD / 2n);
  assert.equal(view.group.balanceBaseUnits, 11n * RUSD / 2n);
  assert.equal(view.freeBaseUnits, 0n);
});

test("held shares cannot be withdrawn", async () => {
  const ctx = setup();
  const id = await fundedGroup(ctx, 11n * RUSD / 2n);
  ctx.rail.failFor.add("ckt1ada");
  await ctx.service.runPayday(id, RUNNER);
  // Balance 5.5 - 3 - 0.5 = 2, all of it held for Ada.
  const view = ctx.service.getGroup(id);
  assert.equal(view.group.balanceBaseUnits, 2n * RUSD);
  assert.equal(view.freeBaseUnits, 0n);
  await assert.rejects(ctx.service.withdraw(id, EMPLOYER, 1n), /spare money/);
});

test("people cannot change while a started period is unpaid", async () => {
  const ctx = setup();
  const id = await fundedGroup(ctx);
  const person = { name: "Chidi", ckbAddress: "ckt1chidi", amountBaseUnits: RUSD };
  await assert.rejects(ctx.service.addPerson(id, EMPLOYER, person), /Run payday first/);
  const adaId = ctx.service.getGroup(id).group.people[0]?.id ?? "";
  await assert.rejects(
    ctx.service.updatePerson(id, EMPLOYER, adaId, { amountBaseUnits: 9n * RUSD }),
    /Run payday first/,
  );
  await assert.rejects(ctx.service.removePerson(id, EMPLOYER, adaId), /Run payday first/);
  await ctx.service.runPayday(id, RUNNER);
  await ctx.service.addPerson(id, EMPLOYER, person);
  assert.equal(ctx.service.getGroup(id).group.people.length, 3);
});

test("add, change and remove people rules", async () => {
  const ctx = setup();
  ctx.setNow(T0 - 60_000); // nothing started, schedule is open
  const id = await fundedGroup(ctx);
  await assert.rejects(
    ctx.service.addPerson(id, RUNNER, {
      name: "Chidi",
      ckbAddress: "ckt1chidi",
      amountBaseUnits: RUSD,
    }),
    /Only the group owner/,
  );
  await assert.rejects(
    ctx.service.addPerson(id, EMPLOYER, {
      name: "Ada again",
      ckbAddress: "ckt1ada",
      amountBaseUnits: RUSD,
    }),
    /already in this group/,
  );
  await assert.rejects(
    ctx.service.addPerson(id, EMPLOYER, {
      name: "Zero",
      ckbAddress: "ckt1zero",
      amountBaseUnits: 0n,
    }),
    /more than zero/,
  );
  const bolaId = ctx.service.getGroup(id).group.people[1]?.id ?? "";
  const view = await ctx.service.updatePerson(id, EMPLOYER, bolaId, {
    amountBaseUnits: 4n * RUSD,
  });
  assert.equal(view.periodTotalBaseUnits, 6n * RUSD);
  await ctx.service.removePerson(id, EMPLOYER, bolaId);
  assert.equal(ctx.service.getGroup(id).group.people.length, 1);
  const adaId = ctx.service.getGroup(id).group.people[0]?.id ?? "";
  await assert.rejects(
    ctx.service.removePerson(id, EMPLOYER, adaId),
    /last person/,
  );
});

test("close stops future periods, started paydays still run, runway is zero", async () => {
  const ctx = setup();
  const id = await fundedGroup(ctx);
  ctx.advance(3600 * 1000); // periods 0 and 1 started
  const closed = await ctx.service.close(id, EMPLOYER);
  assert.equal(closed.runwayPeriods, 0n);
  assert.equal(closed.unpaidStartedPeriods, 2);
  ctx.advance(10 * 3600 * 1000); // no new periods after close
  assert.equal(ctx.service.getGroup(id).unpaidStartedPeriods, 2);
  await ctx.service.runPayday(id, RUNNER);
  await ctx.service.runPayday(id, RUNNER);
  await assert.rejects(ctx.service.runPayday(id, RUNNER), /closed/);
  // Closing again is harmless, and people cannot change after close.
  await ctx.service.close(id, EMPLOYER);
  await assert.rejects(
    ctx.service.addPerson(id, EMPLOYER, {
      name: "Late",
      ckbAddress: "ckt1late",
      amountBaseUnits: RUSD,
    }),
    /closed/,
  );
});

test("handover is two steps and can be cancelled before accept", async () => {
  const ctx = setup();
  const id = await fundedGroup(ctx);
  await assert.rejects(ctx.service.acceptHandover(id, "ckt1new"), /no group pass/);
  await ctx.service.startHandover(id, EMPLOYER, "ckt1new");
  // Old employer is still employer until accept.
  assert.equal(ctx.service.getGroup(id).group.employer, EMPLOYER);
  await assert.rejects(ctx.service.acceptHandover(id, "ckt1other"), /Only the named new owner/);
  await assert.rejects(
    ctx.service.startHandover(id, EMPLOYER, "ckt1third"),
    /already waiting/,
  );
  await ctx.service.cancelHandover(id, EMPLOYER);
  await assert.rejects(ctx.service.acceptHandover(id, "ckt1new"), /no group pass/);
  await ctx.service.startHandover(id, EMPLOYER, "ckt1new");
  const view = await ctx.service.acceptHandover(id, "ckt1new");
  assert.equal(view.group.employer, "ckt1new");
  assert.equal(view.group.pendingEmployer, undefined);
  await assert.rejects(
    ctx.service.startHandover(id, EMPLOYER, "ckt1x"),
    /Only the group owner/,
  );
});

test("validation limits", () => {
  const ctx = setup();
  const person = (n: number) => ({
    name: `P${n}`,
    ckbAddress: `ckt1p${n}`,
    amountBaseUnits: RUSD,
  });
  assert.throws(
    () => ctx.service.createGroup(groupInput({ people: [] })),
    /at least one person/,
  );
  assert.throws(
    () =>
      ctx.service.createGroup(
        groupInput({ people: Array.from({ length: 101 }, (_, i) => person(i)) }),
      ),
    /at most 100 people/,
  );
  const hundred = ctx.service.createGroup(
    groupInput({ people: Array.from({ length: 100 }, (_, i) => person(i)) }),
  );
  assert.equal(hundred.group.people.length, 100);
  assert.throws(
    () => ctx.service.createGroup(groupInput({ periodSeconds: 59 })),
    /at least 60 seconds/,
  );
  assert.throws(
    () =>
      ctx.service.createGroup(
        groupInput({ periodSeconds: 367 * 24 * 60 * 60 }),
      ),
    /at most 366 days/,
  );
  ctx.service.createGroup(groupInput({ periodSeconds: 60 }));
  ctx.service.createGroup(groupInput({ periodSeconds: 366 * 24 * 60 * 60 }));
  assert.throws(
    () => ctx.service.createGroup(groupInput({ runnerTipBaseUnits: 11n * RUSD })),
    /at most 10 RUSD/,
  );
  ctx.service.createGroup(groupInput({ runnerTipBaseUnits: 10n * RUSD }));
  ctx.service.createGroup(groupInput({ runnerTipBaseUnits: 0n }));
  assert.throws(
    () =>
      ctx.service.createGroup(
        groupInput({
          people: [
            { name: "A", ckbAddress: "ckt1same", amountBaseUnits: RUSD },
            { name: "B", ckbAddress: "ckt1same", amountBaseUnits: RUSD },
          ],
        }),
      ),
    /already in this group/,
  );
  assert.throws(
    () =>
      ctx.service.createGroup(
        groupInput({
          people: [{ name: "A", ckbAddress: "ckt1a", amountBaseUnits: 0n }],
        }),
      ),
    /more than zero/,
  );
  assert.throws(
    () =>
      ctx.service.createGroup(
        groupInput({ people: [{ name: "A", amountBaseUnits: RUSD }] }),
      ),
    /Fiber node address or a CKB/,
  );
});

test("payday tip is paid to the runner and recorded", async () => {
  const ctx = setup();
  const id = await fundedGroup(ctx);
  const result = await ctx.service.runPayday(id, RUNNER);
  assert.equal(result.run.tipStatus, "paid");
  assert.equal(result.run.tipBaseUnits, RUSD / 2n);
  const tipCall = ctx.rail.calls.find((call) => call.idempotencyKey.endsWith(":tip"));
  assert.equal(tipCall?.to.label, RUNNER);
  assert.equal(tipCall?.amountBaseUnits, RUSD / 2n);
  const proof = ctx.service.proof(id);
  assert.equal(proof.totals.tipsPaidBaseUnits, RUSD / 2n);
  assert.equal(proof.runs[0]?.ours, false);
});

test("tip failure holds the tip for the runner and never re-pays people", async () => {
  const ctx = setup();
  const id = await fundedGroup(ctx);
  ctx.rail.failFor.add(RUNNER);
  const result = await ctx.service.runPayday(id, RUNNER);
  assert.equal(result.run.tipStatus, "held");
  assert.equal(result.run.paidCount, 2);
  const personSlips = ctx.service.payslips(id).filter((s) => s.kind === "person");
  assert.equal(personSlips.length, 2);
  assert.ok(personSlips.every((s) => s.status === "paid"));
  const tipSlip = result.payslips.find((s) => s.kind === "tip");
  assert.ok(tipSlip);
  assert.equal(ctx.service.getGroup(id).totalHeldBaseUnits, RUSD / 2n);
  await assert.rejects(
    ctx.service.collectHeld(id, tipSlip.id, "ckt1someone"),
    /Only the person who earned this tip/,
  );
  ctx.rail.failFor.clear();
  const collected = await ctx.service.collectHeld(id, tipSlip.id, RUNNER);
  assert.equal(collected.status, "claimed");
  assert.equal(ctx.service.proof(id).totals.tipsPaidBaseUnits, RUSD / 2n);
  assert.equal(ctx.service.proof(id).totals.tipsHeldBaseUnits, 0n);
});

test("concurrent runs pay once", async () => {
  const ctx = setup();
  const id = await fundedGroup(ctx);
  ctx.rail.delayMs = 20;
  const results = await Promise.allSettled([
    ctx.service.runPayday(id, RUNNER),
    ctx.service.runPayday(id, "ckt1runner2"),
    ctx.service.runPayday(id, RUNNER),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(results.filter((r) => r.status === "rejected").length, 2);
  const personSlips = ctx.service.payslips(id).filter((s) => s.kind === "person");
  assert.equal(personSlips.length, 2);
  assert.equal(ctx.service.getGroup(id).group.processedPeriods, 1);
});

test("concurrent collects pay once", async () => {
  const ctx = setup();
  const id = await fundedGroup(ctx);
  ctx.rail.failFor.add("ckt1ada");
  const result = await ctx.service.runPayday(id, RUNNER);
  const held = result.payslips.find((s) => s.status === "held");
  assert.ok(held);
  ctx.rail.failFor.clear();
  ctx.rail.delayMs = 20;
  const results = await Promise.allSettled([
    ctx.service.collectHeld(id, held.id, "ckt1ada"),
    ctx.service.collectHeld(id, held.id, "ckt1ada"),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(results.filter((r) => r.status === "rejected").length, 1);
});

test("proof data totals, ledger and ours marking", async () => {
  const ctx = setup();
  const id = await fundedGroup(ctx, 20n * RUSD);
  await ctx.service.runPayday(id, EMPLOYER); // employer runs: ours
  ctx.advance(3600 * 1000);
  await ctx.service.runPayday(id, "ckt1ada"); // a payee runs: ours
  ctx.advance(3600 * 1000);
  await ctx.service.runPayday(id, RUNNER); // outside runner
  const proof = ctx.service.proof(id);
  assert.deepEqual(proof.runs.map((r) => r.ours), [true, true, false]);
  assert.equal(proof.totals.fundedBaseUnits, 20n * RUSD);
  assert.equal(proof.totals.paidToPeopleBaseUnits, 15n * RUSD);
  assert.equal(proof.totals.tipsPaidBaseUnits, 3n * RUSD / 2n);
  assert.ok(proof.ledger.length >= 1 + 3 * 3);
  assert.ok(proof.ledger.every((entry) => entry.note.length > 0));
});

test("anyone can fund, funding zero is refused", async () => {
  const ctx = setup();
  const view = ctx.service.createGroup(groupInput());
  await assert.rejects(ctx.service.fund(view.group.id, "x", 0n), /more than zero/);
  const after = await ctx.service.fund(view.group.id, "a stranger", 5n * RUSD);
  assert.equal(after.group.balanceBaseUnits, 5n * RUSD);
});

test("state survives a restart through SQLite", async () => {
  const dir = mkdtempSync(join(tmpdir(), "raba-test-"));
  try {
    const rail = new FakeRail();
    const first = new RabaService({
      rail,
      store: new SqliteStore(dir),
      clock: () => T0,
    });
    const view = first.createGroup(groupInput());
    await first.fund(view.group.id, "anyone", 20n * RUSD);
    rail.failFor.add("ckt1ada");
    await first.runPayday(view.group.id, RUNNER);

    const second = new RabaService({
      rail: new FakeRail(),
      store: new SqliteStore(dir),
      clock: () => T0,
    });
    const restored = second.getGroup(view.group.id);
    assert.equal(restored.group.processedPeriods, 1);
    assert.equal(restored.totalHeldBaseUnits, 2n * RUSD);
    assert.equal(second.payslips(view.group.id).length, 3);
    await assert.rejects(second.runPayday(view.group.id, RUNNER), /already been paid/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a rail that throws holds the share instead of losing it", async () => {
  const ctx = setup();
  const id = await fundedGroup(ctx);
  const original = ctx.rail.pay.bind(ctx.rail);
  let calls = 0;
  ctx.rail.pay = async (request) => {
    calls += 1;
    if (calls === 1) throw new Error("node went away");
    return original(request);
  };
  const result = await ctx.service.runPayday(id, RUNNER);
  assert.equal(result.run.heldCount, 1);
  assert.equal(result.run.paidCount, 1);
  const held = result.payslips.find((s) => s.status === "held");
  assert.equal(held?.personName, "Ada");
  assert.equal(result.view.freeBaseUnits, 100n * RUSD - 11n * RUSD / 2n);
});

test("auto-pay pays due groups automatically, tip to auto-pay, exactly once", async () => {
  const ctx = setup();
  const id = await fundedGroup(ctx);
  assert.equal(ctx.service.getGroup(id).group.autoRun, true);
  const results = await ctx.service.autoRunDue();
  assert.equal(results.length, 1);
  assert.equal(results[0]?.run.auto, true);
  assert.equal(results[0]?.run.runner, "Raba auto-pay");
  assert.equal(results[0]?.run.paidCount, 2);
  const tip = results[0]?.payslips.find((s) => s.kind === "tip");
  assert.equal(tip?.status, "paid");
  assert.equal(tip?.personName, "Raba auto-pay");
  // Second tick: nothing due, nobody paid twice.
  assert.equal((await ctx.service.autoRunDue()).length, 0);
  await assert.rejects(ctx.service.runPayday(id, RUNNER), /already been paid/);
});

test("auto-pay clears missed periods oldest first and manual run still works when paused", async () => {
  const ctx = setup();
  const id = await fundedGroup(ctx);
  ctx.advance(2 * 3600 * 1000);
  const results = await ctx.service.autoRunDue();
  assert.deepEqual(results.map((r) => r.run.period), [0, 1, 2]);
  await ctx.service.setAutoRun(id, EMPLOYER, false);
  ctx.advance(3600 * 1000);
  assert.equal((await ctx.service.autoRunDue()).length, 0);
  const manual = await ctx.service.runPayday(id, RUNNER);
  assert.equal(manual.run.period, 3);
  assert.equal(manual.run.auto, false);
  assert.equal(manual.run.runner, RUNNER);
  await assert.rejects(
    ctx.service.setAutoRun(id, RUNNER, true),
    /Only the group owner/,
  );
});

test("auto-pay with insufficient balance holds shares owed, no auto debit", async () => {
  const ctx = setup();
  const view = ctx.service.createGroup(groupInput());
  const id = view.group.id;
  const results = await ctx.service.autoRunDue();
  assert.equal(results.length, 1);
  assert.equal(results[0]?.run.paidCount, 0);
  assert.equal(results[0]?.run.heldCount, 2);
  assert.equal(results[0]?.view.group.balanceBaseUnits, 0n);
  assert.ok((results[0]?.view.totalHeldBaseUnits ?? 0n) > 0n);
  assert.equal(ctx.service.heldFor("Raba auto-pay").length, 1);
});

test("proof rebuilds a run record lost in a deploy switch from receipts", async () => {
  const ctx = setup();
  const id = await fundedGroup(ctx, 20n * RUSD);
  ctx.rail.failFor.add("ckt1runner");
  await ctx.service.runPayday(id, RUNNER);
  // Simulate the other deploy instance saving older whole state:
  // receipts survive, run record and tip waiting line are lost.
  const state = (ctx.service as unknown as { state: { runs: unknown[]; ledger: { kind: string }[] } }).state;
  state.runs = [];
  state.ledger = state.ledger.filter((entry) => entry.kind !== "tip_held");
  const proof = ctx.service.proof(id);
  assert.equal(proof.runs.length, 1);
  assert.equal(proof.runs[0]?.paidCount, 2);
  assert.equal(proof.runs[0]?.tipStatus, "held");
  assert.ok(proof.ledger.some((entry) => entry.kind === "tip_held"));
  assert.equal(proof.totals.tipsHeldBaseUnits, RUSD / 2n);
});

test("stop after 3 paydays finishes, auto-pay and manual stop, leftover withdrawable", async () => {
  const ctx = setup();
  // One payday costs 5.5. Fund enough for 3 plus extra left over.
  const id = await fundedGroup(ctx, 30n * RUSD, { totalPaydays: 3 });
  let view = ctx.service.getGroup(id);
  assert.equal(view.finished, false);
  assert.equal(view.endsAt, T0 + 2 * 3600 * 1000);
  // Auto-pay runs the 3 due paydays after time passes, then stops.
  ctx.advance(10 * 3600 * 1000);
  const results = await ctx.service.autoRunDue();
  assert.equal(results.length, 3);
  view = ctx.service.getGroup(id);
  assert.equal(view.group.processedPeriods, 3);
  assert.equal(view.finished, true);
  assert.equal(view.nextPaydayAt, undefined);
  assert.equal(view.unpaidStartedPeriods, 0);
  assert.equal(ctx.service.autoRunEnabled(view.group), false);
  assert.equal((await ctx.service.autoRunDue()).length, 0);
  await assert.rejects(ctx.service.runPayday(id, RUNNER), /Finished/);
  await assert.rejects(ctx.service.setAutoRun(id, EMPLOYER, true), /Finished/);
  // Leftover: 30 - 3 * 5.5 = 13.5, all spare after Finished.
  assert.equal(view.freeBaseUnits, 27n * RUSD / 2n);
  const after = await ctx.service.withdraw(id, EMPLOYER, 27n * RUSD / 2n);
  assert.equal(after.group.balanceBaseUnits, 0n);
});

test("stop after must be a whole number in range or blank", () => {
  const ctx = setup();
  for (const totalPaydays of [0, -1, 1.5, 10001]) {
    assert.throws(() => ctx.service.createGroup(groupInput({ totalPaydays })), /Stop after/);
  }
  assert.equal(ctx.service.createGroup(groupInput({ totalPaydays: 1 })).group.totalPaydays, 1);
});
