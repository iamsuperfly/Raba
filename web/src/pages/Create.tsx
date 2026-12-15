import React from "react";
import { api } from "../api";
import { Field, Notice, PrimaryButton, go, inputCls } from "../components/ui";
import { ASSET, parseRUSD, periodLabel, rusd } from "../lib";
import { useWallet } from "../wallet";
import { ClaimPanel } from "./MyGroups";

interface Row {
  name: string;
  address: string;
  amount: string;
}

const PRESETS: [string, number][] = [
  ["2 minutes (try it fast)", 120],
  ["1 hour", 3600],
  ["1 day", 86400],
  ["1 week", 604800],
  ["2 weeks", 1209600],
  ["30 days", 2592000],
];

export default function Create() {
  const wallet = useWallet();
  const [name, setName] = React.useState("");
  const [rows, setRows] = React.useState<Row[]>([
    { name: "", address: "", amount: "" },
    { name: "", address: "", amount: "" },
  ]);
  const [preset, setPreset] = React.useState(120);
  const [custom, setCustom] = React.useState("");
  const [useCustom, setUseCustom] = React.useState(false);
  const [firstIn, setFirstIn] = React.useState("2");
  const [tip, setTip] = React.useState("0.05");
  const [errors, setErrors] = React.useState<string[]>([]);
  const [busy, setBusy] = React.useState(false);

  const periodSeconds = useCustom ? Number(custom) : preset;
  const totalCents = rows.reduce((s, r) => s + (parseRUSD(r.amount) ?? 0), 0);
  const tipCents = parseRUSD(tip) ?? 0;

  const setRow = (i: number, patch: Partial<Row>) =>
    setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  const validate = (): string[] => {
    const errs: string[] = [];
    if (!name.trim()) errs.push("Give the group a name. People will see it on every payslip.");
    if (rows.length < 1) errs.push("Add at least one person.");
    if (rows.length > 100) errs.push("A group holds at most 100 people.");
    rows.forEach((r, i) => {
      if (!r.name.trim()) errs.push(`Person ${i + 1} needs a name.`);
      if (!r.address.trim()) errs.push(`Person ${i + 1} needs a wallet address or node identity.`);
      const amt = parseRUSD(r.amount);
      if (amt === null || amt <= 0) errs.push(`Person ${i + 1} needs an amount above zero ${ASSET}.`);
    });
    if (!Number.isFinite(periodSeconds) || periodSeconds < 60 || periodSeconds > 366 * 86400)
      errs.push("The period must be between 60 seconds and 366 days.");
    const first = Number(firstIn);
    if (!Number.isFinite(first) || first < 0) errs.push("The first payday must be now or in the future.");
    if (tipCents < 0 || tipCents > 1000) errs.push(`The runner tip must be between 0 and 10 ${ASSET}.`);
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
      <div className="mx-auto grid max-w-[1240px] gap-10 px-4 py-12 lg:grid-cols-[1.5fr_1fr] lg:py-8">
        <div>
          <p className="text-[13px] font-bold uppercase tracking-[0.22em] text-pine">Create a group</p>
          <h1 className="mt-3 font-display text-5xl font-black uppercase tracking-tight text-pine-ink sm:text-6xl">
            Who gets paid, <span className="italic text-pine">and when?</span>
          </h1>
          <p className="mt-4 max-w-xl text-lg leading-relaxed text-pine-ink/75">
            One to 100 people. Each payday pays every person their amount, once, in the order you
            list them. Claim test {ASSET} first, create the group with a wallet signature, then
            fund it from your wallet balance on chain.
          </p>

          <div className="mt-9">
            <ClaimPanel />
          </div>
          <div className="mt-9 space-y-8">
            <Field label="Group name" hint="Shown on the group page and every payslip.">
              <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="Kola Studio crew" />
            </Field>

            <fieldset>
              <legend className="text-sm font-bold text-pine-ink">
                People <span className="font-semibold text-pine-ink/55">({rows.length} of 100)</span>
              </legend>
              <div className="mt-3 space-y-3">
                {rows.map((r, i) => (
                  <div key={i} className="rise card-lift rounded-none border border-pine-ink bg-cream-3 p-4">
                    <div className="mb-3 flex items-center justify-between">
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
                      <input className={`${inputCls} font-mono text-[13px]`} value={r.address} onChange={(e) => setRow(i, { address: e.target.value })} placeholder="Wallet address or node identity" aria-label={`Person ${i + 1} wallet address or node identity`} />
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

            <fieldset>
              <legend className="text-sm font-bold text-pine-ink">How often is payday?</legend>
              <div className="mt-3 flex flex-wrap gap-2">
                {PRESETS.map(([label, secs]) => (
                  <button
                    key={secs}
                    onClick={() => { setPreset(secs); setUseCustom(false); }}
                    data-active={!useCustom && preset === secs}
                    aria-pressed={!useCustom && preset === secs}
                    className={`nav-pill rounded-none px-4 py-2 text-sm font-bold ${
                      !useCustom && preset === secs ? "bg-pine text-cream" : "border border-pine-ink text-pine hover:bg-pine/10"
                    }`}
                  >
                    {label}
                  </button>
                ))}
                <button
                  onClick={() => setUseCustom(true)}
                  data-active={useCustom}
                  aria-pressed={useCustom}
                  className={`nav-pill rounded-none px-4 py-2 text-sm font-bold ${
                    useCustom ? "bg-pine text-cream" : "border border-pine-ink text-pine hover:bg-pine/10"
                  }`}
                >
                  Custom
                </button>
              </div>
              {useCustom && (
                <div className="mt-3 max-w-xs">
                  <Field label="Period in seconds" hint="Between 60 seconds and 366 days (31,622,400 seconds).">
                    <input className={`${inputCls} font-mono`} value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="e.g. 900" inputMode="numeric" />
                  </Field>
                </div>
              )}
            </fieldset>

            <div className="grid gap-6 sm:grid-cols-2">
              <Field label="First payday" hint="Minutes from now. Use 0 to make the first payday due right away.">
                <div className="relative">
                  <input className={`${inputCls} pr-20 font-mono`} value={firstIn} onChange={(e) => setFirstIn(e.target.value)} inputMode="decimal" />
                  <span className="pointer-events-none absolute right-3.5 top-1/2 -translate-y-1/2 text-xs font-bold text-pine/70">minutes</span>
                </div>
              </Field>
              <Field label="Runner tip" hint={`Auto-run is on by default and pays itself when due, tip to the Raba service runner. Anyone who runs it manually earns the tip instead. Between 0 and 10 ${ASSET}.`}>
                <div className="relative">
                  <input className={`${inputCls} pr-14 font-mono`} value={tip} onChange={(e) => setTip(e.target.value)} inputMode="decimal" />
                  <span className="pointer-events-none absolute right-3.5 top-1/2 -translate-y-1/2 text-xs font-bold text-pine/70">{ASSET}</span>
                </div>
              </Field>
            </div>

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
                Connect a wallet first (JoyID Passkey, MetaMask or SubWallet) so the group knows who the
                employer is. You can look around without one.
              </p>
            )}
          </div>
        </div>

        <aside className="lg:sticky lg:top-28 lg:self-start">
          <div className="dark-ledger card-lift rounded-none bg-pine p-6 text-cream shadow-[8px_8px_0_#02120b] sm:p-7">
            <p className="text-[12px] font-bold uppercase tracking-[0.2em] text-cream/70">Live preview</p>
            <h2 className="mt-2 font-display text-3xl font-black uppercase leading-tight">
              {name.trim() || "Your group"}
            </h2>
            <p className="mt-1 text-sm text-cream/75">
              {rows.length} {rows.length === 1 ? "person" : "people"} ·{" "}
              {Number.isFinite(periodSeconds) && periodSeconds >= 60 ? periodLabel(Math.round(periodSeconds)) : "pick a period"}
            </p>
            <ul className="mt-5 divide-y divide-cream/15">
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
                <dt className="text-cream/75">Runner tip</dt>
                <dd className="font-mono font-bold">{rusd(tipCents)} {ASSET}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-cream/75">Cost of one payday</dt>
                <dd className="font-mono font-bold">{rusd(totalCents + tipCents)} {ASSET}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-cream/75">Fund this for 4 paydays</dt>
                <dd className="font-mono font-bold">{rusd((totalCents + tipCents) * 4)} {ASSET}</dd>
              </div>
            </dl>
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
