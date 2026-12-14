// Core types. Money is always integer RUSD base units (8 decimals) as bigint.
// 1 RUSD = 100000000 base units. Never use floating point for money.

export const RUSD_DECIMALS = 8;
export const BASE_UNITS_PER_RUSD = 100_000_000n;
export const MAX_PEOPLE = 100;
export const MIN_PERIOD_SECONDS = 60;
export const MAX_PERIOD_SECONDS = 366 * 24 * 60 * 60;
export const MAX_RUNNER_TIP_BASE_UNITS = 10n * BASE_UNITS_PER_RUSD;

export interface Person {
  id: string;
  name: string;
  payeeLabel: string;
  payeeNodePubkey?: string;
  ckbAddress?: string;
  invoice?: string;
  amountBaseUnits: bigint;
}

export interface Group {
  id: string;
  name: string;
  employer: string;
  pendingEmployer?: string;
  people: Person[];
  periodSeconds: number;
  firstPaydayAt: number; // epoch milliseconds, period 0 is due at this time
  runnerTipBaseUnits: bigint;
  balanceBaseUnits: bigint;
  // Number of periods already taken by a run. This counter advances before
  // any payment in a run is attempted, so the same period cannot run twice.
  processedPeriods: number;
  closed: boolean;
  closedAt?: number;
  // Started period count frozen at close time. Future periods stop.
  maxPeriods?: number;
  createdAt: number;
}

export type PayslipStatus = "paid" | "held" | "claimed";

export interface Payslip {
  id: string;
  groupId: string;
  period: number;
  kind: "person" | "tip";
  personId?: string;
  personName: string;
  // Identity allowed to claim a held share: a node pubkey, a CKB address,
  // or for a held tip, the runner address string.
  claimableBy: string[];
  amountBaseUnits: bigint;
  status: PayslipStatus;
  paymentHash?: string;
  feeBaseUnits?: bigint;
  failureReason?: string;
  attempts: number;
  runner: string;
  timestamp: number;
  claimedAt?: number;
}

export interface RunRecord {
  id: string;
  groupId: string;
  period: number;
  runner: string;
  paidCount: number;
  heldCount: number;
  tipBaseUnits: bigint;
  tipStatus: "paid" | "held" | "none";
  timestamp: number;
}

export type LedgerKind =
  | "fund"
  | "withdraw"
  | "payment_paid"
  | "payment_held"
  | "payment_claimed"
  | "tip_paid"
  | "tip_held"
  | "tip_claimed";

export interface LedgerEntry {
  id: string;
  groupId: string;
  kind: LedgerKind;
  amountBaseUnits: bigint;
  // Who the money moved to or from, in plain terms.
  counterparty: string;
  period?: number;
  payslipId?: string;
  paymentHash?: string;
  timestamp: number;
  note: string;
}

export interface State {
  groups: Group[];
  payslips: Payslip[];
  runs: RunRecord[];
  ledger: LedgerEntry[];
}

export function emptyState(): State {
  return { groups: [], payslips: [], runs: [], ledger: [] };
}

export class DomainError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "DomainError";
    this.status = status;
  }
}
