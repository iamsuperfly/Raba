import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { assetInfoFromEnv, parseBootstrapStatus } from "../src/asset.ts";
import { RabaService } from "../src/domain.ts";
import { rusdTypeScriptFromEnv } from "../src/fiberRail.ts";
import { createHttpServer } from "../src/http.ts";
import { FakeRail } from "../src/rail.ts";
import { staticFilePath } from "../src/staticFiles.ts";
import { MemoryStore } from "../src/store.ts";
// Plain Node script helpers, shared with the bootstrap. No types.
// @ts-expect-error no type declarations for the .mjs helper
import * as host from "../scripts/host-lib.mjs";

test("asset info defaults to RUSD and says RUSD is not proven", () => {
  const asset = assetInfoFromEnv({});
  assert.equal(asset.symbol, "RUSD");
  assert.match(asset.note, /not proven/);
});

test("hosted asset info names cWBTC and refuses the RUSD claim", () => {
  const asset = assetInfoFromEnv({ RABA_ASSET_SYMBOL: "cWBTC" });
  assert.equal(asset.symbol, "cWBTC");
  assert.match(asset.note, /no payment here is RUSD/);
  const custom = assetInfoFromEnv({
    RABA_ASSET_SYMBOL: "cWBTC",
    RABA_ASSET_NOTE: "Plain custom note.",
  });
  assert.equal(custom.note, "Plain custom note.");
});

test("asset type script env prefers RABA_ASSET names, RUSD names still work", () => {
  const fromAsset = rusdTypeScriptFromEnv({
    RABA_ASSET_CODE_HASH: "0xaa",
    RABA_ASSET_HASH_TYPE: "type",
    RABA_ASSET_ARGS: "0xbb",
    RUSD_CODE_HASH: "0xcc",
    RUSD_HASH_TYPE: "data",
  });
  assert.deepEqual(fromAsset, {
    code_hash: "0xaa",
    hash_type: "type",
    args: "0xbb",
  });
  const fromRusd = rusdTypeScriptFromEnv({
    RUSD_CODE_HASH: "0xcc",
    RUSD_HASH_TYPE: "type",
    RUSD_ARGS: "0xdd",
  });
  assert.deepEqual(fromRusd, {
    code_hash: "0xcc",
    hash_type: "type",
    args: "0xdd",
  });
});

test("bootstrap status parsing accepts known states only", () => {
  assert.equal(
    parseBootstrapStatus('{"state":"ready","detail":"Live."}')?.state,
    "ready",
  );
  assert.equal(parseBootstrapStatus('{"state":"nope","detail":"x"}'), null);
  assert.equal(parseBootstrapStatus("not json"), null);
});

test("CKB address derivation matches both proven testnet nodes", () => {
  const lock = (args: string) => ({
    code_hash:
      "0x9bd7e06f3ecf4be0f2fcd2188b23f1b9fcc88e5d4b65a8637b17723bbda3cce8",
    hash_type: "type",
    args,
  });
  assert.equal(
    host.ckbTestnetAddress(
      lock("0xe906c02969626b074f73a13beb657d1571fe2456"),
    ),
    "ckt1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsq0fqmqzj6tzdvr57uap804k2lg4w8lzg4s9yey2x",
  );
  assert.equal(
    host.ckbTestnetAddress(
      lock("0x527254867ecb6947e66a711f2f1506ecdcaa2f9c"),
    ),
    "ckt1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsq2jwf2gvlktd9r7v6n3ruh32phvmj4zl8qxuzlch",
  );
  assert.equal(host.ckbTestnetAddress(null), null);
  assert.equal(host.ckbTestnetAddress({ code_hash: "0x12", hash_type: "type", args: "0x" }), null);
});

test("key normalization accepts hex with or without 0x, rejects the rest", () => {
  const hex = "ab".repeat(32);
  assert.equal(host.normalizeCkbKey(hex), hex);
  assert.equal(host.normalizeCkbKey("0x" + hex.toUpperCase()), hex, "fnn refuses a 0x prefix in the key file");
  assert.equal(host.normalizeCkbKey("0x1234"), null);
  assert.equal(host.normalizeCkbKey(""), null);
  assert.equal(host.normalizeCkbKey(undefined), null);
});

test("node config keeps RPC and P2P on localhost and whitelists the demo asset", () => {
  const args = "0x" + "ab".repeat(32) + "00000000";
  const asset = host.demoAsset({}, args);
  assert.equal(asset.symbol, "TUSD");
  assert.equal(asset.name, "Test Dollar");
  assert.match(asset.note, /not RUSD and not USDC/);
  const config = host.renderNodeConfig({
    name: "raba-payer",
    rpcPort: 8227,
    p2pPort: 8228,
    ckbRpcUrl: "https://testnet.ckbapp.dev/",
    asset,
  });
  assert.match(config, /listening_addr: "\/ip4\/127\.0\.0\.1\/tcp\/8228"/);
  assert.match(config, /listening_addr: "127\.0\.0\.1:8227"/);
  assert.match(config, /name: Test Dollar/);
  assert.ok(config.includes(`args: "^${args}$"`));
  assert.match(config, /auto_accept_amount: 1000000000000/);
  assert.equal(
    host.DEMO.channelFundingBaseUnits,
    1000000000000n,
    "auto_accept_amount must match the channel funding or the receiver never accepts it",
  );
  assert.doesNotMatch(config, /0\.0\.0\.0/);

  // cWBTC stays available as the fallback asset config.
  const fallback = host.demoAsset({ RABA_DEMO_ASSET: "cWBTC" }, args);
  assert.equal(fallback.symbol, "cWBTC");
  assert.deepEqual(fallback.typeScript, host.CWBTC.typeScript);
});

test("demo channel picking needs ready state and one payday of balance", () => {
  const receiver = "02" + "11".repeat(32);
  const channel = (state: string, local: string) => ({
    pubkey: receiver,
    funding_udt_type_script: host.CWBTC.typeScript,
    state: { state_name: state },
    local_balance: local,
  });
  assert.equal(host.findDemoChannel([], receiver).kind, "none");
  assert.equal(
    host.findDemoChannel([channel("ChannelReady", "0x1")], receiver).kind,
    "none",
    "a drained ready channel does not count",
  );
  assert.equal(
    host.findDemoChannel(
      [channel("AwaitingChannelReady", "0x77359400")],
      receiver,
    ).kind,
    "pending",
  );
  assert.equal(
    host.findDemoChannel(
      [channel("ChannelReady", "0x77359400")],
      receiver,
    ).kind,
    "ready",
  );
  const otherPeer = { ...channel("ChannelReady", "0x77359400"), pubkey: "02" + "22".repeat(32) };
  assert.equal(host.findDemoChannel([otherPeer], receiver).kind, "none");
});

test("UDT balance sums little endian u128 cell data", () => {
  assert.equal(
    host.udtBalanceFromCells([
      { output_data: "0x0050d6dc010000000000000000000000" },
      { output_data: "0x00000000010000000000000000000000" },
      { output_data: "0x" },
    ]),
    8_000_000_000n + 4_294_967_296n,
  );
});

test("demo seed pays every person to the receiver node, about 1000 paydays funded", () => {
  const payload = host.demoGroupPayload({
    employerAddress: "cktemployer",
    receiverPubkey: "02receiver",
    now: 1_000_000,
  });
  assert.equal(payload.periodSeconds, 120);
  assert.equal(payload.autoRun, false);
  assert.equal(payload.firstPaydayAt, 1_000_000);
  assert.deepEqual(
    payload.people.map((p: { amountRUSD: string }) => p.amountRUSD),
    ["1.20", "0.95", "0.80", "0.55"],
  );
  assert.ok(
    payload.people.every(
      (p: { payeeNodePubkey: string }) => p.payeeNodePubkey === "02receiver",
    ),
  );
  assert.equal(host.DEMO.fundRUSD, "3553.55");
  assert.equal(host.DEMO.targetRunwayPaydays, 1000);
  assert.equal(
    host.DEMO.fundBaseUnits,
    BigInt(host.DEMO.fundPaydays) * host.DEMO.perPaydayBaseUnits,
  );
  assert.ok(host.DEMO.fundPaydays > host.DEMO.targetRunwayPaydays);
  assert.ok(
    host.DEMO.channelFundingBaseUnits >= host.DEMO.fundBaseUnits,
    "channel can pay everything the group promises",
  );
});

test("runway plan seeds, tops up, reseeds stale, leaves healthy alone", () => {
  const employer = "cktpayer";
  const group = (over: Record<string, unknown>) => ({
    id: "g1",
    name: "Demo crew",
    employer,
    closed: false,
    createdAt: 1000,
    runwayPeriods: "1000",
    unpaidStartedPeriods: 1,
    periodSeconds: 120,
    autoRun: false,
    balanceBaseUnits: "355355000000",
    ...over,
  });

  // No demo group, and a visitor group does not count.
  assert.equal(host.planDemoRunway([], employer).action, "seed");
  assert.equal(
    host.planDemoRunway([group({ name: "Visitor crew" })], employer).action,
    "seed",
  );
  assert.equal(
    host.planDemoRunway([group({ closed: true })], employer).action,
    "seed",
  );
  assert.equal(
    host.planDemoRunway([], employer).requiredChannelLocalBaseUnits,
    host.DEMO.fundBaseUnits,
  );

  // Healthy runway: no funding, cover is the balance itself.
  const healthy = host.planDemoRunway([group({})], employer);
  assert.equal(healthy.action, "none");
  assert.equal(healthy.requiredChannelLocalBaseUnits, 355_355_000_000n);

  // Runway below the floor: top up back to the target, cover grows.
  const low = host.planDemoRunway(
    [group({ runwayPeriods: "799", balanceBaseUnits: "284000000000" })],
    employer,
  );
  assert.equal(low.action, "topup");
  assert.equal(low.topUpBaseUnits, 201n * host.DEMO.perPaydayBaseUnits);
  assert.equal(
    low.requiredChannelLocalBaseUnits,
    284_000_000_000n + 201n * host.DEMO.perPaydayBaseUnits,
  );
  assert.equal(host.formatBaseUnits(low.topUpBaseUnits), "713.55");

  // An old huge seed, runway or balance far above target, reseeds
  // fresh at the sane size instead of showing six figures.
  const absurd = host.planDemoRunway(
    [group({ runwayPeriods: "199863", balanceBaseUnits: "70957700000000" })],
    employer,
  );
  assert.equal(absurd.action, "reseed");
  assert.equal(absurd.groupId, "g1");
  assert.equal(
    absurd.requiredChannelLocalBaseUnits,
    host.DEMO.fundBaseUnits,
  );
  assert.equal(
    host.planDemoRunway(
      [group({ runwayPeriods: "900", balanceBaseUnits: "70957700000000" })],
      employer,
    ).action,
    "reseed",
    "huge balance reseeds even when owed periods eat the runway",
  );
  // A visitor group with a huge balance is never touched.
  assert.equal(
    host.planDemoRunway(
      [group({ name: "Visitor crew", runwayPeriods: "199863", balanceBaseUnits: "70957700000000" })],
      employer,
    ).action,
    "seed",
  );

  // An old-shape demo group the service has not migrated reseeds.
  // In production the service migrates the old 5 second demo to
  // 2 minutes manual on boot, keeping balance and receipts, so the
  // bootstrap sees the new shape and leaves it alone.
  assert.equal(
    host.planDemoRunway([group({ periodSeconds: 600 })], employer).action,
    "reseed",
  );

  // Empty with periods piled up: close and reseed, never fund backlog.
  const stale = host.planDemoRunway(
    [group({ runwayPeriods: "0", unpaidStartedPeriods: 9, balanceBaseUnits: "0" })],
    employer,
  );
  assert.equal(stale.action, "reseed");
  assert.equal(stale.groupId, "g1");

  // Empty but only just due: top up, the judge can still run it.
  const justDue = host.planDemoRunway(
    [group({ runwayPeriods: "0", unpaidStartedPeriods: 1, balanceBaseUnits: "355000000" })],
    employer,
  );
  assert.equal(justDue.action, "topup");

  // Stale receiver node or a full payday held: reseed clean.
  assert.equal(
    host.planDemoRunway(
      [group({ people: [{ payeeNodePubkey: "02old" }] })],
      employer,
      "02new",
    ).action,
    "reseed",
  );
  // A full payday held and stuck for minutes: delivery is broken,
  // reseed. The same held seconds old is a payday mid-run and must
  // never reseed, or the recheck closes the demo on itself.
  const heldGroup = (oldestHeldAt: unknown) =>
    group({ totalHeldBaseUnits: "355000000", oldestHeldAt });
  assert.equal(
    host.planDemoRunway([heldGroup(1_000_000)], employer, undefined, 1_000_000 + 121_000).action,
    "reseed",
  );
  assert.equal(
    host.planDemoRunway([heldGroup(1_000_000)], employer, undefined, 1_000_000 + 3_000).action,
    "none",
    "mid-payday held never reseeds",
  );
  assert.equal(
    host.planDemoRunway([heldGroup(null)], employer, undefined, 9_999_999).action,
    "none",
    "held with no age known never reseeds on held alone",
  );
  assert.equal(
    host.planDemoRunway([group({ employer: "cktoldpayer" })], employer).action,
    "reseed",
  );

  // Latest demo group wins over an older empty one.
  const mixed = host.planDemoRunway(
    [
      group({ id: "old", createdAt: 500, runwayPeriods: "0", unpaidStartedPeriods: 9 }),
      group({ id: "new", createdAt: 2000 }),
    ],
    employer,
  );
  assert.equal(mixed.action, "none");
  assert.equal(mixed.groupId, "new");
});

test("recheck keeps ready, downgrades only on real failure", () => {
  // Routine recheck error while ready: stay ready instead of
  // pausing payday on every recheck.
  assert.equal(
    host.recheckFailureAction({ wasReady: true, failures: 1, downgrade: false }),
    "keep-ready",
  );
  assert.equal(
    host.recheckFailureAction({ wasReady: true, failures: 2, downgrade: false }),
    "keep-ready",
  );
  // Three failures in a row, or a marked node or channel failure,
  // is real: downgrade at once.
  assert.equal(
    host.recheckFailureAction({ wasReady: true, failures: 3, downgrade: false }),
    "bootstrapping",
  );
  assert.equal(
    host.recheckFailureAction({ wasReady: true, failures: 1, downgrade: true }),
    "bootstrapping",
  );
  // Never ready yet: a failure is bootstrapping, as before.
  assert.equal(
    host.recheckFailureAction({ wasReady: false, failures: 1, downgrade: false }),
    "bootstrapping",
  );
});

test("channel local total sums ready demo channels only", () => {
  const receiver = "02" + "11".repeat(32);
  const channel = (over: Record<string, unknown>) => ({
    pubkey: receiver,
    funding_udt_type_script: host.CWBTC.typeScript,
    state: { state_name: "ChannelReady" },
    local_balance: "0x2faf0800", // 8 cWBTC
    ...over,
  });
  assert.equal(
    host.demoChannelLocalTotal([channel({}), channel({})], receiver),
    1_600_000_000n,
  );
  assert.equal(
    host.demoChannelLocalTotal(
      [channel({ state: { state_name: "ChannelClosed" } })],
      receiver,
    ),
    0n,
  );
});

test("static paths stay inside the root", () => {
  assert.equal(staticFilePath("/srv/dist", "/../secret.txt"), null);
  assert.equal(staticFilePath("/srv/dist", "/%2e%2e/secret.txt"), null);
  assert.equal(
    staticFilePath("/srv/dist", "/assets/app.js"),
    "/srv/dist/assets/app.js",
  );
  assert.equal(staticFilePath("/srv/dist", "/"), "/srv/dist/index.html");
});

test("health and info report asset and bootstrap state, static serves the app", async () => {
  const staticDir = mkdtempSync(join(tmpdir(), "raba-static-"));
  writeFileSync(join(staticDir, "index.html"), "<h1>Raba app</h1>");
  const service = new RabaService({
    rail: new FakeRail(),
    store: new MemoryStore(),
  });
  const server = createHttpServer(service, {
    asset: assetInfoFromEnv({ RABA_ASSET_SYMBOL: "cWBTC" }),
    bootstrapStatus: () => ({
      state: "bootstrapping",
      detail: "Opening the demo channel.",
    }),
    staticDir,
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const health = (await (await fetch(`${base}/health`)).json()) as Record<string, unknown>;
    assert.equal(health.ok, true);
    assert.equal(health.asset, "cWBTC");
    assert.equal(health.bootstrap, "bootstrapping");
    assert.equal(health.ready, false);

    const info = (await (await fetch(`${base}/info`)).json()) as {
      asset: { symbol: string; note: string };
      ready: boolean;
    };
    assert.equal(info.asset.symbol, "cWBTC");
    assert.match(info.asset.note, /no payment here is RUSD/);
    assert.equal(info.ready, false);

    // API routes take precedence over static files.
    const groups = (await (await fetch(`${base}/groups`)).json()) as {
      groups: unknown[];
    };
    assert.deepEqual(groups.groups, []);

    // App routes fall back to index.html, missing files stay 404.
    const app = await fetch(`${base}/group/some-id`);
    assert.equal(app.status, 200);
    assert.match(await app.text(), /Raba app/);
    const missing = await fetch(`${base}/assets/nope.js`);
    assert.equal(missing.status, 404);
  } finally {
    server.close();
  }
});

test("one node may receive for several named people, duplicates still refused", () => {
  const service = new RabaService({
    rail: new FakeRail(),
    store: new MemoryStore(),
  });
  const node = "02" + "ab".repeat(32);
  const base = {
    employer: "cktemployer",
    periodSeconds: 120,
    firstPaydayAt: Date.now() + 60_000,
    runnerTipBaseUnits: 0n,
  };
  const view = service.createGroup({
    ...base,
    people: [
      { name: "Ada", payeeNodePubkey: node, amountBaseUnits: 120_000_000n },
      { name: "Bola", payeeNodePubkey: node, amountBaseUnits: 95_000_000n },
    ],
  });
  assert.equal(view.group.people.length, 2);
  assert.throws(
    () =>
      service.createGroup({
        ...base,
        people: [
          { name: "Ada", payeeNodePubkey: node, amountBaseUnits: 1n },
          { name: "Ada", payeeNodePubkey: node, amountBaseUnits: 1n },
        ],
      }),
    /already in this group/,
  );
  assert.throws(
    () =>
      service.createGroup({
        ...base,
        people: [
          { name: "Ada", ckbAddress: "cktsame", amountBaseUnits: 1n },
          { name: "Bola", ckbAddress: "cktsame", amountBaseUnits: 1n },
        ],
      }),
    /already in this group/,
  );
});
