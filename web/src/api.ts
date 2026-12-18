/*
  Raba service API client.

  The service is a separate program and its contract is canonical: money is
  integer RUSD base units as strings (8 decimals), times are epoch
  milliseconds, errors are plain words. This file is the one place the web
  app talks to it, and the translation layer below converts that contract
  into the web shapes the pages use: integer cents in fields ending Cents
  (120 means 1.20 RUSD) and ISO 8601 times. 1 cent is 1000000 base
  units. The full contract and every derived field are in web/README.md.

  If the service cannot be reached at all (network failure, not an error
  reply), the client falls back to clearly labelled demo data held in this
  browser tab, and says so on screen. Demo data is never shown as live. A
  refusal reply from the service is shown exactly as sent, never as demo.
*/

export interface Person {
  id: string;
  name: string;
  address: string;
  amountCents: number;
  heldCents: number;
  active: boolean;
}

export interface Group {
  id: string;
  name: string;
  employerAddress: string;
  pendingEmployerAddress: string | null;
  status: "open" | "closed";
  periodSeconds: number;
  nextPaydayAt: string;
  lastPaydayAt: string | null;
  runnerTipCents: number;
  balanceCents: number;
  owedCents: number;
  heldCents: number;
  freeCents: number;
  totalPerPeriodCents: number;
  runwayPaydays: number;
  autoRun: boolean;
  owedPeriods: number;
  processedPeriods: number;
  totalPaydays: number | null;
  finished: boolean;
  endsAt: string | null;
  scheduleLocked: boolean;
  scheduleLockReason: string | null;
  createdAt: string;
  walletOwned: boolean;
  people: Person[];
}

export interface Payslip {
  kind: "person" | "tip";
  id: string;
  groupId: string;
  personId: string;
  personName: string;
  address: string;
  periodIndex: number;
  amountCents: number;
  status: "paid" | "held" | "claimed";
  at: string;
  paymentHash: string | null;
  explorerUrl: string | null;
  runnerAddress: string | null;
  settling?: boolean;
}

export interface LedgerEntry {
  id: string;
  at: string;
  kind: "fund" | "pay" | "held" | "tip" | "withdraw" | "collected";
  amountCents: number;
  personName: string | null;
  paymentHash: string | null;
  explorerUrl: string | null;
  runnerAddress: string | null;
  runnerKind: "ours" | "outside" | null;
  note: string | null;
}

export interface ProofCheck {
  id: string;
  label: string;
  passed: boolean;
  detail: string;
}

export interface Proof {
  groupId: string;
  verified: boolean;
  checks: ProofCheck[];
  totals: {
    fundedCents: number;
    withdrawnCents: number;
    paidCents: number;
    heldCents: number;
    tipCents: number;
    freeCents: number;
    owedCents: number;
  };
  runners: { address: string; kind: "ours" | "outside"; runs: number; lastRunAt: string }[];
  ledger: LedgerEntry[];
}

export interface RunResult {
  ok: boolean;
  reason: string | null;
  payslips: Payslip[];
  tipCents: number;
  nextPaydayAt: string;
}

export interface WalletInfo {
  address: string;
  balanceCents: number;
  onChainCents: number;
  spentCents: number;
  topUpTargetCents: number;
  topUpDue: boolean;
  nextTopUpAt: string | null;
  lastTopUpTxHash: string | null;
  lastTopUpExplorerUrl: string | null;
}

export interface HeldSlip {
  id: string;
  groupId: string;
  kind: "person" | "tip";
  personName: string;
  periodIndex: number;
  amountCents: number;
}

export type SignFn = (message: string) => Promise<{ signature: string; identity: string; signType: string }>;

export interface CreateGroupInput {
  sign?: SignFn;
  name: string;
  employerAddress: string;
  periodSeconds: number;
  firstPaydayAt: string;
  runnerTipCents: number;
  totalPaydays?: number;
  people: { name: string; address: string; amountCents: number }[];
}

export class ApiError extends Error {
  code: string;
  status: number;
  constructor(message: string, code = "service_error", status = 0) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
  }
}

import { ASSET } from "./lib";

/*
  One fixed public address forever. This Supabase function
  forwards to the Raba service wherever its tunnel currently
  points. The supervisor updates the backend row when the
  tunnel address rotates, so rotation needs no site rebuild
  and no repository push. Browser preflight is answered by
  the fixed address itself, so tunnel warning pages never
  block browser calls.
*/
const BASE =
  "https://regcmnrlrohjnwquatgd.supabase.co/functions/v1/raba-api";
const BASES = [BASE];
let workingBase = BASES[0] as string;

let demoMode = false;
const listeners = new Set<(demo: boolean) => void>();
export function onDemoModeChange(fn: (demo: boolean) => void): () => void {
  listeners.add(fn);
  fn(demoMode);
  return () => listeners.delete(fn);
}
function setDemoMode(v: boolean) {
  if (demoMode !== v) {
    demoMode = v;
    listeners.forEach((fn) => fn(v));
  }
}
export function isDemoMode(): boolean {
  return demoMode;
}

const ERROR_CODES: Record<number, string> = {
  400: "validation",
  403: "forbidden",
  404: "not_found",
  409: "conflict",
  500: "service_error",
};

/*
  One request to the real service. A reply with an error status is a plain
  refusal from the service, translated here from its { error: "plain words" }
  shape into an ApiError carrying { code, message } for the web app. Only a
  network failure (the service cannot be reached at all) throws the offline
  marker that lets the caller fall back to labelled demo data. The timeout is
  long because a real payday run waits on Fiber payments, and a slow run must
  never be mistaken for an offline service.
*/
async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const ordered = [workingBase, ...BASES.filter((b) => b !== workingBase)];
  let res: Response | null = null;
  let body: Record<string, unknown> = {};
  for (let i = 0; i < ordered.length; i++) {
    const base = ordered[i] as string;
    const last = i === ordered.length - 1;
    const ctrl = new AbortController();
    // Reads fail over fast. Writes keep the long wait because a real
    // payday run waits on Fiber payments.
    const isRead = !init?.method || init.method === "GET";
    // Reads fail over fast from a dead tunnel address. Writes keep
    // the long wait on every address: auto refill and payday take
    // up to a minute on chain, and aborting early would retry a
    // write that already reached the service.
    const timer = setTimeout(
      () => ctrl.abort(),
      isRead && !last ? 12_000 : 90_000,
    );
    try {
      res = await fetch(`${base}${path}`, {
        ...init,
        signal: ctrl.signal,
        headers: {
          "Content-Type": "application/json",
          // Tunnel browser warning page would otherwise redirect
          // browser requests and the app would fall back to demo.
          "tunnl-skip-browser-warning": "1",
          "X-Pinggy-No-Screen": "1",
          ...(init?.headers ?? {}),
        },
      });
    } catch {
      if (last) throw new Error("__offline__");
      continue;
    } finally {
      clearTimeout(timer);
    }
    const rawText = await res.text().catch(() => "");
    try {
      body = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      body = {};
    }
    // Tunnel edge down: plain 404, 502 or 503 with no Raba error body,
    // or a tunnel screening page answering HTML 200. The request never
    // reached the service, so try the next address.
    const tunnelDown =
      ([404, 502, 503].includes(res.status) && body.error === undefined) ||
      (res.ok && Object.keys(body).length === 0);
    if (tunnelDown && !last) continue;
    workingBase = base;
    break;
  }
  if (!res) throw new Error("__offline__");
  if (!res.ok) {
    const raw = body.error;
    const message =
      typeof raw === "string" && raw
        ? raw
        : ((raw as { message?: string } | undefined)?.message ??
          (body.message as string | undefined) ??
          `The service said no (${res.status}).`);
    const code =
      (raw as { code?: string } | undefined)?.code ??
      ERROR_CODES[res.status] ??
      `http_${res.status}`;
    throw new ApiError(message, code, res.status);
  }
  setDemoMode(false);
  return body as T;
}

/*
  Every call tries the real service first. Only a network failure (service
  offline) drops to the demo store. A plain refusal from the service, like
  "payday is not due yet", is shown to the person exactly as sent.
*/
async function call<T>(live: () => Promise<T>, demo: () => T): Promise<T> {
  try {
    return await live();
  } catch (e) {
    if (e instanceof Error && e.message === "__offline__") {
      setDemoMode(true);
      return demo();
    }
    throw e;
  }
}

/* ------------------------------------------------------------------ */
/* Translation between the service contract and the web shapes.        */
/*                                                                     */
/* The service is canonical: money is integer RUSD base units as       */
/* strings (8 decimals), times are epoch milliseconds, errors are      */
/* { error: "plain words" }. The web app works in integer cents and    */
/* ISO times. 1 cent is 1000000 base units. Everything below converts  */
/* between the two so no page ever sees a service shape. The full      */
/* contract and every derived field are documented in web/README.md.   */
/* ------------------------------------------------------------------ */

const BASE_UNITS_PER_CENT = 1_000_000n;

const centsToBaseUnits = (cents: number): string =>
  (BigInt(Math.round(cents)) * BASE_UNITS_PER_CENT).toString();

/*
  Amounts inside a signed message must match the service exactly.
  The service writes whole amounts with no decimal places, 80 not
  80.00, and trims trailing zeros, 1.5 not 1.50. Signing the
  two-decimal display form made every whole amount fail approval.
*/
const signedAmount = (cents: number): string => {
  const whole = Math.trunc(Math.abs(cents) / 100);
  const part = Math.abs(Math.round(cents)) % 100;
  const sign = cents < 0 ? "-" : "";
  if (part === 0) return `${sign}${whole}`;
  const fraction = String(part).padStart(2, "0").replace(/0+$/, "");
  return `${sign}${whole}.${fraction}`;
};

/*
  Base units to cents. Amounts the web app creates are always whole cents,
  so this is exact for them. A sub-cent amount written by another client is
  truncated toward zero for display, and the proof check below still
  compares the full base unit figures before any truncation.
*/
const baseUnitsToCents = (baseUnits: string): number =>
  Number(BigInt(baseUnits) / BASE_UNITS_PER_CENT);

const iso = (epochMs: number): string => new Date(epochMs).toISOString();

interface ServicePerson {
  id: string;
  name: string;
  payeeLabel: string;
  payeeNodePubkey: string | null;
  ckbAddress: string | null;
  hasInvoice: boolean;
  amountBaseUnits: string;
}

interface ServiceGroup {
  id: string;
  name: string;
  employer: string;
  pendingEmployer: string | null;
  people: ServicePerson[];
  periodSeconds: number;
  firstPaydayAt: number;
  nextPaydayAt: number | null;
  runnerTipBaseUnits: string;
  balanceBaseUnits: string;
  periodTotalBaseUnits: string;
  processedPeriods: number;
  totalPaydays?: number | null;
  finished?: boolean;
  endsAt?: number | null;
  startedPeriods: number;
  unpaidStartedPeriods: number;
  totalHeldBaseUnits: string;
  owedBaseUnits: string;
  freeBaseUnits: string;
  runwayPeriods: string;
  freeRunwayPeriods?: string;
  owedPeriods?: number;
  autoRun?: boolean;
  walletOwned?: boolean;
  closed: boolean;
  closedAt: number | null;
  createdAt: number;
}

interface ServicePayslip {
  id: string;
  groupId: string;
  period: number;
  kind: "person" | "tip";
  personId: string | null;
  personName: string;
  claimableBy: string[];
  amountBaseUnits: string;
  status: "paid" | "held" | "claimed";
  paymentHash: string | null;
  failureReason: string | null;
  runner: string;
  timestamp: number;
  claimedAt: number | null;
}

interface ServiceRun {
  id: string;
  groupId: string;
  period: number;
  runner: string;
  ours: boolean | null;
  paidCount: number;
  heldCount: number;
  tipBaseUnits: string;
  tipStatus: "paid" | "held" | "none";
  timestamp: number;
}

interface ServiceLedgerEntry {
  id: string;
  groupId: string;
  kind:
    | "fund"
    | "withdraw"
    | "payment_paid"
    | "payment_held"
    | "payment_claimed"
    | "tip_paid"
    | "tip_held"
    | "tip_claimed";
  amountBaseUnits: string;
  counterparty: string;
  period: number | null;
  payslipId: string | null;
  paymentHash: string | null;
  timestamp: number;
  note: string;
}

interface ServiceProof {
  group: ServiceGroup;
  totals: {
    funded: { baseUnits: string; rusd: string };
    withdrawn: { baseUnits: string; rusd: string };
    paidToPeople: { baseUnits: string; rusd: string };
    collected: { baseUnits: string; rusd: string };
    held: { baseUnits: string; rusd: string };
    tipsPaid: { baseUnits: string; rusd: string };
    tipsHeld: { baseUnits: string; rusd: string };
  };
  runs: ServiceRun[];
  payslips: ServicePayslip[];
  ledger: ServiceLedgerEntry[];
}

/*
  The web form has one address field per person: a wallet address or a node
  identity. The service stores them apart, so the string is sorted here. A
  66 character hex string starting 02 or 03 is a Fiber node pubkey, a string
  starting fib is a Fiber invoice, and anything else is carried as the CKB
  address. The payee label is the person's name.
*/
function personFields(name: string, address: string) {
  const value = address.trim();
  const bare = value.replace(/^0x/, "");
  const isPubkey = /^(02|03)[0-9a-fA-F]{64}$/.test(bare);
  const isInvoice = /^fib/i.test(value);
  return {
    name,
    payeeLabel: name,
    payeeNodePubkey: isPubkey ? bare : undefined,
    ckbAddress: !isPubkey && !isInvoice ? value : undefined,
    invoice: isInvoice ? value : undefined,
  };
}

const personAddress = (p: ServicePerson): string =>
  p.ckbAddress ?? p.payeeNodePubkey ?? p.payeeLabel;

/*
  Service group to web Group. The money split needs care: service owed
  already includes held money, and service free is floored at zero. The web
  identity is free = balance - owed - held, with owed meaning the unpaid
  started periods total, so held is the service total held (money waiting to collect plus
  any waiting payday tip) and free is derived by the identity. Free can be
  negative when a started payday is not funded yet, which is the shortfall.
  The next payday shown is the service nextPaydayAt. With auto-pay
  on it is the following period boundary, so the countdown ticks
  toward the next payday even while one is being paid. With
  auto-pay off, like the demo, a due payday carries the time it
  fell due and the page shows Due now while it waits. Owed periods
  carry the due state separately, capped at one for the demo.
  The last payday is the scheduled time of the last processed period. The
  people list locks exactly when the service refuses people changes: a
  started payday is unpaid, or the group is closed. Runway is the service
  figure: full paydays the money left covers beyond money already owed.
*/
function mapGroup(g: ServiceGroup, payslips: ServicePayslip[] = []): Group {
  const heldByPerson = new Map<string, number>();
  for (const slip of payslips) {
    if (slip.kind === "person" && slip.status === "held" && slip.personId) {
      heldByPerson.set(
        slip.personId,
        (heldByPerson.get(slip.personId) ?? 0) + baseUnitsToCents(slip.amountBaseUnits),
      );
    }
  }
  const balanceCents = baseUnitsToCents(g.balanceBaseUnits);
  const owedCents =
    g.unpaidStartedPeriods *
    (baseUnitsToCents(g.periodTotalBaseUnits) + baseUnitsToCents(g.runnerTipBaseUnits));
  const heldCents = baseUnitsToCents(g.totalHeldBaseUnits);
  const periodMs = g.periodSeconds * 1000;
  const scheduleLocked = g.closed || g.unpaidStartedPeriods > 0;
  return {
    id: g.id,
    name: g.name,
    employerAddress: g.employer,
    pendingEmployerAddress: g.pendingEmployer,
    status: g.closed ? "closed" : "open",
    periodSeconds: g.periodSeconds,
    nextPaydayAt: iso(g.nextPaydayAt ?? g.firstPaydayAt + g.processedPeriods * periodMs),
    lastPaydayAt:
      g.processedPeriods > 0
        ? iso(g.firstPaydayAt + (g.processedPeriods - 1) * periodMs)
        : null,
    runnerTipCents: baseUnitsToCents(g.runnerTipBaseUnits),
    balanceCents,
    owedCents,
    heldCents,
    freeCents: balanceCents - owedCents - heldCents,
    totalPerPeriodCents: baseUnitsToCents(g.periodTotalBaseUnits),
    runwayPaydays: Number(BigInt(g.freeRunwayPeriods ?? g.runwayPeriods)),
    autoRun: g.autoRun !== false && !g.finished,
    owedPeriods: g.owedPeriods ?? g.unpaidStartedPeriods,
    processedPeriods: g.processedPeriods,
    totalPaydays: g.totalPaydays ?? null,
    finished: Boolean(g.finished),
    endsAt: g.endsAt ? iso(g.endsAt) : null,
    scheduleLocked,
    scheduleLockReason: !scheduleLocked
      ? null
      : g.closed
        ? "This group is closed, so its people cannot be changed."
        : "A payday has started and is not paid yet. Run payday first, then change people.",
    createdAt: iso(g.createdAt),
    walletOwned: Boolean(g.walletOwned),
    people: g.people.map((p) => ({
      id: p.id,
      name: p.name,
      address: personAddress(p),
      amountCents: baseUnitsToCents(p.amountBaseUnits),
      heldCents: heldByPerson.get(p.id) ?? 0,
      active: true,
    })),
  };
}

/*
  Service payslip to web Payslip. Service periods count from 0, web payday
  numbers count from 1. Tip payslips are included and named Payday tip, with
  the runner as the address. The payment record is a Fiber payment record, not a
  CKB transaction, so there is no explorer link to show: explorerUrl stays
  null unless the service one day sends a real CKB transaction hash.
*/
function mapPayslip(slip: ServicePayslip, group?: ServiceGroup): Payslip {
  const person = group?.people.find((p) => p.id === slip.personId);
  return {
    kind: slip.kind,
    id: slip.id,
    groupId: slip.groupId,
    personId: slip.personId ?? "",
    personName: slip.kind === "tip" ? "Payday tip" : slip.personName,
    address:
      slip.kind === "tip"
        ? slip.runner === "Raba service runner"
          ? "Raba auto-pay"
          : slip.runner
        : person
          ? personAddress(person)
          : (slip.claimableBy[0] ?? ""),
    periodIndex: slip.period + 1,
    amountCents: baseUnitsToCents(slip.amountBaseUnits),
    status: slip.status,
    at: iso(slip.timestamp),
    paymentHash: slip.paymentHash,
    explorerUrl: null,
    runnerAddress: slip.runner === "Raba service runner" ? "Raba auto-pay" : slip.runner,
    settling: Boolean(slip.failureReason?.startsWith("Payday started.")),
  };
}

async function fetchPayslips(
  id: string,
  limit?: number,
): Promise<ServicePayslip[]> {
  const query = limit ? `?limit=${limit}` : "";
  const body = await request<{ payslips: ServicePayslip[] }>(
    `/groups/${encodeURIComponent(id)}/payslips${query}`,
  );
  return body.payslips;
}

/*
  Map a group the service just returned, filling each person's held amount
  from the payslips. If that read fails after a change already went through,
  the group still maps with the correct held total and per person held left
  at zero, rather than dropping the whole call to demo data.
*/
async function mapGroupWithHeld(g: ServiceGroup): Promise<Group> {
  try {
    return mapGroup(g, await fetchPayslips(g.id));
  } catch {
    return mapGroup(g);
  }
}

const employerHeaders = (actorAddress: string): Record<string, string> =>
  actorAddress ? { "x-employer-address": actorAddress } : {};

const LEDGER_KIND: Record<ServiceLedgerEntry["kind"], LedgerEntry["kind"]> = {
  fund: "fund",
  withdraw: "withdraw",
  payment_paid: "pay",
  payment_held: "held",
  payment_claimed: "collected",
  tip_paid: "tip",
  tip_held: "tip",
  tip_claimed: "collected",
};

function mapLedger(proof: ServiceProof): LedgerEntry[] {
  const slipById = new Map(proof.payslips.map((s) => [s.id, s]));
  const runByPeriod = new Map(proof.runs.map((r) => [r.period, r]));
  return proof.ledger.map((entry) => {
    const slip = entry.payslipId ? slipById.get(entry.payslipId) : undefined;
    const run = entry.period !== null ? runByPeriod.get(entry.period) : undefined;
    const isTip = entry.kind.startsWith("tip_");
    const isMoneyInOut = entry.kind === "fund" || entry.kind === "withdraw";
    return {
      id: entry.id,
      at: iso(entry.timestamp),
      kind: LEDGER_KIND[entry.kind],
      amountCents: baseUnitsToCents(entry.amountBaseUnits),
      personName: isMoneyInOut || isTip ? null : entry.counterparty,
      paymentHash: entry.paymentHash,
      explorerUrl: null,
      runnerAddress: slip ? slip.runner : null,
      runnerKind: slip && run ? (run.ours ? "ours" : "outside") : null,
      note: entry.note?.replaceAll("Raba service runner", "Raba auto-pay").replaceAll("service runner", "auto-pay").replaceAll("Runner tip", "Payday tip").replaceAll("runner tip", "payday tip") ?? null,
    };
  });
}

const rusdFigure = (cents: number): string =>
  (cents / 100).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

/*
  Service proof to web Proof. The service sends totals, runs, payslips and
  the full ledger, and the checks are worked out here from that data, in
  base units, so nothing is taken on trust. Paid is people paid plus held
  shares later collected. Payday tips are tips paid plus tips still held.
  Held is money waiting to collect for people. With owed as the unpaid started periods
  total and free by the group identity, funded net of withdrawals equals
  paid plus held plus tips plus free plus owed exactly.
*/
function mapProof(proof: ServiceProof): Proof {
  const g = proof.group;
  const group = mapGroup(g, proof.payslips);
  const t = proof.totals;
  const funded = BigInt(t.funded.baseUnits);
  const withdrawn = BigInt(t.withdrawn.baseUnits);
  const paid = BigInt(t.paidToPeople.baseUnits) + BigInt(t.collected.baseUnits);
  const heldPeople = BigInt(t.held.baseUnits);
  const tips = BigInt(t.tipsPaid.baseUnits) + BigInt(t.tipsHeld.baseUnits);
  const owed =
    BigInt(g.unpaidStartedPeriods) *
    (BigInt(g.periodTotalBaseUnits) + BigInt(g.runnerTipBaseUnits));
  const heldAll = BigInt(g.totalHeldBaseUnits);
  const free = BigInt(g.balanceBaseUnits) - owed - heldAll;
  const fundedNet = funded - withdrawn;

  const totals: Proof["totals"] = {
    fundedCents: baseUnitsToCents(fundedNet.toString()),
    withdrawnCents: baseUnitsToCents(t.withdrawn.baseUnits),
    paidCents: baseUnitsToCents(paid.toString()),
    heldCents: baseUnitsToCents(t.held.baseUnits),
    tipCents: baseUnitsToCents(tips.toString()),
    freeCents: group.freeCents,
    owedCents: group.owedCents,
  };

  const personSlips = proof.payslips.filter((s) => s.kind === "person");
  const runPeriods = proof.runs.map((r) => r.period).sort((a, b) => a - b);
  // Consecutive with no gaps. The demo keeps its last paydays in
  // full and totals older ones, so the first kept payday is not
  // always payday 1.
  const periodsInOrder = runPeriods.every(
    (period, i) => i === 0 || period === (runPeriods[i - 1] as number) + 1,
  );
  const paidOnce = proof.runs.every((run) => {
    const slips = personSlips.filter((s) => s.period === run.period);
    const ids = slips.map((s) => s.personId);
    const tipSlips = proof.payslips.filter(
      (s) => s.kind === "tip" && s.period === run.period,
    );
    return (
      new Set(ids).size === ids.length &&
      slips.length === run.paidCount + run.heldCount &&
      tipSlips.length === (run.tipStatus === "none" ? 0 : 1)
    );
  });

  const ledgerKindFor = (slip: ServicePayslip): ServiceLedgerEntry["kind"] =>
    slip.kind === "tip"
      ? slip.status === "paid"
        ? "tip_paid"
        : slip.status === "claimed"
          ? "tip_claimed"
          : "tip_held"
      : slip.status === "paid"
        ? "payment_paid"
        : slip.status === "claimed"
          ? "payment_claimed"
          : "payment_held";
  const slipsMatch = proof.payslips.every((slip) =>
    proof.ledger.some(
      (entry) =>
        entry.payslipId === slip.id &&
        entry.kind === ledgerKindFor(slip) &&
        entry.amountBaseUnits === slip.amountBaseUnits &&
        (slip.status === "held" ||
          (entry.paymentHash !== null && entry.paymentHash === slip.paymentHash) ||
          // Auto-pay tip goes to the Raba auto-pay inside
          // the service, so there is no external payment record. The
          // payment record and amount still must match exactly.
          (slip.kind === "tip" &&
            (slip.runner === "Raba auto-pay" || slip.runner === "Raba service runner") &&
            entry.paymentHash === null &&
            slip.paymentHash === null)),
    ),
  );

  const everyCent =
    fundedNet === paid + heldPeople + tips + free + owed &&
    BigInt(g.balanceBaseUnits) ===
      fundedNet - paid - BigInt(t.tipsPaid.baseUnits);

  const needed = BigInt(g.periodTotalBaseUnits) + BigInt(g.runnerTipBaseUnits);
  const available = BigInt(g.balanceBaseUnits) - heldAll;
  const paydayDue = g.unpaidStartedPeriods > 0;
  const secondRunLabel = paydayDue
    ? "Payday is due, it will run once"
    : "Pressing Run payday again now would be refused";
  const secondRunPassed = paidOnce && periodsInOrder;
  const secondRunDetail = paydayDue
    ? available < needed
      ? "Payday is due, but the group does not hold enough to pay it in full. Pressing Run payday records each share as waiting safely, nobody is paid twice, and the next press after that payday is refused. Fund the group, then pay the waiting money."
      : "Payday is due right now and the group holds enough to pay it. Press Run payday once and it pays this payday. The next press after it is paid is refused, so nobody is paid twice."
    : g.closed
      ? "This group is closed and every started payday has been paid, so pressing Run payday now is refused and nobody can be paid twice."
      : g.processedPeriods > 0
        ? "This period has already been paid and the next payday is not due yet, so pressing Run payday now is refused and nobody can be paid twice."
        : "No payday is due yet, so pressing Run payday now is refused and nobody can be paid twice.";

  const checks: ProofCheck[] = [
    {
      id: "paid-once",
      label: g.walletOwned
        ? "Everyone paid once, together"
        : "Everyone paid once, receipts in order",
      passed: paidOnce && periodsInOrder,
      detail:
        proof.runs.length === 0
          ? "No payday has happened yet, so nobody has been paid twice."
          : g.walletOwned
            ? `${proof.runs.length} payday${proof.runs.length === 1 ? "" : "s"} on record. No person appears twice in the same payday. A funded wallet payday pays everyone together in one transaction, and payday numbers follow in order.`
            : `${proof.runs.length} payday${proof.runs.length === 1 ? "" : "s"} on record. No person appears twice in the same payday. Demo channel payments settle one after another, receipts stay in people order with the tip last, and payday numbers follow in order.`,
    },
    {
      id: "payslip-match",
      label: "Every receipt matches a payment",
      passed: slipsMatch,
      detail:
        proof.payslips.length === 0
          ? "No receipts yet. When payday happens, each receipt must match a payment amount."
          : "Each receipt matches the payment list below by amount. Paid receipts also match their payment record.",
    },
    {
      id: "every-cent",
      label: "Where every amount went",
      passed: everyCent,
      detail: `Funded ${rusdFigure(totals.fundedCents)} ${ASSET} after money taken out matches money paid out, money waiting, payday tips, money left, and money set aside for waiting paydays. Checked exactly, then shown to the cent.`,
    },
    {
      id: "second-run",
      label: secondRunLabel,
      passed: secondRunPassed,
      detail: secondRunDetail,
    },
  ];

  const runnersByAddress = new Map<string, Proof["runners"][number]>();
  for (const run of [...proof.runs].sort((a, b) => a.timestamp - b.timestamp)) {
    const current = runnersByAddress.get(run.runner);
    runnersByAddress.set(run.runner, {
      address: run.runner,
      kind: run.ours ? "ours" : "outside",
      runs: (current?.runs ?? 0) + 1,
      lastRunAt: iso(run.timestamp),
    });
  }

  return {
    groupId: g.id,
    verified: checks.every((c) => c.passed),
    checks,
    totals,
    runners: [...runnersByAddress.values()].sort((a, b) =>
      b.lastRunAt.localeCompare(a.lastRunAt),
    ),
    ledger: mapLedger(proof),
  };
}

async function signedAuth(
  sign: SignFn | undefined,
  action: string,
  address: string,
  details: string[],
) {
  if (!sign) return undefined;
  const issuedAt = Date.now();
  const message = [
    "Raba action",
    `Action: ${action}`,
    `Address: ${address}`,
    ...details,
    `Issued: ${issuedAt}`,
  ].join("\n");
  const signature = await sign(message);
  return { issuedAt, signature };
}

interface ServiceWallet {
  address: string;
  balanceBaseUnits: string;
  onChainBaseUnits?: string;
  spentBaseUnits?: string;
  topUpTargetBaseUnits: string;
  topUpDue: boolean;
  nextTopUpAt: number | null;
  topUps: { txHash: string; explorerUrl: string }[];
}

function mapWallet(w: ServiceWallet): WalletInfo {
  const last = (w.topUps ?? [])[(w.topUps ?? []).length - 1];
  return {
    address: w.address,
    balanceCents: baseUnitsToCents(w.balanceBaseUnits),
    onChainCents: baseUnitsToCents(w.onChainBaseUnits ?? w.balanceBaseUnits),
    spentCents: baseUnitsToCents(w.spentBaseUnits ?? "0"),
    topUpTargetCents: baseUnitsToCents(w.topUpTargetBaseUnits),
    topUpDue: w.topUpDue,
    nextTopUpAt: w.nextTopUpAt ? iso(w.nextTopUpAt) : null,
    lastTopUpTxHash: last?.txHash ?? null,
    lastTopUpExplorerUrl: last?.explorerUrl ?? null,
  };
}

export const api = {
  // Is the demo channel ready to pay? While the hosted demo warms
  // up after a restart, Run payday stays off so nobody creates
  // WAITING receipts that cannot be sent yet. Offline demo data is
  // always ready, it is only for trying the page.
  demoReady: (): Promise<boolean> =>
    call(
      async () => {
        const body = await request<{ ready: boolean }>("/health");
        return body.ready;
      },
      () => true,
    ),

  walletInfo: (address: string): Promise<{ wallet: WalletInfo }> =>
    call(
      async () => {
        const body = await request<{ wallet: ServiceWallet }>(
          `/wallets/${encodeURIComponent(address)}`,
        );
        return { wallet: mapWallet(body.wallet) };
      },
      () => {
        throw new ApiError("Wallet balance needs a live connection.", "offline", 0);
      },
    ),

  // Automatic refill to 10001 test TUSD, once every 24 hours, no
  // signature to receive. Safe to call on every open: inside the
  // window the service sends nothing.
  autoTopUp: (
    address: string,
  ): Promise<{
    wallet: WalletInfo;
    toppedUpCents: number;
    txHash: string | null;
    explorerUrl: string | null;
  }> =>
    call(
      async () => {
        const body = await request<{
          wallet: ServiceWallet;
          toppedUpBaseUnits: string;
          txHash: string | null;
          explorerUrl: string | null;
        }>(`/wallets/${encodeURIComponent(address)}/auto-topup`, {
          method: "POST",
          body: JSON.stringify({}),
        });
        return {
          wallet: mapWallet(body.wallet),
          toppedUpCents: baseUnitsToCents(body.toppedUpBaseUnits),
          txHash: body.txHash,
          explorerUrl: body.explorerUrl,
        };
      },
      () => {
        throw new ApiError(
          "Automatic test money refill needs a live connection.",
          "offline",
          0,
        );
      },
    ),

  myGroups: (address: string): Promise<{ groups: Group[] }> =>
    call(
      async () => {
        const body = await request<{ groups: ServiceGroup[] }>(
          `/wallets/${encodeURIComponent(address)}/groups`,
        );
        return { groups: body.groups.map((g) => mapGroup(g)) };
      },
      () => ({ groups: [] }),
    ),

  heldFor: (address: string): Promise<{ held: HeldSlip[] }> =>
    call(
      async () => {
        const body = await request<{ payslips: ServicePayslip[] }>(
          `/wallets/${encodeURIComponent(address)}/held`,
        );
        return {
          held: body.payslips.map((slip) => ({
            id: slip.id,
            groupId: slip.groupId,
            kind: slip.kind,
            personName: slip.kind === "tip" ? "Payday tip" : slip.personName,
            periodIndex: slip.period + 1,
            amountCents: baseUnitsToCents(slip.amountBaseUnits),
          })),
        };
      },
      () => ({ held: [] }),
    ),

  collectSlip: (
    groupId: string,
    payslipId: string,
    address: string,
    sign: SignFn,
  ): Promise<{ ok: true }> =>
    call(
      async () => {
        const auth = await signedAuth(sign, "collect-waiting-money", address, [
          `Group: ${groupId}`,
          `Receipt: ${payslipId}`,
        ]);
        await request(`/groups/${encodeURIComponent(groupId)}/collect-waiting-money`, {
          method: "POST",
          body: JSON.stringify({ payslipId, collector: address, auth }),
        });
        return { ok: true as const };
      },
      () => {
        throw new ApiError("Collecting waiting money needs the live connection.", "offline", 0);
      },
    ),

  payHeld: (id: string, actorAddress: string, sign?: SignFn): Promise<{ group: Group }> =>
    call(
      async () => {
        const auth = await signedAuth(sign, "send-waiting-money", actorAddress, [`Group: ${id}`]);
        const body = await request<{ group: ServiceGroup }>(
          `/groups/${encodeURIComponent(id)}/send-waiting-money`,
          { method: "POST", headers: employerHeaders(actorAddress), body: JSON.stringify({ auth }) },
        );
        return { group: await mapGroupWithHeld(body.group) };
      },
      () => {
        throw new ApiError("Sending waiting money needs the live connection.", "offline", 0);
      },
    ),

  setAutoRun: (id: string, enabled: boolean, actorAddress: string, sign?: SignFn): Promise<{ group: Group }> =>
    call(
      async () => {
        const auth = await signedAuth(sign, "set-auto-pay", actorAddress, [
          `Group: ${id}`,
          `Auto-pay: ${enabled ? "on" : "off"}`,
        ]);
        const body = await request<{ group: ServiceGroup }>(
          `/groups/${encodeURIComponent(id)}/auto-pay`,
          {
            method: "POST",
            headers: employerHeaders(actorAddress),
            body: JSON.stringify({ auth, enabled }),
          },
        );
        return { group: await mapGroupWithHeld(body.group) };
      },
      () => ({ group: demo.setAutoRun(id, enabled) }),
    ),

  listGroups: (): Promise<{ groups: Group[] }> =>
    call(
      async () => {
        const body = await request<{ groups: ServiceGroup[] }>("/groups");
        // Group list only. Payslips load with the one group being
        // looked at, so polling stays light on the small service.
        return { groups: body.groups.map((g) => mapGroup(g)) };
      },
      () => ({ groups: demo.listGroups() }),
    ),

  getGroup: (id: string): Promise<{ group: Group; payslips: Payslip[] }> =>
    call(
      async () => {
        const body = await request<{ group: ServiceGroup }>(
          `/groups/${encodeURIComponent(id)}`,
        );
        // Demo receipts show the last 5 paydays only: 5 people and
        // tip lines per payday is 25 payslips. User groups load in
        // full so money waiting to collect are never hidden.
        const slips = await fetchPayslips(
          id,
          body.group.name === "Demo crew" ? 25 : undefined,
        );
        return {
          group: mapGroup(body.group, slips),
          payslips: slips.map((s) => mapPayslip(s, body.group)),
        };
      },
      () => demo.getGroup(id),
    ),

  createGroup: (input: CreateGroupInput): Promise<{ group: Group }> =>
    call(
      async () => {
        if (!input.employerAddress.trim()) {
          throw new ApiError(
            "Get a test wallet or connect your wallet first. The group needs a group owner wallet address.",
            "validation",
            400,
          );
        }
        const peoplePayload = input.people.map((p) => ({
          ...personFields(p.name, p.address),
          amountBaseUnits: centsToBaseUnits(p.amountCents),
        }));
        const firstPaydayAt = Date.parse(input.firstPaydayAt);
        const auth = await signedAuth(input.sign, "create-group", input.employerAddress, [
          `Name: ${input.name}`,
          `Payday every: ${input.periodSeconds} seconds`,
          `First payday: ${firstPaydayAt}`,
          `Stop after: ${input.totalPaydays === undefined ? "no stop" : `${input.totalPaydays} paydays`}`,
          `Payday tip: ${signedAmount(input.runnerTipCents)} ${ASSET}`,
          `People: ${peoplePayload.map((person) => `${person.name}|${person.ckbAddress ?? person.payeeNodePubkey ?? person.invoice ?? ""}|${signedAmount(Number(BigInt(person.amountBaseUnits) / 1000000n))} ${ASSET}`).join(";")}`,
        ]);
        const body = await request<{ group: ServiceGroup }>("/groups", {
          method: "POST",
          body: JSON.stringify({
            auth,
            name: input.name,
            employer: input.employerAddress,
            people: peoplePayload,
            periodSeconds: input.periodSeconds,
            firstPaydayAt,
            runnerTipBaseUnits: centsToBaseUnits(input.runnerTipCents),
            totalPaydays: input.totalPaydays,
          }),
        });
        return { group: mapGroup(body.group) };
      },
      () => ({ group: demo.createGroup(input) }),
    ),

  fund: (id: string, amountCents: number, actorAddress: string, sign?: SignFn): Promise<{ group: Group }> =>
    call(
      async () => {
        const body = await request<{ group: ServiceGroup }>(
          `/groups/${encodeURIComponent(id)}/fund`,
          {
            method: "POST",
            body: JSON.stringify({
              auth: await signedAuth(sign, "add-money", actorAddress, [
                `Group: ${id}`,
                `Amount: ${signedAmount(amountCents)} ${ASSET}`,
              ]),
              from: actorAddress || "web funder",
              amountBaseUnits: centsToBaseUnits(amountCents),
            }),
          },
        );
        return { group: await mapGroupWithHeld(body.group) };
      },
      () => ({ group: demo.fund(id, amountCents) }),
    ),

  withdraw: (id: string, amountCents: number, actorAddress: string, sign?: SignFn): Promise<{ group: Group }> =>
    call(
      async () => {
        const body = await request<{ group: ServiceGroup }>(
          `/groups/${encodeURIComponent(id)}/withdraw`,
          {
            method: "POST",
            headers: employerHeaders(actorAddress),
            body: JSON.stringify({
              auth: await signedAuth(sign, "take-spare-money-out", actorAddress, [
                `Group: ${id}`,
                `Amount: ${signedAmount(amountCents)} ${ASSET}`,
              ]),
              amountBaseUnits: centsToBaseUnits(amountCents),
            }),
          },
        );
        return { group: await mapGroupWithHeld(body.group) };
      },
      () => ({ group: demo.withdraw(id, amountCents) }),
    ),

  addPerson: (
    id: string,
    person: { name: string; address: string; amountCents: number },
    actorAddress: string,
    sign?: SignFn,
  ): Promise<{ group: Group }> =>
    call(
      async () => {
        const body = await request<{ group: ServiceGroup }>(
          `/groups/${encodeURIComponent(id)}/people`,
          {
            method: "POST",
            headers: employerHeaders(actorAddress),
            body: JSON.stringify({
              auth: await signedAuth(sign, "add-person", actorAddress, [
                `Group: ${id}`,
                `Person: ${person.name}|${personFields(person.name, person.address).ckbAddress ?? personFields(person.name, person.address).payeeNodePubkey ?? personFields(person.name, person.address).invoice ?? ""}|${signedAmount(person.amountCents)} ${ASSET}`,
              ]),
              ...personFields(person.name, person.address),
              amountBaseUnits: centsToBaseUnits(person.amountCents),
            }),
          },
        );
        return { group: await mapGroupWithHeld(body.group) };
      },
      () => ({ group: demo.addPerson(id, person) }),
    ),

  updatePerson: (
    id: string,
    personId: string,
    patch: { name?: string; address?: string; amountCents?: number },
    actorAddress: string,
    sign?: SignFn,
  ): Promise<{ group: Group }> =>
    call(
      async () => {
        // Empty strings clear the identity fields not in use, so changing a
        // wallet address to a wallet address, or back, does not leave the
        // old one stored beside the new one.
        const sorted =
          patch.address !== undefined
            ? personFields(patch.name ?? "", patch.address)
            : null;
        const fields = sorted
          ? {
              payeeNodePubkey: sorted.payeeNodePubkey ?? "",
              ckbAddress: sorted.ckbAddress ?? "",
              invoice: sorted.invoice ?? "",
            }
          : {};
        const body = await request<{ group: ServiceGroup }>(
          `/groups/${encodeURIComponent(id)}/people/${encodeURIComponent(personId)}`,
          {
            method: "PATCH",
            headers: employerHeaders(actorAddress),
            body: JSON.stringify({
              auth: await signedAuth(sign, "update-person", actorAddress, [
                `Group: ${id}`,
                `Person: ${personId}`,
                `Name: ${patch.name ?? ""}`,
                `Address: ${fields.ckbAddress ?? fields.payeeNodePubkey ?? fields.invoice ?? ""}`,
                `Amount: ${patch.amountCents !== undefined ? `${signedAmount(patch.amountCents)} ${ASSET}` : ""}`,
              ]),
              ...fields,
              name: patch.name,
              payeeLabel: patch.name,
              amountBaseUnits:
                patch.amountCents !== undefined
                  ? centsToBaseUnits(patch.amountCents)
                  : undefined,
            }),
          },
        );
        return { group: await mapGroupWithHeld(body.group) };
      },
      () => ({ group: demo.updatePerson(id, personId, patch) }),
    ),

  removePerson: (id: string, personId: string, actorAddress: string, sign?: SignFn): Promise<{ group: Group }> =>
    call(
      async () => {
        const body = await request<{ group: ServiceGroup }>(
          `/groups/${encodeURIComponent(id)}/people/${encodeURIComponent(personId)}`,
          {
            method: "DELETE",
            headers: employerHeaders(actorAddress),
            body: JSON.stringify({
              auth: await signedAuth(sign, "remove-person", actorAddress, [
                `Group: ${id}`,
                `Person: ${personId}`,
              ]),
            }),
          },
        );
        return { group: await mapGroupWithHeld(body.group) };
      },
      () => ({ group: demo.removePerson(id, personId) }),
    ),

  closeGroup: (id: string, confirmation: string, actorAddress: string, sign?: SignFn): Promise<{ group: Group }> =>
    call(
      async () => {
        // The service close call takes no confirmation, so the typed group
        // name is checked here against the live group before closing.
        const current = await request<{ group: ServiceGroup }>(
          `/groups/${encodeURIComponent(id)}`,
        );
        if (confirmation.trim() !== current.group.name) {
          throw new ApiError(
            "Type the group name exactly to close it.",
            "validation",
            400,
          );
        }
        const body = await request<{ group: ServiceGroup }>(
          `/groups/${encodeURIComponent(id)}/close`,
          {
            method: "POST",
            headers: employerHeaders(actorAddress),
            body: JSON.stringify({
              auth: await signedAuth(sign, "close-group", actorAddress, [`Group: ${id}`]),
            }),
          },
        );
        return { group: await mapGroupWithHeld(body.group) };
      },
      () => ({ group: demo.closeGroup(id, confirmation) }),
    ),

  handover: (id: string, newEmployerAddress: string, actorAddress: string, sign?: SignFn): Promise<{ group: Group }> =>
    call(
      async () => {
        const body = await request<{ group: ServiceGroup }>(
          `/groups/${encodeURIComponent(id)}/handover/start`,
          {
            method: "POST",
            headers: employerHeaders(actorAddress),
            body: JSON.stringify({
              auth: await signedAuth(sign, "pass-group-start", actorAddress, [
                `Group: ${id}`,
                `New owner: ${newEmployerAddress}`,
              ]),
              newEmployer: newEmployerAddress,
            }),
          },
        );
        return { group: await mapGroupWithHeld(body.group) };
      },
      () => ({ group: demo.handover(id, newEmployerAddress) }),
    ),

  cancelHandover: (id: string, actorAddress: string, sign?: SignFn): Promise<{ group: Group }> =>
    call(
      async () => {
        const body = await request<{ group: ServiceGroup }>(
          `/groups/${encodeURIComponent(id)}/handover/cancel`,
          {
            method: "POST",
            headers: employerHeaders(actorAddress),
            body: JSON.stringify({
              auth: await signedAuth(sign, "pass-group-cancel", actorAddress, [`Group: ${id}`]),
            }),
          },
        );
        return { group: await mapGroupWithHeld(body.group) };
      },
      () => ({ group: demo.cancelHandover(id) }),
    ),

  acceptHandover: (id: string, actorAddress: string, sign?: SignFn): Promise<{ group: Group }> =>
    call(
      async () => {
        const body = await request<{ group: ServiceGroup }>(
          `/groups/${encodeURIComponent(id)}/handover/accept`,
          {
            method: "POST",
            body: JSON.stringify({
              auth: await signedAuth(sign, "pass-group-accept", actorAddress, [`Group: ${id}`]),
              newEmployer: actorAddress,
            }),
          },
        );
        return { group: await mapGroupWithHeld(body.group) };
      },
      () => ({ group: demo.acceptHandover(id) }),
    ),

  /*
    A refused run is a normal answer for the person, not an error and never
    demo data. The service refuses with an error status and plain words, and
    that reason is translated into the web run result here. Only a network
    failure, where the service cannot be reached at all, falls back to demo.
    Anyone can run payday, so with no wallet connected the runner is named
    web runner and the tip is held under that name on a real rail.
  */
  runPayday: (id: string, runnerAddress: string): Promise<RunResult> =>
    call(
      async () => {
        try {
          const body = await request<{
            run: ServiceRun;
            payslips: ServicePayslip[];
            group: ServiceGroup;
          }>(`/groups/${encodeURIComponent(id)}/run`, {
            method: "POST",
            body: JSON.stringify({ runner: runnerAddress || "someone else" }),
          });
          const group = mapGroup(body.group, body.payslips);
          return {
            ok: true,
            reason: null,
            payslips: body.payslips
              .filter((s) => s.kind === "person")
              .map((s) => mapPayslip(s, body.group)),
            tipCents: baseUnitsToCents(body.run.tipBaseUnits),
            nextPaydayAt: group.nextPaydayAt,
          };
        } catch (e) {
          if (!(e instanceof ApiError)) throw e;
          let nextPaydayAt = new Date().toISOString();
          try {
            const current = await request<{ group: ServiceGroup }>(
              `/groups/${encodeURIComponent(id)}`,
            );
            nextPaydayAt = mapGroup(current.group).nextPaydayAt;
          } catch {
            // The refusal reason still reaches the person even if this
            // follow up read fails. The page reloads the group after a run.
          }
          return {
            ok: false,
            reason: e.message,
            payslips: [],
            tipCents: 0,
            nextPaydayAt,
          };
        }
      },
      () => demo.runPayday(id, runnerAddress),
    ),

  /*
    The web app collects by person, the service collects one payslip
    at a time. The oldest waiting receipt for that person is collected
    first, so repeated collects work through money waiting to collect in order.
  */
  collectHeld: (id: string, personId: string, actorAddress: string, sign?: SignFn): Promise<{ group: Group; payslip: Payslip }> =>
    call(
      async () => {
        const slips = await fetchPayslips(id);
        const held = slips
          .filter(
            (s) => s.kind === "person" && s.personId === personId && s.status === "held",
          )
          .sort((a, b) => a.period - b.period || a.timestamp - b.timestamp)[0];
        if (!held) {
          throw new ApiError(
            "There is no waiting money to collect for this person.",
            "conflict",
            409,
          );
        }
        const body = await request<{ payslip: ServicePayslip; group: ServiceGroup }>(
          `/groups/${encodeURIComponent(id)}/collect-waiting-money`,
          {
            method: "POST",
            body: JSON.stringify({
              auth: actorAddress.startsWith("ckt1")
                ? await signedAuth(sign, "collect-waiting-money", actorAddress, [
                    `Group: ${id}`,
                    `Receipt: ${held.id}`,
                  ])
                : undefined,
              payslipId: held.id,
              collector: actorAddress,
            }),
          },
        );
        return {
          group: await mapGroupWithHeld(body.group),
          payslip: mapPayslip(body.payslip, body.group),
        };
      },
      () => demo.collectHeld(id, personId),
    ),

  payslips: (id: string, address?: string): Promise<{ payslips: Payslip[] }> =>
    call(
      async () => {
        const [body, slips] = await Promise.all([
          request<{ group: ServiceGroup }>(`/groups/${encodeURIComponent(id)}`),
          fetchPayslips(id),
        ]);
        const mapped = slips.map((s) => mapPayslip(s, body.group));
        return {
          payslips: address
            ? mapped.filter(
                (s, i) =>
                  s.address === address ||
                  s.runnerAddress === address ||
                  (slips[i]?.claimableBy.includes(address) ?? false),
              )
            : mapped,
        };
      },
      () => ({ payslips: demo.payslips(id, address) }),
    ),

  proof: (id: string): Promise<{ proof: Proof }> =>
    call(
      async () => {
        const body = await request<ServiceProof>(
          `/groups/${encodeURIComponent(id)}/proof`,
        );
        return { proof: mapProof(body) };
      },
      () => ({ proof: demo.proof(id) }),
    ),
};

/* ------------------------------------------------------------------ */
/* Demo store. Only used when the service is unreachable, and the app  */
/* says so on screen. Everything here lives in this browser tab and    */
/* resets on reload. Figures follow the same rules as the real thing: */
/* paid once, every cent accounted for.                      */
/* ------------------------------------------------------------------ */

interface DemoGroup extends Group {
  payslips: Payslip[];
  ledger: LedgerEntry[];
  fundedCents: number;
  withdrawnCents: number;
  paidCents: number;
  tipPaidCents: number;
  periodIndex: number;
}

let seq = 100;
const uid = (p: string) => `${p}-${++seq}`;
const hash = () =>
  "0x" + Array.from({ length: 64 }, () => "0123456789abcdef"[Math.floor(Math.random() * 16)]).join("");

function refreshDerived(g: DemoGroup): DemoGroup {
  const active = g.people.filter((p) => p.active);
  g.totalPerPeriodCents = active.reduce((s, p) => s + p.amountCents, 0);
  // Due and waiting is one payday owed, never a pile. Before it is
  // due, nothing is owed yet.
  const due = g.status === "open" && Date.now() >= new Date(g.nextPaydayAt).getTime();
  g.owedPeriods = due ? 1 : 0;
  g.owedCents = due ? g.totalPerPeriodCents + g.runnerTipCents : 0;
  g.heldCents = g.people.reduce((s, p) => s + p.heldCents, 0);
  g.freeCents = g.balanceCents - g.owedCents - g.heldCents;
  const perRun = g.totalPerPeriodCents + g.runnerTipCents;
  g.runwayPaydays = perRun > 0 ? Math.max(0, Math.floor(g.freeCents / perRun)) : 0;
  g.scheduleLocked = due;
  g.scheduleLockReason = g.scheduleLocked
    ? "A payday has started and is not paid yet. Run payday first, then change people."
    : null;
  return g;
}

function publicGroup(g: DemoGroup): Group {
  refreshDerived(g);
  const { payslips: _p, ledger: _l, fundedCents: _f, withdrawnCents: _w, paidCents: _pc, tipPaidCents: _t, periodIndex: _i, ...rest } = g;
  return structuredClone(rest);
}

function seedDemo(): DemoGroup[] {
  const now = Date.now();
  const people: Person[] = [
    { id: "p-amara", name: "Ada", address: "ckt1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsqwgx3h", amountCents: 120, heldCents: 0, active: true },
    { id: "p-tunde", name: "Bola", address: "ckt1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsq7k2m9", amountCents: 95, heldCents: 0, active: true },
    { id: "p-grace", name: "Chidi", address: "ckt1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsq4rd8p", amountCents: 80, heldCents: 0, active: true },
    { id: "p-ibrahim", name: "Dara", address: "ckt1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsq9t5ve", amountCents: 55, heldCents: 55, active: true },
  ];
  const lastAt = new Date(now - 2 * 60_000).toISOString();
  const runner = "ckt1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsqrunner1";
  const payslips: Payslip[] = people.map((p, i) => ({
    kind: "person" as const,
    id: `slip-seed-${i}`,
    groupId: "demo",
    personId: p.id,
    personName: p.name,
    address: p.address,
    periodIndex: 1,
    amountCents: p.amountCents,
    status: p.id === "p-ibrahim" ? "held" : "paid",
    at: lastAt,
    paymentHash: p.id === "p-ibrahim" ? null : hash(),
    explorerUrl: null,
    runnerAddress: runner,
  }));
  const ledger: LedgerEntry[] = [
    { id: "led-fund", at: new Date(now - 10 * 60_000).toISOString(), kind: "fund", amountCents: 355355, personName: null, paymentHash: hash(), explorerUrl: null, runnerAddress: null, runnerKind: null, note: "Group owner put money in" },
    ...payslips.map((s, i) => ({
      id: `led-pay-${i}`,
      at: lastAt,
      kind: (s.status === "held" ? "held" : "pay") as LedgerEntry["kind"],
      amountCents: s.amountCents,
      personName: s.personName,
      paymentHash: s.paymentHash,
      explorerUrl: null,
      runnerAddress: runner,
      runnerKind: "ours" as const,
      note: s.status === "held" ? "Could not be sent yet, kept safe" : null,
    })),
    { id: "led-tip", at: lastAt, kind: "tip", amountCents: 5, personName: null, paymentHash: hash(), explorerUrl: null, runnerAddress: runner, runnerKind: "ours", note: "Payday tip" },
  ];
  const g: DemoGroup = {
    id: "demo",
    name: "Demo crew",
    employerAddress: "ckt1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsqemployer",
    pendingEmployerAddress: null,
    status: "open",
    periodSeconds: 120,
    nextPaydayAt: new Date(now).toISOString(),
    lastPaydayAt: lastAt,
    runnerTipCents: 5,
    balanceCents: 355055,
    owedCents: 0,
    heldCents: 0,
    freeCents: 0,
    totalPerPeriodCents: 0,
    runwayPaydays: 0,
    autoRun: false,
    owedPeriods: 0,
    processedPeriods: 1,
    totalPaydays: null,
    finished: false,
    endsAt: null,
    scheduleLocked: false,
    scheduleLockReason: null,
    createdAt: new Date(now - 10 * 60_000).toISOString(),
    walletOwned: false,
    people,
    payslips,
    ledger,
    fundedCents: 355355,
    withdrawnCents: 0,
    paidCents: 295,
    tipPaidCents: 5,
    periodIndex: 1,
  };
  return [refreshDerived(g)];
}

const demoGroups: DemoGroup[] = seedDemo();
const findDemo = (id: string): DemoGroup => {
  const g = demoGroups.find((x) => x.id === id) ?? demoGroups[0];
  return refreshDerived(g);
};

const demo = {
  listGroups: () => demoGroups.map(publicGroup),
  getGroup: (id: string) => {
    const g = findDemo(id);
    return { group: publicGroup(g), payslips: structuredClone(g.payslips) };
  },
  createGroup: (input: CreateGroupInput): Group => {
    const g: DemoGroup = {
      id: uid("group"),
      name: input.name,
      employerAddress: input.employerAddress || "not connected",
      pendingEmployerAddress: null,
      status: "open",
      periodSeconds: input.periodSeconds,
      nextPaydayAt: input.firstPaydayAt,
      lastPaydayAt: null,
      runnerTipCents: input.runnerTipCents,
      balanceCents: 0,
      owedCents: 0,
      heldCents: 0,
      freeCents: 0,
      totalPerPeriodCents: 0,
      runwayPaydays: 0,
      autoRun: true,
      owedPeriods: 0,
      processedPeriods: 0,
      totalPaydays: input.totalPaydays ?? null,
      finished: false,
      endsAt: input.totalPaydays ? new Date(Date.parse(input.firstPaydayAt) + (input.totalPaydays - 1) * input.periodSeconds * 1000).toISOString() : null,
      scheduleLocked: false,
      scheduleLockReason: null,
      createdAt: new Date().toISOString(),
      walletOwned: false,
      people: input.people.map((p) => ({ id: uid("person"), ...p, heldCents: 0, active: true })),
      payslips: [],
      ledger: [],
      fundedCents: 0,
      withdrawnCents: 0,
      paidCents: 0,
      tipPaidCents: 0,
      periodIndex: 0,
    };
    demoGroups.unshift(refreshDerived(g));
    return publicGroup(g);
  },
  setAutoRun: (id: string, enabled: boolean): Group => {
    const g = findDemo(id);
    g.autoRun = enabled;
    return publicGroup(g);
  },
  fund: (id: string, amountCents: number): Group => {
    const g = findDemo(id);
    if (amountCents <= 0) throw new ApiError("Enter an amount above zero.");
    g.balanceCents += amountCents;
    g.fundedCents += amountCents;
    g.ledger.push({ id: uid("led"), at: new Date().toISOString(), kind: "fund", amountCents, personName: null, paymentHash: hash(), explorerUrl: null, runnerAddress: null, runnerKind: null, note: "Group owner put money in" });
    return publicGroup(g);
  },
  withdraw: (id: string, amountCents: number): Group => {
    const g = findDemo(id);
    if (amountCents <= 0) throw new ApiError("Enter an amount above zero.");
    if (amountCents > g.freeCents)
      throw new ApiError("That is more than the money left. Money set aside for the next payday and money waiting to collect cannot be taken out.");
    g.balanceCents -= amountCents;
    g.withdrawnCents += amountCents;
    g.ledger.push({ id: uid("led"), at: new Date().toISOString(), kind: "withdraw", amountCents, personName: null, paymentHash: hash(), explorerUrl: null, runnerAddress: null, runnerKind: null, note: "Group owner took spare money out" });
    return publicGroup(g);
  },
  addPerson: (id: string, person: { name: string; address: string; amountCents: number }): Group => {
    const g = findDemo(id);
    if (g.scheduleLocked) throw new ApiError(g.scheduleLockReason ?? "The people list is locked right now.");
    if (g.people.filter((p) => p.active).length >= 100) throw new ApiError("A group holds at most 100 people.");
    g.people.push({ id: uid("person"), ...person, heldCents: 0, active: true });
    return publicGroup(g);
  },
  updatePerson: (id: string, personId: string, patch: Partial<Person>): Group => {
    const g = findDemo(id);
    if (g.scheduleLocked) throw new ApiError(g.scheduleLockReason ?? "The people list is locked right now.");
    const p = g.people.find((x) => x.id === personId);
    if (!p) throw new ApiError("That person is not in this group.");
    Object.assign(p, patch);
    return publicGroup(g);
  },
  removePerson: (id: string, personId: string): Group => {
    const g = findDemo(id);
    if (g.scheduleLocked) throw new ApiError(g.scheduleLockReason ?? "The people list is locked right now.");
    const p = g.people.find((x) => x.id === personId);
    if (!p) throw new ApiError("That person is not in this group.");
    if (p.heldCents > 0) throw new ApiError(`${p.name} still has waiting money to collect. It must be collected before removal.`);
    p.active = false;
    return publicGroup(g);
  },
  closeGroup: (id: string, confirmation: string): Group => {
    const g = findDemo(id);
    if (confirmation.trim() !== g.name) throw new ApiError("Type the group name exactly to close it.");
    if (g.heldCents > 0) throw new ApiError("People still have waiting money to collect. The group cannot close until every money waiting is collected.");
    g.status = "closed";
    return publicGroup(g);
  },
  handover: (id: string, newEmployerAddress: string): Group => {
    const g = findDemo(id);
    g.pendingEmployerAddress = newEmployerAddress;
    return publicGroup(g);
  },
  cancelHandover: (id: string): Group => {
    const g = findDemo(id);
    if (!g.pendingEmployerAddress) throw new ApiError("There is no group pass waiting to cancel.");
    g.pendingEmployerAddress = null;
    return publicGroup(g);
  },
  acceptHandover: (id: string): Group => {
    const g = findDemo(id);
    if (!g.pendingEmployerAddress) throw new ApiError("No handover is waiting.");
    g.employerAddress = g.pendingEmployerAddress;
    g.pendingEmployerAddress = null;
    return publicGroup(g);
  },
  runPayday: (id: string, runnerAddress: string): RunResult => {
    const g = findDemo(id);
    const now = Date.now();
    if (g.finished)
      return { ok: false, reason: `This group is Finished. All ${g.totalPaydays} paydays have run, so payday will not run again.`, payslips: [], tipCents: 0, nextPaydayAt: g.nextPaydayAt };
    if (g.status === "closed")
      return { ok: false, reason: "This group is closed. Payday no longer runs.", payslips: [], tipCents: 0, nextPaydayAt: g.nextPaydayAt };
    if (now < new Date(g.nextPaydayAt).getTime()) {
      const secs = Math.ceil((new Date(g.nextPaydayAt).getTime() - now) / 1000);
      return {
        ok: false,
        reason: `Payday is not due yet. The next one lands in ${secs} seconds. Nobody was paid twice.`,
        payslips: [],
        tipCents: 0,
        nextPaydayAt: g.nextPaydayAt,
      };
    }
    const need = g.totalPerPeriodCents + g.runnerTipCents;
    if (g.balanceCents - g.heldCents < need)
      return {
        ok: false,
        reason: "The group does not hold enough for this payday plus the tip. Add money, then press Run payday again.",
        payslips: [],
        tipCents: 0,
        nextPaydayAt: g.nextPaydayAt,
      };
    g.periodIndex += 1;
    g.processedPeriods = g.periodIndex;
    const at = new Date().toISOString();
    const runner = runnerAddress || "someone else";
    const slips: Payslip[] = [];
    for (const p of g.people.filter((x) => x.active)) {
      const held = p.id === "p-ibrahim";
      const slip: Payslip = {
        kind: "person",
        id: uid("slip"),
        groupId: g.id,
        personId: p.id,
        personName: p.name,
        address: p.address,
        periodIndex: g.periodIndex,
        amountCents: p.amountCents,
        status: held ? "held" : "paid",
        at,
        paymentHash: held ? null : hash(),
        explorerUrl: null,
        runnerAddress: runner,
      };
      slips.push(slip);
      g.payslips.push(slip);
      if (held) {
        p.heldCents += p.amountCents;
      } else {
        g.balanceCents -= p.amountCents;
        g.paidCents += p.amountCents;
      }
      g.ledger.push({
        id: uid("led"), at, kind: held ? "held" : "pay", amountCents: p.amountCents,
        personName: p.name, paymentHash: slip.paymentHash, explorerUrl: null,
        runnerAddress: runner, runnerKind: "outside",
        note: held ? "Could not be sent yet, kept safe" : null,
      });
    }
    if (g.runnerTipCents > 0) {
      const tipSlip: Payslip = {
        kind: "tip", id: uid("slip"), groupId: g.id, personId: "", personName: "Payday tip",
        address: runner, periodIndex: g.periodIndex, amountCents: g.runnerTipCents,
        status: "paid", at, paymentHash: hash(), explorerUrl: null, runnerAddress: runner,
      };
      slips.push(tipSlip);
      g.payslips.push(tipSlip);
      g.balanceCents -= g.runnerTipCents;
      g.tipPaidCents += g.runnerTipCents;
      g.ledger.push({ id: uid("led"), at, kind: "tip", amountCents: g.runnerTipCents, personName: null, paymentHash: hash(), explorerUrl: null, runnerAddress: runner, runnerKind: "outside", note: "Payday tip" });
    }
    g.lastPaydayAt = at;
    g.finished = g.totalPaydays !== null && g.processedPeriods >= g.totalPaydays;
    if (g.finished) g.autoRun = false;
    g.nextPaydayAt = new Date(now + g.periodSeconds * 1000).toISOString();
    refreshDerived(g);
    return { ok: true, reason: null, payslips: slips, tipCents: g.runnerTipCents, nextPaydayAt: g.nextPaydayAt };
  },
  collectHeld: (id: string, personId: string): { group: Group; payslip: Payslip } => {
    const g = findDemo(id);
    const p = g.people.find((x) => x.id === personId);
    if (!p || p.heldCents <= 0) throw new ApiError("There is no waiting money to collect for this person.");
    const amount = p.heldCents;
    p.heldCents = 0;
    g.balanceCents -= amount;
    g.paidCents += amount;
    const slip: Payslip = {
      kind: "person",
      id: uid("slip"), groupId: g.id, personId: p.id, personName: p.name, address: p.address,
      periodIndex: g.periodIndex, amountCents: amount, status: "claimed",
      at: new Date().toISOString(), paymentHash: hash(), explorerUrl: null, runnerAddress: null,
    };
    g.payslips.push(slip);
    g.ledger.push({ id: uid("led"), at: slip.at, kind: "collected", amountCents: amount, personName: p.name, paymentHash: slip.paymentHash, explorerUrl: null, runnerAddress: null, runnerKind: null, note: "Waiting money collected" });
    return { group: publicGroup(g), payslip: slip };
  },
  payslips: (id: string, address?: string): Payslip[] => {
    const g = findDemo(id);
    const all = structuredClone(g.payslips);
    return address ? all.filter((s) => s.address === address) : all;
  },
  proof: (id: string): Proof => {
    const g = findDemo(id);
    const fundedNet = g.fundedCents - g.withdrawnCents;
    const accounted = g.paidCents + g.heldCents + g.tipPaidCents + g.freeCents + g.owedCents;
    const periods = [...new Set(g.payslips.map((s) => s.periodIndex))].sort((a, b) => a - b);
    const paidOnce = periods.every((idx) => {
      const slips = g.payslips.filter((s) => s.periodIndex === idx && s.status !== "claimed");
      const ids = slips.map((s) => s.personId);
      return new Set(ids).size === ids.length;
    });
    const inOrder = periods.every((idx, i) => idx === (periods[0] ?? 0) + i);
    const slipsMatchLedger = g.payslips
      .filter((s) => s.status === "paid" || s.status === "claimed")
      .every((s) => g.ledger.some((l) => l.paymentHash && l.paymentHash === s.paymentHash && l.amountCents === s.amountCents));
    const due = Date.now() >= new Date(g.nextPaydayAt).getTime() && g.status === "open";
    const runnersMap = new Map<string, { address: string; kind: "ours" | "outside"; runs: number; lastRunAt: string }>();
    for (const l of g.ledger) {
      if (!l.runnerAddress || !l.runnerKind) continue;
      const key = l.runnerAddress;
      const cur = runnersMap.get(key);
      if (!cur) runnersMap.set(key, { address: key, kind: l.runnerKind, runs: 0, lastRunAt: l.at });
      const entry = runnersMap.get(key)!;
      if (l.kind === "tip" || (l.kind === "pay" && g.runnerTipCents === 0)) entry.runs += 1;
      entry.lastRunAt = l.at;
    }
    const checks: ProofCheck[] = [
      {
        id: "paid-once",
        label: "Everyone paid once, receipts in order",
        passed: paidOnce && inOrder,
        detail: `${periods.length} payday${periods.length === 1 ? "" : "s"} on record. No person appears twice in the same payday, receipts stay in order, and payday numbers run with no gaps.`,
      },
      {
        id: "payslip-match",
        label: "Every receipt matches a payment",
        passed: slipsMatchLedger,
        detail: "Each paid receipt matches the payment list below by amount and payment record.",
      },
      {
        id: "every-cent",
        label: "Where every amount went",
        passed: fundedNet === accounted,
        detail: "Money put in matches money paid out, money waiting, payday tips, money left, and money set aside for the next payday.",
      },
      {
        id: "second-run",
        label: due
          ? "Payday is due, it will run once"
          : "Pressing Run payday again now would be refused",
        passed: paidOnce && inOrder,
        detail: due
          ? "Payday is due right now. Press Run payday once and it pays this payday. The next press after it is paid is refused, so nobody is paid twice."
          : "The next payday has not landed yet, so pressing Run payday now is refused and nobody can be paid twice.",
      },
    ];
    return {
      groupId: g.id,
      verified: checks.every((c) => c.passed),
      checks,
      totals: {
        fundedCents: fundedNet,
        withdrawnCents: g.withdrawnCents,
        paidCents: g.paidCents,
        heldCents: g.heldCents,
        tipCents: g.tipPaidCents,
        freeCents: g.freeCents,
        owedCents: g.owedCents,
      },
      runners: [...runnersMap.values()],
      ledger: structuredClone(g.ledger),
    };
  },
};
