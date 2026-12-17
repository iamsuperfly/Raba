// Core types. Money is always integer RUSD base units (8 decimals) as bigint.
// 1 RUSD = 100000000 base units. Never use floating point for money.

export const RUSD_DECIMALS = 8;
export const BASE_UNITS_PER_RUSD = 100_000_000n;
export const MAX_PEOPLE = 100;
export const MAX_TOTAL_PAYDAYS = 10000;
export const MIN_PERIOD_SECONDS = 60;
export const MAX_PERIOD_SECONDS = 366 * 24 * 60 * 60;
export const MAX_RUNNER_TIP_BASE_UNITS = 10n * BASE_UNITS_PER_RUSD;
// Test wallets and connected wallets are refilled automatically to
// this available balance, at most once every 24 hours. There is no
// button and no approval needed to receive test money.
export const TEST_DOLLAR_TOPUP_TARGET_BASE_UNITS = 10001n * BASE_UNITS_PER_RUSD;
export const TEST_DOLLAR_TOPUP_WINDOW_MS = 24 * 60 * 60 * 1000;
// The hosted demo group counts down 2 minutes, then waits. Auto-pay
// stays off for the demo, so payday only happens when someone presses
// Run payday. User groups keep the 60 second floor above and auto-pay
// on by default.
export const DEMO_PERIOD_SECONDS = 120;
export const DEMO_GROUP_NAME = "Demo crew";
// Demo history kept in full. Older demo payslips are totalled into
// aggregate ledger entries so proof totals still add up exactly,
// while stored state stays bounded however often people run it.
export const DEMO_KEPT_PAYSLIPS = 50;
export const DEMO_KEPT_RUNS = 10;
// Runner identity for auto-pays. Plain label, not a wallet address:
// the tip on an auto-pay goes to the Raba auto-pay and is
// recorded as paid to the service, never held for a visitor to collect.
export const SERVICE_RUNNER = "Raba auto-pay";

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
  // any payment in a run is attempted, so the same payday cannot run twice.
  processedPeriods: number;
  // Optional stop count chosen at creation. After this many paydays
  // the group is Finished: auto-pay stops, manual run is refused,
  // and spare money left can be taken out by the owner.
  totalPaydays?: number;
  closed: boolean;
  closedAt?: number;
  // Started period count frozen at close time. Future periods stop.
  maxPeriods?: number;
  createdAt: number;
  walletOwned?: boolean;
  // Automatic payday. Undefined means on, so groups created before
  // auto-pay existed also run themselves. Employer can pause it.
  autoRun?: boolean;
}

export type PayslipStatus = "paid" | "held" | "claimed";

export interface Payslip {
  id: string;
  groupId: string;
  period: number;
  kind: "person" | "tip";
  personId?: string;
  personName: string;
  // Identity allowed to collect a money waiting: a node pubkey, a CKB address,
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
  // True when the service auto-pay ran this payday. Manual runs by
  // anyone stay possible and earn the tip for that runner.
  auto?: boolean;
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

export interface WalletTopUp {
  txHash: string;
  amountBaseUnits: bigint;
  timestamp: number;
}

export interface WalletAccount {
  address: string;
  // Legacy mirrored credit from before in your wallet balance reads. New code
  // derives available funding from the live in your wallet TUSD balance minus
  // spentBaseUnits, so a redeploy cannot erase a refill that is in your wallet.
  balanceBaseUnits: bigint;
  // Test TUSD already committed to own groups. The coins stay in the
  // wallet in this test build, so this ledger stops the same in your wallet
  // balance being counted twice. Stated plainly in the app and docs.
  spentBaseUnits?: bigint;
  totalToppedUpBaseUnits: bigint;
  lastTopUpAt?: number;
  topUps: WalletTopUp[];
  // Legacy names from the old manual flow, migrated on first read so
  // existing records keep their 24 hour window and totals.
  totalClaimedBaseUnits?: bigint;
  lastClaimAt?: number;
  claims?: WalletTopUp[];
}

export interface State {
  groups: Group[];
  payslips: Payslip[];
  runs: RunRecord[];
  ledger: LedgerEntry[];
  wallets: WalletAccount[];
  usedSignatures: string[];
}

export function emptyState(): State {
  return { groups: [], payslips: [], runs: [], ledger: [], wallets: [], usedSignatures: [] };
}

// Old stored records used the earlier auto-pay label and wording.
// Rename them on load so receipts and payment history read plainly
// after the rename, with no change to amounts or payment records.
export function normalizeStateLabels(state: State): State {
  const oldLabel = "Raba service runner";
  const clean = (value: string): string =>
    value
      .replaceAll(oldLabel, SERVICE_RUNNER)
      .replaceAll("service runner", "auto-pay")
      .replaceAll("Runner tip", "Payday tip")
      .replaceAll("runner tip", "payday tip")
      .replaceAll("held for the runner to collect", "waiting to collect")
      .replaceAll("held for", "waiting for")
      .replaceAll("Money left withdrawn by the employer.", "Spare money taken out by the group owner.")
      .replaceAll("Group funded.", "Money added to the group.");
  for (const slip of state.payslips ?? []) {
    slip.personName = clean(slip.personName);
    slip.runner = clean(slip.runner);
    slip.claimableBy = (slip.claimableBy ?? []).map(clean);
    if (slip.failureReason) slip.failureReason = clean(slip.failureReason);
  }
  for (const run of state.runs ?? []) run.runner = clean(run.runner);
  for (const entry of state.ledger ?? []) {
    entry.counterparty = clean(entry.counterparty);
    entry.note = clean(entry.note);
  }
  state.wallets ??= [];
  state.usedSignatures ??= [];
  return state;
}

export class DomainError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "DomainError";
    this.status = status;
  }
}
