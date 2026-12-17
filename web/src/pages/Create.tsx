import React from "react";
import { api } from "../api";
import { Field, Notice, PERIOD_UNIT_SECONDS, PeriodPicker, PrimaryButton, go, inputCls, type PeriodUnit } from "../components/ui";
import { ASSET, parseRUSD, periodLabel, rusd } from "../lib";
import { useWallet } from "../wallet";
import { WalletPanel } from "./MyGroups";

interface Row {
  name: string;
  address: string;
  amount: string;
}

export default function Create() {
  const wallet = useWallet();
  const [name, setName] = React.useState("");
  const [rows, setRows] = React.useState<Row[]>([
    { name: "", address: "", amount: "" },
    { name: "", address: "", amount: "" },
  ]);
  const [periodAmount, setPeriodAmount] = React.useState("2");
  const [periodUnit, setPeriodUnit] = React.useState<PeriodUnit>("minutes");
  const [firstIn, setFirstIn] = React.useState("2");
  const [tip, setTip] = React.useState("0.05");
  const [stopAfter, setStopAfter] = React.useState("");
  const [errors, setErrors] = React.useState<string[]>([]);
  const [busy, setBusy] = React.useState(false);
  // Right column cards: wallet profile and live preview, same size,
  // stacked in one slot on desktop and swapping steadily. Hover,
  // focus or tap pauses the swap. Mobile stacks both normally.
  const [card, setCard] = React.useState<"wallet" | "preview">("wallet");
  const [cardPaused, setCardPaused] = React.useState(false);
  React.useEffect(() => {
    if (cardPaused) return;
    const timer = setInterval(() => {
      if (!window.matchMedia("(min-width: 1024px)").matches) return;
      setCard((current) => (current === "wallet" ? "preview" : "wallet"));
    }, 5000);
    return () => clearInterval(timer);
  }, [cardPaused, card]);

  const periodSeconds = Number(periodAmount) * PERIOD_UNIT_SECONDS[periodUnit];
  const totalCents = rows.reduce((s, r) => s + (parseRUSD(r.amount) ?? 0), 0);
  const tipCents = parseRUSD(tip) ?? 0;
  const stopAfterNumber = stopAfter.trim() === "" ? undefined : Number(stopAfter);
  const firstPaydayMs = Date.now() + Number(firstIn || 0) * 60_000;
  const endDate = stopAfterNumber && Number.isInteger(stopAfterNumber) && stopAfterNumber > 0 && Number.isFinite(periodSeconds)
    ? new Date(firstPaydayMs + (stopAfterNumber - 1) * periodSeconds * 1000)
    : null;
  const endDateText = endDate?.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

  const setRow = (i: number, patch: Partial<Row>) =>
    setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  const validate = (): string[] => {
    const errs: string[] = [];
    if (!name.trim()) errs.push("Give the group a name. People will see it on every receipt.");
    if (rows.length < 1) errs.push("Add at least one person.");
    if (rows.length > 100) errs.push("A group holds at most 100 people.");
    rows.forEach((r, i) => {
      if (!r.name.trim()) errs.push(`Person ${i + 1} needs a name.`);
      if (!r.address.trim()) errs.push(`Person ${i + 1} needs a wallet address.`);
      const amt = parseRUSD(r.amount);
      if (amt === null || amt <= 0) errs.push(`Person ${i + 1} needs an amount above zero ${ASSET}.`);
    });
    if (!Number.isFinite(periodSeconds) || periodSeconds < 60 || periodSeconds > 366 * 86400)
      errs.push("Choose a time between 60 seconds and 366 days.");
    const first = Number(firstIn);
    if (!Number.isFinite(first) || first < 0) errs.push("The first payday must be now or in the future.");
    if (tipCents < 0 || tipCents > 1000) errs.push(`The payday tip must be between 0 and 10 ${ASSET}.`);
    if (stopAfterNumber !== undefined && (!Number.isInteger(stopAfterNumber) || stopAfterNumber < 1 || stopAfterNumber > 10000))
      errs.push("Stop after must be a whole number from 1 to 10000 paydays, or left blank.");
    return errs;
  };

  const submit = async () => {
    const errs = validate();
    setErrors(errs);
    if (errs.length) return;
    setBusy(true);
    try {
      const { group } = await api.createGroup({
        sign: wallet.signMessage,
        name: name.trim(),
        employerAddress: wallet.address ?? "",
        periodSeconds: Math.round(periodSeconds),
        firstPaydayAt: new Date(Date.now() + Number(firstIn) * 60_000).toISOString(),
        runnerTipCents: tipCents,
        totalPaydays: stopAfterNumber,
        people: rows.map((r) => ({
          name: r.name.trim(),
          address: r.address.trim(),
          amountCents: parseRUSD(r.amount) ?? 0,
        })),
      });
      go(`/group/${group.id}`);
    } catch (e) {
      setErrors([e instanceof Error ? e.message : "The group could not be created."]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="ledger-bg">
      <div className="mx-auto grid max-w-[1240px] gap-6 px-4 py-5 lg:grid-cols-[1.5fr_1fr] lg:py-5">
        <div>
          <h1 className="font-display text-[28px] font-black uppercase leading-none tracking-tight text-pine-ink sm:text-4xl">
            Create a <span className="text-pine">group</span>
          </h1>
          <p className="mt-2 max-w-xl text-[15px] leading-snug text-pine-ink/75">
            Name the group, add people and amounts, pick how often payday comes. Test wallet refills to 10001 {ASSET} daily.
          </p>

          <div className="mt-5 space-y-5">
            <Field label="Group name" hint="Shown on the group page and every receipt.">
              <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="Studio crew" />
            </Field>

            <fieldset>
              <legend className="text-sm font-bold text-pine-ink">
                People <span className="font-semibold text-pine-ink/55">({rows.length} of 100)</span>
              </legend>
              <div className="mt-3 space-y-3">
                {rows.map((r, i) => (
                  <div key={i} className="rise card-lift rounded-none border border-pine-ink bg-cream-3 p-3">
                    <div className="mb-2 flex items-center justify-between">
                      <span className="font-mono text-xs font-bold uppercase tracking-wider text-pine">
                        Person {i + 1}
                      </span>
                      {rows.length > 1 && (
                        <button
                          onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}
                          className="text-sm font-semibold text-pine underline-offset-4 hover:underline"
                        >
                          Remove
                        </button>
                      )}
                    </div>
                    <div className="grid gap-3 sm:grid-cols-[1fr_1.4fr_0.7fr]">
                      <input className={inputCls} value={r.name} onChange={(e) => setRow(i, { name: e.target.value })} placeholder="Full name" aria-label={`Person ${i + 1} name`} />
                      <input className={`${inputCls} font-mono text-[13px]`} value={r.address} onChange={(e) => setRow(i, { address: e.target.value })} placeholder="Wallet address" aria-label={`Person ${i + 1} wallet address`} />
                      <div className="relative">
                        <input className={`${inputCls} pr-14 font-mono`} value={r.amount} onChange={(e) => setRow(i, { amount: e.target.value })} placeholder="0.00" inputMode="decimal" aria-label={`Person ${i + 1} amount in ${ASSET}`} />
                        <span className="pointer-events-none absolute right-3.5 top-1/2 -translate-y-1/2 text-xs font-bold text-pine/70">{ASSET}</span>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
              <button
                onClick={() => rows.length < 100 && setRows((rs) => [...rs, { name: "", address: "", amount: "" }])}
                disabled={rows.length >= 100}
                className="press mt-3 rounded-none border border-dashed border-pine-ink px-5 py-2.5 text-sm font-bold text-pine hover:bg-pine hover:text-cream disabled:opacity-50"
              >
                + Add a person
              </button>
            </fieldset>

            <PeriodPicker
              amount={periodAmount}
              unit={periodUnit}
              onChange={(amount, unit) => {
                setPeriodAmount(amount);
                setPeriodUnit(unit);
              }}
            />

            <div className="grid gap-6 sm:grid-cols-2">
              <Field label="First payday" hint="Minutes from now. Use 0 to make the first payday due right away.">
                <div className="relative">
                  <input className={`${inputCls} pr-20 font-mono`} value={firstIn} onChange={(e) => setFirstIn(e.target.value)} inputMode="decimal" />
                  <span className="pointer-events-none absolute right-3.5 top-1/2 -translate-y-1/2 text-xs font-bold text-pine/70">minutes</span>
                </div>
              </Field>
              <Field label="Payday tip" hint={`Auto-pay is on by default and pays itself when due, tip to the Raba auto-pay. Anyone who presses Run payday earns the tip instead. Between 0 and 10 ${ASSET}.`}>
                <div className="relative">
                  <input className={`${inputCls} pr-14 font-mono`} value={tip} onChange={(e) => setTip(e.target.value)} inputMode="decimal" />
                  <span className="pointer-events-none absolute right-3.5 top-1/2 -translate-y-1/2 text-xs font-bold text-pine/70">{ASSET}</span>
                </div>
              </Field>
            </div>

            <Field
              label="Stop after"
              hint={endDateText ? `Ends ${endDateText}. After payday ${stopAfterNumber} of ${stopAfterNumber}, the group is Finished and auto-pay stops. Spare money left can be taken out.` : "Optional. Leave blank to keep going. Example: 12 means payday stops after 12 paydays."}
            >
              <div className="relative max-w-xs">
                <input className={`${inputCls} pr-24 font-mono`} value={stopAfter} onChange={(e) => setStopAfter(e.target.value)} placeholder="No stop" inputMode="numeric" aria-label="Stop after this many paydays" />
                <span className="pointer-events-none absolute right-3.5 top-1/2 -translate-y-1/2 text-xs font-bold text-pine/70">paydays</span>
              </div>
            </Field>

            {errors.length > 0 && (
              <Notice kind="plain">
                <ul className="list-disc space-y-1 pl-5">
                  {errors.map((e) => (
                    <li key={e}>{e}</li>
                  ))}
                </ul>
              </Notice>
            )}

            <PrimaryButton onClick={submit} disabled={busy} className="px-8 py-3.5 text-base">
              {busy ? "Creating group..." : "Create group"}
            </PrimaryButton>
            {!wallet.address && (
              <p className="text-sm text-pine-ink/65">
                Get a test wallet or connect an existing wallet first, so the group knows who owns it. You can look around without one.
              </p>
            )}
          </div>
        </div>

        <aside className="lg:sticky lg:top-28 lg:self-start">
          <div
            className="relative lg:h-[560px]"
            onMouseEnter={() => setCardPaused(true)}
            onMouseLeave={() => setCardPaused(false)}
            onFocus={() => setCardPaused(true)}
            onBlur={() => setCardPaused(false)}
            onTouchStart={() => setCardPaused(true)}
          >
            <div
              aria-hidden={card !== "wallet"}
              className={`mb-5 transition-all duration-700 ease-in-out lg:absolute lg:inset-0 lg:mb-0 lg:overflow-y-auto [&>div]:lg:min-h-full ${
                card === "wallet"
                  ? "lg:rotate-y-0 lg:opacity-100"
                  : "lg:pointer-events-none lg:[transform:rotateY(90deg)] lg:opacity-0"
              }`}
              style={{ transformStyle: "preserve-3d" }}
            >
              <WalletPanel compact />
            </div>
            <div
              aria-hidden={card !== "preview"}
              className={`dark-ledger card-lift rounded-none bg-pine p-5 text-cream shadow-[8px_8px_0_#02120b] transition-all duration-700 ease-in-out sm:p-6 lg:absolute lg:inset-0 lg:overflow-y-auto ${
                card === "preview"
                  ? "lg:rotate-y-0 lg:opacity-100"
                  : "lg:pointer-events-none lg:[transform:rotateY(-90deg)] lg:opacity-0"
              }`}
              style={{ transformStyle: "preserve-3d" }}
            >
              <p className="text-[12px] font-bold uppercase tracking-[0.2em] text-cream/70">Live preview</p>
              <h2 className="mt-2 font-display text-3xl font-black uppercase leading-tight">
                {name.trim() || "Your group"}
              </h2>
              <p className="mt-1 text-sm text-cream/75">
                {rows.length} {rows.length === 1 ? "person" : "people"} ·{" "}
                {Number.isFinite(periodSeconds) && periodSeconds >= 60 ? periodLabel(Math.round(periodSeconds)) : "choose how often"}
                {stopAfterNumber ? ` · stops after ${stopAfterNumber} paydays` : ""}
                {endDateText ? ` · ends ${endDateText}` : ""}
              </p>
              <ul className="mt-5 max-h-[300px] divide-y divide-cream/15 overflow-y-auto">
                {rows.map((r, i) => (
                  <li key={i} className="flex items-baseline justify-between gap-3 py-2.5">
                    <span className="font-medium">{r.name.trim() || `Person ${i + 1}`}</span>
                    <span className="font-mono font-bold tabular-nums">{rusd(parseRUSD(r.amount) ?? 0)} {ASSET}</span>
                  </li>
                ))}
              </ul>
              <dl className="mt-5 space-y-2 border-t border-cream/25 pt-4 text-sm">
                <div className="flex justify-between">
                  <dt className="text-cream/75">Total per payday</dt>
                  <dd className="font-mono text-lg font-black">{rusd(totalCents)} {ASSET}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-cream/75">Payday tip</dt>
                  <dd className="font-mono font-bold">{rusd(tipCents)} {ASSET}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-cream/75">Cost of one payday</dt>
                  <dd className="font-mono font-bold">{rusd(totalCents + tipCents)} {ASSET}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-cream/75">{stopAfterNumber ? `Money for all ${stopAfterNumber} paydays` : "Money for 4 paydays"}</dt>
                  <dd className="font-mono font-bold">{rusd((totalCents + tipCents) * (stopAfterNumber ?? 4))} {ASSET}</dd>
                </div>
              </dl>
            </div>
          </div>
          <div className="mt-4 hidden items-center justify-center gap-3 lg:flex">
            {(
              [
                ["wallet", "Your wallet"],
                ["preview", "Your group"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                onClick={() => setCard(key)}
                aria-pressed={card === key}
                className={`flex items-center gap-2 border-2 border-pine-ink px-3 py-1.5 text-xs font-black uppercase tracking-wider ${
                  card === key ? "bg-pine text-cream" : "bg-white text-pine-ink"
                }`}
              >
                <span
                  className={`h-2 w-2 rounded-full ${card === key ? "bg-cream" : "bg-pine-ink/40"}`}
                />
                {label}
              </button>
            ))}
            <span className="text-xs font-semibold text-pine-ink/55">
              {cardPaused ? "Paused" : "Swapping every 5 seconds"}
            </span>
          </div>
          <p className="mt-4 px-1 text-sm leading-relaxed text-pine-ink/65">
            Amounts are public on the group page. Anyone can see who is paid what. Do not put
            amounts here that you need to keep private.
          </p>
        </aside>
      </div>
    </main>
  );
}
