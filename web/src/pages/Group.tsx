import React from "react";
import { api, type Group as GroupT, type Payslip } from "../api";
import {
  Countdown, Field, GhostButton, GroupFacts, Notice, PayslipPeriods, PrimaryButton, Stamp, go, inputCls,
} from "../components/ui";
import { ASSET, dateTime, parseRUSD, periodLabel, rusd, shortAddress } from "../lib";
import { useWallet } from "../wallet";

export default function GroupPage({ id }: { id: string }) {
  const wallet = useWallet();
  const [group, setGroup] = React.useState<GroupT | null>(null);
  const [payslips, setPayslips] = React.useState<Payslip[]>([]);
  const [message, setMessage] = React.useState<{ kind: "good" | "plain"; text: string } | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [slipTab, setSlipTab] = React.useState<"all" | "mine">("all");
  const [justRan, setJustRan] = React.useState(false);

  const [fundAmt, setFundAmt] = React.useState("");
  const [withdrawAmt, setWithdrawAmt] = React.useState("");
  const [newPerson, setNewPerson] = React.useState({ name: "", address: "", amount: "" });
  const [editing, setEditing] = React.useState<string | null>(null);
  const [editForm, setEditForm] = React.useState({ name: "", address: "", amount: "" });
  const [closeText, setCloseText] = React.useState("");
  const [handoverTo, setHandoverTo] = React.useState("");

  const load = React.useCallback(async () => {
    const detail = await api.getGroup(id);
    setGroup(detail.group);
    setPayslips(detail.payslips);
  }, [id]);

  React.useEffect(() => {
    load().catch(() => setMessage({ kind: "plain", text: "This group could not be loaded." }));
    const timer = setInterval(
      () => void load().catch(() => undefined),
      group?.name === "Demo crew" || (group?.periodSeconds ?? 99) <= 10 ? 1_000 : 10_000,
    );
    return () => clearInterval(timer);
    // Poll faster only for the 5 second demo group.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load, group?.name]);

  const act = async (fn: () => Promise<string>) => {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const text = await fn();
      setMessage({ kind: "good", text });
      await load();
    } catch (e) {
      setMessage({ kind: "plain", text: e instanceof Error ? e.message : "That did not work." });
    } finally {
      setBusy(false);
    }
  };

  if (!group)
    return (
      <main className="mx-auto max-w-[1240px] px-4 py-20 text-center">
        <p className="font-mono text-sm text-pine-ink/60">Loading group...</p>
        {message && <div className="mx-auto mt-4 max-w-md"><Notice kind={message.kind}>{message.text}</Notice></div>}
      </main>
    );

  const actor = wallet.address ?? "";
  const isEmployer = !!wallet.address && wallet.address === group.employerAddress;
  // Due means a started payday is unpaid. The countdown ticks
  // toward the next boundary and never sticks on due.
  const due = group.owedPeriods > 0 && group.status === "open";
  const mySlips = wallet.address ? payslips.filter((s) => s.address === wallet.address) : [];
  const shownSlips = slipTab === "mine" ? mySlips : payslips;

  const run = () =>
    act(async () => {
      const r = await api.runPayday(group.id, actor);
      if (!r.ok) throw new Error(r.reason ?? "Payday could not run.");
      setJustRan(true);
      const paid = r.payslips.filter((s) => s.status === "paid").length;
      const held = r.payslips.filter((s) => s.status === "held").length;
      return `Payday ran. ${paid} paid${held ? `, ${held} held safe to collect` : ""}. Runner tip ${rusd(r.tipCents)} ${ASSET}. A second run now will be refused.`;
    });

  return (
    <main>
      <section className="mx-auto max-w-[1240px] px-3 pt-3 sm:px-4 sm:pt-4">
        <div className="border-2 border-pine-ink bg-pine px-4 py-5 text-cream shadow-[6px_6px_0_#02120b] sm:px-7 sm:py-7 sm:shadow-[8px_8px_0_#02120b]">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] font-bold uppercase tracking-[0.2em] text-cream/70">
                <span className="live-dot inline-block h-2 w-2 rounded-none bg-cream" />
                {periodLabel(group.periodSeconds)} · employer{" "}
                <span className="font-mono normal-case tracking-normal" title={group.employerAddress}>
                  {shortAddress(group.employerAddress)}
                </span>
              </p>
              <h1 className="mt-1.5 font-display text-4xl font-black uppercase leading-none tracking-tight sm:mt-2 sm:text-6xl">{group.name}</h1>
            </div>
            <Stamp tone="cream">{group.status === "open" ? "Open" : "Closed"}</Stamp>
          </div>

          <div className="mt-5 grid gap-5 sm:mt-8 sm:gap-8 lg:grid-cols-[1.2fr_1fr] lg:items-end">
            <div>
              <p className="text-[12px] font-bold uppercase tracking-[0.2em] text-cream/70">
                {group.status === "closed" ? "Payday no longer runs" : due && group.autoRun ? "Paying now, next payday in" : due ? "Payday is due, next payday in" : "Next payday in"}
              </p>
              {group.status === "open" ? (
                <Countdown targetIso={group.nextPaydayAt} periodSeconds={group.periodSeconds} big />
              ) : (
                <p className="font-display text-5xl font-black uppercase">Closed</p>
              )}
              <p className="mt-2 text-sm text-cream/75">
                {group.status === "open" && <>Next payday: {new Date(group.nextPaydayAt).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" })}. </>}
                {group.lastPaydayAt && <>Last payday: {dateTime(group.lastPaydayAt)}. </>}
                Auto-run {group.autoRun ? "on, pays itself" : "off, manual only"}.
                {group.owedPeriods > 0 && <> {group.owedPeriods} period{group.owedPeriods === 1 ? "" : "s"} owed.</>}
              </p>
            </div>
            <div className="flex flex-col gap-5 lg:items-end">
              <dl className="grid w-full grid-cols-2 gap-4 sm:flex sm:w-auto sm:gap-10 lg:text-right">
                <div>
                  <dt className="text-[12px] font-bold uppercase tracking-[0.2em] text-cream/70">Free balance covers</dt>
                  <dd className="whitespace-nowrap font-display text-[21px] font-black uppercase leading-tight sm:text-4xl">{group.runwayPaydays.toLocaleString()} paydays</dd>
                </div>
                <div>
                  <dt className="text-[12px] font-bold uppercase tracking-[0.2em] text-cream/70">Per payday</dt>
                  <dd className="whitespace-nowrap font-display text-[21px] font-black uppercase leading-tight sm:text-4xl">{rusd(group.totalPerPeriodCents)} <span className="text-base sm:text-lg">{ASSET}</span></dd>
                </div>
              </dl>
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center lg:justify-end">
              <button
                onClick={run}
                disabled={busy || group.status === "closed" || !due}
                className="press rounded-none bg-cream px-8 py-3.5 text-base font-black text-pine shadow-[4px_4px_0_#02120b] hover:bg-cream-3 disabled:opacity-50"
              >
                {busy ? "Working..." : due ? "Run payday" : "Not due yet"}
              </button>
              <p className="max-w-[240px] text-sm leading-snug text-cream/75">
                {group.autoRun
                  ? `Auto-run pays itself, tip ${rusd(group.runnerTipCents)} ${ASSET} to the Raba service runner. Manual run earns you the tip.`
                  : `Auto-run off. Runner tip ${rusd(group.runnerTipCents)} ${ASSET} goes to whoever runs it manually.`}
              </p>
              </div>
            </div>
          </div>
          {message && (
            <div className="mt-6">
              <Notice kind={message.kind}>{message.text}</Notice>
            </div>
          )}
        </div>
      </section>

      <div className="mx-auto max-w-[1240px] space-y-12 px-4 py-10 lg:py-8">
        <GroupFacts group={group} />

        <section aria-labelledby="people-h">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <h2 id="people-h" className="font-display text-3xl font-black uppercase tracking-tight text-pine-ink sm:text-4xl">
              People
            </h2>
            <p className="text-sm text-pine-ink/65">
              Paid in this order, {rusd(group.totalPerPeriodCents)} {ASSET} in total per payday.
            </p>
          </div>
          {group.scheduleLocked && group.scheduleLockReason && (
            <div className="mt-4">
              <Notice kind="plain">
                <strong>The people list is locked right now.</strong> {group.scheduleLockReason}
              </Notice>
            </div>
          )}
          <ul className="mt-5 divide-y divide-pine/15 border-y border-pine-ink">
            {group.people.filter((p) => p.active).map((p, i) => (
              <li key={p.id} className="py-4">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                  <span className="font-mono text-sm font-bold text-pine/60">{String(i + 1).padStart(2, "0")}</span>
                  <span className="font-display text-xl font-bold text-pine-ink">{p.name}</span>
                  <span className="font-mono text-[11px] text-pine-ink/55" title={p.address}>{shortAddress(p.address)}</span>
                  {wallet.address === p.address && (
                    <span className="rounded-none bg-pine px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider text-cream">You</span>
                  )}
                  <span className="ml-auto font-mono text-lg font-bold text-pine">
                    {rusd(p.amountCents)} <span className="text-xs">{ASSET}</span>
                  </span>
                </div>
                {p.heldCents > 0 && (
                  <div className="mt-3 flex flex-wrap items-center gap-3 rounded-none border border-pine-ink bg-pine-mist px-4 py-3">
                    <p className="text-sm font-medium text-pine-ink">
                      <strong>{rusd(p.heldCents)} {ASSET} held</strong> for {p.name}. The share could not be
                      delivered, so it stayed safe in the group.
                    </p>
                    <PrimaryButton
                      className="ml-auto px-5 py-2 text-sm"
                      disabled={busy}
                      onClick={() =>
                        act(async () => {
                          const r = await api.collectHeld(group.id, p.id, actor || p.address, wallet.signMessage);
                          return `${rusd(r.payslip.amountCents)} ${ASSET} collected for ${p.name}. The payslip is below.`;
                        })
                      }
                    >
                      Collect held pay
                    </PrimaryButton>
                  </div>
                )}
                <div className="mt-2 flex gap-4 pl-9 text-sm font-semibold">
                  <button
                    className="text-pine underline-offset-4 hover:underline disabled:opacity-40"
                    disabled={group.scheduleLocked}
                    onClick={() => {
                      setEditing(editing === p.id ? null : p.id);
                      setEditForm({ name: p.name, address: p.address, amount: (p.amountCents / 100).toFixed(2) });
                    }}
                  >
                    Change
                  </button>
                  <button
                    className="text-pine underline-offset-4 hover:underline disabled:opacity-40"
                    disabled={group.scheduleLocked || busy}
                    onClick={() =>
                      act(async () => {
                        await api.removePerson(group.id, p.id, actor, wallet.signMessage);
                        return `${p.name} was removed. They will not be paid from the next payday.`;
                      })
                    }
                  >
                    Remove
                  </button>
                </div>
                {editing === p.id && (
                  <div className="mt-3 grid gap-3 rounded-none border border-pine-ink bg-cream-3 p-4 sm:grid-cols-[1fr_1.4fr_0.7fr_auto] sm:items-end">
                    <Field label="Name">
                      <input className={inputCls} value={editForm.name} onChange={(e) => setEditForm({ ...editForm, name: e.target.value })} />
                    </Field>
                    <Field label="Wallet address or node identity">
                      <input className={`${inputCls} font-mono text-[13px]`} value={editForm.address} onChange={(e) => setEditForm({ ...editForm, address: e.target.value })} />
                    </Field>
                    <Field label={`Amount (${ASSET})`}>
                      <input className={`${inputCls} font-mono`} value={editForm.amount} onChange={(e) => setEditForm({ ...editForm, amount: e.target.value })} inputMode="decimal" />
                    </Field>
                    <PrimaryButton
                      disabled={busy}
                      onClick={() =>
                        act(async () => {
                          const cents = parseRUSD(editForm.amount);
                          if (!editForm.name.trim() || !editForm.address.trim() || cents === null || cents <= 0)
                            throw new Error("Name, address, and an amount above zero are all needed.");
                          await api.updatePerson(group.id, p.id, { name: editForm.name.trim(), address: editForm.address.trim(), amountCents: cents }, actor, wallet.signMessage);
                          setEditing(null);
                          return `${editForm.name.trim()} updated. The change applies from the next payday.`;
                        })
                      }
                    >
                      Save
                    </PrimaryButton>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>

        <section aria-labelledby="employer-h" className="rounded-none border border-pine-ink bg-cream-3 p-6 sm:p-8">
          <h2 id="employer-h" className="font-display text-3xl font-black uppercase tracking-tight text-pine-ink">
            Employer panel
          </h2>
          <p className="mt-2 max-w-2xl text-[15px] leading-relaxed text-pine-ink/70">
            {isEmployer
              ? "Your connected wallet is the employer for this group."
              : wallet.address
                ? "Your connected wallet is not the employer of this group. The service will refuse employer actions from other wallets."
                : "Get a test wallet or connect the employer wallet (JoyID Passkey, MetaMask or SubWallet) to fund, withdraw, or change this group. Employer actions are signed. Anyone can still run payday."}
          </p>

          <div className="mt-7 grid gap-8 md:grid-cols-2">
            <div className="space-y-5">
              {group.walletOwned && group.runwayPaydays < 3 && group.status === "open" && (
                <Notice kind="plain">
                  Free balance covers {group.runwayPaydays} future paydays beyond money owed or
                  held, same in every browser. Top up from wallet {ASSET} on chain. If a payday starts
                  short, shares are held and owed. No wallet is auto debited.
                </Notice>
              )}
              <div className="border border-pine-ink bg-white p-4">
                <p className="text-sm font-bold text-pine-ink">
                  Auto-run is {group.autoRun ? "on" : "off"}.
                </p>
                <p className="mt-1 text-[13px] leading-relaxed text-pine-ink/65">
                  On: the service checks every second and pays payday automatically when due,
                  oldest owed period first. Tip goes to the Raba service runner. Off: payday only
                  runs when someone presses Run payday manually and earns the tip.
                </p>
                <PrimaryButton
                  className="mt-3 px-5 py-2 text-sm"
                  disabled={busy || !isEmployer}
                  onClick={() =>
                    act(async () => {
                      await api.setAutoRun(group.id, !group.autoRun, actor, wallet.signMessage);
                      return group.autoRun
                        ? "Auto-run paused. Payday now runs only when someone presses Run payday."
                        : "Auto-run on. Payday will pay itself when due.";
                    })
                  }
                >
                  {group.autoRun ? "Pause auto-run" : "Turn auto-run on"}
                </PrimaryButton>
                {!isEmployer && (
                  <p className="mt-2 text-[13px] text-pine-ink/65">
                    Only the employer wallet can change auto-run, with a signature.
                  </p>
                )}
              </div>
              {group.heldCents > 0 && isEmployer && (
                <div className="border border-pine-ink bg-pine-mist p-4">
                  <p className="text-sm font-bold text-pine-ink">
                    Held shares: {rusd(group.heldCents)} {ASSET}. After topping up, pay held shares
                    oldest first.
                  </p>
                  <PrimaryButton
                    className="mt-3 px-5 py-2 text-sm"
                    disabled={busy}
                    onClick={() =>
                      act(async () => {
                        await api.payHeld(group.id, actor, wallet.signMessage);
                        return "Held shares paid oldest first where the group balance covers them.";
                      })
                    }
                  >
                    Pay held shares
                  </PrimaryButton>
                </div>
              )}
              <Field label="Fund the group" hint={`One payday costs ${rusd(group.totalPerPeriodCents + group.runnerTipCents)} ${ASSET} including the runner tip. Own groups fund from wallet ${ASSET} balance on chain, minus amounts already committed to groups, with a wallet signature.`}>
                <div className="flex gap-2">
                  <div className="relative flex-1">
                    <input className={`${inputCls} pr-14 font-mono`} value={fundAmt} onChange={(e) => setFundAmt(e.target.value)} placeholder="0.00" inputMode="decimal" />
                    <span className="pointer-events-none absolute right-3.5 top-1/2 -translate-y-1/2 text-xs font-bold text-pine/70">{ASSET}</span>
                  </div>
                  <PrimaryButton
                    disabled={busy}
                    onClick={() =>
                      act(async () => {
                        const cents = parseRUSD(fundAmt);
                        if (cents === null || cents <= 0) throw new Error("Enter an amount above zero.");
                        await api.fund(group.id, cents, actor, wallet.signMessage);
                        setFundAmt("");
                        return `Funded ${rusd(cents)} ${ASSET}. Free balance covers is up to date above.`;
                      })
                    }
                  >
                    Fund
                  </PrimaryButton>
                </div>
              </Field>

              <Field
                label="Withdraw free balance"
                hint={`You can take out at most ${rusd(Math.max(0, group.freeCents))} ${ASSET}. Money owed for the next payday (${rusd(group.owedCents)} ${ASSET}) and held shares (${rusd(group.heldCents)} ${ASSET}) stay locked in the group.`}
              >
                <div className="flex gap-2">
                  <div className="relative flex-1">
                    <input className={`${inputCls} pr-14 font-mono`} value={withdrawAmt} onChange={(e) => setWithdrawAmt(e.target.value)} placeholder="0.00" inputMode="decimal" />
                    <span className="pointer-events-none absolute right-3.5 top-1/2 -translate-y-1/2 text-xs font-bold text-pine/70">{ASSET}</span>
                  </div>
                  <GhostButton
                    disabled={busy}
                    onClick={() =>
                      act(async () => {
                        const cents = parseRUSD(withdrawAmt);
                        if (cents === null || cents <= 0) throw new Error("Enter an amount above zero.");
                        if (cents > group.freeCents)
                          throw new Error(`That is more than the free balance. The most you can withdraw is ${rusd(Math.max(0, group.freeCents))} ${ASSET}.`);
                        await api.withdraw(group.id, cents, actor, wallet.signMessage);
                        setWithdrawAmt("");
                        return `Withdrew ${rusd(cents)} ${ASSET} of free balance.`;
                      })
                    }
                  >
                    Withdraw
                  </GhostButton>
                </div>
              </Field>

              <div className="border-t border-pine-ink pt-5">
                <h3 className="text-sm font-bold text-pine-ink">Hand the group to a new employer</h3>
                <p className="mt-1 text-[13px] leading-relaxed text-pine-ink/65">
                  Two steps, so nobody can take the group by accident. First the current employer
                  names the new wallet. Then the new employer connects and accepts.
                </p>
                {group.pendingEmployerAddress ? (
                  <div className="mt-3 rounded-none border border-pine-ink bg-pine-mist px-4 py-3 text-sm">
                    <p>
                      Handover waiting for{" "}
                      <span className="font-mono text-xs" title={group.pendingEmployerAddress}>
                        {shortAddress(group.pendingEmployerAddress)}
                      </span>{" "}
                      to accept.
                    </p>
                    <PrimaryButton
                      className="mt-3 px-5 py-2 text-sm"
                      disabled={busy}
                      onClick={() =>
                        act(async () => {
                          await api.acceptHandover(group.id, actor, wallet.signMessage);
                          return "Handover accepted. The new wallet is now the employer.";
                        })
                      }
                    >
                      Accept handover
                    </PrimaryButton>
                  </div>
                ) : (
                  <div className="mt-3 flex gap-2">
                    <input
                      className={`${inputCls} flex-1 font-mono text-[13px]`}
                      value={handoverTo}
                      onChange={(e) => setHandoverTo(e.target.value)}
                      placeholder="New employer wallet address"
                      aria-label="New employer wallet address"
                    />
                    <GhostButton
                      disabled={busy}
                      onClick={() =>
                        act(async () => {
                          if (!handoverTo.trim()) throw new Error("Enter the new employer wallet address.");
                          await api.handover(group.id, handoverTo.trim(), actor, wallet.signMessage);
                          setHandoverTo("");
                          return "Handover started. The new employer must connect and accept it here.";
                        })
                      }
                    >
                      Start handover
                    </GhostButton>
                  </div>
                )}
              </div>
            </div>

            <div className="space-y-5">
              <fieldset disabled={group.scheduleLocked} className="disabled:opacity-50">
                <legend className="text-sm font-bold text-pine-ink">Add a person</legend>
                {group.scheduleLocked && (
                  <p className="mt-1 text-[13px] text-pine-ink/65">Locked until this payday runs. See the note above the people list.</p>
                )}
                <div className="mt-3 space-y-3">
                  <input className={inputCls} value={newPerson.name} onChange={(e) => setNewPerson({ ...newPerson, name: e.target.value })} placeholder="Full name" aria-label="New person name" />
                  <input className={`${inputCls} font-mono text-[13px]`} value={newPerson.address} onChange={(e) => setNewPerson({ ...newPerson, address: e.target.value })} placeholder="Wallet address or node identity" aria-label="New person wallet address or node identity" />
                  <div className="flex gap-2">
                    <div className="relative flex-1">
                      <input className={`${inputCls} pr-14 font-mono`} value={newPerson.amount} onChange={(e) => setNewPerson({ ...newPerson, amount: e.target.value })} placeholder="0.00" inputMode="decimal" aria-label={`New person amount in ${ASSET}`} />
                      <span className="pointer-events-none absolute right-3.5 top-1/2 -translate-y-1/2 text-xs font-bold text-pine/70">{ASSET}</span>
                    </div>
                    <PrimaryButton
                      disabled={busy}
                      onClick={() =>
                        act(async () => {
                          const cents = parseRUSD(newPerson.amount);
                          if (!newPerson.name.trim() || !newPerson.address.trim() || cents === null || cents <= 0)
                            throw new Error("Name, address, and an amount above zero are all needed.");
                          await api.addPerson(group.id, { name: newPerson.name.trim(), address: newPerson.address.trim(), amountCents: cents }, actor, wallet.signMessage);
                          setNewPerson({ name: "", address: "", amount: "" });
                          return `${newPerson.name.trim()} added. They are paid from the next payday.`;
                        })
                      }
                    >
                      Add person
                    </PrimaryButton>
                  </div>
                </div>
              </fieldset>

              <div className="border-t border-pine-ink pt-5">
                <h3 className="text-sm font-bold text-pine-ink">Close the group</h3>
                <p className="mt-1 text-[13px] leading-relaxed text-pine-ink/65">
                  Closing stops every future payday. Started paydays and held shares can still be paid and collected. Type the
                  group name exactly to confirm.
                </p>
                <div className="mt-3 flex gap-2">
                  <input
                    className={`${inputCls} flex-1`}
                    value={closeText}
                    onChange={(e) => setCloseText(e.target.value)}
                    placeholder={group.name}
                    aria-label="Type the group name to close it"
                  />
                  <button
                    disabled={busy || group.status === "closed" || closeText.trim() !== group.name}
                    onClick={() =>
                      act(async () => {
                        await api.closeGroup(group.id, closeText.trim(), actor, wallet.signMessage);
                        setCloseText("");
                        return "The group is closed. Payday will not run again.";
                      })
                    }
                    className="press rounded-none border border-pine px-5 py-2.5 text-sm font-bold text-pine hover:bg-pine hover:text-cream disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    Close group
                  </button>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section aria-labelledby="slips-h">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <h2 id="slips-h" className="font-display text-3xl font-black uppercase tracking-tight text-pine-ink sm:text-4xl">
              Payslips
              {group.name === "Demo crew" && (
                <span className="ml-3 align-middle text-sm font-bold normal-case tracking-normal text-pine">
                  Last 5 demo paydays
                </span>
              )}
            </h2>
            <div className="flex gap-2">
              {(
                [
                  ["all", "Every payslip"],
                  ["mine", "Your payslips"],
                ] as const
              ).map(([tab, label]) => (
                <button
                  key={tab}
                  onClick={() => setSlipTab(tab)}
                  data-active={slipTab === tab}
                  aria-pressed={slipTab === tab}
                  className={`nav-pill rounded-none px-4 py-2 text-sm font-bold ${
                    slipTab === tab ? "bg-pine text-cream" : "border border-pine-ink text-pine hover:bg-pine/10"
                  }`}
                >
                  {label}
                </button>
              ))}
              <GhostButton onClick={() => go(`/proof/${group.id}`)}>Proof</GhostButton>
            </div>
          </div>
          {slipTab === "mine" && !wallet.address && (
            <p className="mt-4 text-[15px] text-pine-ink/70">
              Connect your wallet and your payslips will show here. Every payslip is public under
              the other tab either way.
            </p>
          )}
          {shownSlips.length === 0 ? (
            <p className="mt-4 text-[15px] text-pine-ink/70">
              {slipTab === "mine" && wallet.address
                ? "No payslips for your connected wallet in this group yet."
                : "No payday has run yet. Payslips appear here the moment one does."}
            </p>
          ) : (
            <PayslipPeriods
              key={slipTab}
              slips={shownSlips}
              peopleIds={group.people.map((person) => person.id)}
              animate={justRan}
              maxPeriods={group.name === "Demo crew" ? 5 : undefined}
            />
          )}
        </section>
      </div>
    </main>
  );
}
