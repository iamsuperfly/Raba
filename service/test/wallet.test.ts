import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { actionMessage } from "../src/auth.ts";
import { RabaService } from "../src/domain.ts";
import { createHttpServer } from "../src/http.ts";
import { FakeRail } from "../src/rail.ts";
import { MemoryStore } from "../src/store.ts";
import { FakeTreasury } from "../src/treasury.ts";
import { BASE_UNITS_PER_RUSD as RUSD } from "../src/types.ts";

const OWNER = "ckt1ownerwallet";
const PAYEE = "ckt1payeewallet";
const RUNNER = "ckt1runnerwallet";
const T0 = 1_800_000_000_000;

function setup() {
  let now = T0;
  const treasury = new FakeTreasury();
  const service = new RabaService({
    rail: new FakeRail(),
    store: new MemoryStore(),
    clock: () => now,
    treasury,
  });
  return { service, treasury, advance: (ms: number) => { now += ms; } };
}

test("claim pays 10001 test TUSD on chain once every 24 hours", async () => {
  const ctx = setup();
  const first = await ctx.service.claimTestDollar(OWNER);
  assert.equal(first.wallet.balanceBaseUnits, 10001n * RUSD);
  assert.equal(ctx.treasury.sends[0]?.amountBaseUnits, 10001n * RUSD);
  assert.ok(first.txHash.startsWith("0x"));
  await assert.rejects(ctx.service.claimTestDollar(OWNER), /last 24 hours/);
  ctx.advance(24 * 60 * 60 * 1000);
  const second = await ctx.service.claimTestDollar(OWNER);
  assert.equal(second.wallet.balanceBaseUnits, 20002n * RUSD);
});

test("own group funds from claimed balance, My Groups runway, tip and held claim on chain", async () => {
  const ctx = setup();
  await ctx.service.claimTestDollar(OWNER);
  const view = ctx.service.createGroup({
    name: "Mine",
    employer: OWNER,
    walletOwned: true,
    people: [{ name: "Ada", ckbAddress: PAYEE, amountBaseUnits: 2n * RUSD }],
    periodSeconds: 3600,
    firstPaydayAt: T0,
    runnerTipBaseUnits: RUSD / 2n,
  });
  const id = view.group.id;
  await assert.rejects(ctx.service.fund(id, PAYEE, RUSD), /Only the group owner/);
  await ctx.service.fund(id, OWNER, 25n * RUSD);
  assert.equal((await ctx.service.walletView(OWNER)).balanceBaseUnits, 10001n * RUSD - 25n * RUSD);
  const mine = ctx.service.myGroups(OWNER);
  assert.equal(mine.length, 1);
  assert.equal(mine[0]?.runwayPeriods, 9n);
  const run = await ctx.service.runPayday(id, RUNNER);
  assert.equal(run.run.paidCount, 1);
  assert.equal(run.run.tipStatus, "paid");
  assert.ok(ctx.treasury.sends.some((send) => send.address === PAYEE && send.amountBaseUnits === 2n * RUSD));
  assert.ok(ctx.treasury.sends.some((send) => send.address === RUNNER && send.amountBaseUnits === RUSD / 2n));
});

test("held share claims on chain only by its owner", async () => {
  const ctx = setup();
  await ctx.service.claimTestDollar(OWNER);
  const view = ctx.service.createGroup({
    name: "Held",
    employer: OWNER,
    walletOwned: true,
    people: [{ name: "Ada", ckbAddress: PAYEE, amountBaseUnits: 2n * RUSD }],
    periodSeconds: 3600,
    firstPaydayAt: T0,
    runnerTipBaseUnits: 0n,
  });
  const id = view.group.id;
  const run = await ctx.service.runPayday(id, RUNNER);
  assert.equal(run.run.heldCount, 1);
  const slip = run.payslips[0] as NonNullable<(typeof run.payslips)[0]>;
  await assert.rejects(ctx.service.claimHeld(id, slip.id, RUNNER), /Only the person/);
  await ctx.service.fund(id, OWNER, 10n * RUSD);
  const claimed = await ctx.service.claimHeld(id, slip.id, PAYEE);
  assert.equal(claimed.status, "claimed");
  assert.ok(ctx.treasury.sends.some((send) => send.address === PAYEE && send.amountBaseUnits === 2n * RUSD));
});

test("HTTP rejects unsigned and wrong signature wallet actions", async () => {
  const ctx = setup();
  const verifier = async (_address: string, _message: string, sig: { signature: string }) =>
    sig.signature === "valid";
  const server = createHttpServer(ctx.service, { verifier });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const unsigned = await fetch(`${base}/wallets/${OWNER}/claim-test-dollar`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(unsigned.status, 401);
    const issuedAt = Date.now();
    const wrong = await fetch(`${base}/wallets/${OWNER}/claim-test-dollar`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        auth: {
          issuedAt,
          signature: { signature: "wrong", identity: OWNER, signType: "JoyId" },
        },
      }),
    });
    assert.equal(wrong.status, 401);
    const ok = await fetch(`${base}/wallets/${OWNER}/claim-test-dollar`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        auth: {
          issuedAt,
          signature: { signature: "valid", identity: OWNER, signType: "JoyId" },
        },
      }),
    });
    assert.equal(ok.status, 200);
    const body = (await ok.json()) as Record<string, any>;
    assert.equal(body.wallet.balanceRUSD, "10001");
    assert.ok(actionMessage("claim-test-dollar", OWNER, ["AmountBaseUnits: 1000100000000"], issuedAt).includes("Raba action"));
  } finally {
    server.close();
  }
});

test("wallet balance reads on chain, spent ledger stops double counting", async () => {
  const ctx = setup();
  // Claim already on chain, no service record, as after a redeploy
  // before persistent state. Balance must show without a second claim.
  ctx.treasury.balances.set(OWNER, 10001n * RUSD + RUSD / 20n);
  const view = await ctx.service.walletView(OWNER);
  assert.equal(view.onChainBaseUnits, 10001n * RUSD + RUSD / 20n);
  assert.equal(view.balanceBaseUnits, 10001n * RUSD + RUSD / 20n);
  assert.equal(view.canClaim, false);
  await assert.rejects(ctx.service.claimTestDollar(OWNER), /last 24 hours|already holds/);
  const group = ctx.service.createGroup({
    name: "On chain",
    employer: OWNER,
    walletOwned: true,
    people: [{ name: "Ada", ckbAddress: PAYEE, amountBaseUnits: RUSD }],
    periodSeconds: 3600,
    firstPaydayAt: T0,
    runnerTipBaseUnits: 0n,
  });
  await ctx.service.fund(group.group.id, OWNER, 10000n * RUSD);
  const after = await ctx.service.walletView(OWNER);
  assert.equal(after.spentBaseUnits, 10000n * RUSD);
  assert.equal(after.balanceBaseUnits, RUSD + RUSD / 20n);
  // Same on-chain coins cannot fund a second group beyond the balance.
  await assert.rejects(
    ctx.service.fund(group.group.id, OWNER, 2n * RUSD),
    /on chain, minus TUSD already committed/,
  );
});
