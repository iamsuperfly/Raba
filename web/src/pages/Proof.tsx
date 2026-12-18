import React from "react";
import { api, type Group, type Payslip, type Proof as ProofT } from "../api";
import { GhostButton, Notice, PayslipPeriods, Stamp, go } from "../components/ui";
import { ASSET, dateTime, rusd, shortAddress } from "../lib";

const KIND_LABEL: Record<string, string> = {
  fund: "Money put in",
  pay: "Paid",
  held: "Waiting to collect",
  tip: "Payday tip",
  withdraw: "Taken out",
  collected: "Collected",
};

export default function ProofPage({ id }: { id: string }) {
  const [group, setGroup] = React.useState<Group | null>(null);
  const [proof, setProof] = React.useState<ProofT | null>(null);
  const [slips, setSlips] = React.useState<Payslip[]>([]);
  const [error, setError] = React.useState<string | null>(null);
  const [checkedAt, setCheckedAt] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  const load = React.useCallback(async () => {
    setBusy(true);
    try {
      const [detail, p] = await Promise.all([api.getGroup(id), api.proof(id)]);
      setGroup(detail.group);
      setSlips(detail.payslips);
      setProof(p.proof);
      setCheckedAt(new Date().toISOString());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The payment check could not load.");
    } finally {
      setBusy(false);
    }
  }, [id]);

  React.useEffect(() => {
    load();
  }, [load]);

  const downloadCsv = () => {
    if (!proof || !group) return;
    const rows = [
      ["when", "what", "person", "amount", "payment_record", "pressed_by", "pressed_by_kind", "note"],
      ...proof.ledger.map((l) => [
        l.at,
        l.kind,
        l.personName ?? "",
        (l.amountCents / 100).toFixed(2),
        l.paymentHash ?? "",
        l.runnerAddress ?? "",
        l.runnerKind ?? "",
        l.note ?? "",
      ]),
    ];
    const csv = rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `raba-${group.id}-payments.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (!group || !proof)
    return (
      <main className="mx-auto max-w-[1240px] px-4 py-20 text-center">
        <p className="font-mono text-sm text-pine-ink/60">Checking the payments...</p>
        {error && <div className="mx-auto mt-4 max-w-md"><Notice kind="plain">{error}</Notice></div>}
      </main>
    );

  const t = proof.totals;
  const sortedLedger = [...proof.ledger].sort((a, b) =>
    b.at.localeCompare(a.at),
  );
  // Demo receipts show the last 5 paydays in the UI. The proof
  // ledger follows the same rule on screen, while the CSV keeps
  // every kept line, including the totalled older demo paydays.
  const shownLedger =
    group.name === "Demo crew" ? sortedLedger.slice(0, 30) : sortedLedger;
  const equation: [string, number][] = [
    ["Paid out", t.paidCents],
    ["Waiting to collect", t.heldCents],
    ["Payday tips", t.tipCents],
    ["Money left", t.freeCents],
    ["Set aside for next payday", t.owedCents],
  ];

  return (
    <main className="ledger-bg">
      <div className="mx-auto max-w-[1240px] px-3 py-4 sm:px-4 sm:py-5">
        <div className="flex flex-wrap items-start justify-between gap-6">
          <div className="max-w-3xl">
            <h1 className="font-display text-[28px] font-black uppercase leading-none tracking-tight text-pine-ink sm:text-4xl">
              Check the <span className="text-pine">payments</span>
            </h1>
            <p className="mt-2 text-[15px] leading-snug text-pine-ink/75">
              We check the payment records for{" "}
              <button className="font-bold text-pine underline decoration-pine/40 underline-offset-4" onClick={() => go(`/group/${group.id}`)}>
                {group.name}
              </button>{" "}
              every time this page loads. If anything does not match, it says so plainly below.
            </p>
            {checkedAt && <p className="mt-2 font-mono text-xs text-pine-ink/55">Checked {dateTime(checkedAt)}</p>}
          </div>
          <div className="flex flex-col items-end gap-4">
            <span className="text-2xl">
              <Stamp animate>{proof.verified ? "All matches" : "Does not match"}</Stamp>
            </span>
            <div className="flex gap-2">
              <GhostButton onClick={load} disabled={busy}>
                {busy ? "Checking..." : "Check again"}
              </GhostButton>
              <GhostButton onClick={downloadCsv}>Download payment list</GhostButton>
            </div>
          </div>
        </div>

        {!proof.verified && (
          <div className="mt-8">
            <Notice kind="plain">
              <strong>Something does not match.</strong> Read the failed check below before trusting this group with money.
            </Notice>
          </div>
        )}

        <section className="mt-5" aria-label="Receipts">
          <h2 className="font-display text-2xl font-black uppercase tracking-tight text-pine-ink">
            Receipts
          </h2>
          {slips.length === 0 ? (
            <p className="mt-3 text-[15px] text-pine-ink/70">No payday has run yet. Receipts appear here the moment one does.</p>
          ) : (
            <PayslipPeriods
              slips={slips}
              peopleIds={group.people.map((person) => person.id)}
              maxPeriods={group.name === "Demo crew" ? 5 : undefined}
            />
          )}
        </section>

        <h2 className="mt-8 font-display text-2xl font-black uppercase tracking-tight text-pine-ink">Checks</h2>
        <section className="stagger mt-3 grid gap-2 md:grid-cols-2" aria-label="Checks">
          {proof.checks.map((c) => (
            <article
              key={c.id}
              className={`card-lift rounded-none border p-3 ${
                c.passed ? "border-pine-ink bg-cream-3" : "border-pine bg-pine-mist"
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <h3 className="font-display text-base font-black uppercase leading-tight text-pine-ink">{c.label}</h3>
                <Stamp>{c.passed ? "Pass" : "Fail"}</Stamp>
              </div>
              <p className="mt-1 text-sm leading-snug text-pine-ink/75">{c.detail}</p>
            </article>
          ))}
        </section>

        <section className="dark-ledger mt-5 rounded-none bg-pine p-4 text-cream sm:p-5" aria-label="Where every amount went">
          <h2 className="font-display text-2xl font-black uppercase">Where every amount went</h2>
          <p className="mt-2 max-w-2xl text-cream/80">
            Money put in (after taking out {rusd(t.withdrawnCents)} {ASSET}) must match money paid out, money waiting to collect, payday tips, money left for future paydays, and money set aside for the next payday.
          </p>
          <div className="mt-6 flex flex-wrap items-center gap-x-3 gap-y-4 font-mono">
            <span className="rounded-none bg-cream px-4 py-3 text-pine">
              <span className="block text-[11px] font-bold uppercase tracking-wider">Funded</span>
              <span className="text-xl font-black">{rusd(t.fundedCents)}</span>
            </span>
            <span className="text-2xl font-black">=</span>
            {equation.map(([label, cents], i) => (
              <React.Fragment key={label}>
                {i > 0 && <span className="text-xl font-black text-cream/70">+</span>}
                <span className="rounded-none border border-cream/35 px-4 py-3">
                  <span className="block text-[11px] font-bold uppercase tracking-wider text-cream/70">{label}</span>
                  <span className="text-xl font-black">{rusd(cents)}</span>
                </span>
              </React.Fragment>
            ))}
            <span className="text-sm font-semibold text-cream/75">{ASSET}</span>
          </div>
        </section>

        <section className="mt-6" aria-labelledby="runners-h">
          <h2 id="runners-h" className="font-display text-2xl font-black uppercase tracking-tight text-pine-ink">
            Who pressed Run payday
          </h2>
          <p className="mt-2 max-w-2xl text-[15px] leading-relaxed text-pine-ink/70">
            Payday does not wait for Raba. Auto-pay and people who pressed Run payday are marked plainly.
          </p>
          {proof.runners.length === 0 ? (
            <p className="mt-4 text-[15px] text-pine-ink/70">No payday has happened yet.</p>
          ) : (
            <ul className="stagger mt-5 divide-y divide-pine/15 border-y border-pine-ink">
              {proof.runners.map((r) => (
                <li key={r.address} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-3.5">
                  <span
                    className={`rounded-none px-3 py-1 text-[11px] font-black uppercase tracking-wider ${
                      r.kind === "ours" ? "bg-pine text-cream" : "border border-pine-ink text-pine"
                    }`}
                  >
                    {r.kind === "ours" ? "Raba auto-pay" : "Someone else"}
                  </span>
                  <span className="font-mono text-sm text-pine-ink" title={r.address}>{shortAddress(r.address)}</span>
                  <span className="text-sm text-pine-ink/65">
                    {r.runs} {r.runs === 1 ? "payday" : "paydays"} · last {dateTime(r.lastRunAt)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="mt-6" aria-labelledby="ledger-h">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <h2 id="ledger-h" className="font-display text-2xl font-black uppercase tracking-tight text-pine-ink">
              Every payment
            </h2>
            <GhostButton onClick={downloadCsv}>Download payment list</GhostButton>
          </div>
          {group.name === "Demo crew" && (
            <p className="mt-2 max-w-2xl text-[15px] leading-relaxed text-pine-ink/70">
              The demo counts down 2 minutes and waits for someone to press Run payday, so this page shows the latest payments. Older demo paydays are added together in the download and still counted in every check above.
            </p>
          )}
          <div className="mt-5 overflow-x-auto rounded-none border border-pine-ink bg-cream-3">
            <table className="w-full min-w-[760px] text-left text-sm">
              <thead>
                <tr className="border-b border-pine-ink text-[11px] uppercase tracking-wider text-pine/70">
                  <th className="px-4 py-3 font-bold">When</th>
                  <th className="px-4 py-3 font-bold">What</th>
                  <th className="px-4 py-3 font-bold">Person</th>
                  <th className="px-4 py-3 text-right font-bold">Amount</th>
                  <th className="px-4 py-3 font-bold">Payment record</th>
                  <th className="px-4 py-3 font-bold">Pressed by</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-pine/10">
                {shownLedger.map((l) => (
                  <tr key={l.id}>
                    <td className="whitespace-nowrap px-4 py-3 text-pine-ink/70">{dateTime(l.at)}</td>
                    <td className="px-4 py-3 font-semibold text-pine-ink">
                      {KIND_LABEL[l.kind] ?? l.kind}
                      {l.note && <span className="block text-xs font-normal text-pine-ink/55">{l.note}</span>}
                    </td>
                    <td className="px-4 py-3">{l.personName ?? "Group"}</td>
                    <td className="whitespace-nowrap px-4 py-3 text-right font-mono font-bold text-pine">
                      {rusd(l.amountCents)} {ASSET}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs">
                      {l.paymentHash ? (
                        l.explorerUrl ? (
                          <a className="text-pine underline decoration-pine/40 underline-offset-2" href={l.explorerUrl} target="_blank" rel="noreferrer" title={l.paymentHash}>
                            {shortAddress(l.paymentHash)}
                          </a>
                        ) : (
                          <span title={l.paymentHash}>{shortAddress(l.paymentHash)}</span>
                        )
                      ) : (
                        <span className="text-pine-ink/45">Waiting, not sent yet</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs">
                      {l.runnerAddress ? (
                        <>
                          <span className="font-mono" title={l.runnerAddress}>{shortAddress(l.runnerAddress)}</span>
                          {l.runnerKind && (
                            <span className="block font-semibold text-pine">{l.runnerKind === "ours" ? "Raba auto-pay" : "Someone else"}</span>
                          )}
                        </>
                      ) : (
                        <span className="text-pine-ink/45">None</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </main>
  );
}
