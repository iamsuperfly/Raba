import React from "react";
import { api, type Group, type Payslip } from "../api";
import { Countdown, GhostButton, Notice, PayslipCard, Stamp, go, orderPayslips } from "../components/ui";
import { ASSET, periodLabel, rusd, shortAddress } from "../lib";
import { useWallet } from "../wallet";

export default function Home() {
  const wallet = useWallet();
  const [group, setGroup] = React.useState<Group | null>(null);
  const [payslips, setPayslips] = React.useState<Payslip[]>([]);
  const [others, setOthers] = React.useState<Group[]>([]);
  const [message, setMessage] = React.useState<{ kind: "good" | "plain"; text: string } | null>(null);
  const [running, setRunning] = React.useState(false);
  const [justRan, setJustRan] = React.useState(false);

  const load = React.useCallback(async () => {
    const { groups } = await api.listGroups();
    if (groups.length === 0) return;
    // Feature the healthiest open group: most runway first, newest
    // wins a tie. An old empty demo group must never sit on the home
    // card while a fresh funded one exists behind it.
    const ranked = [...groups].sort((a, b) => {
      const openRank = Number(b.status === "open") - Number(a.status === "open");
      if (openRank !== 0) return openRank;
      const demoRank =
        Number(b.name === "Demo crew") - Number(a.name === "Demo crew");
      if (demoRank !== 0) return demoRank;
      if (b.runwayPaydays !== a.runwayPaydays) return b.runwayPaydays - a.runwayPaydays;
      return b.createdAt.localeCompare(a.createdAt);
    });
    const first = ranked[0];
    const detail = await api.getGroup(first.id);
    setGroup(detail.group);
    setPayslips(detail.payslips);
    // More groups: real open groups only. Closed groups and demo
    // reseeds are history, never a list of duplicates, and the list
    // is capped so it cannot grow without end.
    setOthers(
      ranked
        .filter((g) => g.id !== first.id && g.status === "open" && g.name !== "Demo crew")
        .slice(0, 6),
    );
  }, []);

  React.useEffect(() => {
    load().catch(() => setMessage({ kind: "plain", text: "The group could not be loaded. Reload the page to try again." }));
    // Poll every few seconds so a payday run by someone else, or an
    // automatic payday on your own group, appears with no reload.
    // The countdown itself ticks on this page. Polling every second
    // hammered the small hosted service for no gain.
    const timer = setInterval(() => void load().catch(() => undefined), 5_000);
    return () => clearInterval(timer);
  }, [load]);

  const run = async () => {
    if (!group || running) return;
    setRunning(true);
    setMessage(null);
    try {
      const result = await api.runPayday(group.id, wallet.address ?? "");
      if (!result.ok) {
        setMessage({ kind: "plain", text: result.reason ?? "Payday could not be paid." });
      } else {
        setJustRan(true);
        const paid = result.payslips.filter((s) => s.status === "paid").length;
        const held = result.payslips.filter((s) => s.status === "held").length;
        setMessage({
          kind: "good",
          text: `Payday done. ${paid} ${paid === 1 ? "person was" : "people were"} paid${held ? `, ${held} ${held === 1 ? "person has money" : "people have money"} waiting to collect` : ""}. Payday tip: ${rusd(result.tipCents)} ${ASSET}. Pressing again will not pay anyone twice.`,
        });
      }
      await load();
    } catch (e) {
      setMessage({ kind: "plain", text: e instanceof Error ? e.message : "Payday could not be paid." });
    } finally {
      setRunning(false);
    }
  };

  const lastPeriod = payslips.length ? Math.max(...payslips.map((s) => s.periodIndex)) : 0;
  const lastSlips = orderPayslips(payslips.filter((s) => s.periodIndex === lastPeriod && s.status !== "claimed"), group?.people.map((person) => person.id) ?? []);
  // Due means a started payday is unpaid. With auto-pay off, like
  // the demo, it waits there until someone presses Run payday.
  const due = group ? group.owedPeriods > 0 && group.status === "open" : false;
  const isDemo = group?.name === "Demo crew";

  return (
    <main>
      <section>
        <div className="mx-auto grid max-w-[1240px] gap-4 px-3 pb-8 pt-3 sm:px-4 sm:pb-10 sm:pt-4 lg:grid-cols-[1fr_1.15fr] lg:gap-6">
          <div className="box order-2 flex flex-col justify-center p-5 sm:p-8 lg:order-1">
            <p className="text-[13px] font-bold uppercase tracking-[0.22em] text-pine">
              Scheduled payday · test version · {ASSET}
            </p>
            <h1 className="mt-3 font-display text-[38px] font-black uppercase leading-[0.98] tracking-tight text-pine-ink sm:mt-4 sm:text-[64px]">
              Payday that
              <br />
              <span className="text-pine">runs itself.</span>
            </h1>
            <p className="mt-3 max-w-md text-base leading-relaxed text-pine-ink/75 sm:mt-5 sm:text-lg">
              Put your group and their amounts in once. Put money in. Your group pays itself when the
              countdown lands, everyone paid once, in order, with a receipt to prove it. The demo group
              beside this has auto-pay off, so try it yourself: press Run payday when it is due and earn
              the payday tip.
            </p>
            <div className="mt-5 flex flex-wrap gap-2.5 sm:mt-7 sm:gap-3">
              {wallet.address ? (
                <button
                  onClick={() => go("/my-groups")}
                  className="press rounded-none bg-pine px-6 py-3 text-[15px] font-bold text-cream shadow-[4px_4px_0_#02120b] hover:bg-pine-deep"
                >
                  My Groups
                </button>
              ) : (
                <button
                  onClick={() => void wallet.getTestWallet()}
                  className="press rounded-none bg-pine px-6 py-3 text-[15px] font-bold text-cream shadow-[4px_4px_0_#02120b] hover:bg-pine-deep"
                >
                  {wallet.hasTestWallet ? "Open test wallet" : "Get test wallet"}
                </button>
              )}
              <button
                onClick={() => go("/create")}
                className="press rounded-none border-2 border-pine-ink bg-white px-6 py-3 text-[15px] font-bold text-pine-ink shadow-[4px_4px_0_#02120b]"
              >
                Create your group
              </button>
              <GhostButton onClick={() => go("/docs")}>How it works</GhostButton>
            </div>
            {!wallet.address && (
              <p className="mt-3 max-w-md text-sm leading-relaxed text-pine-ink/65">
                Test wallet: one click, made in this browser and stored in this
                browser only, test money refilled automatically to 10001 test{" "}
                {ASSET} once a day. Or{" "}
                <button
                  onClick={wallet.connect}
                  className="font-bold text-pine underline decoration-pine/40 underline-offset-4"
                >
                  connect an existing wallet
                </button>{" "}
                (JoyID, MetaMask or SubWallet).
              </p>
            )}
            <dl className="mt-6 grid grid-cols-3 gap-px border-2 border-pine-ink bg-pine-ink sm:mt-10">
              {[
                ["1 to 100", "people per group"],
                ["2 min", "demo countdown, you press Run"],
                ["Once", "never paid twice"],
              ].map(([v, k]) => (
                <div key={k} className="bg-cream px-3 py-3">
                  <dt className="sr-only">{k}</dt>
                  <dd className="font-display text-2xl font-black uppercase text-pine">{v}</dd>
                  <dd className="text-[13px] text-pine-ink/65">{k}</dd>
                </div>
              ))}
            </dl>
          </div>

          <div className="card-lift relative order-1 overflow-hidden border-2 border-pine-ink bg-pine p-4 text-cream shadow-[6px_6px_0_#02120b] sm:p-7 sm:shadow-[8px_8px_0_#02120b] lg:order-2">
            {!group ? (
              <p className="py-20 text-center font-mono text-sm text-cream/70">Loading the live group...</p>
            ) : (
              <div className="relative">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="flex items-center gap-2 text-[12px] font-bold uppercase tracking-[0.2em] text-cream/70">
                      <span className="live-dot inline-block h-2 w-2 rounded-none bg-cream" />
                      Live group · {periodLabel(group.periodSeconds)}
                    </p>
                    <h2 className="mt-1.5 font-display text-3xl font-black uppercase leading-none sm:mt-2 sm:text-5xl">{group.name}</h2>
                  </div>
                  <Stamp tone="cream">{group.status === "open" ? "Open" : "Closed"}</Stamp>
                </div>

                <div className="mt-4 flex flex-wrap items-end justify-between gap-x-4 gap-y-3 border-y border-cream/20 py-3.5 sm:mt-7 sm:py-5">
                  <div>
                    <p className="text-[12px] font-bold uppercase tracking-[0.2em] text-cream/70">
                      {due && group.autoRun
                        ? "Paying now, next payday in"
                        : due
                          ? "Payday is due. It waits for you"
                          : "Next payday in"}
                    </p>
                    <Countdown targetIso={group.nextPaydayAt} periodSeconds={group.periodSeconds} big waiting={due && !group.autoRun} />
                    <p className="mt-1 text-[13px] font-semibold text-cream/75">
                      {due && !group.autoRun
                        ? "Auto-pay is off, so nothing pays until you press Run payday."
                        : `Next payday ${new Date(group.nextPaydayAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}`}
                    </p>
                  </div>
                  <div className="text-left sm:text-right">
                    <p className="text-[12px] font-bold uppercase tracking-[0.2em] text-cream/70">Money left covers</p>
                    <p className="font-display text-3xl font-black uppercase leading-none sm:text-4xl">
                      {group.runwayPaydays.toLocaleString()} <span className="text-xl font-bold">paydays</span>
                    </p>
                    <p className="mt-1 font-mono text-sm text-cream/75">
                      {rusd(group.balanceCents)} {ASSET} in the group
                    </p>
                    <p className="mt-1 text-sm font-bold text-cream/85">
                      {isDemo ? "Auto-pay off for the demo, try it yourself" : `Auto-pay ${group.autoRun ? "on" : "off"}`}
                      {group.owedPeriods > 0 ? ` · ${group.owedPeriods} payday waiting` : ""}
                    </p>
                  </div>
                </div>

                <ul className="divide-y divide-cream/15">
                  {group.people.filter((p) => p.active).map((p) => (
                    <li key={p.id} className="flex items-baseline gap-3 py-2 sm:py-3">
                      <span className="min-w-0 flex-1 truncate font-display text-base font-bold sm:text-lg">{p.name}</span>
                      <span className="hidden font-mono text-[11px] text-cream/55 sm:inline" title={p.address}>
                        {shortAddress(p.address)}
                      </span>
                      {p.heldCents > 0 && (
                        <span className="whitespace-nowrap rounded-none border border-cream/50 px-2 py-0.5 text-[11px] font-bold uppercase tracking-wider">
                          <span className="hidden sm:inline">{rusd(p.heldCents)} </span>waiting
                        </span>
                      )}
                      <span className="ml-auto whitespace-nowrap font-mono text-lg font-bold tabular-nums">
                        {rusd(p.amountCents)} <span className="text-xs font-semibold text-cream/70">{ASSET}</span>
                      </span>
                    </li>
                  ))}
                </ul>

                <div className="mt-3.5 flex flex-col gap-2.5 sm:mt-5 sm:flex-row sm:items-center sm:gap-3">
                  <button
                    onClick={run}
                    disabled={running || !due}
                    className="press shrink-0 whitespace-nowrap rounded-none bg-cream px-6 py-2.5 text-base font-black text-pine shadow-[4px_4px_0_#02120b] hover:bg-cream-3 disabled:opacity-60 sm:px-8 sm:py-3.5"
                  >
                    {running ? "Running payday..." : due ? "Run payday" : "Not due yet"}
                  </button>
                  <p className="text-sm leading-snug text-cream/75">
                    {group.autoRun
                      ? "Auto-pay is on, payday pays itself. Anyone can also press Run payday for the tip"
                      : isDemo
                        ? "Auto-pay off for the demo, try it yourself. When the countdown lands it waits for you. Press Run payday and earn the tip"
                        : "Auto-pay is off. Anyone can press Run payday for the tip"}{" "}
                    {rusd(group.runnerTipCents)} {ASSET}.
                    {!wallet.address && " No wallet needed to look around."}
                  </p>
                  <button
                    onClick={() => go(`/group/${group.id}`)}
                    className="whitespace-nowrap text-sm font-bold text-cream underline decoration-cream/40 underline-offset-4 hover:decoration-cream sm:ml-auto"
                  >
                    Open group
                  </button>
                </div>
                {message && (
                  <div className="mt-4">
                    <Notice kind={message.kind}>{message.text}</Notice>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </section>

      {lastSlips.length > 0 && (
        <section className="mx-auto max-w-[1240px] px-3 pb-8 sm:px-4 sm:pb-10">
          <div className="box flex flex-wrap items-center justify-between gap-3 px-4 py-3">
            <h2 className="text-[15px] font-extrabold uppercase tracking-[0.04em] text-pine-ink">
              Last payday #{lastPeriod}, receipt by receipt
              {group?.name === "Demo crew" ? " · demo counts down 2 minutes, last 5 paydays on the group page" : ""}
            </h2>
            <button
              onClick={() => group && go(`/proof/${group.id}`)}
              className="text-sm font-bold text-pine underline decoration-pine/40 underline-offset-4 hover:decoration-pine"
            >
              Check every payment
            </button>
          </div>
          <div className="mt-4 grid gap-4 sm:mt-5 sm:grid-cols-2 sm:gap-5 lg:grid-cols-4">
            {lastSlips.map((s, i) => (
              <PayslipCard key={s.id} slip={s} animate={justRan} index={i} />
            ))}
          </div>
        </section>
      )}

      <section className="mx-auto max-w-[1240px] px-3 pb-8 sm:px-4 sm:pb-10">
        <div className="stagger grid gap-4 sm:gap-5 md:grid-cols-3">
          {[
            ["1. Set the group", "Names, wallet addresses, amounts, and how often payday lands. Two minutes or two weeks, your call."],
            ["2. Put money in once", "Money for the next payday is set aside. Money that could not be sent stays safe. Only spare money can come back out."],
            ["3. Payday runs itself", "Your group pays everyone once, in order, when the time lands. The demo waits for you to press Run payday. A second press is refused. Receipts prove the rest."],
          ].map(([title, body]) => (
            <article key={title} className="box">
              <h3 className="box-head text-pine-ink">{title}</h3>
              <p className="p-4 text-[15px] leading-relaxed text-pine-ink/80">{body}</p>
            </article>
          ))}
        </div>
      </section>

      {others.length > 0 && (
        <section className="mx-auto max-w-[1240px] px-3 pb-8 sm:px-4 sm:pb-10">
          <div className="box">
            <h2 className="box-head text-pine-ink">More groups</h2>
            <ul className="divide-y divide-pine-ink/15">
            {others.map((g) => (
              <li key={g.id}>
                <button onClick={() => go(`/group/${g.id}`)} className="group-row flex w-full flex-wrap items-baseline gap-x-4 gap-y-1 rounded-none px-2 py-3 text-left sm:py-4">
                  <span className="font-display text-xl font-bold text-pine-ink">{g.name}</span>
                  <span className="text-sm text-pine-ink/60">
                    {g.people.filter((p) => p.active).length} people · {periodLabel(g.periodSeconds)}
                  </span>
                  <span className="ml-auto font-mono text-sm font-bold text-pine">
                    {rusd(g.totalPerPeriodCents)} {ASSET} per payday
                  </span>
                </button>
              </li>
            ))}
            </ul>
          </div>
        </section>
      )}
    </main>
  );
}
