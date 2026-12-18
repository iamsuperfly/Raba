// Small HTTP API on node:http. No framework, so there is nothing extra to
// keep updated. Amounts in requests and responses are integer RUSD base
// units as strings, with a decimal RUSD string beside the main totals.
//
// Employer only actions check the employer address from the
// x-employer-address header or the employer body field. That is address
// based identification for this demo build. It is not proof of ownership.
// Signature verification is the production step. See README.md.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import {
  assetInfoFromEnv,
  type AssetInfo,
  type BootstrapStatus,
} from "./asset.ts";
import type { GroupView, PersonInput, ProofData, RabaService } from "./domain.ts";
import { formatRusd, readAmount } from "./money.ts";
import { serveStatic } from "./staticFiles.ts";
import {
  readAuth,
  requireSignedAction,
  verifyWalletSignature,
  type SignatureVerifier,
} from "./auth.ts";
import {
  DomainError,
  type Group,
  type LedgerEntry,
  type Payslip,
  type Person,
  type RunRecord,
} from "./types.ts";

type Body = Record<string, unknown>;

function personJson(person: Person) {
  return {
    id: person.id,
    name: person.name,
    payeeLabel: person.payeeLabel,
    payeeNodePubkey: person.payeeNodePubkey ?? null,
    ckbAddress: person.ckbAddress ?? null,
    hasInvoice: Boolean(person.invoice),
    amountBaseUnits: person.amountBaseUnits.toString(),
    amountRUSD: formatRusd(person.amountBaseUnits),
  };
}

export function groupJson(view: GroupView) {
  const group: Group = view.group;
  return {
    id: group.id,
    name: group.name,
    employer: group.employer,
    pendingEmployer: group.pendingEmployer ?? null,
    people: group.people.map(personJson),
    periodSeconds: group.periodSeconds,
    firstPaydayAt: group.firstPaydayAt,
    firstPaydayAtIso: new Date(group.firstPaydayAt).toISOString(),
    nextPaydayAt: view.nextPaydayAt ?? null,
    runnerTipBaseUnits: group.runnerTipBaseUnits.toString(),
    runnerTipRUSD: formatRusd(group.runnerTipBaseUnits),
    balanceBaseUnits: group.balanceBaseUnits.toString(),
    balanceRUSD: formatRusd(group.balanceBaseUnits),
    periodTotalBaseUnits: view.periodTotalBaseUnits.toString(),
    periodTotalRUSD: formatRusd(view.periodTotalBaseUnits),
    processedPeriods: group.processedPeriods,
    totalPaydays: group.totalPaydays ?? null,
    finished: view.finished,
    endsAt: view.endsAt ?? null,
    endsAtIso: view.endsAt ? new Date(view.endsAt).toISOString() : null,
    startedPeriods: view.startedPeriods,
    unpaidStartedPeriods: view.unpaidStartedPeriods,
    totalHeldBaseUnits: view.totalHeldBaseUnits.toString(),
    totalHeldRUSD: formatRusd(view.totalHeldBaseUnits),
    oldestHeldAt: view.oldestHeldAt ?? null,
    owedBaseUnits: view.owedBaseUnits.toString(),
    owedRUSD: formatRusd(view.owedBaseUnits),
    freeBaseUnits: view.freeBaseUnits.toString(),
    freeRUSD: formatRusd(view.freeBaseUnits),
    runwayPeriods: view.runwayPeriods.toString(),
    // Plain aliases for the web app: money left covers this many
    // future paydays beyond money already owed or held.
    freeRunwayPeriods: view.runwayPeriods.toString(),
    owedPeriods: view.unpaidStartedPeriods,
    autoRun: group.autoRun !== false && !view.finished,
    walletOwned: Boolean(group.walletOwned),
    closed: group.closed,
    closedAt: group.closedAt ?? null,
    createdAt: group.createdAt,
  };
}

export function payslipJson(slip: Payslip) {
  return {
    id: slip.id,
    groupId: slip.groupId,
    period: slip.period,
    kind: slip.kind,
    personId: slip.personId ?? null,
    personName: slip.personName,
    claimableBy: slip.claimableBy,
    amountBaseUnits: slip.amountBaseUnits.toString(),
    amountRUSD: formatRusd(slip.amountBaseUnits),
    status: slip.status,
    paymentHash: slip.paymentHash ?? null,
    feeBaseUnits: slip.feeBaseUnits?.toString() ?? null,
    failureReason: slip.failureReason ?? null,
    attempts: slip.attempts,
    runner: slip.runner,
    timestamp: slip.timestamp,
    claimedAt: slip.claimedAt ?? null,
  };
}

function runJson(run: RunRecord & { ours?: boolean }) {
  return {
    id: run.id,
    groupId: run.groupId,
    period: run.period,
    runner: run.runner,
    ours: run.ours ?? null,
    paidCount: run.paidCount,
    heldCount: run.heldCount,
    tipBaseUnits: run.tipBaseUnits.toString(),
    tipRUSD: formatRusd(run.tipBaseUnits),
    tipStatus: run.tipStatus,
    auto: Boolean(run.auto),
    timestamp: run.timestamp,
  };
}

function ledgerJson(entry: LedgerEntry) {
  return {
    id: entry.id,
    groupId: entry.groupId,
    kind: entry.kind,
    amountBaseUnits: entry.amountBaseUnits.toString(),
    amountRUSD: formatRusd(entry.amountBaseUnits),
    counterparty: entry.counterparty,
    period: entry.period ?? null,
    payslipId: entry.payslipId ?? null,
    paymentHash: entry.paymentHash ?? null,
    timestamp: entry.timestamp,
    note: entry.note,
  };
}

function proofJson(proof: ProofData) {
  const totals = proof.totals;
  const pair = (value: bigint) => ({
    baseUnits: value.toString(),
    rusd: formatRusd(value),
  });
  return {
    group: groupJson(proof.view),
    totals: {
      funded: pair(totals.fundedBaseUnits),
      withdrawn: pair(totals.withdrawnBaseUnits),
      paidToPeople: pair(totals.paidToPeopleBaseUnits),
      collected: pair(totals.collectedBaseUnits),
      held: pair(totals.heldBaseUnits),
      tipsPaid: pair(totals.tipsPaidBaseUnits),
      tipsHeld: pair(totals.tipsHeldBaseUnits),
    },
    runs: proof.runs.map(runJson),
    payslips: proof.payslips.map(payslipJson),
    ledger: proof.ledger.map(ledgerJson),
  };
}

async function readBody(request: IncomingMessage): Promise<Body> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) return {};
  try {
    const parsed = JSON.parse(text) as unknown;
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new DomainError("That request could not be read.");
    }
    return parsed as Body;
  } catch (error) {
    if (error instanceof DomainError) throw error;
    throw new DomainError("That request could not be read.");
  }
}

async function send(
  response: ServerResponse,
  status: number,
  payload: unknown,
  flush?: () => Promise<void>,
): Promise<void> {
  // Saving must never hang or break a reply. A failed save is logged
  // and retried by the store with the latest state kept pending.
  if (flush) {
    try {
      await flush();
    } catch (error) {
      console.log(
        `Saving state failed, will retry: ${error instanceof Error ? error.message : "unknown error"}`,
      );
    }
  }
  const text = JSON.stringify(payload);
  response.writeHead(status, {
    "content-type": "application/json",
    "access-control-allow-origin": "*",
    "access-control-allow-headers":
      "content-type, x-employer-address, x-pinggy-no-screen, tunnl-skip-browser-warning",
    "access-control-allow-methods": "GET, POST, PATCH, DELETE, OPTIONS",
  });
  response.end(text);
}

function text(body: Body, field: string): string | undefined {
  const value = body[field];
  return typeof value === "string" ? value : undefined;
}

function employerOf(request: IncomingMessage, body: Body): string {
  const header = request.headers["x-employer-address"];
  if (typeof header === "string" && header.trim()) return header.trim();
  return text(body, "employer") ?? "";
}

function personInput(body: Body, fallbackAmount?: bigint): PersonInput {
  const amount = readAmount(body, "amount", false) ?? fallbackAmount;
  if (amount === undefined) {
    throw new DomainError(
      'Add an amount for each person.',
    );
  }
  return {
    name: text(body, "name") ?? "",
    payeeLabel: text(body, "payeeLabel"),
    payeeNodePubkey: text(body, "payeeNodePubkey") ?? text(body, "nodePubkey"),
    ckbAddress: text(body, "ckbAddress"),
    invoice: text(body, "invoice"),
    amountBaseUnits: amount,
  };
}

function firstPaydayAt(body: Body): number {
  const raw = body.firstPaydayAt;
  if (typeof raw === "number") return raw;
  if (typeof raw === "string") {
    const asNumber = Number(raw);
    if (/^\d+$/.test(raw.trim())) return asNumber;
    const parsed = Date.parse(raw);
    if (!Number.isNaN(parsed)) return parsed;
  }
  throw new DomainError(
    "Add the first payday time.",
  );
}

export interface HttpServerOptions {
  // Asset honesty: symbol and plain note shown on /info and /health.
  // Defaults to RUSD from the environment, see asset.ts.
  asset?: AssetInfo;
  // Live bootstrap state for the hosted demo. Called per request so
  // health stays fast and current while channels open in the
  // background. Defaults to a plain local run, ready.
  bootstrapStatus?: () => BootstrapStatus;
  // Built web app directory to serve for non-API GET paths, with SPA
  // fallback. Unset in local API-only runs.
  staticDir?: string;
  verifier?: SignatureVerifier;
}

export function createHttpServer(
  service: RabaService,
  options: HttpServerOptions = {},
): Server {
  const asset = options.asset ?? assetInfoFromEnv();
  const verifier = options.verifier ?? verifyWalletSignature;
  const bootstrapStatus =
    options.bootstrapStatus ??
    ((): BootstrapStatus => ({
      state: "local",
      detail: "Running on this computer.",
    }));
  const isLoopback = (request: IncomingMessage) => {
    const addr = request.socket.remoteAddress ?? "";
    return addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
  };
  const signed = async (
    action: string,
    address: string,
    details: string[],
    body: Body,
  ) => {
    await requireSignedAction({
      action,
      address,
      details,
      auth: readAuth(body),
      verifier,
      now: Date.now(),
      isUsed: (hash) => service.signatureUsed(hash),
      markUsed: (hash) => service.markSignatureUsed(hash),
    });
  };
  // Manual demo payday must wait for the same ready channel auto-pay
  // waits for. On a restart the saved demo is due at once while the
  // nodes and channel are still getting ready, and pressing Run payday
  // then held every person with WAITING receipts stuck on the home
  // page (17 Dec 2026). Refuse plainly instead: nothing is paid,
  // nothing is held, the due payday stays due. Your own groups pay
  // from your wallet balance, not the demo channel, so they are
  // never gated by this.
  const assertDemoReady = (groupId: string) => {
    const bootstrap = bootstrapStatus();
    if (bootstrap.state === "ready" || bootstrap.state === "local") return;
    if (service.getGroup(groupId).group.name !== "Demo crew") return;
    throw new DomainError(
      "Demo getting ready. Wait a few minutes, then press Run payday. Nothing has been paid or held, and this payday stays due.",
      409,
    );
  };
  const guardEmployer = async (
    request: IncomingMessage,
    action: string,
    groupId: string,
    address: string,
    details: string[],
    body: Body,
  ) => {
    const group = service.getGroup(groupId).group;
    if (group.name !== "Demo crew" && service.isWalletGroup(groupId)) {
      await signed(action, address, details, body);
    } else if (!isLoopback(request)) {
      throw new DomainError(
        "This demo group is managed by Raba, not by your wallet. Create your own group to use your test money.",
        403,
      );
    }
  };
  // Only changes wait for a save, and only briefly. Health, info and
  // every read answer at once: on 17 Dec 2026 health waited on a
  // whole-state storage write and took up to 28 seconds, so the host
  // kept killing a healthy service. A save that is slow or failing
  // is retried in the background with the latest state kept.
  const flushBounded = async (): Promise<void> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        service.flushPersistence(),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, 2_500);
          timer.unref?.();
        }),
      ]);
    } catch (error) {
      console.log(
        `Saving state failed, will retry: ${error instanceof Error ? error.message : "unknown error"}`,
      );
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
  const reply = (
    response: ServerResponse,
    status: number,
    payload: unknown,
    method = "GET",
  ) =>
    send(
      response,
      status,
      payload,
      method === "GET" || method === "OPTIONS" ? undefined : flushBounded,
    );
  // Same reply, with the request method filled in, so changes flush
  // briefly and reads never do.
  const replyFor =
    (method: string) =>
    (response: ServerResponse, status: number, payload: unknown) =>
      reply(response, status, payload, method);
  const walletJson = async (address: string) => {
    const w = await service.walletView(address);
    return {
      address: w.address,
      // Ready to use groups: in your wallet minus already committed.
      balanceBaseUnits: w.balanceBaseUnits.toString(),
      balanceRUSD: formatRusd(w.balanceBaseUnits),
      onChainBaseUnits: w.onChainBaseUnits.toString(),
      onChainRUSD: formatRusd(w.onChainBaseUnits),
      spentBaseUnits: w.spentBaseUnits.toString(),
      spentRUSD: formatRusd(w.spentBaseUnits),
      totalToppedUpBaseUnits: w.totalToppedUpBaseUnits.toString(),
      topUpTargetBaseUnits: w.topUpTargetBaseUnits.toString(),
      topUpTargetRUSD: formatRusd(w.topUpTargetBaseUnits),
      topUpDue: w.topUpDue,
      lastTopUpAt: w.lastTopUpAt ?? null,
      nextTopUpAt: w.nextTopUpAt ?? null,
      topUps: w.topUps.map((topUp) => ({
        txHash: topUp.txHash,
        amountBaseUnits: topUp.amountBaseUnits.toString(),
        amountRUSD: formatRusd(topUp.amountBaseUnits),
        timestamp: topUp.timestamp,
        explorerUrl: `https://explorer.nervos.org/aggron/transaction/${topUp.txHash}`,
      })),
    };
  };
  return createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? "/", "http://localhost");
      const parts = url.pathname.split("/").filter(Boolean);
      const method = request.method ?? "GET";
      const reply = replyFor(method);
      if (method === "OPTIONS") return await reply(response, 204, {});
      // Health answers at once, even while the hosted bootstrap is
      // still funding nodes and opening the channel in the
      // background, so the host marks the deploy live and the state
      // fields say plainly whether payday can pay yet.
      if (method === "GET" && url.pathname === "/health") {
        const bootstrap = bootstrapStatus();
        return await reply(response, 200, {
          ok: true,
          service: "raba",
          asset: asset.symbol,
          bootstrap: bootstrap.state,
          ready: bootstrap.state === "ready" || bootstrap.state === "local",
          detail: bootstrap.detail,
        });
      }
      if (method === "GET" && url.pathname === "/info") {
        const bootstrap = bootstrapStatus();
        return await reply(response, 200, {
          service: "raba",
          asset,
          bootstrap,
          ready: bootstrap.state === "ready" || bootstrap.state === "local",
        });
      }
      if (parts[0] === "wallets" && parts[1]) {
        const address = decodeURIComponent(parts[1]);
        const body = method === "GET" ? {} : await readBody(request);
        if (parts.length === 2 && method === "GET") {
          return await reply(response, 200, { wallet: await walletJson(address) });
        }
        // Automatic refill to 10001 test TUSD, once every 24 hours.
        // No signature to receive test money. Idempotent inside the
        // window: a repeat call sends nothing and says when the next
        // refill is due.
        if (parts[2] === "auto-topup" && method === "POST") {
          const result = await service.autoTopUp(address);
          return await reply(response, 200, {
            wallet: await walletJson(address),
            toppedUpBaseUnits: result.toppedUpBaseUnits.toString(),
            toppedUpRUSD: formatRusd(result.toppedUpBaseUnits),
            txHash: result.txHash,
            explorerUrl: result.txHash
              ? `https://explorer.nervos.org/aggron/transaction/${result.txHash}`
              : null,
          });
        }
        if (parts[2] === "groups" && method === "GET") {
          return await reply(response, 200, { groups: service.myGroups(address).map(groupJson) });
        }
        if (parts[2] === "held" && method === "GET") {
          return await reply(response, 200, { payslips: service.heldFor(address).map(payslipJson) });
        }
        throw new DomainError("That page was not found.", 404);
      }
      if (parts[0] !== "groups") {
        if (method === "GET" && options.staticDir) {
          const served = await serveStatic(
            options.staticDir,
            url.pathname,
            response,
          );
          if (served) return;
        }
        throw new DomainError("That page was not found.", 404);
      }
      const body = method === "GET" ? {} : await readBody(request);

      // /groups
      if (parts.length === 1) {
        if (method === "GET") {
          return await reply(response, 200, {
            groups: service.listGroups().map(groupJson),
          });
        }
        if (method === "POST") {
          const perPerson = readAmount(body, "amountPerPerson", false);
          const rawPeople = Array.isArray(body.people) ? body.people : [];
          const people = rawPeople.map((item) =>
            personInput((item ?? {}) as Body, perPerson),
          );
          const periodSeconds =
            typeof body.periodSeconds === "number"
              ? body.periodSeconds
              : Number(body.periodSeconds);
          const totalPaydaysRaw = body.totalPaydays;
          const totalPaydays = totalPaydaysRaw === undefined || totalPaydaysRaw === null || totalPaydaysRaw === ""
            ? undefined
            : typeof totalPaydaysRaw === "number" ? totalPaydaysRaw : Number(totalPaydaysRaw);
          const employer = employerOf(request, body);
          // The demo group is seeded by the service itself over
          // loopback. A visitor cannot create a group with the demo
          // name or a period under the 60 second user floor.
          const isDemoSeed = text(body, "name") === "Demo crew";
          if (isDemoSeed && !isLoopback(request)) {
            throw new DomainError(
              "That name is the live demo group. Give your own group a different name.",
              403,
            );
          }
          const walletOwned = readAuth(body) !== undefined;
          if (walletOwned) {
            await signed("create-group", employer, [
              `Name: ${text(body, "name") ?? ""}`,
              `Payday every: ${periodSeconds} seconds`,
              `First payday: ${firstPaydayAt(body)}`,
              `Stop after: ${totalPaydays === undefined ? "no stop" : `${totalPaydays} paydays`}`,
              `Payday tip: ${formatRusd(readAmount(body, "runnerTip", false) ?? 0n)} ${asset.symbol}`,
              `People: ${people.map((person) => `${person.name}|${person.ckbAddress ?? person.payeeNodePubkey ?? person.invoice ?? ""}|${formatRusd(person.amountBaseUnits)} ${asset.symbol}`).join(";")}`,
            ], body);
          }
          const view = service.createGroup({
            name: text(body, "name"),
            employer,
            walletOwned,
            people,
            periodSeconds,
            firstPaydayAt: firstPaydayAt(body),
            runnerTipBaseUnits: readAmount(body, "runnerTip", false) ?? 0n,
            totalPaydays,
            // Auto-pay stays off for the demo. Your own group starts
            // with auto-pay on unless you turn it off.
            autoRun: isDemoSeed ? false : body.autoRun !== false,
            allowShortPeriod: isDemoSeed && isLoopback(request),
          });
          return await reply(response, 201, { group: groupJson(view) });
        }
      }

      const groupId = parts[1] ?? "";
      const action = parts[2];

      if (parts.length === 2 && method === "GET") {
        return await reply(response, 200, { group: groupJson(service.getGroup(groupId)) });
      }
      if (action === "payslips" && method === "GET") {
        const all = service.payslips(groupId);
        const limitRaw = Number(url.searchParams.get("limit") ?? 0);
        const slips =
          Number.isInteger(limitRaw) && limitRaw > 0
            ? all.slice(0, limitRaw)
            : all;
        return await reply(response, 200, {
          payslips: slips.map(payslipJson),
        });
      }
      if (action === "proof" && method === "GET") {
        return await reply(response, 200, proofJson(service.proof(groupId)));
      }
      if (action === "fund" && method === "POST") {
        await guardEmployer(request, "add-money", groupId, text(body, "from") ?? "", [`Group: ${groupId}`, `Amount: ${formatRusd(readAmount(body, "amount") as bigint)} ${asset.symbol}`], body);
        const view = await service.fund(
          groupId,
          text(body, "from") ?? "",
          readAmount(body, "amount") as bigint,
        );
        return await reply(response, 200, { group: groupJson(view) });
      }
      if (action === "withdraw" && method === "POST") {
        await guardEmployer(request, "take-spare-money-out", groupId, employerOf(request, body), [`Group: ${groupId}`, `Amount: ${formatRusd(readAmount(body, "amount") as bigint)} ${asset.symbol}`], body);
        const view = await service.withdraw(
          groupId,
          employerOf(request, body),
          readAmount(body, "amount") as bigint,
        );
        return await reply(response, 200, { group: groupJson(view) });
      }
      if (action === "people" && parts.length === 3 && method === "POST") {
        const person = personInput(body);
        await guardEmployer(request, "add-person", groupId, employerOf(request, body), [`Group: ${groupId}`, `Person: ${person.name}|${person.ckbAddress ?? person.payeeNodePubkey ?? person.invoice ?? ""}|${formatRusd(person.amountBaseUnits)} ${asset.symbol}`], body);
        const view = await service.addPerson(
          groupId,
          employerOf(request, body),
          person,
        );
        return await reply(response, 201, { group: groupJson(view) });
      }
      if (action === "people" && parts.length === 4) {
        const personId = parts[3] ?? "";
        if (method === "PATCH") {
          const amount = readAmount(body, "amount", false);
          await guardEmployer(request, "update-person", groupId, employerOf(request, body), [`Group: ${groupId}`, `Person: ${personId}`, `Name: ${text(body, "name") ?? ""}`, `Address: ${text(body, "ckbAddress") || text(body, "payeeNodePubkey") || text(body, "invoice") || ""}`, `Amount: ${amount !== undefined ? `${formatRusd(amount)} ${asset.symbol}` : ""}`], body);
          const view = await service.updatePerson(
            groupId,
            employerOf(request, body),
            personId,
            {
              name: text(body, "name"),
              payeeLabel: text(body, "payeeLabel"),
              payeeNodePubkey:
                text(body, "payeeNodePubkey") ?? text(body, "nodePubkey"),
              ckbAddress: text(body, "ckbAddress"),
              invoice: text(body, "invoice"),
              amountBaseUnits: amount,
            },
          );
          return await reply(response, 200, { group: groupJson(view) });
        }
        if (method === "DELETE") {
          await guardEmployer(request, "remove-person", groupId, employerOf(request, body), [`Group: ${groupId}`, `Person: ${personId}`], body);
          const view = await service.removePerson(
            groupId,
            employerOf(request, body),
            personId,
          );
          return await reply(response, 200, { group: groupJson(view) });
        }
      }
      if (action === "close" && method === "POST") {
        await guardEmployer(request, "close-group", groupId, employerOf(request, body), [`Group: ${groupId}`], body);
        const view = await service.close(groupId, employerOf(request, body));
        return await reply(response, 200, { group: groupJson(view) });
      }
      if (action === "handover" && method === "POST") {
        const step = parts[3];
        if (step === "start") {
          await guardEmployer(request, "pass-group-start", groupId, employerOf(request, body), [`Group: ${groupId}`, `New owner: ${text(body, "newEmployer") ?? ""}`], body);
          const view = await service.startHandover(
            groupId,
            employerOf(request, body),
            text(body, "newEmployer") ?? "",
          );
          return await reply(response, 200, { group: groupJson(view) });
        }
        if (step === "cancel") {
          await guardEmployer(request, "pass-group-cancel", groupId, employerOf(request, body), [`Group: ${groupId}`], body);
          const view = await service.cancelHandover(
            groupId,
            employerOf(request, body),
          );
          return await reply(response, 200, { group: groupJson(view) });
        }
        if (step === "accept") {
          const group = service.getGroup(groupId).group;
          if (group.walletOwned) {
            await signed("pass-group-accept", text(body, "newEmployer") ?? employerOf(request, body), [`Group: ${groupId}`], body);
          }
          const view = await service.acceptHandover(
            groupId,
            text(body, "newEmployer") ?? employerOf(request, body),
          );
          return await reply(response, 200, { group: groupJson(view) });
        }
      }
      if (action === "send-waiting-money" && method === "POST") {
        assertDemoReady(groupId);
        await guardEmployer(request, "send-waiting-money", groupId, employerOf(request, body), [`Group: ${groupId}`], body);
        const paid = await service.payHeld(groupId, employerOf(request, body));
        return await reply(response, 200, {
          payslips: paid.map(payslipJson),
          group: groupJson(service.getGroup(groupId)),
        });
      }
      if ((action === "auto-pay" || action === "auto-run") && method === "POST") {
        const enabled = body.enabled !== false;
        await guardEmployer(request, "set-auto-pay", groupId, employerOf(request, body), [`Group: ${groupId}`, `Auto-pay: ${enabled ? "on" : "off"}`], body);
        const view = await service.setAutoRun(groupId, employerOf(request, body), enabled);
        return await reply(response, 200, { group: groupJson(view) });
      }
      if (action === "run" && method === "POST") {
        assertDemoReady(groupId);
        const result = await service.runPayday(
          groupId,
          text(body, "runner") ?? "",
        );
        const ours = service.isOurs(result.view.group, result.run.runner);
        return await reply(response, 200, {
          run: runJson({ ...result.run, ours }),
          payslips: result.payslips.map(payslipJson),
          group: groupJson(result.view),
        });
      }
      if (action === "collect-waiting-money" && method === "POST") {
        assertDemoReady(groupId);
        const collector = text(body, "collector") ?? "";
        if (collector.startsWith("ckt1")) {
          await signed("collect-waiting-money", collector, [`Group: ${groupId}`, `Receipt: ${text(body, "payslipId") ?? ""}`], body);
        }
        const slip = await service.collectHeld(
          groupId,
          text(body, "payslipId") ?? "",
          collector,
          {
            nodePubkey: text(body, "nodePubkey") ?? text(body, "payeeNodePubkey"),
            ckbAddress: text(body, "ckbAddress"),
            invoice: text(body, "invoice"),
          },
        );
        return await reply(response, 200, {
          payslip: payslipJson(slip),
          group: groupJson(service.getGroup(groupId)),
        });
      }
      throw new DomainError("That page was not found.", 404);
    } catch (error) {
      const reply = replyFor(request.method ?? "GET");
      if (error instanceof DomainError) {
        return await reply(response, error.status, { error: error.message });
      }
      return await reply(response, 500, {
        error: "Something went wrong. Try again.",
      });
    }
  });
}
