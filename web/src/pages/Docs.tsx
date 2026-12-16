import { ASSET, ASSET_NOTE } from "../lib";
import React from "react";
import { PrimaryButton, go } from "../components/ui";

const SECTIONS: { id: string; title: string; body: React.ReactNode }[] = [
  {
    id: "what",
    title: "What Raba is",
    body: (
      <>
        <p>
          Raba is scheduled payday for a group. An employer lists 1 to 100 people and what each
          person gets. The group is funded once. Every period, payday runs automatically and pays everyone their
          amount, once, in order, and leaves a payslip for each person.
        </p>
        <p>
          It runs on Fiber testnet. {ASSET_NOTE} This is testnet money for proving the
          product works. It is not real money.
        </p>
      </>
    ),
  },
  {
    id: "how",
    title: "How payday works",
    body: (
      <>
        <p>
          Each group has a period and a next payday time. Your own group can
          run from every 60 seconds to every 366 days. The live demo group
          pays every 5 seconds so you can watch payday land. Auto-run
          is on by default: the service checks due groups every second and runs payday itself,
          oldest owed period first. The tip on an automatic run goes to the Raba service runner,
          labelled plainly on the payslip. Anyone can also run a due payday manually, the
          employer, a person in the group, or a stranger, and that manual runner earns the tip,
          between 0 and 10 {ASSET}. The employer can pause auto-run with a wallet signature.
          Before the due time, running payday is refused in plain words.
        </p>
        <p>
          One run pays one period. The next payday moves forward by one period, so pressing run a
          second time is refused. Nobody can be paid twice for the same period, and paydays cannot
          be skipped or run out of order.
        </p>
        <p>
          If a person's share cannot be delivered, it is held safe inside the group instead of
          being lost or blocking everyone else. That person collects it later with one press.
        </p>
      </>
    ),
  },
  {
    id: "create",
    title: "Create a group",
    body: (
      <>
        <p>
          Get a test wallet in one click: it is made in your browser and
          stored in your browser only, with no key shown or exported
          anywhere. Or connect an existing wallet, JoyID Passkey, MetaMask
          or SubWallet on CKB testnet. Either way your wallet is topped up
          automatically to 10001 test {ASSET} once every 24 hours, sent on
          chain, with no button and no signature needed to receive. Raba
          reads your balance live from chain. Funding a group records the
          amount as committed so the same coins cannot be counted twice.
          Test money only.
        </p>
        <p>
          Go to Create group. Name the group, add each person with a name, a wallet address or node
          identity, and an amount in {ASSET}. Pick a period or set your own in seconds. Set the first
          payday and the runner tip. Creating signs with your wallet. Then fund the group from
          wallet balance on chain in the employer panel. My Groups shows each countdown, auto-run on or off, owed periods, and free balance
          covers N future paydays beyond money already owed or held, same in every browser.
        </p>
        <p>
          The demo payday on the home page needs no wallet and is separate from wallet money.
          Every page is readable with no wallet. Actions that move money,
          like creating, funding, withdrawing and collecting held pay, are
          signed by your wallet. A test wallet signs in the browser.
          If a group balance is short, shares are held and owed, the owner tops up and pays held
          shares oldest first. No wallet is auto debited.
        </p>
      </>
    ),
  },
  {
    id: "run",
    title: "Automatic payday, manual backup",
    body: (
      <>
        <p>
          Watch the countdown on the home page or the group page. The demo
          countdown is 5 seconds. When it lands, auto-run pays everyone and
          payslips appear stamped PAID, no press needed.
          Run payday stays as a manual backup: if a period is due, anyone can press it and earn
          the tip. The button is disabled when nothing is due, and a second run for the same
          period is refused. That refusal is what stops double payment.
        </p>
        <p>
          Once a payday has started and is not paid yet, the people list locks. Nobody can change
          amounts or swap a wallet address for a payday that is already due. It unlocks after
          the run.
        </p>
      </>
    ),
  },
  {
    id: "payslips",
    title: "Payslips",
    body: (
      <p>
        Every payment and every held share makes a payslip: person, amount, payday number, time,
        and the payment hash where there is one. Payslips are public. On the group page you can
        see every payslip, or connect your wallet and see only yours. Demo
        receipts show the last 5 paydays only, and older demo paydays are
        totalled on the proof page so every cent still adds up. A held
        payslip means the money is safe in the group waiting to be
        collected, not lost.
      </p>
    ),
  },
  {
    id: "proof",
    title: "Proof",
    body: (
      <>
        <p>The proof page re-runs its checks against the service data every time it loads:</p>
        <ul>
          <li>Everyone was paid once per payday, and paydays run in order.</li>
          <li>Every payslip matches a payment record by hash and amount. Automatic run tips to the service runner match by ledger record and amount, with no external hash.</li>
          <li>
            Every cent is accounted for: funded money equals paid plus held plus runner tips plus
            free balance plus money owed for the next payday.
          </li>
          <li>A second run right now would be refused.</li>
        </ul>
        <p>
          It also lists who ran payday, marked ours or outside, and every movement of money with
          its payment hash and an explorer link where one is available. The whole ledger downloads
          as CSV. The VERIFIED stamp only shows when every check passes. If one fails, the page
          says what failed in plain words.
        </p>
      </>
    ),
  },
  {
    id: "money",
    title: "Your money in a group",
    body: (
      <p>
        The balance splits three ways. Money owed for the next payday is set aside. Held shares
        belong to the people they are held for. Only the free balance can be withdrawn by the
        employer, and the group page shows that limit before you type. Handing the group to a new
        employer takes two steps: the current employer names the new wallet, then the new
        employer accepts. Closing a group needs the group name typed exactly. It stops future
        paydays, and paydays that already started, plus held shares, can still be paid and
        collected.
      </p>
    ),
  },
  {
    id: "limits",
    title: "Limits, plainly",
    body: (
      <ul>
        <li>Not audited. This is hackathon software on a testnet. Do not treat it as safe for real money.</li>
        <li>Amounts are public. Anyone can see who is in a group and what each person is paid.</li>
        <li>Testnet {ASSET} has no real value. Payments prove the flow, not a salary.</li>
        <li>A group holds at most 100 people. Your own group period starts at 60 seconds. The 5 second period is the live demo only.</li>
        <li>A test wallet lives in one browser only. Clear that browser storage and the test wallet is gone. It holds test money only.</li>
        <li>If the group balance runs out, shares are held and owed until the employer tops up. No wallet is auto debited.</li>
      </ul>
    ),
  },
];

export default function Docs() {
  return (
    <main className="ledger-bg">
      <div className="mx-auto max-w-[1240px] px-4 py-12 lg:py-8">
        <p className="text-[13px] font-bold uppercase tracking-[0.22em] text-pine">Docs</p>
        <h1 className="mt-3 max-w-3xl font-display text-5xl font-black uppercase tracking-tight text-pine-ink sm:text-6xl">
          Plain words. <span className="italic text-pine">No fine print games.</span>
        </h1>

        <section className="dark-ledger mt-10 rounded-none bg-pine p-6 text-cream sm:p-8" aria-labelledby="judge-h">
          <h2 id="judge-h" className="font-display text-3xl font-black uppercase sm:text-4xl">
            The two minute path
          </h2>
          <ol className="stagger mt-5 grid gap-4 md:grid-cols-5">
            {[
              "Open the home page. The live demo group is already there, counting down its 5 second period, auto-run on, free balance covering future paydays.",
              "Watch the countdown land. Auto-run pays everyone every 5 seconds, payslips stamped PAID, last 5 paydays shown. Or press Run payday manually while due and earn the tip.",
              "The Run button then reads Not due yet, and a second run for the same period is refused. Nobody gets paid twice.",
              "Open the proof page. Every check re-runs, every cent accounted for.",
              "Get a test wallet in one click, topped up automatically to 10001 test money. Create your own group with a 2 minute period, fund it, and watch it pay itself.",
            ].map((step, i) => (
              <li key={step} className="card-lift rounded-none border border-cream/25 p-4">
                <span className="font-display text-3xl font-black uppercase text-cream/60">{i + 1}</span>
                <p className="mt-2 text-sm leading-relaxed text-cream/90">{step}</p>
              </li>
            ))}
          </ol>
          <div className="mt-6 flex flex-wrap gap-3">
            <button
              onClick={() => go("/")}
              className="press rounded-none bg-cream px-6 py-3 text-[15px] font-black text-pine shadow-[4px_4px_0_#02120b] hover:bg-cream-3"
            >
              Start on the home page
            </button>
            <button
              onClick={() => go("/create")}
              className="press rounded-none border border-cream/50 px-6 py-3 text-[15px] font-bold text-cream hover:bg-cream hover:text-pine"
            >
              Create a 2 minute group
            </button>
          </div>
        </section>

        <div className="mt-14 grid gap-12 lg:grid-cols-[220px_1fr]">
          <nav className="hidden lg:block" aria-label="Docs sections">
            <ul className="sticky top-28 space-y-2">
              {SECTIONS.map((s) => (
                <li key={s.id}>
                  <a href={`#/docs`} onClick={(e) => { e.preventDefault(); document.getElementById(s.id)?.scrollIntoView({ behavior: "smooth" }); }} className="text-sm font-semibold text-pine-ink/65 underline-offset-4 hover:text-pine hover:underline">
                    {s.title}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
          <div className="max-w-3xl space-y-12">
            {SECTIONS.map((s, i) => (
              <section key={s.id} id={s.id} className="scroll-mt-28">
                <p className="font-mono text-xs font-bold uppercase tracking-[0.2em] text-pine/60">
                  {String(i + 1).padStart(2, "0")}
                </p>
                <h2 className="mt-1 font-display text-4xl font-black uppercase tracking-tight text-pine-ink">{s.title}</h2>
                <div className="mt-3 space-y-3 text-[17px] leading-relaxed text-pine-ink/80 [&_li]:ml-5 [&_li]:list-disc [&_ul]:space-y-2">
                  {s.body}
                </div>
              </section>
            ))}
            <div className="rounded-none border border-pine-ink bg-cream-3 p-6 sm:p-8">
              <h2 className="font-display text-3xl font-black uppercase text-pine-ink">Ready when the countdown lands</h2>
              <p className="mt-2 text-pine-ink/75">Create a group, fund it, and let payday run itself.</p>
              <PrimaryButton className="mt-5" onClick={() => go("/create")}>
                Create your group
              </PrimaryButton>
            </div>
          </div>
        </div>
      </div>
    </main>
  );
}
