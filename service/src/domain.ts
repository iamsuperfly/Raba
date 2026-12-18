// Raba payday rules. This module is pure domain logic: the clock and the
// payment rail are injected, so every rule can be tested without a node,
// a network, or waiting for real time.
//
// Plain rules enforced here:
// - A group holds 1 to 100 people, each paid a set amount per payday.
// - Payday runs automatically for your own groups: the service checks
//   due groups every few seconds and runs them, oldest waiting payday
//   first. Anyone can also run a due payday manually and earn the
//   payday tip. On an automatic run the tip goes to the Raba
//   auto-pay, labelled plainly. The demo group is the one exception:
//   auto-pay stays off, its 2 minute countdown lands and then waits
//   until someone presses Run payday. It never piles up more than
//   one due payday, and the next countdown starts when it is run.
// - Each person is paid exactly once per payday, in stored order.
//   Missed periods are paid oldest first, one payday per run call.
// - The period counter advances before any payment is attempted, so a
//   second press for the same payday is refused.
// - If paying one person fails, that share is held for that person to
//   collect later. Everyone else is still paid. Only that person can
//   collect it.
// - If the payday tip fails after people are paid, the tip is held for
//   the runner to collect. People are never paid twice to fix a tip.
// - Money owed for a started period cannot be withdrawn. Only free
//   balance can. Owed is unpaid started periods times (period total plus
//   tip), plus everything held. Free is balance minus owed, floor zero.
//   Runway is free divided by (period total plus tip), zero after close.
// - People can be added, changed or removed only when no started period
//   is unpaid. The last person cannot be removed. No duplicates, no zero
//   amounts. A CKB address can belong to one person in a group. A Fiber
//   node pubkey is a receiving endpoint, not a person, so one node may
//   receive for several named people (the hosted demo crew node does),
//   but the same name on the same node twice is a duplicate.
// - Closing stops future periods. Started paydays still run.
// - Employer handover is two steps: current starts, new accepts, and the
//   current employer can cancel before the new one accepts.
// - Anyone can fund a group. Only the employer withdraws money left.
import { randomUUID } from "node:crypto";
import type { PaymentRail, PayTarget } from "./rail.ts";
import type { Treasury } from "./treasury.ts";
import type { Store } from "./store.ts";
import {
  DEMO_GROUP_NAME,
  DEMO_KEPT_PAYSLIPS,
  DEMO_KEPT_RUNS,
  DEMO_PERIOD_SECONDS,
  DomainError,
  MAX_PEOPLE,
  MAX_PERIOD_SECONDS,
  MAX_RUNNER_TIP_BASE_UNITS,
  MAX_TOTAL_PAYDAYS,
  MIN_PERIOD_SECONDS,
  TEST_DOLLAR_TOPUP_TARGET_BASE_UNITS,
  SERVICE_RUNNER,
  TEST_DOLLAR_TOPUP_WINDOW_MS,
  type Group,
  type LedgerEntry,
  type LedgerKind,
  type Payslip,
  type Person,
  type RunRecord,
  type State,
  type WalletAccount,
} from "./types.ts";

export interface PersonInput {
  name: string;
  payeeLabel?: string;
  payeeNodePubkey?: string;
  ckbAddress?: string;
  invoice?: string;
  amountBaseUnits: bigint;
}

export interface CreateGroupInput {
  name?: string;
  employer: string;
  walletOwned?: boolean;
  autoRun?: boolean;
  // Only the service seed (loopback) may create the demo group.
  // User groups keep the 60 second floor.
  allowShortPeriod?: boolean;
  people: PersonInput[];
  periodSeconds: number;
  firstPaydayAt: number;
  runnerTipBaseUnits: bigint;
  totalPaydays?: number;
}

export interface GroupView {
  group: Group;
  periodTotalBaseUnits: bigint;
  startedPeriods: number;
  unpaidStartedPeriods: number;
  totalHeldBaseUnits: bigint;
  // When the oldest money waiting was written, so the bootstrap can
  // tell a payday mid-run (held for seconds) from held money stuck
  // for minutes with delivery broken.
  oldestHeldAt: number | undefined;
  owedBaseUnits: bigint;
  freeBaseUnits: bigint;
  runwayPeriods: bigint;
  nextPaydayAt: number | undefined;
  finished: boolean;
  endsAt: number | undefined;
}

export interface RunResult {
  run: RunRecord;
  payslips: Payslip[];
  view: GroupView;
}

export interface ProofData {
  view: GroupView;
  totals: {
    fundedBaseUnits: bigint;
    withdrawnBaseUnits: bigint;
    paidToPeopleBaseUnits: bigint;
    collectedBaseUnits: bigint;
    heldBaseUnits: bigint;
    tipsPaidBaseUnits: bigint;
    tipsHeldBaseUnits: bigint;
  };
  runs: (RunRecord & { ours: boolean })[];
  payslips: Payslip[];
  ledger: LedgerEntry[];
}

function clean(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function requireText(value: string | undefined, message: string): string {
  const cleaned = clean(value);
  if (!cleaned) throw new DomainError(message);
  return cleaned;
}

export class RabaService {
  private state: State;
  private rail: PaymentRail;
  private treasury: Treasury | undefined;
  private store: Store;
  private clock: () => number;
  private locks = new Map<string, Promise<unknown>>();

  constructor(options: {
    rail: PaymentRail;
    store: Store;
    clock?: () => number;
    treasury?: Treasury;
  }) {
    this.rail = options.rail;
    this.treasury = options.treasury;
    this.store = options.store;
    this.clock = options.clock ?? (() => Date.now());
    this.state = this.store.load();
    this.state.wallets ??= [];
    this.state.usedSignatures ??= [];
    // Migrate old wallet records and bound demo history on boot, so a
    // redeploy onto existing state starts from the approved shape.
    let migrated = false;
    for (const wallet of this.state.wallets) {
      if (this.migrateWallet(wallet)) migrated = true;
    }
    // Closed demo groups are reseed history. Drop them and their
    // records on boot so stored state stays small on the free host.
    // User and wallet groups are never touched here.
    const closedDemoIds = new Set(
      this.state.groups
        .filter((group) => group.closed && this.isDemoGroup(group))
        .map((group) => group.id),
    );
    if (closedDemoIds.size > 0) {
      this.state.groups = this.state.groups.filter((g) => !closedDemoIds.has(g.id));
      this.state.payslips = this.state.payslips.filter((x) => !closedDemoIds.has(x.groupId));
      this.state.runs = this.state.runs.filter((x) => !closedDemoIds.has(x.groupId));
      this.state.ledger = this.state.ledger.filter((x) => !closedDemoIds.has(x.groupId));
      migrated = true;
    }
    for (const group of this.state.groups) {
      if (this.isDemoGroup(group) && this.pruneDemoHistory(group)) migrated = true;
    }
    // Demo shape migration. The old demo paid itself every 5 seconds,
    // about 17,000 paydays a day, which starved the small hosted
    // instance until health checks timed out. The demo now counts
    // down 2 minutes with auto-pay off and waits for a person to
    // press Run payday. An old demo group keeps its balance, people
    // and receipts; only its timing changes. It opens due and ready
    // to run, exactly one payday due, no initial waiting and no
    // pile of owed paydays. User groups are never touched here.
    for (const group of this.state.groups) {
      if (!this.isDemoGroup(group) || group.closed) continue;
      if (group.periodSeconds !== DEMO_PERIOD_SECONDS) {
        group.periodSeconds = DEMO_PERIOD_SECONDS;
        group.firstPaydayAt =
          this.clock() -
          group.processedPeriods * DEMO_PERIOD_SECONDS * 1000;
        migrated = true;
      }
      if (group.autoRun !== false) {
        group.autoRun = false;
        migrated = true;
      }
    }
    if (migrated) this.save();
  }

  signatureUsed(hash: string): boolean {
    return this.state.usedSignatures.includes(hash);
  }

  markSignatureUsed(hash: string): void {
    this.state.usedSignatures.push(hash);
    this.save();
  }

  // Old records used the manual flow names. Move them onto the
  // refill names once, keeping the same 24 hour window and totals,
  // so a wallet refilled yesterday is not refilled again today.
  private migrateWallet(wallet: WalletAccount): boolean {
    let changed = false;
    if (wallet.totalToppedUpBaseUnits === undefined) {
      wallet.totalToppedUpBaseUnits = wallet.totalClaimedBaseUnits ?? 0n;
      changed = true;
    }
    if (wallet.lastTopUpAt === undefined && wallet.lastClaimAt !== undefined) {
      wallet.lastTopUpAt = wallet.lastClaimAt;
      changed = true;
    }
    if (!Array.isArray(wallet.topUps)) {
      wallet.topUps = wallet.claims ?? [];
      changed = true;
    }
    if (wallet.totalClaimedBaseUnits !== undefined) {
      delete wallet.totalClaimedBaseUnits;
      changed = true;
    }
    if (wallet.lastClaimAt !== undefined) {
      delete wallet.lastClaimAt;
      changed = true;
    }
    if (wallet.claims !== undefined) {
      delete wallet.claims;
      changed = true;
    }
    return changed;
  }

  walletAccount(address: string): WalletAccount {
    let wallet = this.state.wallets.find((item) => item.address === address);
    if (!wallet) {
      wallet = {
        address,
        balanceBaseUnits: 0n,
        totalToppedUpBaseUnits: 0n,
        topUps: [],
      };
      this.state.wallets.push(wallet);
    }
    this.migrateWallet(wallet);
    return wallet;
  }

  // Committed TUSD derived from group funding records: every fund entry
  // by the group employer, minus withdrawals back to that employer.
  // This repairs wallets whose stored spent ledger missed a funding
  // (for example a group created before walletOwned was recorded).
  private committedOf(address: string): bigint | undefined {
    let committed = 0n;
    let seen = false;
    for (const entry of this.state.ledger) {
      if (entry.counterparty !== address) continue;
      const group = this.state.groups.find((g) => g.id === entry.groupId);
      if (!group || group.employer !== address) continue;
      if (entry.kind === "fund") { committed += entry.amountBaseUnits; seen = true; }
      if (entry.kind === "withdraw") { committed -= entry.amountBaseUnits; seen = true; }
    }
    return seen ? (committed > 0n ? committed : 0n) : undefined;
  }

  private spentOf(wallet: WalletAccount | undefined): bigint {
    if (!wallet) return 0n;
    const committed = this.committedOf(wallet.address);
    if (committed !== undefined) return committed;
    if (wallet.spentBaseUnits !== undefined) return wallet.spentBaseUnits;
    // Migrate legacy mirrored credit: refilled minus available was spent.
    const spent = (wallet.totalToppedUpBaseUnits ?? 0n) - wallet.balanceBaseUnits;
    return spent > 0n ? spent : 0n;
  }

  async walletView(address: string) {
    const wallet = this.state.wallets.find((item) => item.address === address);
    if (wallet) this.migrateWallet(wallet);
    const spentBaseUnits = this.spentOf(wallet);
    // Balance truth is in your wallet. Without a treasury (plain local run)
    // fall back to the legacy stored credit so local demos still work.
    const onChainBaseUnits = this.treasury
      ? await this.treasury.balanceOf(address)
      : (wallet?.balanceBaseUnits ?? 0n) + spentBaseUnits;
    const now = this.clock();
    const nextTopUpAt =
      wallet?.lastTopUpAt !== undefined
        ? wallet.lastTopUpAt + TEST_DOLLAR_TOPUP_WINDOW_MS
        : undefined;
    const balanceBaseUnits =
      onChainBaseUnits > spentBaseUnits ? onChainBaseUnits - spentBaseUnits : 0n;
    return {
      address,
      // Ready to use own groups: in your wallet balance minus spent.
      // This available figure is what the daily refill refills.
      balanceBaseUnits,
      onChainBaseUnits,
      spentBaseUnits,
      totalToppedUpBaseUnits: wallet?.totalToppedUpBaseUnits ?? 0n,
      lastTopUpAt: wallet?.lastTopUpAt,
      nextTopUpAt,
      topUpDue: nextTopUpAt === undefined || now >= nextTopUpAt,
      topUpTargetBaseUnits: TEST_DOLLAR_TOPUP_TARGET_BASE_UNITS,
      topUps: wallet?.topUps ?? [],
    };
  }

  // Automatic test money. Called by the web app when a test wallet is
  // created or opened, and when an existing wallet connects or opens.
  // No signature to receive. At most once every 24 hours per wallet,
  // it sends only the difference needed to bring the available
  // balance back to 10001 test TUSD. A wallet already at or above
  // the target gets nothing and its next due time is recorded.
  // Idempotent: a repeat call inside the window sends nothing.
  async autoTopUp(address: string) {
    const who = requireText(address, "Connect your wallet first.");
    if (!who.startsWith("ckt1")) {
      throw new DomainError("That wallet address does not look right for this test version.", 400);
    }
    return this.withLock(`wallet:${who}`, async () => {
      const wallet = this.walletAccount(who);
      const now = this.clock();
      const before = await this.walletView(who);
      if (!before.topUpDue) {
        return { wallet: before, toppedUpBaseUnits: 0n, txHash: null as string | null };
      }
      if (!this.treasury) {
        throw new DomainError("Test money refill is not ready yet.", 503);
      }
      const shortfall =
        TEST_DOLLAR_TOPUP_TARGET_BASE_UNITS > before.balanceBaseUnits
          ? TEST_DOLLAR_TOPUP_TARGET_BASE_UNITS - before.balanceBaseUnits
          : 0n;
      if (shortfall === 0n) {
        // Already at or above target, including a wallet funded
        // before records existed. Send nothing, start the window.
        wallet.spentBaseUnits = before.spentBaseUnits;
        wallet.lastTopUpAt = now;
        if (wallet.totalToppedUpBaseUnits < TEST_DOLLAR_TOPUP_TARGET_BASE_UNITS) {
          wallet.totalToppedUpBaseUnits = TEST_DOLLAR_TOPUP_TARGET_BASE_UNITS;
        }
        this.save();
        return { wallet: await this.walletView(who), toppedUpBaseUnits: 0n, txHash: null as string | null };
      }
      let txHash: string;
      try {
        ({ txHash } = await this.treasury.send(
          who,
          shortfall,
          "Raba test TUSD refill",
        ));
      } catch (error) {
        if (error instanceof DomainError) throw error;
        throw new DomainError(
          "The test TUSD refill could not be sent yet. Open the wallet again to retry.",
          503,
        );
      }
      wallet.spentBaseUnits = before.spentBaseUnits;
      wallet.totalToppedUpBaseUnits += shortfall;
      wallet.lastTopUpAt = now;
      wallet.topUps.push({ txHash, amountBaseUnits: shortfall, timestamp: now });
      this.save();
      return { wallet: await this.walletView(who), toppedUpBaseUnits: shortfall, txHash };
    });
  }

  isWalletGroup(groupId: string): boolean {
    const group = this.findGroup(groupId);
    if (group.walletOwned) return true;
    return this.state.ledger.some(
      (entry) => entry.groupId === groupId && entry.kind === "fund" && entry.counterparty === group.employer,
    );
  }

  myGroups(address: string): GroupView[] {
    return this.state.groups
      .filter((group) => group.employer === address)
      .map((group) => this.view(group));
  }

  heldFor(address: string): Payslip[] {
    return this.state.payslips.filter(
      (slip) => slip.status === "held" && slip.claimableBy.includes(address),
    );
  }

  // One queue per group. Run payday, collect, withdraw and schedule changes
  // for the same group never overlap, so a double click or two callers at
  // once cannot pay a period twice.
  private withLock<T>(groupId: string, work: () => Promise<T>): Promise<T> {
    const prior = this.locks.get(groupId) ?? Promise.resolve();
    const next = prior.then(work, work);
    this.locks.set(
      groupId,
      next.catch(() => undefined),
    );
    return next;
  }

  isDemoGroup(group: Group): boolean {
    return group.name === DEMO_GROUP_NAME && !group.walletOwned;
  }

  // Bound demo history. However often people run the demo, stored
  // state must stay small. Keep the last
  // DEMO_KEPT_PAYSLIPS finished payslips, the last
  // DEMO_KEPT_PAYSLIPS waiting payslips and DEMO_KEPT_RUNS runs in
  // full, and total older payslips into one aggregate ledger entry
  // per kind, so proof totals still add up to the cent. Held demo
  // shares must be bounded too: a restart with the channel not yet
  // open once wrote money waiting to collect faster than they could ever be
  // collected, bloating stored state until the hosted instance
  // died on every boot. Demo held money is test money owed to a
  // node that no longer exists after a restart, and the bootstrap
  // reseeds a fresh demo when a full payday of held money is stuck
  // for minutes, never for money waiting to collect seconds old mid-payday. User
  // groups are never pruned.
  private pruneDemoHistory(group: Group): boolean {
    if (!this.isDemoGroup(group)) return false;
    let changed = false;
    const slips = this.state.payslips
      .filter((slip) => slip.groupId === group.id)
      .sort((a, b) => a.period - b.period || a.timestamp - b.timestamp);
    const pruneIds = new Set<string>();
    for (const status of ["held", "finished"] as const) {
      const bucket =
        status === "held"
          ? slips.filter((slip) => slip.status === "held")
          : slips.filter((slip) => slip.status !== "held");
      const excess = bucket.length - DEMO_KEPT_PAYSLIPS;
      if (excess > 0) {
        for (const slip of bucket.slice(0, excess)) pruneIds.add(slip.id);
      }
    }
    // Fund entries also grow with refills. Keep the last five in
    // full and total older ones the same way.
    const fundEntries = this.state.ledger.filter(
      (entry) =>
        entry.groupId === group.id &&
        entry.kind === "fund" &&
        !entry.id.startsWith("demo-archive:"),
    );
    const fundExcess = fundEntries.length - 5;
    const pruneEntryIds = new Set<string>();
    if (fundExcess > 0) {
      for (const entry of fundEntries.slice(0, fundExcess)) {
        pruneEntryIds.add(entry.id);
      }
    }
    if (pruneIds.size > 0 || pruneEntryIds.size > 0) {
      const totals = new Map<LedgerKind, bigint>();
      const keptLedger: LedgerEntry[] = [];
      for (const entry of this.state.ledger) {
        const pruned =
          entry.groupId === group.id &&
          ((entry.payslipId !== undefined && pruneIds.has(entry.payslipId)) ||
            pruneEntryIds.has(entry.id));
        if (pruned) {
          totals.set(entry.kind, (totals.get(entry.kind) ?? 0n) + entry.amountBaseUnits);
        } else {
          keptLedger.push(entry);
        }
      }
      for (const [kind, amount] of totals) {
        const archiveId = `demo-archive:${group.id}:${kind}`;
        const existing = keptLedger.find((entry) => entry.id === archiveId);
        if (existing) {
          existing.amountBaseUnits += amount;
          existing.timestamp = this.clock();
        } else {
          keptLedger.push({
            id: archiveId,
            groupId: group.id,
            kind,
            amountBaseUnits: amount,
            counterparty: "Demo crew",
            timestamp: this.clock(),
            note: `Earlier demo paydays added together. The last ${DEMO_KEPT_PAYSLIPS} receipts are kept in full.`,
          });
        }
      }
      this.state.ledger = keptLedger;
      if (pruneIds.size > 0) {
        this.state.payslips = this.state.payslips.filter(
          (slip) => !pruneIds.has(slip.id),
        );
      }
      changed = true;
    }
    const runs = this.state.runs
      .filter((run) => run.groupId === group.id)
      .sort((a, b) => a.period - b.period || a.timestamp - b.timestamp);
    if (runs.length > DEMO_KEPT_RUNS) {
      const drop = new Set(runs.slice(0, runs.length - DEMO_KEPT_RUNS).map((run) => run.id));
      this.state.runs = this.state.runs.filter((run) => !drop.has(run.id));
      changed = true;
    }
    return changed;
  }

  private save(): void {
    // No pruning here. Pruning every group on every save made each
    // demo payday scan all stored history several times, starving
    // health checks on the free host. Demo history is pruned once
    // per demo run and on boot instead.
    this.store.save(this.state);
  }

  async flushPersistence(force = false): Promise<void> {
    await this.store.flush(force);
  }

  private findGroup(groupId: string): Group {
    const group = this.state.groups.find((item) => item.id === groupId);
    if (!group) throw new DomainError("That payday group was not found.", 404);
    return group;
  }

  private requireEmployer(group: Group, employer: string | undefined): void {
    if (!employer || employer.trim() !== group.employer) {
      throw new DomainError("Only the group owner can do that.", 403);
    }
  }

  private ledger(
    group: Group,
    kind: LedgerKind,
    amountBaseUnits: bigint,
    counterparty: string,
    note: string,
    extra: Partial<LedgerEntry> = {},
  ): void {
    this.state.ledger.push({
      id: randomUUID(),
      groupId: group.id,
      kind,
      amountBaseUnits,
      counterparty,
      timestamp: this.clock(),
      note,
      ...extra,
    });
  }

  // ---- schedule maths ----

  startedPeriods(group: Group, now = this.clock()): number {
    let started: number;
    if (now < group.firstPaydayAt) {
      started = 0;
    } else {
      started =
        Math.floor((now - group.firstPaydayAt) / (group.periodSeconds * 1000)) +
        1;
    }
    if (group.closed && group.maxPeriods !== undefined) {
      started = Math.min(started, group.maxPeriods);
    }
    if (group.totalPaydays !== undefined) {
      started = Math.min(started, group.totalPaydays);
    }
    return started;
  }

  periodTotal(group: Group): bigint {
    return group.people.reduce(
      (sum, person) => sum + person.amountBaseUnits,
      0n,
    );
  }

  totalHeld(groupId: string): bigint {
    return this.state.payslips
      .filter((slip) => slip.groupId === groupId && slip.status === "held")
      .reduce((sum, slip) => sum + slip.amountBaseUnits, 0n);
  }

  finished(group: Group): boolean {
    return group.totalPaydays !== undefined && group.processedPeriods >= group.totalPaydays;
  }

  endsAt(group: Group): number | undefined {
    return group.totalPaydays === undefined
      ? undefined
      : group.firstPaydayAt + (group.totalPaydays - 1) * group.periodSeconds * 1000;
  }

  view(group: Group, now = this.clock()): GroupView {
    const periodTotalBaseUnits = this.periodTotal(group);
    const demo = this.isDemoGroup(group) && !group.closed;
    // The demo waits when due. However long it waits, only one
    // payday is ever due: no owed pile, and the money set aside and
    // runway figures stay sane. Your own groups keep full catch-up,
    // every missed payday owed oldest first.
    const unpaidStartedPeriods = demo
      ? Math.min(
          1,
          Math.max(0, this.startedPeriods(group, now) - group.processedPeriods),
        )
      : Math.max(0, this.startedPeriods(group, now) - group.processedPeriods);
    const startedPeriods = demo
      ? group.processedPeriods + unpaidStartedPeriods
      : this.startedPeriods(group, now);
    const totalHeldBaseUnits = this.totalHeld(group.id);
    const heldTimestamps = this.state.payslips
      .filter((slip) => slip.groupId === group.id && slip.status === "held")
      .map((slip) => slip.timestamp);
    const oldestHeldAt = heldTimestamps.length
      ? Math.min(...heldTimestamps)
      : undefined;
    const owedBaseUnits =
      BigInt(unpaidStartedPeriods) *
        (periodTotalBaseUnits + group.runnerTipBaseUnits) +
      totalHeldBaseUnits;
    const freeBaseUnits =
      group.balanceBaseUnits > owedBaseUnits
        ? group.balanceBaseUnits - owedBaseUnits
        : 0n;
    const perPeriod = periodTotalBaseUnits + group.runnerTipBaseUnits;
    const finished = this.finished(group);
    const remainingPaydays = group.totalPaydays === undefined
      ? undefined
      : Math.max(0, group.totalPaydays - Math.max(startedPeriods, group.processedPeriods));
    const runwayByMoney = perPeriod === 0n ? 0n : freeBaseUnits / perPeriod;
    const runwayPeriods = group.closed || finished
      ? 0n
      : remainingPaydays === undefined
        ? runwayByMoney
        : runwayByMoney < BigInt(remainingPaydays) ? runwayByMoney : BigInt(remainingPaydays);
    const nextPaydayAt = group.closed || finished
      ? undefined
      : demo && unpaidStartedPeriods > 0
        ? // Due and waiting: the time it fell due, in the past, so
          // the page shows Due now instead of counting toward a
          // second payday nobody owes yet.
          group.firstPaydayAt +
          group.processedPeriods * group.periodSeconds * 1000
        : group.firstPaydayAt +
          Math.max(startedPeriods, group.processedPeriods) *
            group.periodSeconds *
            1000;
    return {
      group,
      periodTotalBaseUnits,
      startedPeriods,
      unpaidStartedPeriods,
      totalHeldBaseUnits,
      oldestHeldAt,
      owedBaseUnits,
      freeBaseUnits,
      runwayPeriods,
      nextPaydayAt,
      finished,
      endsAt: this.endsAt(group),
    };
  }

  // ---- validation ----

  private validatePersonInput(input: PersonInput): Person {
    const name = requireText(input.name, "Each person needs a name.");
    const payeeNodePubkey = clean(input.payeeNodePubkey);
    const ckbAddress = clean(input.ckbAddress);
    const invoice = clean(input.invoice);
    if (!payeeNodePubkey && !ckbAddress && !invoice) {
      throw new DomainError(
        `Add a Fiber node address or a CKB testnet address for ${name}.`,
      );
    }
    if (typeof input.amountBaseUnits !== "bigint" || input.amountBaseUnits <= 0n) {
      throw new DomainError(`The amount for ${name} must be more than zero.`);
    }
    return {
      id: randomUUID(),
      name,
      payeeLabel: clean(input.payeeLabel) ?? name,
      payeeNodePubkey,
      ckbAddress,
      invoice,
      amountBaseUnits: input.amountBaseUnits,
    };
  }

  private checkDuplicates(people: Person[]): void {
    const seen = new Map<string, string>();
    for (const person of people) {
      const identities = [
        person.payeeNodePubkey
          ? `pubkey:${person.payeeNodePubkey.toLowerCase()}:${person.name.toLowerCase()}`
          : "",
        person.ckbAddress ? `ckb:${person.ckbAddress.toLowerCase()}` : "",
      ].filter(Boolean);
      for (const identity of identities) {
        const other = seen.get(identity);
        if (other) {
          throw new DomainError(
            `${person.name} is already in this group as ${other}. Each person can be added once.`,
          );
        }
        seen.set(identity, person.name);
      }
    }
  }

  private validateSchedule(input: CreateGroupInput): void {
    if (!Array.isArray(input.people) || input.people.length === 0) {
      throw new DomainError("Add at least one person to the group.");
    }
    if (input.people.length > MAX_PEOPLE) {
      throw new DomainError(
        `A group can hold at most ${MAX_PEOPLE} people.`,
      );
    }
    const minPeriod = input.allowShortPeriod
      ? DEMO_PERIOD_SECONDS
      : MIN_PERIOD_SECONDS;
    if (
      !Number.isInteger(input.periodSeconds) ||
      input.periodSeconds < minPeriod
    ) {
      throw new DomainError(
        `Payday must be at least ${minPeriod} seconds apart.`,
      );
    }
    if (input.periodSeconds > MAX_PERIOD_SECONDS) {
      throw new DomainError("Payday can be at most 366 days apart.");
    }
    if (!Number.isFinite(input.firstPaydayAt) || input.firstPaydayAt <= 0) {
      throw new DomainError("Set a first payday time.");
    }
    if (
      typeof input.runnerTipBaseUnits !== "bigint" ||
      input.runnerTipBaseUnits < 0n
    ) {
      throw new DomainError("The payday tip cannot be below zero.");
    }
    if (input.runnerTipBaseUnits > MAX_RUNNER_TIP_BASE_UNITS) {
      throw new DomainError("The payday tip can be at most 10 RUSD.");
    }
    if (
      input.totalPaydays !== undefined &&
      (!Number.isInteger(input.totalPaydays) || input.totalPaydays < 1 || input.totalPaydays > MAX_TOTAL_PAYDAYS)
    ) {
      throw new DomainError(`Stop after must be between 1 and ${MAX_TOTAL_PAYDAYS} paydays, or left blank.`);
    }
  }

  // ---- groups ----

  createGroup(input: CreateGroupInput): GroupView {
    const employer = requireText(
      input.employer,
      "Add the group owner wallet address.",
    );
    this.validateSchedule(input);
    const people = input.people.map((person) =>
      this.validatePersonInput(person),
    );
    this.checkDuplicates(people);
    const group: Group = {
      id: randomUUID(),
      name: clean(input.name) ?? "Payday group",
      employer,
      people,
      periodSeconds: input.periodSeconds,
      firstPaydayAt: input.firstPaydayAt,
      runnerTipBaseUnits: input.runnerTipBaseUnits,
      balanceBaseUnits: 0n,
      processedPeriods: 0,
      totalPaydays: input.totalPaydays,
      closed: false,
      createdAt: this.clock(),
      walletOwned: Boolean(input.walletOwned),
      // The seeded demo never pays itself. Your own group starts
      // with auto-pay on unless you turn it off.
      autoRun:
        clean(input.name) === DEMO_GROUP_NAME && !input.walletOwned
          ? false
          : input.autoRun !== false,
    };
    this.state.groups.push(group);
    this.save();
    return this.view(group);
  }

  getGroup(groupId: string): GroupView {
    return this.view(this.findGroup(groupId));
  }

  listGroups(): GroupView[] {
    return this.state.groups.map((group) => this.view(group));
  }

  // Anyone can fund. This credits the group balance. In this demo build
  // the funding payment itself happens outside the service (the funder
  // pays the service wallet on Fiber), and this call records the credit.
  // A production build must match the credit to a settled incoming
  // payment before it counts. See README.md.
  async fund(
    groupId: string,
    from: string,
    amountBaseUnits: bigint,
  ): Promise<GroupView> {
    return this.withLock(groupId, async () => {
      const group = this.findGroup(groupId);
      const funder = requireText(from, "Add who is funding this group.");
      if (typeof amountBaseUnits !== "bigint" || amountBaseUnits <= 0n) {
        throw new DomainError("The amount to add must be more than zero.");
      }
      const walletFunding =
        group.walletOwned ||
        (funder === group.employer && funder.startsWith("ckt1") && group.name !== "Demo crew");
      if (walletFunding) {
        group.walletOwned = true;
        if (funder !== group.employer) {
          throw new DomainError("Only the group owner can add money from their wallet.", 403);
        }
        const wallet = this.walletAccount(funder);
        const view = await this.walletView(funder);
        if (view.balanceBaseUnits < amountBaseUnits) {
          throw new DomainError(
            "Your wallet balance, minus TUSD already put into groups, is below that amount. Your wallet is refilled to 10001 test TUSD automatically once a day, or add a smaller amount.",
            409,
          );
        }
        wallet.spentBaseUnits = view.spentBaseUnits + amountBaseUnits;
      }
      group.balanceBaseUnits += amountBaseUnits;
      this.ledger(group, "fund", amountBaseUnits, funder, "Money added to the group.");
      this.save();
      return this.view(group);
    });
  }

  async withdraw(
    groupId: string,
    employer: string,
    amountBaseUnits: bigint,
  ): Promise<GroupView> {
    return this.withLock(groupId, async () => {
      const group = this.findGroup(groupId);
      this.requireEmployer(group, employer);
      if (typeof amountBaseUnits !== "bigint" || amountBaseUnits <= 0n) {
        throw new DomainError("The amount to take out must be more than zero.");
      }
      const view = this.view(group);
      if (amountBaseUnits > view.freeBaseUnits) {
        throw new DomainError(
          "That is more than the spare money. Money set aside for a due payday and money waiting to collect cannot be taken out.",
          409,
        );
      }
      const result =
        group.walletOwned && this.treasury
          ? await this.treasuryPay(group.employer, amountBaseUnits, `Raba withdrawal from ${group.name}`)
          : await this.safePay({
              to: targetForAddress(group.employer),
              amountBaseUnits,
              description: `Raba withdrawal from ${group.name}`,
              idempotencyKey: `withdraw:${group.id}:${randomUUID()}`,
            });
      if (!result.ok) {
        throw new DomainError(
          `The withdrawal could not be sent. ${result.reason}`,
          409,
        );
      }
      group.balanceBaseUnits -= amountBaseUnits;
      this.ledger(
        group,
        "withdraw",
        amountBaseUnits,
        group.employer,
        "Spare money taken out by the group owner.",
        { paymentHash: result.paymentHash },
      );
      this.save();
      return this.view(group);
    });
  }

  // ---- people ----

  private requireScheduleOpen(group: Group): void {
    if (group.closed) {
      throw new DomainError(
        "This group is closed, so its people cannot be changed.",
        409,
      );
    }
    if (this.view(group).unpaidStartedPeriods > 0) {
      throw new DomainError(
        "A payday has started and is not paid yet. Run payday first, then change people.",
        409,
      );
    }
  }

  async addPerson(
    groupId: string,
    employer: string,
    input: PersonInput,
  ): Promise<GroupView> {
    return this.withLock(groupId, async () => {
      const group = this.findGroup(groupId);
      this.requireEmployer(group, employer);
      this.requireScheduleOpen(group);
      if (group.people.length >= MAX_PEOPLE) {
        throw new DomainError(`A group can hold at most ${MAX_PEOPLE} people.`);
      }
      const person = this.validatePersonInput(input);
      this.checkDuplicates([...group.people, person]);
      group.people.push(person);
      this.save();
      return this.view(group);
    });
  }

  async updatePerson(
    groupId: string,
    employer: string,
    personId: string,
    patch: Partial<PersonInput>,
  ): Promise<GroupView> {
    return this.withLock(groupId, async () => {
      const group = this.findGroup(groupId);
      this.requireEmployer(group, employer);
      this.requireScheduleOpen(group);
      const index = group.people.findIndex((person) => person.id === personId);
      const existing = group.people[index];
      if (!existing) throw new DomainError("That person was not found.", 404);
      const updated = this.validatePersonInput({
        name: patch.name ?? existing.name,
        payeeLabel: patch.payeeLabel ?? existing.payeeLabel,
        payeeNodePubkey: patch.payeeNodePubkey ?? existing.payeeNodePubkey,
        ckbAddress: patch.ckbAddress ?? existing.ckbAddress,
        invoice: patch.invoice ?? existing.invoice,
        amountBaseUnits: patch.amountBaseUnits ?? existing.amountBaseUnits,
      });
      updated.id = existing.id;
      const next = [...group.people];
      next[index] = updated;
      this.checkDuplicates(next);
      group.people = next;
      this.save();
      return this.view(group);
    });
  }

  async removePerson(
    groupId: string,
    employer: string,
    personId: string,
  ): Promise<GroupView> {
    return this.withLock(groupId, async () => {
      const group = this.findGroup(groupId);
      this.requireEmployer(group, employer);
      this.requireScheduleOpen(group);
      if (group.people.length <= 1) {
        throw new DomainError("The last person in a group cannot be removed.");
      }
      const index = group.people.findIndex((person) => person.id === personId);
      if (index < 0) throw new DomainError("That person was not found.", 404);
      group.people.splice(index, 1);
      this.save();
      return this.view(group);
    });
  }

  // ---- close and handover ----

  async close(groupId: string, employer: string): Promise<GroupView> {
    return this.withLock(groupId, async () => {
      const group = this.findGroup(groupId);
      this.requireEmployer(group, employer);
      if (!group.closed) {
        group.maxPeriods = this.startedPeriods(group);
        group.closed = true;
        group.closedAt = this.clock();
        this.save();
      }
      return this.view(group);
    });
  }

  async startHandover(
    groupId: string,
    employer: string,
    newEmployer: string,
  ): Promise<GroupView> {
    return this.withLock(groupId, async () => {
      const group = this.findGroup(groupId);
      this.requireEmployer(group, employer);
      const next = requireText(
        newEmployer,
        "Add the new owner wallet address.",
      );
      if (next === group.employer) {
        throw new DomainError("That wallet already owns the group.");
      }
      if (group.pendingEmployer) {
        throw new DomainError(
          "Passing this group on is already waiting. Cancel it before starting another.",
          409,
        );
      }
      group.pendingEmployer = next;
      this.save();
      return this.view(group);
    });
  }

  async cancelHandover(
    groupId: string,
    employer: string,
  ): Promise<GroupView> {
    return this.withLock(groupId, async () => {
      const group = this.findGroup(groupId);
      this.requireEmployer(group, employer);
      if (!group.pendingEmployer) {
        throw new DomainError("There is no group pass waiting to cancel.", 409);
      }
      group.pendingEmployer = undefined;
      this.save();
      return this.view(group);
    });
  }

  async acceptHandover(
    groupId: string,
    newEmployer: string,
  ): Promise<GroupView> {
    return this.withLock(groupId, async () => {
      const group = this.findGroup(groupId);
      if (!group.pendingEmployer) {
        throw new DomainError("There is no group pass waiting to accept.", 409);
      }
      if (!newEmployer || newEmployer.trim() !== group.pendingEmployer) {
        throw new DomainError(
          "Only the named new owner can accept this group.",
          403,
        );
      }
      group.employer = group.pendingEmployer;
      group.pendingEmployer = undefined;
      this.save();
      return this.view(group);
    });
  }

  autoRunEnabled(group: Group): boolean {
    return group.autoRun !== false && !this.finished(group);
  }

  async setAutoRun(
    groupId: string,
    employer: string,
    enabled: boolean,
  ): Promise<GroupView> {
    return this.withLock(groupId, async () => {
      const group = this.findGroup(groupId);
      this.requireEmployer(group, employer);
      if (enabled && this.finished(group)) {
        throw new DomainError("This group is Finished. Auto-pay stays off after the last payday.", 409);
      }
      if (this.isDemoGroup(group) && enabled) {
        throw new DomainError(
          "Auto-pay stays off for the demo. Press Run payday yourself when it is due.",
          409,
        );
      }
      group.autoRun = Boolean(enabled);
      this.save();
      return this.view(group);
    });
  }

  // ---- payday ----

  // A rail that throws is treated the same as a rail that says no: the
  // share is held, never lost and never paid twice.
  private async safePay(request: Parameters<PaymentRail["pay"]>[0]) {
    try {
      return await this.rail.pay(request);
    } catch {
      return {
        ok: false as const,
        reason: "The payment could not be sent.",
      };
    }
  }

  private async treasuryPay(address: string, amountBaseUnits: bigint, description: string) {
    try {
      const { txHash } = await (this.treasury as Treasury).send(address, amountBaseUnits, description);
      return { ok: true as const, paymentHash: txHash, feeBaseUnits: 0n };
    } catch (error) {
      return {
        ok: false as const,
        reason: error instanceof Error ? error.message : "The in your wallet payment could not be sent.",
      };
    }
  }

  private async payout(group: Group, slip: Payslip, target: { nodePubkey?: string; ckbAddress?: string; invoice?: string }, description: string, idempotencyKey: string) {
    const address = target.ckbAddress;
    if (address === SERVICE_RUNNER) {
      return { ok: true as const, paymentHash: undefined, feeBaseUnits: 0n };
    }
    if (address && address.startsWith("ckt1") && this.treasury && (group.walletOwned || slip.kind === "tip" || slip.claimableBy.includes(address))) {
      return this.treasuryPay(address, slip.amountBaseUnits, description);
    }
    return this.safePay({
      to: { label: slip.personName, nodePubkey: target.nodePubkey, ckbAddress: target.ckbAddress, invoice: target.invoice },
      amountBaseUnits: slip.amountBaseUnits,
      description,
      idempotencyKey,
    });
  }

  async payHeld(groupId: string, employer: string): Promise<Payslip[]> {
    return this.withLock(groupId, async () => {
      const group = this.findGroup(groupId);
      this.requireEmployer(group, employer);
      const held = this.state.payslips
        .filter((slip) => slip.groupId === groupId && slip.status === "held")
        .sort((a, b) => a.period - b.period || a.timestamp - b.timestamp);
      const paid: Payslip[] = [];
      for (const slip of held) {
        const person = group.people.find((item) => item.id === slip.personId);
        const target = slip.kind === "tip"
          ? { ckbAddress: slip.claimableBy[0] }
          : { nodePubkey: person?.payeeNodePubkey, ckbAddress: person?.ckbAddress, invoice: person?.invoice };
        slip.attempts += 1;
        const result = await this.payout(group, slip, target, `Raba waiting money, ${group.name}, payday ${slip.period + 1}`, `${slip.id}:pay-held:${slip.attempts}`);
        if (!result.ok) {
          slip.failureReason = result.reason;
          this.save();
          continue;
        }
        slip.status = "claimed";
        slip.paymentHash = result.paymentHash;
        slip.feeBaseUnits = result.feeBaseUnits;
        slip.failureReason = undefined;
        slip.claimedAt = this.clock();
        group.balanceBaseUnits -= slip.amountBaseUnits;
        this.ledger(group, slip.kind === "tip" ? "tip_claimed" : "payment_claimed", slip.amountBaseUnits, slip.personName, `Waiting money for payday ${slip.period + 1} sent after the group was topped up.`, { period: slip.period, payslipId: slip.id, paymentHash: result.paymentHash });
        paid.push(slip);
        this.save();
      }
      return paid;
    });
  }

  async runPayday(groupId: string, runner: string, options: { auto?: boolean } = {}): Promise<RunResult> {
    return this.withLock(groupId, async () => {
      const group = this.findGroup(groupId);
      const runnerAddress = requireText(
        runner,
        "Add your wallet address to earn the payday tip.",
      );
      const view = this.view(group);
      if (view.finished) {
        throw new DomainError(
          `This group is Finished. All ${group.totalPaydays} paydays have run, so payday will not run again. Spare money left can be taken out by the group owner.`,
          409,
        );
      }
      if (view.unpaidStartedPeriods === 0) {
        if (group.closed) {
          throw new DomainError(
            "This group is closed and every started payday has been paid.",
            409,
          );
        }
        if (group.processedPeriods > 0 && view.startedPeriods > 0) {
          throw new DomainError(
            "This payday has already been paid. The next payday is not due yet.",
            409,
          );
        }
        throw new DomainError("No payday is due yet.", 409);
      }
      const period = group.processedPeriods; // oldest unpaid period first
      const needed = view.periodTotalBaseUnits + group.runnerTipBaseUnits;
      const available = group.balanceBaseUnits - view.totalHeldBaseUnits;
      const insufficient = available < needed;

      // Advance the counter, write a waiting payslip for every person and
      // for the tip, and save, all before any payment is attempted.
      // From here this period can never be run again, and if the process
      // dies mid run every unpaid share is already held for its owner
      // instead of looking like money left.
      group.processedPeriods = period + 1;
      if (this.isDemoGroup(group) && !group.closed) {
        // The next demo countdown starts from this press, not from
        // whenever slow payments finish. Resetting only at the end
        // left the page showing Due now with paid receipts while
        // the tip was still settling. Stale periods are skipped,
        // so a second press is refused and one payday is due at a time.
        group.firstPaydayAt =
          this.clock() +
          group.periodSeconds * 1000 -
          group.processedPeriods * group.periodSeconds * 1000;
      }
      const payslips: Payslip[] = group.people.map((person) => ({
        id: randomUUID(),
        groupId: group.id,
        period,
        kind: "person" as const,
        personId: person.id,
        personName: person.name,
        claimableBy: [person.payeeNodePubkey, person.ckbAddress].filter(
          (value): value is string => Boolean(value),
        ),
        amountBaseUnits: person.amountBaseUnits,
        status: "held" as const,
        failureReason: "Payday started. This money is waiting until it can be sent.",
        attempts: 0,
        runner: runnerAddress,
        timestamp: this.clock(),
      }));
      let tipSlip: Payslip | undefined;
      if (group.runnerTipBaseUnits > 0n) {
        tipSlip = {
          id: randomUUID(),
          groupId: group.id,
          period,
          kind: "tip",
          personName: runnerAddress,
          claimableBy: [runnerAddress],
          amountBaseUnits: group.runnerTipBaseUnits,
          status: "held",
          failureReason: "Payday started. This tip is waiting until it can be sent.",
          attempts: 0,
          runner: runnerAddress,
          timestamp: this.clock(),
        };
        payslips.push(tipSlip);
      }
      this.state.payslips.push(...payslips);
      this.save();

      let paidCount = 0;
      let heldCount = 0;
      // Wallet groups: whole payday in ONE treasury transaction,
      // every person (and a wallet runner tip) as outputs, so all
      // land together. Before, each person waited a full on-chain
      // confirmation in a serial queue, about a minute apart.
      // Counter and held payslips already saved above, so exactly
      // once holds even if this batch fails: shares stay held.
      let batchHash: string | undefined;
      let batchFailed: string | undefined;
      let batchIncludesTip = false;
      const batchEligible =
        !this.isDemoGroup(group) && !insufficient && group.walletOwned &&
        this.treasury?.sendMany &&
        group.people.every((person) => person.ckbAddress?.startsWith("ckt1"));
      if (batchEligible) {
        const payments = group.people.map((person) => ({
          address: person.ckbAddress as string,
          amountBaseUnits: person.amountBaseUnits,
        }));
        if (tipSlip && runnerAddress.startsWith("ckt1")) {
          payments.push({ address: runnerAddress, amountBaseUnits: group.runnerTipBaseUnits });
          batchIncludesTip = true;
        }
        try {
          const sent = await (this.treasury as Treasury).sendMany!(
            payments,
            `Raba payday, ${group.name}, period ${period + 1}`,
          );
          batchHash = sent.txHash;
        } catch (error) {
          batchFailed = error instanceof Error ? error.message : "The payday payment could not be sent.";
          batchIncludesTip = false;
        }
      }
      // People are paid in stored order, one at a time, over the
      // one demo channel for the demo group. Payslip order never
      // changes.
      const payPerson = async (index: number, person: Person) => {
        const slip = payslips[index] as Payslip;
        slip.attempts += 1;
        const result = insufficient
          ? { ok: false as const, reason: "The group balance does not cover this payday yet. This share is waiting safely. The owner adds money, then waiting money is sent oldest first. Raba never takes money from your wallet by itself." }
          : batchHash
            ? { ok: true as const, paymentHash: batchHash, feeBaseUnits: 0n }
            : batchFailed
              ? { ok: false as const, reason: batchFailed }
              : await this.payout(group, slip, { nodePubkey: person.payeeNodePubkey, ckbAddress: person.ckbAddress, invoice: person.invoice }, `Raba payday, ${group.name}, period ${period + 1}`, `${group.id}:${period}:${person.id}`);
        slip.timestamp = this.clock();
        if (result.ok) {
          paidCount += 1;
          slip.status = "paid";
          slip.paymentHash = result.paymentHash;
          slip.feeBaseUnits = result.feeBaseUnits;
          slip.failureReason = undefined;
          group.balanceBaseUnits -= person.amountBaseUnits;
          this.ledger(
            group,
            "payment_paid",
            person.amountBaseUnits,
            person.name,
            `Payday ${period + 1} paid.`,
            { period, payslipId: slip.id, paymentHash: result.paymentHash },
          );
        } else {
          heldCount += 1;
          slip.failureReason = result.reason;
          this.ledger(
            group,
            "payment_held",
            person.amountBaseUnits,
            person.name,
            `Payday ${period + 1} money waiting for ${person.name} to collect.`,
            { period, payslipId: slip.id },
          );
        }
        this.save();
      };
      if (this.isDemoGroup(group)) {
        // Sequential over the one demo channel. Parallel payments
        // to the same receiver caused channel acknowledgement
        // contention and retries that slowed every payday.
        for (const [index, person] of group.people.entries()) {
          await payPerson(index, person);
        }
      } else {
        // Wallet groups pay in parallel (batch above already landed
        // together; rail payments have no shared channel here).
        // Payslip order is stored order, never completion order.
        await Promise.all(group.people.map((person, index) => payPerson(index, person)));
      }

      // Payday tip last. A wallet runner is paid test money to their
      // wallet, on the demo group too, so pressing Run payday really
      // earns the tip. A node runner is paid over Fiber. If it fails,
      // it stays held for the runner to collect. People are not paid
      // again to fix a tip.
      let tipStatus: RunRecord["tipStatus"] = "none";
      if (tipSlip) {
        tipSlip.attempts += 1;
        const tipResult = batchIncludesTip && batchHash
          ? { ok: true as const, paymentHash: batchHash, feeBaseUnits: 0n }
          : insufficient
          ? { ok: false as const, reason: "The group balance does not cover this payday yet. This tip is waiting safely until the owner adds money." }
          : runnerAddress === SERVICE_RUNNER
            ? { ok: true as const, paymentHash: undefined, feeBaseUnits: 0n }
            : runnerAddress.startsWith("ckt1") && this.treasury
            ? await this.treasuryPay(runnerAddress, group.runnerTipBaseUnits, `Raba payday tip, ${group.name}, period ${period + 1}`)
            : await this.safePay({
                to: targetForAddress(runnerAddress),
                amountBaseUnits: group.runnerTipBaseUnits,
                description: `Raba payday tip, ${group.name}, period ${period + 1}`,
                idempotencyKey: `${group.id}:${period}:tip`,
              });
        tipSlip.timestamp = this.clock();
        tipStatus = tipResult.ok ? "paid" : "held";
        if (tipResult.ok) {
          tipSlip.status = "paid";
          tipSlip.paymentHash = tipResult.paymentHash;
          tipSlip.feeBaseUnits = tipResult.feeBaseUnits;
          tipSlip.failureReason = undefined;
          group.balanceBaseUnits -= group.runnerTipBaseUnits;
          this.ledger(
            group,
            "tip_paid",
            group.runnerTipBaseUnits,
            runnerAddress,
            runnerAddress === SERVICE_RUNNER
              ? `Payday tip for payday ${period + 1} paid to Raba auto-pay.`
              : `Payday tip for payday ${period + 1} paid.`,
            {
              period,
              payslipId: tipSlip.id,
              paymentHash: tipResult.paymentHash,
            },
          );
        } else {
          tipSlip.failureReason = tipResult.reason;
          this.ledger(
            group,
            "tip_held",
            group.runnerTipBaseUnits,
            runnerAddress,
            `Payday tip for payday ${period + 1} waiting to collect.`,
            { period, payslipId: tipSlip.id },
          );
        }
      }

      const run: RunRecord = {
        id: randomUUID(),
        groupId: group.id,
        period,
        runner: runnerAddress,
        paidCount,
        heldCount,
        tipBaseUnits: group.runnerTipBaseUnits,
        tipStatus,
        auto: Boolean(options.auto),
        timestamp: this.clock(),
      };
      this.state.runs.push(run);
      if (this.isDemoGroup(group) && !group.closed) {
        this.pruneDemoHistory(group);
      }
      this.save();
      return { run, payslips, view: this.view(group) };
    });
  }

  // Auto-pay runner. Called every few seconds by the server. Runs
  // every due group with auto-pay on, oldest waiting payday first,
  // exactly once through the same runPayday rules as a manual run.
  // Missed periods catch up oldest first. Insufficient balance
  // becomes waiting safely, never an auto debit from any wallet.
  // Caps per group and per call keep one tick bounded; the next
  // tick continues the catch-up. The demo group is never run here:
  // auto-pay stays off for the demo and it waits for a person.
  async autoRunDue(maxRuns = 10): Promise<RunResult[]> {
    const results: RunResult[] = [];
    for (const group of [...this.state.groups]) {
      // A closed demo group is history. Its unpaid started periods
      // must not keep generating money waiting to collect after a reseed.
      if (this.isDemoGroup(group)) continue;
      let groupRuns = 0;
      while (results.length < maxRuns && groupRuns < 5) {
        groupRuns += 1;
        const current = this.state.groups.find((item) => item.id === group.id);
        if (!current || !this.autoRunEnabled(current)) break;
        if (this.view(current).unpaidStartedPeriods === 0) break;
        try {
          results.push(
            await this.runPayday(current.id, SERVICE_RUNNER, { auto: true }),
          );
        } catch {
          break;
        }
      }
      if (results.length >= maxRuns) break;
    }
    return results;
  }

  async collectHeld(
    groupId: string,
    payslipId: string,
    collector: string,
    target?: { nodePubkey?: string; ckbAddress?: string; invoice?: string },
  ): Promise<Payslip> {
    return this.withLock(groupId, async () => {
      const group = this.findGroup(groupId);
      const slip = this.state.payslips.find(
        (item) => item.id === payslipId && item.groupId === groupId,
      );
      if (!slip) throw new DomainError("That receipt was not found.", 404);
      if (slip.status === "claimed") {
        throw new DomainError("This money has already been collected.", 409);
      }
      if (slip.status === "paid") {
        throw new DomainError("This money was already paid.", 409);
      }
      const who = requireText(collector, "Add who is collecting this share.");
      if (!slip.claimableBy.includes(who)) {
        throw new DomainError(
          slip.kind === "tip"
            ? "Only the person who earned this tip can collect it."
            : "Only the person this share belongs to can collect it.",
          403,
        );
      }
      slip.attempts += 1;
      const result = await this.payout(
        group,
        slip,
        {
          nodePubkey: target?.nodePubkey ?? guessPubkey(who),
          ckbAddress: target?.ckbAddress ?? who,
          invoice: target?.invoice,
        },
        `Raba money waiting, ${group.name}, period ${slip.period + 1}`,
        `${slip.id}:collect:${slip.attempts}`,
      );
      if (!result.ok) {
        slip.failureReason = result.reason;
        this.save();
        throw new DomainError(
          `That share could not be sent yet. ${result.reason} The share stays held.`,
          409,
        );
      }
      slip.status = "claimed";
      slip.paymentHash = result.paymentHash;
      slip.feeBaseUnits = result.feeBaseUnits;
      slip.failureReason = undefined;
      slip.claimedAt = this.clock();
      group.balanceBaseUnits -= slip.amountBaseUnits;
      this.ledger(
        group,
        slip.kind === "tip" ? "tip_claimed" : "payment_claimed",
        slip.amountBaseUnits,
        slip.personName,
        `Waiting money for payday ${slip.period + 1} collected.`,
        { period: slip.period, payslipId: slip.id, paymentHash: result.paymentHash },
      );
      this.save();
      return slip;
    });
  }

  // ---- reads ----

  payslips(groupId: string): Payslip[] {
    const group = this.findGroup(groupId);
    const order = new Map(group.people.map((person, i) => [person.id, i]));
    // Deterministic reading order: latest payday first, people in group
    // order inside it, payday tip last. Payment timestamps differ per
    // person, so time order alone dumps mixed periods on the page.
    return this.state.payslips
      .filter((slip) => slip.groupId === groupId)
      .sort((a, b) => {
        if (b.period !== a.period) return b.period - a.period;
        const rank = (slip: Payslip) =>
          slip.kind === "tip" ? Number.MAX_SAFE_INTEGER : (order.get(slip.personId ?? "") ?? order.size);
        return rank(a) - rank(b) || a.timestamp - b.timestamp;
      });
  }

  isOurs(group: Group, runner: string): boolean {
    if (runner === SERVICE_RUNNER) return true;
    if (runner === group.employer) return true;
    return group.people.some(
      (person) =>
        runner === person.payeeNodePubkey ||
        runner === person.ckbAddress ||
        runner === person.payeeLabel,
    );
  }

  proof(groupId: string): ProofData {
    const group = this.findGroup(groupId);
    const ledger = this.state.ledger
      .filter((entry) => entry.groupId === groupId)
      .sort((a, b) => (b.period ?? -1) - (a.period ?? -1) || b.timestamp - a.timestamp);
    const sum = (kinds: LedgerKind[]) =>
      ledger
        .filter((entry) => kinds.includes(entry.kind))
        .reduce((total, entry) => total + entry.amountBaseUnits, 0n);
    const slips = this.payslips(groupId);
    // A payday that ran while a deploy was switching instances can
    // lose its run record and tip ledger line to the other instance
    // saving older whole state, while its receipts survive. The
    // receipts are the record: rebuild the missing run and waiting
    // lines from them for this view, so Check the payments does not
    // say Does not match for a payday that paid correctly.
    for (const slip of slips) {
      if (slip.status !== "held") continue;
      if (ledger.some((entry) => entry.payslipId === slip.id)) continue;
      ledger.push({
        id: `proof-waiting:${slip.id}`,
        groupId,
        kind: slip.kind === "tip" ? "tip_held" : "payment_held",
        amountBaseUnits: slip.amountBaseUnits,
        counterparty: slip.personName,
        period: slip.period,
        payslipId: slip.id,
        timestamp: slip.timestamp,
        note: `Payday ${slip.period + 1} money waiting to collect.`,
      });
    }
    const runs = this.state.runs.filter((run) => run.groupId === groupId);
    for (const period of [...new Set(slips.map((slip) => slip.period))]) {
      if (runs.some((run) => run.period === period)) continue;
      const periodSlips = slips.filter((slip) => slip.period === period);
      const people = periodSlips.filter((slip) => slip.kind === "person");
      const tip = periodSlips.find((slip) => slip.kind === "tip");
      runs.push({
        id: `proof-run:${groupId}:${period}`,
        groupId,
        period,
        runner: periodSlips[0]?.runner ?? "someone else",
        paidCount: people.filter((slip) => slip.status !== "held").length,
        heldCount: people.filter((slip) => slip.status === "held").length,
        tipBaseUnits: tip?.amountBaseUnits ?? 0n,
        tipStatus: tip ? (tip.status === "held" ? "held" : "paid") : "none",
        auto: false,
        timestamp: Math.max(...periodSlips.map((slip) => slip.timestamp)),
      });
    }
    runs.sort((a, b) => a.period - b.period);
    return {
      view: this.view(group),
      totals: {
        fundedBaseUnits: sum(["fund"]),
        withdrawnBaseUnits: sum(["withdraw"]),
        paidToPeopleBaseUnits: sum(["payment_paid"]),
        collectedBaseUnits: sum(["payment_claimed"]),
        heldBaseUnits: slips
          .filter((slip) => slip.status === "held" && slip.kind === "person")
          .reduce((total, slip) => total + slip.amountBaseUnits, 0n),
        tipsPaidBaseUnits: sum(["tip_paid", "tip_claimed"]),
        tipsHeldBaseUnits: slips
          .filter((slip) => slip.status === "held" && slip.kind === "tip")
          .reduce((total, slip) => total + slip.amountBaseUnits, 0n),
      },
      runs: runs.map((run) => ({ ...run, ours: this.isOurs(group, run.runner) })),
      payslips: slips,
      ledger,
    };
  }
}

// A runner or employer is named by one address string. If it looks like a
// compressed secp256k1 pubkey (33 bytes, hex, 02 or 03 prefix) it can
// receive a keysend payment. Otherwise it is carried as a CKB address,
// and the Fiber rail will say plainly that it cannot pay it directly.
export function guessPubkey(address: string): string | undefined {
  const value = address.trim().replace(/^0x/, "");
  return /^(02|03)[0-9a-fA-F]{64}$/.test(value) ? value : undefined;
}

export function targetForAddress(address: string): PayTarget {
  const pubkey = guessPubkey(address);
  return pubkey
    ? { label: address, nodePubkey: pubkey, ckbAddress: address }
    : { label: address, ckbAddress: address };
}
