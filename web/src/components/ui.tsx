import React from "react";
import { api, type Group, type Payslip } from "../api";
import { ASSET, ASSET_NOTE, countdownParts, dateTime, nextBoundaryMs, periodLabel, rusd, shortAddress, useNow } from "../lib";
import { useWallet } from "../wallet";

export const go = (path: string) => {
  window.location.hash = path;
};

/*
  The Proof link points at the first group the service returns, never a
  fixed id. With no group yet it points home. In demo mode the first group
  is the labelled demo group, so the link still lands on its proof.
*/
let proofPathCache: { at: number; path: string } | null = null;
function useProofPath(): string {
  const [path, setPath] = React.useState(proofPathCache?.path ?? "/");
  React.useEffect(() => {
    let live = true;
    const load = () => {
      if (proofPathCache && Date.now() - proofPathCache.at < 1000) {
        setPath(proofPathCache.path);
        return;
      }
      api
        .listGroups()
        .then(({ groups }) => {
          const ranked = [...groups].sort((a, b) => {
            const openRank = Number(b.status === "open") - Number(a.status === "open");
            if (openRank !== 0) return openRank;
            const demoRank =
              Number(b.name === "Demo crew") - Number(a.name === "Demo crew");
            if (demoRank !== 0) return demoRank;
            if (b.runwayPaydays !== a.runwayPaydays)
              return b.runwayPaydays - a.runwayPaydays;
            return b.createdAt.localeCompare(a.createdAt);
          });
          const next = ranked[0] ? `/proof/${ranked[0].id}` : "/";
          proofPathCache = { at: Date.now(), path: next };
          if (live) setPath(next);
        })
        .catch(() => {
          if (live) setPath("/");
        });
    };
    load();
    window.addEventListener("hashchange", load);
    return () => {
      live = false;
      window.removeEventListener("hashchange", load);
    };
  }, []);
  return path;
}

const NavIcon = ({ label, size = 22 }: { label: string; size?: number }) => {
  const common = {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 2.2,
    strokeLinecap: "square" as const,
    strokeLinejoin: "miter" as const,
    "aria-hidden": true,
  };
  if (label === "Home")
    return (
      <svg {...common}>
        <path d="M3 11 L12 3 L21 11" />
        <path d="M5 9.5 V21 H19 V9.5" />
        <path d="M9.5 21 V14 H14.5 V21" />
      </svg>
    );
  if (label === "Create group")
    return (
      <svg {...common}>
        <circle cx="9" cy="8" r="3.5" />
        <path d="M2.5 21 C2.5 16.5 5.5 14 9 14 C12.5 14 15.5 16.5 15.5 21" />
        <path d="M18.5 5 V13 M14.5 9 H22.5" />
      </svg>
    );
  if (label === "My Groups")
    return (
      <svg {...common}>
        <rect x="3" y="7" width="18" height="13" />
        <path d="M3 11 H21 M16 15.5 H18.5" />
      </svg>
    );
  if (label === "Receipts")
    return (
      <svg {...common}>
        <path d="M12 3 L20 5.5 V11 C20 16 16.5 19.5 12 21 C7.5 19.5 4 16 4 11 V5.5 Z" />
        <path d="M8.5 11.5 L11 14 L15.5 9" />
      </svg>
    );
  return (
    <svg {...common}>
      <path d="M5 3 H19 V21 H5 Z" />
      <path d="M8.5 8 H15.5 M8.5 12 H15.5 M8.5 16 H12.5" />
    </svg>
  );
};

export function Header({ route }: { route: string }) {
  const wallet = useWallet();
  const proofPath = useProofPath();
  const links: [string, string][] = [
    ["Home", "/"],
    ["Create group", "/create"],
    ["My Groups", "/my-groups"],
    ["Receipts", proofPath],
    ["Docs", "/docs"],
  ];
  const active = (label: string, p: string) =>
    label === "Receipts"
      ? route.startsWith("/proof/")
      : p === "/"
        ? route === "/"
        : route.startsWith(p.split("/").slice(0, 2).join("/"));
  return (
    <>
      <div className="mx-auto w-full max-w-[1240px] px-2 sm:px-4">
        <header className="flex items-center justify-between gap-2 bg-pine-ink px-2.5 py-2 text-cream sm:gap-3 sm:px-4 sm:py-2.5">
          <button onClick={() => go("/")} className="logo-link flex shrink-0 items-center gap-2 text-left sm:gap-2.5" aria-label="Raba home">
            <img src="/raba-logo.svg" alt="" className="logo-mark block h-7 w-7 shrink-0 sm:h-8 sm:w-8" />
            <span className="min-w-0">
              <span className="block text-[19px] font-extrabold leading-none tracking-[0.04em] sm:text-[20px]">RABA</span>
              <span className="mt-1 hidden whitespace-nowrap text-[11px] font-semibold uppercase tracking-[0.08em] text-cream/60 sm:block">
                Scheduled payday
              </span>
            </span>
          </button>
          <div className="ml-auto flex shrink-0 items-center gap-1.5 sm:gap-2">
            {wallet.address ? (
              <>
                <span className="hidden text-right sm:block">
                  <span className="block text-[11px] font-semibold uppercase tracking-wider text-cream/60">
                    {wallet.kind === "test"
                      ? "Test wallet, this browser only"
                      : `${wallet.walletName ?? "Wallet"} `}
                  </span>
                  <span className="block font-mono text-xs font-bold text-cream" title={wallet.address}>
                    {shortAddress(wallet.address)}
                  </span>
                </span>
                <button
                  onClick={wallet.disconnect}
                  className="press whitespace-nowrap border border-pine bg-pine px-2.5 py-1.5 text-[13px] font-bold text-cream hover:bg-pine-deep sm:px-4 sm:py-2 sm:text-sm"
                >
                  Disconnect
                </button>
              </>
            ) : (
              <>
                <button
                  onClick={() => void wallet.getTestWallet()}
                  className="press whitespace-nowrap border border-pine bg-pine px-2.5 py-1.5 text-[13px] font-bold text-cream hover:bg-pine-deep sm:px-4 sm:py-2 sm:text-sm"
                >
                  <span className="sm:hidden">{wallet.hasTestWallet ? "Test wallet" : "Get wallet"}</span>
                  <span className="hidden sm:inline">{wallet.hasTestWallet ? "Open test wallet" : "Get test wallet"}</span>
                </button>
                <button
                  onClick={wallet.connect}
                  className="press whitespace-nowrap border border-cream/40 px-2.5 py-1.5 text-[13px] font-bold text-cream hover:bg-pine-deep sm:px-3.5 sm:py-2 sm:text-sm"
                >
                  <span className="sm:hidden">Connect</span>
                  <span className="hidden sm:inline">Connect existing wallet</span>
                </button>
              </>
            )}
          </div>
        </header>
        <nav className="hidden items-center gap-2 border-b-2 border-pine-ink py-3 md:flex" aria-label="Main">
          {links.map(([label, path]) => (
            <button
              key={label}
              onClick={() => go(path)}
              data-active={active(label, path)}
              aria-current={active(label, path) ? "page" : undefined}
              className={`nav-pill flex items-center gap-2 whitespace-nowrap border-2 border-pine-ink px-4 py-2 text-sm font-bold ${
                active(label, path)
                  ? "bg-pine-ink text-pine-soft"
                  : "bg-white text-pine-ink hover:bg-cream"
              }`}
            >
              <NavIcon label={label} size={17} />
              {label}
            </button>
          ))}
          <span className="ml-auto text-[13px] font-semibold text-pine-ink/70">
            Live test version on Fiber · {ASSET}
          </span>
        </nav>
      </div>
      <nav
        className="fixed inset-x-0 bottom-0 z-40 flex border-t-2 border-pine-ink bg-white md:hidden"
        aria-label="Main mobile"
      >
        {links.map(([label, path]) => (
          <button
            key={label}
            onClick={() => go(path)}
            data-active={active(label, path)}
            aria-current={active(label, path) ? "page" : undefined}
            className={`flex min-w-0 flex-1 flex-col items-center gap-1 border-r border-pine-ink px-1 pb-2 pt-2.5 last:border-r-0 ${
              active(label, path) ? "bg-pine-ink text-pine-soft" : "bg-white text-pine-ink"
            }`}
          >
            <NavIcon label={label} size={23} />
            <span className="whitespace-nowrap text-[11px] font-bold leading-none">
              {label === "Create group" ? "Create" : label === "My Groups" ? "Mine" : label}
            </span>
          </button>
        ))}
      </nav>
    </>
  );
}

export function DemoNotice({ demo }: { demo: boolean }) {
  if (!demo) return null;
  return (
    <div className="border-b border-pine-ink bg-pine text-cream" role="status">
      <p className="mx-auto max-w-[1240px] px-3 py-1.5 text-center text-xs font-medium leading-snug sm:py-2 sm:text-[13px]">
        <span className="mr-1.5 inline-block h-1.5 w-1.5 rounded-none bg-cream live-dot align-middle sm:mr-2 sm:h-2 sm:w-2" />
        <span className="sm:hidden">Demo only: live payments are not connected. This is not live money and resets on reload.</span>
        <span className="hidden sm:inline">
          This is a demo because live payments are not connected. Figures here are for trying Raba, not live money. Everything resets when you reload.
        </span>
      </p>
    </div>
  );
}

export function Stamp({ children, tone = "pine", animate = false, delayMs = 0 }: { children: React.ReactNode; tone?: "pine" | "cream"; animate?: boolean; delayMs?: number }) {
  return (
    <span
      style={animate && delayMs ? { animationDelay: `${delayMs}ms` } : undefined}
      className={`stamp inline-block text-[11px] font-bold ${animate ? "stamp-in" : ""} ${
        tone === "pine" ? "text-pine" : "text-cream"
      }`}
    >
      {children}
    </span>
  );
}

export function Countdown({
  targetIso,
  periodSeconds,
  big = false,
  waiting = false,
}: {
  targetIso: string;
  periodSeconds?: number;
  big?: boolean;
  // True when payday is due and auto-pay is off, so it waits for a
  // person. The countdown lands and stays on Due now instead of
  // rolling toward a second payday nobody owes yet.
  waiting?: boolean;
}) {
  const now = useNow(250);
  const size = big ? "text-[34px] leading-none sm:text-5xl" : "text-2xl";
  if (waiting && new Date(targetIso).getTime() <= now)
    return (
      <span className={`due-pulse font-display font-black tracking-tight ${size}`} role="timer" aria-label="Payday is due now. Press Run payday.">
        Due now
      </span>
    );
  // Roll a past target forward by whole periods: with auto-pay on
  // the countdown always ticks toward the next payday, never sticks
  // on due while a payday is being paid or the next poll is still
  // in flight.
  const target = new Date(nextBoundaryMs(targetIso, periodSeconds, now)).toISOString();
  const c = countdownParts(target, now);
  if (c.due)
    return (
      <span className={`due-pulse font-display font-black tracking-tight ${size}`} role="timer" aria-label="Payday is due now">
        Paying now
      </span>
    );
  return (
    <span className={`font-mono font-bold tabular-nums tracking-tight ${size}`} role="timer" aria-label={`Next payday in ${c.plain}`}>
      <span aria-hidden="true">
        {c.text.split("").map((ch, i) =>
          ch === ":" || ch === " " ? (
            <span key={i} className="inline-block">{ch === " " ? "\u00a0" : ch}</span>
          ) : (
            <span key={`${i}-${ch}`} className="countdown-digit">{ch}</span>
          ),
        )}
      </span>
    </span>
  );
}

export function PayslipCard({ slip, animate = false, index = 0 }: { slip: Payslip; animate?: boolean; index?: number }) {
  const delayMs = Math.min(index, 11) * 90;
  return (
    <article
      style={{ animationDelay: `${delayMs}ms` }}
      className="payslip-in card-lift relative overflow-hidden border-2 border-pine-ink bg-white p-3.5 sm:p-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate font-display text-lg font-bold leading-tight text-pine-ink">{slip.personName}</p>
          <p className="mt-0.5 font-mono text-[11px] text-pine-ink/55" title={slip.address}>
            {shortAddress(slip.address)}
          </p>
        </div>
        {slip.status === "held" ? (
          <Stamp>Waiting</Stamp>
        ) : (
          <Stamp animate={animate} delayMs={delayMs + 180}>Paid</Stamp>
        )}
      </div>
      <p className="mt-3 font-mono text-[26px] font-bold leading-none text-pine">
        {rusd(slip.amountCents)} <span className="text-sm font-semibold">{ASSET}</span>
      </p>
      <dl className="mt-3 space-y-1 border-t border-dashed border-pine-ink pt-3 text-xs text-pine-ink/70">
        <div className="flex justify-between gap-2">
          <dt>Payday</dt>
          <dd className="font-mono">#{slip.periodIndex}</dd>
        </div>
        <div className="flex justify-between gap-2">
          <dt>{slip.status === "held" ? "Waiting since" : "Paid at"}</dt>
          <dd>{dateTime(slip.at)}</dd>
        </div>
        {slip.paymentHash && (
          <div className="flex justify-between gap-2">
            <dt>Payment</dt>
            <dd className="font-mono" title={slip.paymentHash}>
              {slip.explorerUrl ? (
                <a className="underline decoration-pine/40 underline-offset-2 hover:text-pine" href={slip.explorerUrl} target="_blank" rel="noreferrer">
                  {shortAddress(slip.paymentHash)}
                </a>
              ) : (
                shortAddress(slip.paymentHash)
              )}
            </dd>
          </div>
        )}
        {slip.status === "held" && (
          <p className="pt-1 font-medium text-pine">This money is safe in the group. It can be collected any time.</p>
        )}
      </dl>
    </article>
  );
}

/*
  Payslips grouped by payday, latest first. Inside a payday, people keep
  group order and the payday tip sits last, whatever time each payment
  landed. Older paydays stay behind Show older so the page reads in order
  instead of dumping every period at once.
*/
export function orderPayslips(slips: Payslip[], peopleIds: string[]): Payslip[] {
  const order = new Map(peopleIds.map((id, i) => [id, i]));
  const rank = (s: Payslip) =>
    s.kind === "tip" || s.personName === "Payday tip"
      ? Number.MAX_SAFE_INTEGER
      : (order.get(s.personId) ?? order.size);
  return [...slips].sort(
    (a, b) =>
      b.periodIndex - a.periodIndex ||
      rank(a) - rank(b) ||
      a.personName.localeCompare(b.personName),
  );
}

export function PayslipPeriods({
  slips,
  peopleIds,
  animate = false,
  maxPeriods,
}: {
  slips: Payslip[];
  peopleIds: string[];
  animate?: boolean;
  // Demo receipts show the last 5 paydays only, with no older list.
  maxPeriods?: number;
}) {
  const [shownPeriods, setShownPeriods] = React.useState(maxPeriods ?? 3);
  const ordered = orderPayslips(slips, peopleIds);
  const periods: { period: number; slips: Payslip[] }[] = [];
  for (const slip of ordered) {
    const last = periods[periods.length - 1];
    if (last && last.period === slip.periodIndex) last.slips.push(slip);
    else periods.push({ period: slip.periodIndex, slips: [slip] });
  }
  const visible = periods.slice(0, maxPeriods ?? shownPeriods);
  const older = maxPeriods ? 0 : periods.length - visible.length;
  return (
    <div className="mt-6 space-y-8">
      {visible.map(({ period, slips: periodSlips }) => {
        const total = periodSlips.reduce((sum, s) => sum + s.amountCents, 0);
        const held = periodSlips.filter((s) => s.status === "held").length;
        const date = periodSlips.reduce((min, s) => (s.at < min ? s.at : min), periodSlips[0].at);
        const state = held ? `${held} kept safe to collect` : "All paid";
        return (
          <section key={period} aria-label={`Payday ${period} receipts`}>
            <div className="box flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3">
              <h3 className="text-[15px] font-extrabold uppercase tracking-[0.04em] text-pine-ink">
                Payday #{period}
              </h3>
              <span className="text-sm text-pine-ink/65">{dateTime(date)}</span>
              <span className="font-mono text-sm font-bold text-pine">
                {rusd(total)} {ASSET} total
              </span>
              <span className="text-sm font-semibold text-pine-ink/75">{state}</span>
            </div>
            <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {periodSlips.map((s, i) => (
                <PayslipCard key={s.id} slip={s} animate={animate} index={i} />
              ))}
            </div>
          </section>
        );
      })}
      {older > 0 && (
        <button
          onClick={() => setShownPeriods((n) => n + 3)}
          className="press border-2 border-pine-ink bg-white px-5 py-2.5 text-sm font-bold text-pine shadow-[4px_4px_0_0_var(--color-pine-ink)] hover:bg-pine hover:text-cream"
        >
          Show older paydays ({older} more)
        </button>
      )}
    </div>
  );
}

export type PeriodUnit = "seconds" | "minutes" | "hours" | "days";
export const PERIOD_UNIT_SECONDS: Record<PeriodUnit, number> = {
  seconds: 1,
  minutes: 60,
  hours: 3600,
  days: 86400,
};

export function PeriodPicker({
  amount,
  unit,
  onChange,
}: {
  amount: string;
  unit: PeriodUnit;
  onChange: (amount: string, unit: PeriodUnit) => void;
}) {
  const presets: [string, string, PeriodUnit][] = [
    ["2 minutes", "2", "minutes"],
    ["1 hour", "1", "hours"],
    ["1 day", "1", "days"],
    ["1 week", "7", "days"],
    ["2 weeks", "14", "days"],
    ["30 days", "30", "days"],
  ];
  const value = Number(amount);
  const seconds = value * PERIOD_UNIT_SECONDS[unit];
  const valid = Number.isFinite(seconds) && seconds >= 60 && seconds <= 366 * 86400;
  return (
    <fieldset>
      <legend className="text-sm font-bold text-pine-ink">How often is payday?</legend>
      <div className="mt-3 flex flex-wrap gap-2">
        {presets.map(([label, a, u]) => (
          <button
            key={label}
            type="button"
            onClick={() => onChange(a, u)}
            aria-pressed={amount === a && unit === u}
            className={`nav-pill rounded-none px-4 py-2 text-sm font-bold ${
              amount === a && unit === u
                ? "bg-pine text-cream"
                : "border border-pine-ink text-pine hover:bg-pine/10"
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="mt-3 flex max-w-sm gap-2">
        <input
          className="w-28 border-2 border-pine-ink bg-white px-3 py-2.5 font-mono font-bold"
          value={amount}
          onChange={(e) => onChange(e.target.value, unit)}
          inputMode="decimal"
          aria-label="How often payday happens, number"
          placeholder="2"
        />
        <select
          className="flex-1 border-2 border-pine-ink bg-white px-3 py-2.5 font-bold"
          value={unit}
          onChange={(e) => onChange(amount, e.target.value as PeriodUnit)}
          aria-label="How often payday happens, time unit"
        >
          <option value="seconds">seconds</option>
          <option value="minutes">minutes</option>
          <option value="hours">hours</option>
          <option value="days">days</option>
        </select>
      </div>
      <p className={`mt-2 text-sm font-bold ${valid ? "text-pine" : "text-red-700"}`}>
        {valid
          ? `Payday every ${amount} ${value === 1 ? unit.slice(0, -1) : unit}.`
          : "Choose a time between 60 seconds and 366 days."}
      </p>
    </fieldset>
  );
}

export function Field({
  label,
  hint,
  error,
  children,
}: {
  label: string;
  hint?: string;
  error?: string | null;
  children: React.ReactNode;
}) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-sm font-bold text-pine-ink">{label}</span>
      {children}
      {hint && !error && <span className="mt-1 block text-[13px] text-pine-ink/60">{hint}</span>}
      {error && <span className="mt-1 block text-[13px] font-semibold text-pine-deep">{error}</span>}
    </label>
  );
}

export const inputCls =
  "w-full rounded-none border-2 border-pine-ink bg-white px-3.5 py-2.5 text-[15px] font-medium text-pine-ink placeholder:text-pine-ink/40 transition";

export function PrimaryButton({
  children,
  onClick,
  disabled,
  className = "",
}: {
  children: React.ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className={`press rounded-none border-2 border-pine-ink bg-pine px-6 py-3 text-[15px] font-extrabold text-cream shadow-[4px_4px_0_#02120b] hover:bg-pine-deep disabled:cursor-not-allowed disabled:opacity-50 ${className}`}
    >
      {children}
    </button>
  );
}

export function GhostButton({
  children,
  onClick,
  disabled,
  className = "",
}: {
  children: React.ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className={`press rounded-none border-2 border-pine-ink bg-white px-5 py-2.5 text-sm font-extrabold text-pine-ink shadow-[4px_4px_0_#02120b] hover:bg-cream disabled:cursor-not-allowed disabled:opacity-50 ${className}`}
    >
      {children}
    </button>
  );
}

export function Notice({ kind, children }: { kind: "good" | "plain"; children: React.ReactNode }) {
  return (
    <div
      role="status"
      className={`notice-in rounded-none border-2 border-pine-ink px-4 py-3 text-sm font-semibold leading-relaxed shadow-[4px_4px_0_#02120b] ${
        kind === "good"
          ? "border-pine bg-pine text-cream"
          : "border-pine-ink bg-pine-mist text-pine-ink"
      }`}
    >
      {children}
    </div>
  );
}

export function GroupFacts({ group }: { group: Group }) {
  const facts: [string, string][] = [
    ["Balance", `${rusd(group.balanceCents)} ${ASSET}`],
    ["Set aside for next payday", `${rusd(group.owedCents)} ${ASSET}`],
    ["Waiting to collect", `${rusd(group.heldCents)} ${ASSET}`],
    ["You can take out", `${rusd(Math.max(0, group.freeCents))} ${ASSET}`],
    ["Money left covers", group.runwayPaydays === 1 ? "1 future payday" : `${group.runwayPaydays.toLocaleString()} future paydays`],
    ["Paydays waiting", group.owedPeriods === 1 ? "1 payday waiting" : `${group.owedPeriods} paydays waiting`],
    ["Auto-pay", group.finished ? "Off, group Finished" : group.autoRun ? "On, pays itself" : group.name === "Demo crew" ? "Off for the demo, try it yourself" : "Off, press Run payday only"],
    ["How often", periodLabel(group.periodSeconds)],
    ...(group.totalPaydays ? [["Paydays", `Payday ${Math.min(group.processedPeriods + (group.finished ? 0 : 1), group.totalPaydays)} of ${group.totalPaydays}`] as [string, string], ["Ends", group.endsAt ? new Date(group.endsAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : ""] as [string, string]] : []),
  ];
  return (
    <dl className="grid grid-cols-2 gap-px overflow-hidden border-2 border-pine-ink bg-pine-ink shadow-[6px_6px_0_#02120b] sm:grid-cols-3">
      {facts.map(([k, v]) => (
        <div key={k} className="bg-white px-3 py-2.5 sm:px-4 sm:py-3.5">
          <dt className="text-[11px] font-bold uppercase tracking-wider text-pine/70">{k}</dt>
          <dd className="mt-1 font-mono text-[15px] font-bold text-pine-ink">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Footer() {
  const proofPath = useProofPath();
  const links: { label: string; path?: string; href?: string }[] = [
    { label: "Create group", path: "/create" },
    { label: "Receipts", path: proofPath },
    { label: "Raba docs", path: "/docs" },
    { label: "GitHub", href: "https://github.com/iamsuperfly/Raba" },
  ];
  return (
    <footer className="mt-14 w-full overflow-hidden border-t-[3px] border-pine bg-pine-ink text-cream">
        <div className="w-full px-5 md:px-10">
          <div className="flex flex-wrap items-center justify-between gap-x-8 gap-y-4 border-b border-cream/20 py-7">
            <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2">
              <img src="/raba-logo.svg" alt="" className="block h-9 w-9" />
              <button onClick={() => go("/")} className="text-[18px] font-extrabold tracking-tight text-pine-soft" aria-label="Raba home">
                RABA
              </button>
              <span className="text-sm text-cream/70">
                Built by <span className="font-semibold text-pine-soft">Superfly</span>.
              </span>
            </div>
            <nav className="flex flex-wrap gap-2" aria-label="Footer">
              {links.map((l) =>
                l.href ? (
                  <a
                    key={l.label}
                    href={l.href}
                    target="_blank"
                    rel="noreferrer"
                    className="press border border-pine bg-pine px-3.5 py-2 text-sm font-bold text-cream hover:bg-pine-deep"
                  >
                    {l.label}
                  </a>
                ) : (
                  <button
                    key={l.label}
                    onClick={() => go(l.path ?? "/")}
                    className="press border border-pine bg-pine px-3.5 py-2 text-sm font-bold text-cream hover:bg-pine-deep"
                  >
                    {l.label}
                  </button>
                ),
              )}
            </nav>
          </div>
          <p className="mx-auto max-w-2xl pt-5 text-center text-sm leading-relaxed text-cream/75">
            {ASSET_NOTE} Test money, not real money.
          </p>
          <div className="footer-giant" aria-hidden="true">
            RABA
          </div>
        </div>
        <p className="w-full px-5 pb-5 pt-4 text-center font-mono text-xs leading-relaxed text-cream/60 md:px-10">
          Scheduled payday · Powered by <span className="font-semibold text-pine-soft">Fiber Network</span> ·{" "}
          <span className="font-semibold text-pine-soft">test version</span> ·{" "}
          <span className="font-semibold text-pine-soft">{ASSET}</span>
        </p>
    </footer>
  );
}
