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
    startedPeriods: view.startedPeriods,
    unpaidStartedPeriods: view.unpaidStartedPeriods,
    totalHeldBaseUnits: view.totalHeldBaseUnits.toString(),
    totalHeldRUSD: formatRusd(view.totalHeldBaseUnits),
    owedBaseUnits: view.owedBaseUnits.toString(),
    owedRUSD: formatRusd(view.owedBaseUnits),
    freeBaseUnits: view.freeBaseUnits.toString(),
    freeRUSD: formatRusd(view.freeBaseUnits),
    runwayPeriods: view.runwayPeriods.toString(),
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
      claimed: pair(totals.claimedBaseUnits),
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
      throw new DomainError("Send a JSON object.");
    }
    return parsed as Body;
  } catch (error) {
    if (error instanceof DomainError) throw error;
    throw new DomainError("That request body is not valid JSON.");
  }
}

function send(response: ServerResponse, status: number, payload: unknown): void {
  const text = JSON.stringify(payload);
  response.writeHead(status, {
    "content-type": "application/json",
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "content-type, x-employer-address",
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
      'Add amountBaseUnits for each person, for example "100000000" for 1 RUSD.',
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
    "Add firstPaydayAt as epoch milliseconds or an ISO time.",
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
}

export function createHttpServer(
  service: RabaService,
  options: HttpServerOptions = {},
): Server {
  const asset = options.asset ?? assetInfoFromEnv();
  const bootstrapStatus =
    options.bootstrapStatus ??
    ((): BootstrapStatus => ({
      state: "local",
      detail: "Local run, no hosted bootstrap.",
    }));
  return createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? "/", "http://localhost");
      const parts = url.pathname.split("/").filter(Boolean);
      const method = request.method ?? "GET";
      if (method === "OPTIONS") return send(response, 204, {});
      // Health answers at once, even while the hosted bootstrap is
      // still funding nodes and opening the channel in the
      // background, so the host marks the deploy live and the state
      // fields say plainly whether payday can pay yet.
      if (method === "GET" && url.pathname === "/health") {
        const bootstrap = bootstrapStatus();
        return send(response, 200, {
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
        return send(response, 200, {
          service: "raba",
          asset,
          bootstrap,
          ready: bootstrap.state === "ready" || bootstrap.state === "local",
        });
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
        throw new DomainError("That route was not found.", 404);
      }
      const body = method === "GET" ? {} : await readBody(request);

      // /groups
      if (parts.length === 1) {
        if (method === "GET") {
          return send(response, 200, {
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
          const view = service.createGroup({
            name: text(body, "name"),
            employer: employerOf(request, body),
            people,
            periodSeconds,
            firstPaydayAt: firstPaydayAt(body),
            runnerTipBaseUnits: readAmount(body, "runnerTip", false) ?? 0n,
          });
          return send(response, 201, { group: groupJson(view) });
        }
      }

      const groupId = parts[1] ?? "";
      const action = parts[2];

      if (parts.length === 2 && method === "GET") {
        return send(response, 200, { group: groupJson(service.getGroup(groupId)) });
      }
      if (action === "payslips" && method === "GET") {
        return send(response, 200, {
          payslips: service.payslips(groupId).map(payslipJson),
        });
      }
      if (action === "proof" && method === "GET") {
        return send(response, 200, proofJson(service.proof(groupId)));
      }
      if (action === "fund" && method === "POST") {
        const view = await service.fund(
          groupId,
          text(body, "from") ?? "",
          readAmount(body, "amount") as bigint,
        );
        return send(response, 200, { group: groupJson(view) });
      }
      if (action === "withdraw" && method === "POST") {
        const view = await service.withdraw(
          groupId,
          employerOf(request, body),
          readAmount(body, "amount") as bigint,
        );
        return send(response, 200, { group: groupJson(view) });
      }
      if (action === "people" && parts.length === 3 && method === "POST") {
        const view = await service.addPerson(
          groupId,
          employerOf(request, body),
          personInput(body),
        );
        return send(response, 201, { group: groupJson(view) });
      }
      if (action === "people" && parts.length === 4) {
        const personId = parts[3] ?? "";
        if (method === "PATCH") {
          const amount = readAmount(body, "amount", false);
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
          return send(response, 200, { group: groupJson(view) });
        }
        if (method === "DELETE") {
          const view = await service.removePerson(
            groupId,
            employerOf(request, body),
            personId,
          );
          return send(response, 200, { group: groupJson(view) });
        }
      }
      if (action === "close" && method === "POST") {
        const view = await service.close(groupId, employerOf(request, body));
        return send(response, 200, { group: groupJson(view) });
      }
      if (action === "handover" && method === "POST") {
        const step = parts[3];
        if (step === "start") {
          const view = await service.startHandover(
            groupId,
            employerOf(request, body),
            text(body, "newEmployer") ?? "",
          );
          return send(response, 200, { group: groupJson(view) });
        }
        if (step === "cancel") {
          const view = await service.cancelHandover(
            groupId,
            employerOf(request, body),
          );
          return send(response, 200, { group: groupJson(view) });
        }
        if (step === "accept") {
          const view = await service.acceptHandover(
            groupId,
            text(body, "newEmployer") ?? employerOf(request, body),
          );
          return send(response, 200, { group: groupJson(view) });
        }
      }
      if (action === "run" && method === "POST") {
        const result = await service.runPayday(
          groupId,
          text(body, "runner") ?? "",
        );
        const ours = service.isOurs(result.view.group, result.run.runner);
        return send(response, 200, {
          run: runJson({ ...result.run, ours }),
          payslips: result.payslips.map(payslipJson),
          group: groupJson(result.view),
        });
      }
      if (action === "claim" && method === "POST") {
        const slip = await service.claimHeld(
          groupId,
          text(body, "payslipId") ?? "",
          text(body, "claimant") ?? "",
          {
            nodePubkey: text(body, "nodePubkey") ?? text(body, "payeeNodePubkey"),
            ckbAddress: text(body, "ckbAddress"),
            invoice: text(body, "invoice"),
          },
        );
        return send(response, 200, {
          payslip: payslipJson(slip),
          group: groupJson(service.getGroup(groupId)),
        });
      }
      throw new DomainError("That route was not found.", 404);
    } catch (error) {
      if (error instanceof DomainError) {
        return send(response, error.status, { error: error.message });
      }
      return send(response, 500, {
        error: "Something went wrong on the service. Try again.",
      });
    }
  });
}
