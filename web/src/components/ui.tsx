import React from "react";
import { api, type Group, type Payslip } from "../api";
import { ASSET, ASSET_NOTE, countdownParts, dateTime, periodLabel, rusd, shortAddress, useNow } from "../lib";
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
          const next = groups[0] ? `/proof/${groups[0].id}` : "/";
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

export function Header({ route }: { route: string }) {
  const wallet = useWallet();
  const proofPath = useProofPath();
  const links: [string, string][] = [
    ["Home", "/"],
    ["Create group", "/create"],
    ["Proof", proofPath],
    ["Docs", "/docs"],
  ];
  const active = (label: string, p: string) =>
    label === "Proof"
      ? route.startsWith("/proof/")
      : p === "/"
        ? route === "/"
        : route.startsWith(p.split("/").slice(0, 2).join("/"));
  return (
    <header className="sticky top-0 z-40 border-b border-pine/15 bg-cream/90 backdrop-blur">
      <div className="mx-auto flex max-w-7xl items-center gap-3 px-4 py-3 sm:px-6">
        <button onClick={() => go("/")} className="logo-link flex shrink-0 items-center gap-2.5 text-left" aria-label="Raba home">
          <img src="/raba-logo.svg" alt="" className="logo-mark h-10 w-10 rounded-full ring-1 ring-pine/20" />
          <span className="font-display text-[26px] font-black leading-none tracking-tight text-pine">Raba</span>
        </button>
        <nav className="ml-4 hidden items-center gap-1 md:flex" aria-label="Main">
          {links.map(([label, path]) => (
            <button
              key={label}
              onClick={() => go(path)}
              data-active={active(label, path)}
              aria-current={active(label, path) ? "page" : undefined}
              className={`nav-pill whitespace-nowrap rounded-full px-3.5 py-1.5 text-sm font-semibold ${
                active(label, path) ? "bg-pine text-cream" : "text-pine-ink/70 hover:bg-pine/10 hover:text-pine"
              }`}
            >
              {label}
            </button>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-2">
          {wallet.address ? (
            <>
              <span className="hidden text-right sm:block">
                <span className="block text-[11px] font-semibold uppercase tracking-wider text-pine/70">
                  {wallet.walletName ?? "Wallet"} on CKB testnet
                </span>
                <span className="block font-mono text-xs text-pine-ink" title={wallet.address}>
                  {shortAddress(wallet.address)}
                </span>
              </span>
              <button
                onClick={wallet.disconnect}
                className="press rounded-full border border-pine/30 px-3.5 py-2 text-sm font-semibold text-pine hover:bg-pine hover:text-cream"
              >
                Disconnect
              </button>
            </>
          ) : (
            <button
              onClick={wallet.connect}
              className="press whitespace-nowrap rounded-full bg-pine px-3.5 py-2 text-sm font-bold text-cream shadow-[0_2px_0_#00291b] hover:bg-pine-deep sm:px-4"
            >
              Connect wallet
            </button>
          )}
        </div>
      </div>
      <nav className="flex gap-1.5 px-4 pb-2.5 md:hidden" aria-label="Main mobile">
        {links.map(([label, path]) => (
          <button
            key={label}
            onClick={() => go(path)}
            data-active={active(label, path)}
            aria-current={active(label, path) ? "page" : undefined}
            className={`nav-pill min-w-0 whitespace-nowrap rounded-full px-0.5 py-1.5 text-[13px] font-semibold ${label === "Create group" ? "flex-[1.5]" : "flex-1"} ${
              active(label, path) ? "bg-pine text-cream" : "bg-pine/10 text-pine"
            }`}
          >
            {label}
          </button>
        ))}
      </nav>
    </header>
  );
}

export function DemoNotice({ demo }: { demo: boolean }) {
  if (!demo) return null;
  return (
    <div className="border-b border-pine/20 bg-pine text-cream" role="status">
      <p className="mx-auto max-w-7xl px-3 py-1.5 text-center text-xs font-medium leading-snug sm:px-6 sm:py-2 sm:text-[13px]">
        <span className="mr-1.5 inline-block h-1.5 w-1.5 rounded-full bg-cream live-dot align-middle sm:mr-2 sm:h-2 sm:w-2" />
        <span className="sm:hidden">Demo data: the Raba service is offline. Not live money. Resets on reload.</span>
        <span className="hidden sm:inline">
          Demo data is showing because the Raba service is offline. Figures here are for trying the
          product, not live money. Everything resets when you reload.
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

export function Countdown({ targetIso, big = false }: { targetIso: string; big?: boolean }) {
  const now = useNow(250);
  const c = countdownParts(targetIso, now);
  const size = big ? "text-[44px] leading-none sm:text-7xl" : "text-2xl";
  if (c.due)
    return (
      <span className={`due-pulse font-mono font-bold tabular-nums ${size}`} role="timer" aria-label="Payday is due now">
        Due now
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
      className="payslip-in card-lift relative overflow-hidden rounded-2xl border border-pine/20 bg-cream-3 p-4 shadow-[0_1px_0_rgba(0,97,60,0.12)]"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate font-display text-lg font-bold leading-tight text-pine-ink">{slip.personName}</p>
          <p className="mt-0.5 font-mono text-[11px] text-pine-ink/55" title={slip.address}>
            {shortAddress(slip.address)}
          </p>
        </div>
        {slip.status === "held" ? (
          <Stamp>Held</Stamp>
        ) : (
          <Stamp animate={animate} delayMs={delayMs + 180}>{slip.status === "claimed" ? "Claimed" : "Paid"}</Stamp>
        )}
      </div>
      <p className="mt-3 font-mono text-[26px] font-bold leading-none text-pine">
        {rusd(slip.amountCents)} <span className="text-sm font-semibold">{ASSET}</span>
      </p>
      <dl className="mt-3 space-y-1 border-t border-dashed border-pine/25 pt-3 text-xs text-pine-ink/70">
        <div className="flex justify-between gap-2">
          <dt>Payday</dt>
          <dd className="font-mono">#{slip.periodIndex}</dd>
        </div>
        <div className="flex justify-between gap-2">
          <dt>{slip.status === "held" ? "Held since" : "Paid at"}</dt>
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
          <p className="pt-1 font-medium text-pine">This share is safe in the group. It can be claimed any time.</p>
        )}
      </dl>
    </article>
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
  "w-full rounded-xl border border-pine/30 bg-cream-3 px-3.5 py-2.5 text-[15px] text-pine-ink placeholder:text-pine-ink/35 transition";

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
      className={`press rounded-full bg-pine px-6 py-3 text-[15px] font-bold text-cream shadow-[0_3px_0_#00291b] hover:bg-pine-deep disabled:cursor-not-allowed disabled:opacity-50 ${className}`}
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
      className={`press rounded-full border border-pine/35 px-5 py-2.5 text-sm font-bold text-pine hover:bg-pine hover:text-cream disabled:cursor-not-allowed disabled:opacity-50 ${className}`}
    >
      {children}
    </button>
  );
}

export function Notice({ kind, children }: { kind: "good" | "plain"; children: React.ReactNode }) {
  return (
    <div
      role="status"
      className={`notice-in rounded-2xl border px-4 py-3 text-sm font-medium leading-relaxed ${
        kind === "good"
          ? "border-pine bg-pine text-cream"
          : "border-pine/30 bg-pine-mist text-pine-ink"
      }`}
    >
      {children}
    </div>
  );
}

export function GroupFacts({ group }: { group: Group }) {
  const facts: [string, string][] = [
    ["Balance", `${rusd(group.balanceCents)} ${ASSET}`],
    ["Owed next payday", `${rusd(group.owedCents)} ${ASSET}`],
    ["Held for people", `${rusd(group.heldCents)} ${ASSET}`],
    ["Free to withdraw", `${rusd(Math.max(0, group.freeCents))} ${ASSET}`],
    ["Runway", group.runwayPaydays === 1 ? "1 payday covered" : `${group.runwayPaydays} paydays covered`],
    ["Schedule", periodLabel(group.periodSeconds)],
  ];
  return (
    <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-2xl border border-pine/20 bg-pine/20 sm:grid-cols-3">
      {facts.map(([k, v]) => (
        <div key={k} className="bg-cream-3 px-4 py-3.5">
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
    { label: "Proof", path: proofPath },
    { label: "Docs", path: "/docs" },
    { label: "GitHub", href: "https://github.com/iamsuperfly/Raba" },
  ];
  return (
    <footer className="dark-ledger bg-pine text-cream">
      <div className="mx-auto grid max-w-7xl gap-10 px-4 py-12 sm:px-6 md:grid-cols-[1.4fr_1fr_1fr] md:gap-8">
        <div>
          <button onClick={() => go("/")} className="logo-link flex items-center gap-3 text-left" aria-label="Raba home">
            <img src="/raba-logo.svg" alt="" className="logo-mark h-11 w-11 rounded-full ring-1 ring-cream/30" />
            <span className="font-display text-3xl font-black leading-none tracking-tight">Raba</span>
          </button>
          <p className="mt-4 max-w-sm leading-relaxed text-cream/80">
            Raba pays your group on schedule. Put people and amounts in once, fund it, and anyone
            can run payday when it lands. Everyone is paid once, with a payslip to prove it.
          </p>
        </div>
        <nav aria-label="Footer">
          <p className="text-[12px] font-bold uppercase tracking-[0.2em] text-cream/60">Go to</p>
          <ul className="mt-4 space-y-2.5 font-semibold">
            {links.map((l) => (
              <li key={l.label}>
                {l.href ? (
                  <a href={l.href} target="_blank" rel="noreferrer" className="footer-link">
                    {l.label}
                  </a>
                ) : (
                  <button onClick={() => go(l.path ?? "/")} className="footer-link">
                    {l.label}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </nav>
        <div>
          <p className="text-[12px] font-bold uppercase tracking-[0.2em] text-cream/60">Plainly</p>
          <ul className="mt-4 space-y-2.5 leading-relaxed text-cream/80">
            <li>Scheduled payday on Fiber testnet.</li>
            <li>{ASSET_NOTE}</li>
            <li>Testnet money, not real money.</li>
          </ul>
        </div>
      </div>
      <div className="border-t border-cream/15">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-4 gap-y-1 px-4 py-4 text-[13px] text-cream/65 sm:px-6">
          <span className="font-semibold text-cream/85">Raba</span>
          <span>Payday that runs itself.</span>
          <span className="sm:ml-auto">Fiber testnet · {ASSET} · testnet money, not real money</span>
        </div>
      </div>
    </footer>
  );
}
