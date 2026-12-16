import React from "react";
import { api, type Group, type Proof as ProofT } from "../api";
import { GhostButton, Notice, Stamp, go } from "../components/ui";
import { ASSET, dateTime, rusd, shortAddress } from "../lib";

const KIND_LABEL: Record<string, string> = {
  fund: "Funded",
  pay: "Paid",
  held: "Held",
  tip: "Runner tip",
  withdraw: "Withdrawn",
  collected: "Collected",
};

export default function ProofPage({ id }: { id: string }) {
  const [group, setGroup] = React.useState<Group | null>(null);
  const [proof, setProof] = React.useState<ProofT | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [checkedAt, setCheckedAt] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  const load = React.useCallback(async () => {
    setBusy(true);
    try {
      const [detail, p] = await Promise.all([api.getGroup(id), api.proof(id)]);
      setGroup(detail.group);
      setProof(p.proof);
      setCheckedAt(new Date().toISOString());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The proof could not be loaded.");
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
      ["at", "kind", "person", "amount_rusd", "payment_hash", "runner", "runner_kind", "note"],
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
    a.download = `raba-${group.id}-ledger.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (!group || !proof)
    return (
      <main className="mx-auto max-w-[1240px] px-4 py-20 text-center">
        <p className="font-mono text-sm text-pine-ink/60">Running the checks...</p>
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
    ["Held for people", t.heldCents],
    ["Runner tips", t.tipCents],
    ["Free balance", t.freeCents],
    ["Owed next payday", t.owedCents],
  ];

  return (
    <main className="ledger-bg">
      <div className="mx-auto max-w-[1240px] px-4 py-12 lg:py-8">
        <div className="flex flex-wrap items-start justify-between gap-6">
          <div className="max-w-3xl">
            <p className="text-[13px] font-bold uppercase tracking-[0.22em] text-pine">Proof</p>
            <h1 className="mt-3 font-display text-5xl font-black uppercase tracking-tight text-pine-ink">
              Do not trust it. <span className="italic text-pine">Check it.</span>
            </h1>
            <p className="mt-4 text-lg leading-relaxed text-pine-ink/75">
              These checks run against the service data for{" "}
              <button className="font-bold text-pine underline decoration-pine/40 underline-offset-4" onClick={() => go(`/group/${group.id}`)}>
                {group.name}
              </button>{" "}
              every time this page loads. If a check fails, it says so plainly below.
            </p>
            {checkedAt && <p className="mt-2 font-mono text-xs text-pine-ink/55">Last checked {dateTime(checkedAt)}</p>}
          </div>
          <div className="flex flex-col items-end gap-4">
            <span className="text-2xl">
              <Stamp animate>{proof.verified ? "Verified" : "Not verified"}</Stamp>
            </span>
            <div className="flex gap-2">
              <GhostButton onClick={load} disabled={busy}>
                {busy ? "Checking..." : "Re-run checks"}
              </GhostButton>
              <GhostButton onClick={downloadCsv}>Download CSV</GhostButton>
            </div>
          </div>
        </div>

        {!proof.verified && (
          <div className="mt-8">
            <Notice kind="plain">
              <strong>Not verified.</strong> At least one check below did not pass. Read the failed
              check for the plain reason before trusting this group with money.
            </Notice>
          </div>
        )}

        <section className="stagger mt-10 grid gap-4 md:grid-cols-2" aria-label="Checks">
          {proof.checks.map((c) => (
            <article
              key={c.id}
              className={`card-lift rounded-none border p-6 ${
                c.passed ? "border-pine-ink bg-cream-3" : "border-pine bg-pine-mist"
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <h2 className="font-display text-2xl font-black uppercase leading-tight text-pine-ink">{c.label}</h2>
                <Stamp>{c.passed ? "Pass" : "Fail"}</Stamp>
              </div>
              <p className="mt-2 leading-relaxed text-pine-ink/75">{c.detail}</p>
            </article>
          ))}
        </section>

        <section className="dark-ledger mt-10 rounded-none bg-pine p-6 text-cream sm:p-8" aria-label="Every cent accounted">
          <h2 className="font-display text-3xl font-black uppercase">Every cent, accounted for</h2>
          <p className="mt-2 max-w-2xl text-cream/80">
            Funded money (after withdrawals of {rusd(t.withdrawnCents)} {ASSET}) must equal paid plus
            held plus runner tips plus free balance plus money owed for the next payday.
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

        <section className="mt-12" aria-labelledby="runners-h">
          <h2 id="runners-h" className="font-display text-3xl font-black uppercase tracking-tight text-pine-ink">
            Who ran payday
          </h2>
          <p className="mt-2 max-w-2xl text-[15px] leading-relaxed text-pine-ink/70">
            Payday does not wait on Raba. Our runner and outside runners are marked plainly, so you
            can see whether anyone else has been able to run it.
          </p>
          {proof.runners.length === 0 ? (
            <p className="mt-4 text-[15px] text-pine-ink/70">No payday has run yet, so there are no runners to list.</p>
          ) : (
            <ul className="stagger mt-5 divide-y divide-pine/15 border-y border-pine-ink">
              {proof.runners.map((r) => (
                <li key={r.address} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-3.5">
                  <span
                    className={`rounded-none px-3 py-1 text-[11px] font-black uppercase tracking-wider ${
                      r.kind === "ours" ? "bg-pine text-cream" : "border border-pine-ink text-pine"
                    }`}
                  >
                    {r.kind === "ours" ? "Ours" : "Outside"}
                  </span>
                  <span className="font-mono text-sm text-pine-ink" title={r.address}>{shortAddress(r.address)}</span>
                  <span className="text-sm text-pine-ink/65">
                    {r.runs} {r.runs === 1 ? "run" : "runs"} · last {dateTime(r.lastRunAt)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="mt-12" aria-labelledby="ledger-h">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <h2 id="ledger-h" className="font-display text-3xl font-black uppercase tracking-tight text-pine-ink">
              Every movement
            </h2>
            <GhostButton onClick={downloadCsv}>Download CSV</GhostButton>
          </div>
          {group.name === "Demo crew" && (
            <p className="mt-2 max-w-2xl text-[15px] leading-relaxed text-pine-ink/70">
              The demo pays every 5 seconds, so this page shows its last
              movements. Older demo paydays are totalled into single ledger
              lines, kept in the CSV, and counted in every check above.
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
                  <th className="px-4 py-3 font-bold">Payment hash</th>
                  <th className="px-4 py-3 font-bold">Runner</th>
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
                        <span className="text-pine-ink/45">Held, no payment yet</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs">
                      {l.runnerAddress ? (
                        <>
                          <span className="font-mono" title={l.runnerAddress}>{shortAddress(l.runnerAddress)}</span>
                          {l.runnerKind && (
                            <span className="block font-semibold text-pine">{l.runnerKind === "ours" ? "Ours" : "Outside"}</span>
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
