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
          Raba is scheduled payday for a group. The group owner lists 1 to 100 people and what
          each person gets, then puts money in once. When the countdown lands, your group pays
          everyone once, in order, and leaves a receipt for each person. The demo group has
          auto-pay off, so you run its payday yourself.
        </p>
        <p>
          This is a test version on Fiber. {ASSET_NOTE} The money here proves the product works.
          It is not real money.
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
          Your group can pay from every 60 seconds to every 366 days, and auto-pay is on by
          default. When payday is due, it pays the oldest waiting payday first. The payday tip
          goes to Raba auto-pay and is shown plainly on the receipt. The demo group is different
          on purpose: it counts down 2 minutes with auto-pay off, then waits. Nothing pays
          until you press Run payday, and only one payday is ever due at a time.
        </p>
        <p>
          Anyone can press Run payday when it is due: the group owner, someone in the group,
          or a stranger. That person earns the payday tip, between 0 and 10 {ASSET}. The group
          owner can pause auto-pay on their own group. Before payday is due, pressing Run payday
          is refused. After you run the demo, its next 2 minute countdown starts from that press.
        </p>
        <p>
          One press pays one payday. Pressing again for the same payday is refused, so nobody is
          paid twice and paydays cannot be skipped or paid out of order.
        </p>
        <p>
          If one person cannot be paid, their money stays safe in the group instead of being lost
          or stopping everyone else. They can collect it later with one press.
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
          Get a test wallet in one click. It is made in your browser and stays in that browser
          only, with no key shown anywhere. Or connect an existing wallet: JoyID Passkey,
          MetaMask or SubWallet. Either wallet is refilled automatically to 10001 test {ASSET}
          once a day. No button and no approval are needed to receive the refill.
        </p>
        <p>
          Name the group, add each person with a name, wallet address and amount. Choose how
          often payday happens, when the first payday is, and the payday tip. Your wallet
          approves creating the group. Then add money from your wallet balance. My Groups shows
          the countdown, auto-pay on or off, paydays waiting, and how many future paydays the
          money left can cover.
        </p>
        <p>
          The demo group needs no wallet and is separate from your wallet money. Every page can
          be read with no wallet. Creating a group, adding money, taking spare money out and
          collecting waiting money all need wallet approval. If the group does not hold enough,
          money waits safely until the owner adds more. Raba never takes money from your wallet
          by itself.
        </p>
      </>
    ),
  },
  {
    id: "run",
    title: "Auto-pay for your group, manual for the demo",
    body: (
      <>
        <p>
          Watch the countdown. On your own group, when it lands, auto-pay pays everyone and
          receipts appear marked Paid. No press is needed. On the demo group, auto-pay is off:
          the countdown lands, payday waits, and you press Run payday yourself and earn the tip.
          Anyone can press it when payday is due, on any group. The button cannot be pressed
          when nothing is due.
        </p>
        <p>
          Once a payday is due and not paid yet, the people list cannot change. Nobody can change
          amounts or swap a wallet address for that payday. Changes open again after it is paid.
        </p>
      </>
    ),
  },
  {
    id: "payslips",
    title: "Receipts",
    body: (
      <p>
        Every payment, and every amount waiting to collect, gets a receipt: person, amount,
        payday number, time and payment record where there is one. Receipts are public. You can
        see every receipt, or connect your wallet and see only yours. The demo shows the last 5
        paydays. Older demo paydays are added together on the Receipts page so the totals still
        match. Waiting means the money is safe in the group, not lost.
      </p>
    ),
  },
  {
    id: "proof",
    title: "Check the payments",
    body: (
      <>
        <p>The Receipts page checks the payment records again every time it loads:</p>
        <ul>
          <li>Everyone was paid once per payday, and paydays follow in order.</li>
          <li>Every receipt matches a payment amount. Paid receipts also match their payment record.</li>
          <li>Money put in matches money paid out, money waiting, payday tips, money left, and money set aside for the next payday.</li>
          <li>Pressing Run payday again now would be refused when nothing new is due.</li>
        </ul>
        <p>
          It also shows who pressed Run payday, marked Raba auto-pay or someone else, and every
          payment in one list you can download. The All matches stamp only shows when every check
          passes. If one fails, the page says why in plain words.
        </p>
      </>
    ),
  },
  {
    id: "money",
    title: "Your money in a group",
    body: (
      <p>
        Group money is split three ways: money set aside for the next payday, money waiting for
        people to collect, and spare money left for future paydays. Only spare money can be
        taken out by the group owner, and the group page shows that limit before you type.
        Passing the group to a new owner takes two steps: the current owner names the new
        wallet, then the new owner accepts. Closing a group needs the group name typed exactly.
        It stops future paydays. Paydays already due and money waiting to collect can still be
        paid.
      </p>
    ),
  },
  {
    id: "limits",
    title: "Limits, plainly",
    body: (
      <ul>
        <li>Not audited. This is hackathon software on a test network. Do not treat it as safe for real money.</li>
        <li>Amounts are public. Anyone can see who is in a group and what each person is paid.</li>
        <li>Test {ASSET} has no real value. Payments prove the flow, not a salary.</li>
        <li>A group holds at most 100 people. Your own group pays at most once every 60 seconds. The demo counts down 2 minutes and waits for you to press Run payday.</li>
        <li>A test wallet lives in one browser only. Clear that browser storage and the test wallet is gone.</li>
        <li>If the group runs short, money waits safely until the owner adds more. Raba never takes money from your wallet by itself.</li>
      </ul>
    ),
  },
  {
    id: "technical",
    title: "Technical notes",
    body: (
      <>
        <p>
          For judges and builders: Raba runs on Fiber testnet on CKB testnet (Aggron). The
          service runs its own Fiber nodes and a payment channel between them for the demo group.
          Demo payments move over that Fiber channel and each payment hash is recorded. Wallet
          groups are paid to CKB testnet wallet addresses, and wallet balance is read live from
          chain cells, minus amounts already committed to groups.
        </p>
        <p>
          {ASSET} is a self-issued test dollar on CKB testnet, used because the RUSD faucet was
          down during the hackathon. It is not RUSD and not USDC. The service holds the payday
          rules, checks due groups every few seconds, keeps persistent state in service-only
          storage, and verifies wallet signatures for actions that move money. The web app is
          static and calls the service for live data.
        </p>
      </>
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
              "Open the home page. The live demo group is already there, due and ready to run, auto-pay off for the demo, money left covering future paydays.",
              "Press Run payday yourself: everyone is paid, payslips stamped PAID, last 5 paydays shown, and you earn the tip. Then the 2 minute countdown to the next one starts.",
              "The next countdown starts from your press. The Run button reads Not due yet, and a second press for the same payday is refused. Nobody gets paid twice.",
              "Open Receipts. Every payment is checked again and every amount is accounted for.",
              "Get a test wallet in one click, refilled automatically to 10001 test money. Create your own group with a 2 minute payday, add money, and watch it pay itself. Auto-pay is on for your group.",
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
              <p className="mt-2 text-pine-ink/75">Create a group, add money, and let auto-pay handle payday.</p>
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
