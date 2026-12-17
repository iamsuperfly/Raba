import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { RabaService } from "../src/domain.ts";
import { createHttpServer } from "../src/http.ts";
import { formatRusd, parseRusd } from "../src/money.ts";
import { FakeRail } from "../src/rail.ts";
import { MemoryStore } from "../src/store.ts";

async function withServer(
  run: (base: string) => Promise<void>,
  options: Parameters<typeof createHttpServer>[1] = {},
) {
  const service = new RabaService({ rail: new FakeRail(), store: new MemoryStore() });
  const server = createHttpServer(service, options);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const port = (server.address() as AddressInfo).port;
  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    server.close();
  }
}

async function call(base: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const response = await fetch(base + path, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, json: (await response.json()) as Record<string, any> };
}

test("money parsing and formatting", () => {
  assert.equal(parseRusd("1.5", "x"), 150_000_000n);
  assert.equal(parseRusd("0.00000001", "x"), 1n);
  assert.throws(() => parseRusd("0.000000001", "x"), /decimal places/);
  assert.equal(formatRusd(150_000_000n), "1.5");
  assert.equal(formatRusd(100_000_000n), "1");
  assert.equal(formatRusd(1n), "0.00000001");
});

test("full payday flow over HTTP", async () => {
  await withServer(async (base) => {
    const health = await call(base, "GET", "/health");
    assert.equal(health.status, 200);
    assert.equal(health.json.ok, true);

    const created = await call(base, "POST", "/groups", {
      name: "Crew",
      employer: "ckt1employer",
      periodSeconds: 3600,
      firstPaydayAt: Date.now() - 1000,
      runnerTipRUSD: "0.5",
      amountPerPersonRUSD: "2",
      people: [
        { name: "Ada", ckbAddress: "ckt1ada" },
        { name: "Bola", ckbAddress: "ckt1bola", amountRUSD: "3" },
      ],
    });
    assert.equal(created.status, 201);
    const id = created.json.group.id as string;
    assert.equal(created.json.group.periodTotalRUSD, "5");
    assert.equal(created.json.group.unpaidStartedPeriods, 1);

    const funded = await call(base, "POST", `/groups/${id}/fund`, {
      from: "anyone",
      amountRUSD: "20",
    });
    assert.equal(funded.json.group.freeRUSD, "14.5");

    const tooMuch = await call(
      base,
      "POST",
      `/groups/${id}/withdraw`,
      { amountRUSD: "15" },
      { "x-employer-address": "ckt1employer" },
    );
    assert.equal(tooMuch.status, 409);
    assert.match(tooMuch.json.error, /spare money/);

    const run = await call(base, "POST", `/groups/${id}/run`, { runner: "ckt1runner" });
    assert.equal(run.status, 200);
    assert.equal(run.json.run.paidCount, 2);
    assert.equal(run.json.run.ours, false);
    assert.equal(run.json.payslips.length, 3);

    const again = await call(base, "POST", `/groups/${id}/run`, { runner: "ckt1runner" });
    assert.equal(again.status, 409);
    assert.match(again.json.error, /already been paid/);

    const slips = await call(base, "GET", `/groups/${id}/payslips`);
    assert.equal(slips.json.payslips.length, 3);

    const proof = await call(base, "GET", `/groups/${id}/proof`);
    assert.equal(proof.json.totals.funded.rusd, "20");
    assert.equal(proof.json.totals.paidToPeople.rusd, "5");
    assert.equal(proof.json.runs[0].ours, false);
    assert.ok(proof.json.ledger.length >= 4);

    const list = await call(base, "GET", "/groups");
    assert.equal(list.json.groups.length, 1);
  });
});

test("HTTP validation and employer checks return plain errors", async () => {
  await withServer(async (base) => {
    const bad = await call(base, "POST", "/groups", {
      employer: "ckt1employer",
      periodSeconds: 30,
      firstPaydayAt: Date.now(),
      people: [{ name: "Ada", ckbAddress: "ckt1ada", amountRUSD: "2" }],
    });
    assert.equal(bad.status, 400);
    assert.match(bad.json.error, /at least 60 seconds/);

    const missing = await call(base, "GET", "/groups/nope");
    assert.equal(missing.status, 404);

    const created = await call(base, "POST", "/groups", {
      employer: "ckt1employer",
      periodSeconds: 3600,
      firstPaydayAt: Date.now() + 3600_000,
      people: [{ name: "Ada", ckbAddress: "ckt1ada", amountRUSD: "2" }],
    });
    const id = created.json.group.id as string;
    const notEmployer = await call(base, "POST", `/groups/${id}/close`, {
      employer: "ckt1stranger",
    });
    assert.equal(notEmployer.status, 403);
    assert.match(notEmployer.json.error, /Only the group owner/);

    const handover = await call(base, "POST", `/groups/${id}/handover/start`, {
      employer: "ckt1employer",
      newEmployer: "ckt1new",
    });
    assert.equal(handover.json.group.pendingEmployer, "ckt1new");
    const accepted = await call(base, "POST", `/groups/${id}/handover/accept`, {
      newEmployer: "ckt1new",
    });
    assert.equal(accepted.json.group.employer, "ckt1new");
  });
});

test("demo run is refused while getting ready, own group is not gated", async () => {
  await withServer(
    async (base) => {
      const demo = await call(base, "POST", "/groups", {
        name: "Demo crew",
        employer: "ckt1payer",
        periodSeconds: 120,
        firstPaydayAt: Date.now() - 1000,
        runnerTipRUSD: "0.05",
        people: [{ name: "Ada", payeeNodePubkey: "02aa", amountRUSD: "1.20" }],
      });
      const demoId = demo.json.group.id as string;
      await call(base, "POST", `/groups/${demoId}/fund`, {
        from: "ckt1payer",
        amountRUSD: "10",
      });
      const refused = await call(base, "POST", `/groups/${demoId}/run`, {
        runner: "someone else",
      });
      assert.equal(refused.status, 409);
      assert.match(refused.json.error, /Demo getting ready/);
      const after = await call(base, "GET", `/groups/${demoId}`);
      assert.equal(after.json.group.processedPeriods, 0);
      assert.equal(after.json.group.totalHeldRUSD, "0");
      assert.equal(after.json.group.unpaidStartedPeriods, 1);

      const own = await call(base, "POST", "/groups", {
        name: "Studio crew",
        employer: "ckt1employer",
        periodSeconds: 3600,
        firstPaydayAt: Date.now() - 1000,
        runnerTipRUSD: "0.05",
        people: [{ name: "Ada", ckbAddress: "ckt1ada", amountRUSD: "2" }],
      });
      const ownId = own.json.group.id as string;
      await call(base, "POST", `/groups/${ownId}/fund`, {
        from: "anyone",
        amountRUSD: "10",
      });
      const ran = await call(base, "POST", `/groups/${ownId}/run`, {
        runner: "ckt1runner",
      });
      assert.equal(ran.status, 200);
      assert.equal(ran.json.run.paidCount, 1);
    },
    {
      bootstrapStatus: () => ({
        state: "bootstrapping",
        detail: "Demo is starting.",
      }),
    },
  );
});
