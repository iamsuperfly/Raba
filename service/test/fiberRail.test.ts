import assert from "node:assert/strict";
import test from "node:test";
import { FiberRail, fromHex, rusdTypeScriptFromEnv, toHex } from "../src/fiberRail.ts";
import { BASE_UNITS_PER_RUSD as RUSD } from "../src/types.ts";

const TYPE_SCRIPT = { code_hash: "0xabc", hash_type: "type", args: "0x1234" };

interface RpcCall {
  method: string;
  params: Record<string, unknown>;
}

function fakeNode(handler: (call: RpcCall) => Record<string, unknown>) {
  const calls: RpcCall[] = [];
  const fetchFn = (async (_url: string, init: { body: string }) => {
    const parsed = JSON.parse(init.body) as {
      method: string;
      params: Record<string, unknown>[];
    };
    const call = { method: parsed.method, params: parsed.params[0] ?? {} };
    calls.push(call);
    return {
      ok: true,
      status: 200,
      json: async () => ({ jsonrpc: "2.0", id: 1, result: handler(call) }),
    };
  }) as unknown as typeof fetch;
  return { calls, fetchFn };
}

test("hex encoding of RPC integer fields", () => {
  assert.equal(toHex(RUSD), "0x5f5e100");
  assert.equal(toHex(0n), "0x0");
  assert.equal(fromHex("0x5f5e100"), RUSD);
  assert.equal(fromHex("0x"), 0n);
  assert.equal(fromHex(undefined), 0n);
});

test("keysend payment sends target pubkey, hex amount and RUSD type script", async () => {
  const node = fakeNode((call) =>
    call.method === "send_payment"
      ? { payment_hash: "0xhash", status: "Inflight" }
      : { payment_hash: "0xhash", status: "Success", fee: "0x10" },
  );
  const rail = new FiberRail({
    rusdTypeScript: TYPE_SCRIPT,
    fetchFn: node.fetchFn,
    sleepFn: async () => undefined,
    pollIntervalMs: 1,
  });
  const result = await rail.pay({
    to: { label: "Ada", nodePubkey: "02" + "ab".repeat(32) },
    amountBaseUnits: 2n * RUSD,
    description: "payday",
    idempotencyKey: "k1",
  });
  assert.deepEqual(result, { ok: true, paymentHash: "0xhash", feeBaseUnits: 16n });
  assert.equal(node.calls[0]?.method, "send_payment");
  assert.equal(node.calls[0]?.params.keysend, true);
  assert.equal(node.calls[0]?.params.target_pubkey, "02" + "ab".repeat(32));
  assert.equal(node.calls[0]?.params.amount, toHex(2n * RUSD));
  assert.deepEqual(node.calls[0]?.params.udt_type_script, TYPE_SCRIPT);
  assert.equal(node.calls[1]?.method, "get_payment");
  assert.equal(node.calls[1]?.params.payment_hash, "0xhash");
});

test("invoice payment sends the invoice", async () => {
  const node = fakeNode(() => ({
    payment_hash: "0xhash",
    status: "Success",
    fee: "0x0",
  }));
  const rail = new FiberRail({ fetchFn: node.fetchFn, sleepFn: async () => undefined });
  const result = await rail.pay({
    to: { label: "Ada", invoice: "fibt1invoice" },
    amountBaseUnits: RUSD,
    description: "payday",
    idempotencyKey: "k2",
  });
  assert.equal(result.ok, true);
  assert.equal(node.calls[0]?.params.invoice, "fibt1invoice");
  assert.equal(node.calls[0]?.params.keysend, undefined);
});

test("a CKB address alone cannot be paid and fails in plain words", async () => {
  const node = fakeNode(() => ({}));
  const rail = new FiberRail({
    rusdTypeScript: TYPE_SCRIPT,
    fetchFn: node.fetchFn,
  });
  const result = await rail.pay({
    to: { label: "Ada", ckbAddress: "ckt1ada" },
    amountBaseUnits: RUSD,
    description: "payday",
    idempotencyKey: "k3",
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.reason, /waiting safely/);
  assert.equal(node.calls.length, 0);
});

test("missing RUSD type script fails plainly, no call is made", async () => {
  const node = fakeNode(() => ({}));
  const rail = new FiberRail({ fetchFn: node.fetchFn });
  const result = await rail.pay({
    to: { label: "Ada", nodePubkey: "02" + "ab".repeat(32) },
    amountBaseUnits: RUSD,
    description: "payday",
    idempotencyKey: "k4",
  });
  assert.equal(result.ok, false);
  assert.equal(node.calls.length, 0);
});

test("failed status and RPC errors become plain failures", async () => {
  const failedNode = fakeNode(() => ({
    payment_hash: "0xhash",
    status: "Failed",
    failed_error: "no route",
  }));
  const rail = new FiberRail({
    rusdTypeScript: TYPE_SCRIPT,
    fetchFn: failedNode.fetchFn,
    sleepFn: async () => undefined,
  });
  const failed = await rail.pay({
    to: { label: "Ada", nodePubkey: "02" + "ab".repeat(32) },
    amountBaseUnits: RUSD,
    description: "payday",
    idempotencyKey: "k5",
  });
  assert.deepEqual(failed, { ok: false, reason: "no route" });

  const errorFetch = (async () => ({
    ok: true,
    status: 200,
    json: async () => ({ error: { code: -1, message: "node refused" } }),
  })) as unknown as typeof fetch;
  const rail2 = new FiberRail({
    rusdTypeScript: TYPE_SCRIPT,
    fetchFn: errorFetch,
  });
  const refused = await rail2.pay({
    to: { label: "Ada", nodePubkey: "02" + "ab".repeat(32) },
    amountBaseUnits: RUSD,
    description: "payday",
    idempotencyKey: "k6",
  });
  assert.deepEqual(refused, { ok: false, reason: "node refused" });
});

test("polling times out into a held share, not a hang", async () => {
  const node = fakeNode(() => ({ payment_hash: "0xhash", status: "Inflight" }));
  const rail = new FiberRail({
    rusdTypeScript: TYPE_SCRIPT,
    fetchFn: node.fetchFn,
    sleepFn: async () => undefined,
    timeoutMs: 0,
    pollIntervalMs: 1,
  });
  const result = await rail.pay({
    to: { label: "Ada", nodePubkey: "02" + "ab".repeat(32) },
    amountBaseUnits: RUSD,
    description: "payday",
    idempotencyKey: "k7",
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.reason, /did not finish in time/);
});

test("RUSD type script comes from the environment", () => {
  assert.deepEqual(
    rusdTypeScriptFromEnv({
      RUSD_TYPE_SCRIPT_JSON: JSON.stringify(TYPE_SCRIPT),
    } as NodeJS.ProcessEnv),
    TYPE_SCRIPT,
  );
  assert.deepEqual(
    rusdTypeScriptFromEnv({
      RUSD_CODE_HASH: "0xabc",
      RUSD_HASH_TYPE: "type",
      RUSD_ARGS: "0x1234",
    } as NodeJS.ProcessEnv),
    TYPE_SCRIPT,
  );
  assert.equal(rusdTypeScriptFromEnv({} as NodeJS.ProcessEnv), undefined);
});
