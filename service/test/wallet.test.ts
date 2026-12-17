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

test("auto top-up fills to 10001 test TUSD once every 24 hours, no signature", async () => {
  const ctx = setup();
  const first = await ctx.service.autoTopUp(OWNER);
  assert.equal(first.wallet.balanceBaseUnits, 10001n * RUSD);
  assert.equal(first.toppedUpBaseUnits, 10001n * RUSD);
  assert.equal(ctx.treasury.sends[0]?.amountBaseUnits, 10001n * RUSD);
  assert.ok(first.txHash?.startsWith("0x"));
  // Repeat inside the window is idempotent: nothing sent.
  const repeat = await ctx.service.autoTopUp(OWNER);
  assert.equal(repeat.toppedUpBaseUnits, 0n);
  assert.equal(repeat.txHash, null);
  assert.equal(ctx.treasury.sends.length, 1);
  assert.equal(repeat.wallet.topUpDue, false);
  assert.ok(repeat.wallet.nextTopUpAt !== undefined);
  // Spend some into a group, then a day later only the difference
  // needed to reach 10001 available is sent.
  const view = ctx.service.createGroup({
    name: "Spend",
    employer: OWNER,
    walletOwned: true,
    people: [{ name: "Ada", ckbAddress: PAYEE, amountBaseUnits: RUSD }],
    periodSeconds: 3600,
    firstPaydayAt: T0,
    runnerTipBaseUnits: 0n,
  });
  await ctx.service.fund(view.group.id, OWNER, 4000n * RUSD);
  ctx.advance(24 * 60 * 60 * 1000);
  const second = await ctx.service.autoTopUp(OWNER);
  assert.equal(second.toppedUpBaseUnits, 4000n * RUSD);
  assert.equal(second.wallet.balanceBaseUnits, 10001n * RUSD);
  // At target a day later: nothing sent, next due moves on.
  ctx.advance(24 * 60 * 60 * 1000);
  const third = await ctx.service.autoTopUp(OWNER);
  assert.equal(third.toppedUpBaseUnits, 0n);
  assert.equal(third.wallet.balanceBaseUnits, 10001n * RUSD);
  assert.equal(third.wallet.topUpDue, false);
});

test("legacy manual record migrates and keeps its 24 hour window", async () => {
  const store = new MemoryStore();
  store.save({
    groups: [],
    payslips: [],
    runs: [],
    ledger: [],
    usedSignatures: [],
    wallets: [
      {
        address: OWNER,
        balanceBaseUnits: 0n,
        spentBaseUnits: 0n,
        totalClaimedBaseUnits: 10001n * RUSD,
        lastClaimAt: T0,
        claims: [{ txHash: "0xabc", amountBaseUnits: 10001n * RUSD, timestamp: T0 }],
      } as never,
    ],
  });
  const treasury = new FakeTreasury();
  treasury.balances.set(OWNER, 10001n * RUSD);
  const service = new RabaService({
    rail: new FakeRail(),
    store,
    clock: () => T0 + 60_000,
    treasury,
  });
  const view = await service.walletView(OWNER);
  assert.equal(view.topUpDue, false);
  assert.equal(view.nextTopUpAt, T0 + 24 * 60 * 60 * 1000);
  assert.equal(view.totalToppedUpBaseUnits, 10001n * RUSD);
  const result = await service.autoTopUp(OWNER);
  assert.equal(result.toppedUpBaseUnits, 0n);
  assert.equal(treasury.sends.length, 0);
});

test("own group funds from topped up balance, My Groups runway, tip and held share on chain", async () => {
  const ctx = setup();
  await ctx.service.autoTopUp(OWNER);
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

test("held share collects on chain only by its owner", async () => {
  const ctx = setup();
  await ctx.service.autoTopUp(OWNER);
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
  await assert.rejects(ctx.service.collectHeld(id, slip.id, RUNNER), /Only the person/);
  await ctx.service.fund(id, OWNER, 10n * RUSD);
  const collected = await ctx.service.collectHeld(id, slip.id, PAYEE);
  assert.equal(collected.status, "claimed");
  assert.ok(ctx.treasury.sends.some((send) => send.address === PAYEE && send.amountBaseUnits === 2n * RUSD));
});

test("HTTP auto top-up needs no signature, money-moving actions do", async () => {
  const ctx = setup();
  const verifier = async (_address: string, _message: string, sig: { signature: string }) =>
    sig.signature === "valid";
  const server = createHttpServer(ctx.service, { verifier });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    // Receiving test money needs no signature.
    const topUp = await fetch(`${base}/wallets/${OWNER}/auto-topup`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(topUp.status, 200);
    const topUpBody = (await topUp.json()) as Record<string, any>;
    assert.equal(topUpBody.wallet.balanceRUSD, "10001");
    assert.equal(topUpBody.toppedUpRUSD, "10001");
    // Repeat is idempotent.
    const again = await fetch(`${base}/wallets/${OWNER}/auto-topup`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    const againBody = (await again.json()) as Record<string, any>;
    assert.equal(againBody.toppedUpRUSD, "0");
    assert.equal(againBody.txHash, null);

    // Funding an own group moves money, so it stays signed.
    const group = ctx.service.createGroup({
      name: "Signed",
      employer: OWNER,
      walletOwned: true,
      people: [{ name: "Ada", ckbAddress: PAYEE, amountBaseUnits: RUSD }],
      periodSeconds: 3600,
      firstPaydayAt: T0,
      runnerTipBaseUnits: 0n,
    });
    const fundUrl = `${base}/groups/${group.group.id}/fund`;
    const unsigned = await fetch(fundUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ from: OWNER, amountRUSD: "10" }),
    });
    assert.equal(unsigned.status, 401);
    const issuedAt = Date.now();
    const wrong = await fetch(fundUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        from: OWNER,
        amountRUSD: "10",
        auth: {
          issuedAt,
          signature: { signature: "wrong", identity: OWNER, signType: "JoyId" },
        },
      }),
    });
    assert.equal(wrong.status, 401);
    const ok = await fetch(fundUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        from: OWNER,
        amountRUSD: "10",
        auth: {
          issuedAt,
          signature: { signature: "valid", identity: OWNER, signType: "JoyId" },
        },
      }),
    });
    assert.equal(ok.status, 200);
    assert.ok(
      actionMessage("fund-group", OWNER, [`Group: ${group.group.id}`, "AmountBaseUnits: 1000000000"], issuedAt).includes("Raba action"),
    );
  } finally {
    server.close();
  }
});

test("wallet balance reads on chain, spent ledger stops double counting", async () => {
  const ctx = setup();
  // Top-up already on chain, no service record, as after a redeploy
  // before persistent state. Balance must show, and auto top-up
  // must send nothing while recording the next due time.
  ctx.treasury.balances.set(OWNER, 10001n * RUSD + RUSD / 20n);
  const view = await ctx.service.walletView(OWNER);
  assert.equal(view.onChainBaseUnits, 10001n * RUSD + RUSD / 20n);
  assert.equal(view.balanceBaseUnits, 10001n * RUSD + RUSD / 20n);
  const topUp = await ctx.service.autoTopUp(OWNER);
  assert.equal(topUp.toppedUpBaseUnits, 0n);
  assert.equal(topUp.wallet.topUpDue, false);
  assert.ok(topUp.wallet.nextTopUpAt !== undefined);
  assert.equal(ctx.treasury.sends.length, 0);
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
    /minus TUSD already put into groups/,
  );
});

test("browser test wallet signs whole amounts for create and fund", async () => {
  // Regression 17 Dec 2026: the web app signed 80.00 while the
  // service rebuilt 80, so a browser test wallet could never create
  // a group with whole amounts. Sign exactly as the web app now
  // does, with a real CCC private key signer, through HTTP.
  const { ccc } = await import("@ckb-ccc/core");
  const client = new ccc.ClientPublicTestnet();
  const signer = new ccc.SignerCkbPrivateKey(
    client,
    "0x0000000000000000000000000000000000000000000000000000000000000001",
  );
  const owner = await signer.getRecommendedAddress();
  const payeeSigner = new ccc.SignerCkbPrivateKey(
    client,
    "0x0000000000000000000000000000000000000000000000000000000000000002",
  );
  const payee = await payeeSigner.getRecommendedAddress();
  const payee2Signer = new ccc.SignerCkbPrivateKey(
    client,
    "0x0000000000000000000000000000000000000000000000000000000000000003",
  );
  const payee2 = await payee2Signer.getRecommendedAddress();
  const ctx = setup();
  await ctx.service.autoTopUp(owner);
  const server = createHttpServer(ctx.service, {
    asset: { symbol: "TUSD", decimals: 8, note: "test", network: "testnet" },
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const sign = async (action: string, details: string[]) => {
    const issuedAt = Date.now();
    const signed = await signer.signMessage(
      actionMessage(action, owner, details, issuedAt),
    );
    return {
      issuedAt,
      signature: {
        signature: signed.signature,
        identity: signed.identity,
        signType: signed.signType,
      },
    };
  };
  try {
    const firstPaydayAt = T0 + 120_000;
    const create = await fetch(`${base}/groups`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Video crew",
        employer: owner,
        people: [
          { name: "Excesspips", ckbAddress: payee, amountBaseUnits: (80n * RUSD).toString() },
          { name: "Damian", ckbAddress: payee2, amountBaseUnits: (55n * RUSD).toString() },
        ],
        periodSeconds: 3600,
        firstPaydayAt,
        runnerTipBaseUnits: (RUSD / 20n).toString(),
        auth: await sign("create-group", [
          "Name: Video crew",
          "Payday every: 3600 seconds",
          `First payday: ${firstPaydayAt}`,
          `Stop after: no stop`,
          "Payday tip: 0.05 TUSD",
          `People: Excesspips|${payee}|80 TUSD;Damian|${payee2}|55 TUSD`,
        ]),
      }),
    });
    assert.equal(create.status, 201, await create.clone().text());
    const created = (await create.json()) as Record<string, any>;
    assert.equal(created.group.autoRun, true);
    const fund = await fetch(`${base}/groups/${created.group.id}/fund`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        from: owner,
        amountBaseUnits: (500n * RUSD).toString(),
        auth: await sign("add-money", [
          `Group: ${created.group.id}`,
          "Amount: 500 TUSD",
        ]),
      }),
    });
    assert.equal(fund.status, 200, await fund.clone().text());
    const funded = (await fund.json()) as Record<string, any>;
    assert.equal(funded.group.balanceRUSD, "500");
  } finally {
    server.close();
  }
});
