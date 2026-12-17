import React from "react";
import { api, type Group as GroupT, type Payslip } from "../api";
import {
  Countdown, Field, GhostButton, GroupFacts, Notice, PayslipPeriods, PrimaryButton, Stamp, go, inputCls,
} from "../components/ui";
import { ASSET, dateTime, parseRUSD, periodLabel, rusd, shortAddress } from "../lib";
import { useWallet } from "../wallet";
import { refreshWithin, runPaydayAndWait } from "../runPayday";

export default function GroupPage({ id }: { id: string }) {
  const wallet = useWallet();
  const [group, setGroup] = React.useState<GroupT | null>(null);
  const [payslips, setPayslips] = React.useState<Payslip[]>([]);
  const [message, setMessage] = React.useState<{ kind: "good" | "plain"; text: string } | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [slipTab, setSlipTab] = React.useState<"all" | "mine">("all");
  const [justRan, setJustRan] = React.useState(false);
  const [demoReady, setDemoReady] = React.useState(true);

  const [fundAmt, setFundAmt] = React.useState("");
  const [withdrawAmt, setWithdrawAmt] = React.useState("");
  const [newPerson, setNewPerson] = React.useState({ name: "", address: "", amount: "" });
  const [editing, setEditing] = React.useState<string | null>(null);
  const [editForm, setEditForm] = React.useState({ name: "", address: "", amount: "" });
  const [closeText, setCloseText] = React.useState("");
  const [handoverTo, setHandoverTo] = React.useState("");

  const load = React.useCallback(async () => {
    void api.demoReady().then(setDemoReady).catch(() => undefined);
    const detail = await api.getGroup(id);
    setGroup(detail.group);
    setPayslips(detail.payslips);
  }, [id]);

  React.useEffect(() => {
    load().catch(() => setMessage({ kind: "plain", text: "This group could not be loaded." }));
    const timer = setInterval(
      () => void load().catch(() => undefined),
      5_000,
    );
    return () => clearInterval(timer);
    // Poll every few seconds. The countdown ticks on this page, and
    // polling every second hammered the small hosted service.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load, group?.name]);

  const act = async (fn: () => Promise<string>) => {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const text = await fn();
      setMessage({ kind: "good", text });
      await refreshWithin(load);
    } catch (e) {
      setMessage({ kind: "plain", text: e instanceof Error ? e.message : "That did not work." });
      await refreshWithin(load);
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
  // Due means a started payday is unpaid. With auto-pay off, like
  // the demo, it waits there until someone presses Run payday.
  const due = group.owedPeriods > 0 && group.status === "open";
  const isDemo = group.name === "Demo crew";
  const gettingReady = isDemo && !demoReady;
  const mySlips = wallet.address ? payslips.filter((s) => s.address === wallet.address) : [];
  const shownSlips = slipTab === "mine" ? mySlips : payslips;

  const run = () =>
    act(async () => {
      const r = await runPaydayAndWait(group, actor, (detail) => {
        setGroup(detail.group);
        setPayslips(detail.payslips);
      });
      if (!r.ok) throw new Error(r.reason ?? "Payday could not be paid.");
      setJustRan(true);
      const paid = r.payslips.filter((s) => s.status === "paid").length;
      const held = r.payslips.filter((s) => s.status === "held").length;
      return `Payday done. ${paid} paid${held ? `, ${held} kept safe to collect` : ""}. Payday tip ${rusd(r.tipCents)} ${ASSET}. Pressing again will not pay anyone twice.`;
    });

  return (
    <main>
      <section className="mx-auto max-w-[1240px] px-3 pt-3 sm:px-4 sm:pt-4">
        <div className="border-2 border-pine-ink bg-pine px-4 py-4 text-cream shadow-[6px_6px_0_#02120b] sm:px-6 sm:py-5 sm:shadow-[8px_8px_0_#02120b]">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] font-bold uppercase tracking-[0.2em] text-cream/70">
                <span className="live-dot inline-block h-2 w-2 rounded-none bg-cream" />
                {periodLabel(group.periodSeconds)} · group owner{" "}
                <span className="font-mono normal-case tracking-normal" title={group.employerAddress}>
                  {shortAddress(group.employerAddress)}
                </span>
              </p>
              <h1 className="mt-1 font-display text-3xl font-black uppercase leading-none tracking-tight sm:text-4xl">{group.name}</h1>
            </div>
            <Stamp tone="cream">{group.finished ? "Finished" : group.status === "open" ? "Open" : "Closed"}</Stamp>
          </div>

          <div className="mt-4 grid gap-4 sm:mt-5 lg:grid-cols-[1.2fr_1fr] lg:items-end">
            <div>
              <p className="text-[12px] font-bold uppercase tracking-[0.2em] text-cream/70">
                {group.finished ? "Finished" : group.status === "closed" ? "Payday no longer runs" : due && group.autoRun ? "Paying now, next payday in" : due ? "Payday is due. It waits for you" : "Next payday in"}
              </p>
              {group.finished ? (
                <p className="font-display text-4xl font-black uppercase">Finished</p>
              ) : group.status === "open" ? (
                <Countdown targetIso={group.nextPaydayAt} periodSeconds={group.periodSeconds} big waiting={due && !group.autoRun} />
              ) : (
                <p className="font-display text-4xl font-black uppercase">Closed</p>
              )}
              <p className="mt-2 text-sm text-cream/75">
                {group.totalPaydays && <>Payday {Math.min(group.processedPeriods + (group.finished ? 0 : 1), group.totalPaydays)} of {group.totalPaydays}. {group.endsAt && <>Ends {new Date(group.endsAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}. </>}</>}
                {group.finished && <>All {group.totalPaydays} paydays have run. Auto-pay is off. Spare money left can be taken out by the group owner. </>}
                {group.status === "open" && !group.finished && !due && <>Next payday: {new Date(group.nextPaydayAt).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" })}. </>}
                {group.lastPaydayAt && <>Last payday: {dateTime(group.lastPaydayAt)}. </>}
                {group.finished ? "Auto-pay off." : isDemo ? "Auto-pay off for the demo, try it yourself." : `Auto-pay ${group.autoRun ? "on, pays itself" : "off, press Run payday only"}.`}
                {group.owedPeriods > 0 && <> {group.owedPeriods} payday waiting.</>}
              </p>
            </div>
            <div className="flex flex-col gap-5 lg:items-end">
              <dl className="grid w-full grid-cols-2 gap-4 sm:flex sm:w-auto sm:gap-10 lg:text-right">
                <div>
                  <dt className="text-[12px] font-bold uppercase tracking-[0.2em] text-cream/70">Money left covers</dt>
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
                disabled={busy || group.finished || group.status === "closed" || !due || gettingReady}
                className="press rounded-none bg-cream px-8 py-3.5 text-base font-black text-pine shadow-[4px_4px_0_#02120b] hover:bg-cream-3 disabled:opacity-50"
              >
                {busy ? "Working..." : group.finished ? "Finished" : gettingReady ? "Demo getting ready" : due ? "Run payday" : "Not due yet"}
              </button>
              <p className="max-w-[240px] text-sm leading-snug text-cream/75">
                {group.finished
                  ? `All ${group.totalPaydays} paydays have run. Payday will not run again. Spare money left can be taken out.`
                  : group.autoRun
                  ? `Auto-pay pays itself, tip ${rusd(group.runnerTipCents)} ${ASSET} to the Raba auto-pay. Pressing Run payday earns you the tip.`
                  : gettingReady
                    ? "Demo getting ready. Wait a few minutes. Nothing is paid or held until it is ready."
                    : isDemo
                    ? `Auto-pay off for the demo, try it yourself. Press Run payday when due and earn the ${rusd(group.runnerTipCents)} ${ASSET} tip.`
                    : `Auto-pay off. Payday tip ${rusd(group.runnerTipCents)} ${ASSET} goes to whoever presses Run payday.`}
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
                <strong>The people list cannot change right now.</strong> {group.scheduleLockReason}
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
                          return `${rusd(r.payslip.amountCents)} ${ASSET} collected for ${p.name}. The receipt is below.`;
                        })
                      }
                    >
                      Collect this money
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
                    <Field label="Wallet address">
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
            Group owner
          </h2>
          <p className="mt-2 max-w-2xl text-[15px] leading-relaxed text-pine-ink/70">
            {isEmployer
              ? "This wallet owns this group."
              : wallet.address
                ? "This wallet does not own this group, so it cannot change it."
                : "Get a test wallet or connect the group owner wallet (JoyID Passkey, MetaMask or SubWallet) to add money, take spare money out, or change this group. A test wallet signs by itself, a connected wallet asks you to approve. Anyone can still press Run payday."}
          </p>

          <div className="mt-7 grid gap-8 md:grid-cols-2">
            <div className="space-y-5">
              {group.walletOwned && group.runwayPaydays < 3 && group.status === "open" && (
                <Notice kind="plain">
                  Money left covers {group.runwayPaydays} future paydays beyond money set aside or waiting, same in every browser. Add money from your wallet balance. If a payday starts
                  short, money waits safely until the group is refilled. Raba never takes money from your wallet by itself.
                </Notice>
              )}
              <div className="border border-pine-ink bg-white p-4">
                <p className="text-sm font-bold text-pine-ink">
                  {group.finished ? "Finished. Auto-pay is off." : isDemo ? "Auto-pay off for the demo, try it yourself." : `Auto-pay is ${group.autoRun ? "on" : "off"}.`}
                </p>
                <p className="mt-1 text-[13px] leading-relaxed text-pine-ink/65">
                  {isDemo
                    ? "The demo counts down 2 minutes, then waits. Nothing pays until you press Run payday, and whoever presses it earns the tip. Your own group starts with auto-pay on."
                    : group.finished
                      ? `All ${group.totalPaydays} paydays have run. Payday will not run again, by auto-pay or by hand. Spare money left can be taken out below.`
                      : "On: payday pays itself when due, oldest waiting payday first. Tip goes to the Raba auto-pay. Off: payday only happens when someone presses Run payday and earns the tip."}
                </p>
                {!isDemo && (
                  <>
                    <PrimaryButton
                      className="mt-3 px-5 py-2 text-sm"
                      disabled={busy || !isEmployer || group.finished}
                      onClick={() =>
                        act(async () => {
                          await api.setAutoRun(group.id, !group.autoRun, actor, wallet.signMessage);
                          return group.autoRun
                            ? "Auto-pay paused. Payday now runs only when someone presses Run payday."
                            : "Auto-pay on. Payday will pay itself when due.";
                        })
                      }
                    >
                      {group.autoRun ? "Pause auto-pay" : "Turn auto-pay on"}
                    </PrimaryButton>
                    {!isEmployer && (
                      <p className="mt-2 text-[13px] text-pine-ink/65">
                        Only the group owner wallet can change auto-pay.
                      </p>
                    )}
                  </>
                )}
              </div>
              {group.heldCents > 0 && isEmployer && (
                <div className="border border-pine-ink bg-pine-mist p-4">
                  <p className="text-sm font-bold text-pine-ink">
                    Money waiting to collect: {rusd(group.heldCents)} {ASSET}. After topping up, pay money waiting to collect
                    oldest first.
                  </p>
                  <PrimaryButton
                    className="mt-3 px-5 py-2 text-sm"
                    disabled={busy}
                    onClick={() =>
                      act(async () => {
                        await api.payHeld(group.id, actor, wallet.signMessage);
                        return "Waiting money sent oldest first where the group balance covers it.";
                      })
                    }
                  >
                    Pay money waiting to collect
                  </PrimaryButton>
                </div>
              )}
              <Field label="Add money to the group" hint={`One payday costs ${rusd(group.totalPerPeriodCents + group.runnerTipCents)} ${ASSET} including the payday tip. This comes from your wallet balance, minus money already put into groups. A test wallet signs by itself, a connected wallet asks you to approve.`}>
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
                        return `Added ${rusd(cents)} ${ASSET}. The money left above is up to date.`;
                      })
                    }
                  >
                    Fund
                  </PrimaryButton>
                </div>
              </Field>

              <Field
                label="Take spare money out"
                hint={`You can take out at most ${rusd(Math.max(0, group.freeCents))} ${ASSET}. Money set aside for the next payday (${rusd(group.owedCents)} ${ASSET}) and money waiting to collect (${rusd(group.heldCents)} ${ASSET}) stay locked in the group.`}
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
                          throw new Error(`That is more than the spare money. The most you can take out is ${rusd(Math.max(0, group.freeCents))} ${ASSET}.`);
                        await api.withdraw(group.id, cents, actor, wallet.signMessage);
                        setWithdrawAmt("");
                        return `Took out ${rusd(cents)} ${ASSET} of spare money.`;
                      })
                    }
                  >
                    Withdraw
                  </GhostButton>
                </div>
              </Field>

              <div className="border-t border-pine-ink pt-5">
                <h3 className="text-sm font-bold text-pine-ink">Pass the group to a new owner</h3>
                <p className="mt-1 text-[13px] leading-relaxed text-pine-ink/65">
                  Two steps, so nobody can take the group by accident. First the current owner names the new wallet. Then the new owner connects and accepts.
                </p>
                {group.pendingEmployerAddress ? (
                  <div className="mt-3 rounded-none border border-pine-ink bg-pine-mist px-4 py-3 text-sm">
                    <p>
                      Waiting for{" "}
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
                          return "Done. The new wallet now owns the group.";
                        })
                      }
                    >
                      Accept this group
                    </PrimaryButton>
                  </div>
                ) : (
                  <div className="mt-3 flex gap-2">
                    <input
                      className={`${inputCls} flex-1 font-mono text-[13px]`}
                      value={handoverTo}
                      onChange={(e) => setHandoverTo(e.target.value)}
                      placeholder="New owner wallet address"
                      aria-label="New owner wallet address"
                    />
                    <GhostButton
                      disabled={busy}
                      onClick={() =>
                        act(async () => {
                          if (!handoverTo.trim()) throw new Error("Enter the new owner wallet address.");
                          await api.handover(group.id, handoverTo.trim(), actor, wallet.signMessage);
                          setHandoverTo("");
                          return "Group passing started. The new owner must connect and accept it here.";
                        })
                      }
                    >
                      Pass group on
                    </GhostButton>
                  </div>
                )}
              </div>
            </div>

            <div className="space-y-5">
              <fieldset disabled={group.scheduleLocked} className="disabled:opacity-50">
                <legend className="text-sm font-bold text-pine-ink">Add a person</legend>
                {group.scheduleLocked && (
                  <p className="mt-1 text-[13px] text-pine-ink/65">Wait until this payday is paid before changing people. See the note above the people list.</p>
                )}
                <div className="mt-3 space-y-3">
                  <input className={inputCls} value={newPerson.name} onChange={(e) => setNewPerson({ ...newPerson, name: e.target.value })} placeholder="Full name" aria-label="New person name" />
                  <input className={`${inputCls} font-mono text-[13px]`} value={newPerson.address} onChange={(e) => setNewPerson({ ...newPerson, address: e.target.value })} placeholder="Wallet address" aria-label="New person wallet address" />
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
                  Closing stops every future payday. Paydays already due and money waiting to collect can still be paid. Type the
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
              Receipts
              {group.name === "Demo crew" && (
                <span className="ml-3 align-middle text-sm font-bold normal-case tracking-normal text-pine">
                  Last 5 demo paydays
                </span>
              )}
            </h2>
            <div className="flex gap-2">
              {(
                [
                  ["all", "Every receipt"],
                  ["mine", "Your receipts"],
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
              <GhostButton onClick={() => go(`/proof/${group.id}`)}>Receipts</GhostButton>
            </div>
          </div>
          {slipTab === "mine" && !wallet.address && (
            <p className="mt-4 text-[15px] text-pine-ink/70">
              Connect your wallet and your receipts will show here. Every receipt is public under
              the other tab either way.
            </p>
          )}
          {shownSlips.length === 0 ? (
            <p className="mt-4 text-[15px] text-pine-ink/70">
              {slipTab === "mine" && wallet.address
                ? "No receipts for your connected wallet in this group yet."
                : "No payday has run yet. Receipts appear here the moment one does."}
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
