import React from "react";

// Which asset amounts are paid in, set at build time so the hosted demo
// never claims a payment was RUSD when it paid the test token.
export const ASSET: string =
  (import.meta.env.VITE_RABA_ASSET_SYMBOL as string | undefined)?.trim() || "RUSD";
export const ASSET_NOTE: string =
  ASSET === "RUSD"
    ? "Amounts are in RUSD."
    : ASSET === "TUSD"
      ? "This live demo pays TUSD, Test Dollar, a self-issued test stablecoin deployed on CKB testnet following organiser guidance because the RUSD faucet is down. It is not RUSD and not USDC. Raba is RUSD ready when the faucet returns."
      : `This live demo pays in ${ASSET} on Fiber testnet, for real. RUSD is not available yet, so no payment here is RUSD.`;

export const rusd = (cents: number): string =>
  (cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const parseRUSD = (value: string): number | null => {
  const n = Number(value.replace(/,/g, ""));
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100);
};

export const shortAddress = (a: string): string =>
  a.length > 18 ? `${a.slice(0, 10)}...${a.slice(-6)}` : a;

export function periodLabel(seconds: number): string {
  if (seconds < 60) return `every ${seconds} second${seconds === 1 ? "" : "s"}`;
  if (seconds < 3600)
    return seconds % 60 === 0
      ? `every ${seconds / 60} minute${seconds === 60 ? "" : "s"}`
      : `every ${seconds.toLocaleString()} seconds`;
  if (seconds < 86400) return `every ${Math.round(seconds / 3600)} hour${seconds === 3600 ? "" : "s"}`;
  if (seconds === 86400) return "every day";
  if (seconds === 604800) return "every week";
  if (seconds === 1209600) return "every 2 weeks";
  if (seconds % 86400 === 0) return `every ${seconds / 86400} days`;
  return `every ${seconds.toLocaleString()} seconds`;
}

export function countdownParts(targetIso: string, now: number) {
  const ms = new Date(targetIso).getTime() - now;
  const due = ms <= 0;
  const total = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(total / 86400);
  const h = Math.floor((total % 86400) / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return {
    due,
    text: d > 0 ? `${d}d ${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(h)}:${pad(m)}:${pad(s)}`,
    plain:
      d > 0
        ? `${d} day${d === 1 ? "" : "s"}, ${h} hour${h === 1 ? "" : "s"}`
        : h > 0
          ? `${h} hour${h === 1 ? "" : "s"}, ${m} minute${m === 1 ? "" : "s"}`
          : m > 0
            ? `${m} minute${m === 1 ? "" : "s"}, ${s} second${s === 1 ? "" : "s"}`
            : `${s} second${s === 1 ? "" : "s"}`,
  };
}

// The next payday boundary strictly after now. A target in the past
// (a payday is due or being paid, or the page poll has not landed
// yet) rolls forward by whole periods, so a 5 second demo countdown
// always ticks toward the next payday and never sticks on due.
export function nextBoundaryMs(
  targetIso: string,
  periodSeconds: number | undefined,
  now: number,
): number {
  const target = new Date(targetIso).getTime();
  if (!Number.isFinite(target)) return now;
  if (target > now || !periodSeconds || periodSeconds <= 0) return target;
  const periodMs = periodSeconds * 1000;
  return target + (Math.floor((now - target) / periodMs) + 1) * periodMs;
}

export const dateTime = (iso: string): string =>
  new Date(iso).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

export function useNow(intervalMs = 1000): number {
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}
