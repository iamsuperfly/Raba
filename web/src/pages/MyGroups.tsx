import React from "react";
import { api, type Group, type HeldSlip, type WalletInfo } from "../api";
import { Countdown, Notice, PrimaryButton, go } from "../components/ui";
import { ASSET, periodLabel, rusd, shortAddress } from "../lib";
import { useWallet } from "../wallet";

export function ClaimPanel({
  groupsCount,
  heldCount,
  heldCents,
  compact = false,
}: {
  groupsCount?: number;
  heldCount?: number;
  heldCents?: number;
  compact?: boolean;
} = {}) {
  const wallet = useWallet();
  const [info, setInfo] = React.useState<WalletInfo | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [message, setMessage] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  const load = React.useCallback(async () => {
    if (!wallet.address) return;
    try {
      const { wallet: next } = await api.walletInfo(wallet.address);
      setInfo(next);
    } catch {
      setInfo(null);
    }
  }, [wallet.address]);

  React.useEffect(() => {
    void load();
  }, [load]);

  if (!wallet.address) {
    return (
      <div className="border-2 border-pine-ink bg-white p-5 shadow-[6px_6px_0_#02120b]">
        <p className="text-[12px] font-bold uppercase tracking-[0.2em] text-pine">Your wallet</p>
        <h2 className="mt-2 font-display text-3xl font-black uppercase text-pine-ink">
          Claim 10001 test {ASSET}
        </h2>
        <p className="mt-2 leading-relaxed text-pine-ink/75">
          Connect JoyID Passkey, MetaMask or SubWallet, claim test dollars to your CKB testnet
          wallet, then fund your own group. The demo payday needs no wallet and stays separate.
        </p>
        <PrimaryButton onClick={wallet.connect} className="mt-4 px-6 py-3">
          Connect wallet
        </PrimaryButton>
      </div>
    );
  }

  const claim = async () => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const result = await api.claimTestDollar(wallet.address as string, wallet.signMessage);
      setInfo(result.wallet);
      setMessage(`Claimed 10001 test ${ASSET} on CKB testnet. Transaction ${result.txHash.slice(0, 18)}...`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The claim could not be sent.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={`border-2 border-pine-ink bg-white shadow-[6px_6px_0_#02120b] ${compact ? "p-4" : "p-5"}`}>
      <p className="text-[12px] font-bold uppercase tracking-[0.2em] text-pine">Your wallet</p>
      <h2 className={`mt-1 font-display font-black uppercase text-pine-ink ${compact ? "text-2xl" : "text-3xl"}`}>
        {info ? `${rusd(info.balanceCents)} ${ASSET}` : "Claim test dollars"}
      </h2>
      {info && (
        <dl className={`mt-3 grid gap-px border-2 border-pine-ink bg-pine-ink text-sm ${compact ? "grid-cols-2 sm:grid-cols-4" : "grid-cols-2"}`}>
          {[
            ["Wallet", shortAddress(wallet.address)],
            ["On chain", `${rusd(info.onChainCents)} ${ASSET}`],
            ["Committed to groups", `${rusd(info.spentCents)} ${ASSET}`],
            ["Available to fund", `${rusd(info.balanceCents)} ${ASSET}`],
            ["My groups", groupsCount === undefined ? "See below" : String(groupsCount)],
            [
              "Held to claim",
              heldCount === undefined
                ? "See held panel"
                : `${heldCount} (${rusd(heldCents ?? 0)} ${ASSET})`,
            ],
            [
              "Next claim",
              info.canClaim
                ? "Available now"
                : info.nextClaimAt
                  ? new Date(info.nextClaimAt).toLocaleString()
                  : "Available now",
            ],
          ].map(([label, value]) => (
            <div key={label} className="bg-cream px-3 py-2">
              <dt className="text-[11px] font-bold uppercase tracking-[0.14em] text-pine">{label}</dt>
              <dd className="mt-0.5 break-all font-mono font-bold text-pine-ink" title={label === "Wallet" ? (wallet.address ?? undefined) : undefined}>
                {value}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {!compact && (
        <p className="mt-2 leading-relaxed text-pine-ink/75">
          Wallet {ASSET} balance on chain, read live from your wallet cells, minus {ASSET} already
          committed to your groups. Claim 10001 test {ASSET} once every 24 hours, sent on chain to
          your wallet. Test money only, not RUSD and not USDC.
        </p>
      )}
      {info && !info.canClaim && info.nextClaimAt && (
        <p className="mt-2 text-sm font-bold text-pine">
          Next claim after {new Date(info.nextClaimAt).toLocaleString()}.
        </p>
      )}
      {message && <Notice kind="plain">{message}</Notice>}
      {error && <Notice kind="plain">{error}</Notice>}
      <div className="mt-4 flex flex-wrap gap-3">
        <PrimaryButton onClick={claim} disabled={busy || (info ? !info.canClaim : false)} className="px-6 py-3">
          {busy ? "Claiming..." : `Claim 10001 test ${ASSET}`}
        </PrimaryButton>
        <button
          onClick={() => go("/create")}
          className="press border-2 border-pine-ink bg-cream px-6 py-3 font-bold text-pine-ink shadow-[4px_4px_0_#02120b]"
        >
          Create my group
        </button>
      </div>
      {info?.lastClaimExplorerUrl && (
        <p className="mt-3 break-all text-sm">
          Last claim proof:{" "}
          <a className="font-bold text-pine underline" href={info.lastClaimExplorerUrl} target="_blank" rel="noreferrer">
            {info.lastClaimExplorerUrl}
          </a>
        </p>
      )}
    </div>
  );
}

export default function MyGroups() {
  const wallet = useWallet();
  const [groups, setGroups] = React.useState<Group[]>([]);
  const [held, setHeld] = React.useState<HeldSlip[]>([]);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [busyId, setBusyId] = React.useState<string | null>(null);

  const load = React.useCallback(async (silent = false) => {
    if (!wallet.address) return;
    if (!silent) setLoading(true);
    try {
      const [mine, heldResult] = await Promise.all([
        api.myGroups(wallet.address),
        api.heldFor(wallet.address),
      ]);
      setGroups(mine.groups);
      setHeld(heldResult.held);
    } catch (e) {
      setError(e instanceof Error ? e.message : "My Groups could not load.");
    } finally {
      setLoading(false);
    }
  }, [wallet.address]);

  React.useEffect(() => {
    void load();
    const timer = setInterval(() => void load(true), 10_000);
    return () => clearInterval(timer);
  }, [load]);

  const claimSlip = async (slip: HeldSlip) => {
    if (!wallet.address) return;
    setBusyId(slip.id);
    setError(null);
    try {
      await api.claimSlip(slip.groupId, slip.id, wallet.address, wallet.signMessage);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "That held share could not be claimed yet.");
    } finally {
      setBusyId(null);
    }
  };

  const [query, setQuery] = React.useState("");
  const [sort, setSort] = React.useState<"next" | "name" | "balance" | "covers">("next");
  const shownGroups = groups
    .filter((g) => g.name.toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a, b) =>
      sort === "name" ? a.name.localeCompare(b.name)
      : sort === "balance" ? b.balanceCents - a.balanceCents
      : sort === "covers" ? b.runwayPaydays - a.runwayPaydays
      : a.nextPaydayAt.localeCompare(b.nextPaydayAt),
    );

  return (
    <main className="ledger-bg">
      <div className="mx-auto max-w-[1240px] px-4 pb-28 pt-6 md:pb-10">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-[13px] font-bold uppercase tracking-[0.22em] text-pine">My Groups</p>
            <h1 className="mt-1 font-display text-4xl font-black uppercase tracking-tight text-pine-ink">
              Your payday, <span className="italic text-pine">your wallet.</span>
            </h1>
          </div>
          <PrimaryButton onClick={() => go("/create")} className="px-5 py-2.5">
            Create group
          </PrimaryButton>
        </div>

        <div className="mt-5">
          <ClaimPanel
            compact
            groupsCount={groups.length}
            heldCount={held.length}
            heldCents={held.reduce((sum, slip) => sum + slip.amountCents, 0)}
          />
        </div>

        {held.length > 0 && (
          <section className="mt-4 border-2 border-pine-ink bg-pine p-4 text-cream shadow-[6px_6px_0_#02120b]">
            <h2 className="text-sm font-extrabold uppercase tracking-[0.14em]">
              Held for you: {held.length} to claim
            </h2>
            <ul className="mt-3 space-y-2">
              {held.map((slip) => (
                <li key={slip.id} className="flex flex-wrap items-center justify-between gap-3 border border-cream/40 bg-pine-ink/30 px-3 py-2">
                  <span className="text-sm">
                    <strong>{slip.personName}</strong> · payday {slip.periodIndex} ·{" "}
                    <span className="font-mono font-bold">{rusd(slip.amountCents)} {ASSET}</span>
                  </span>
                  <button
                    onClick={() => void claimSlip(slip)}
                    disabled={busyId === slip.id}
                    className="press bg-cream px-3 py-1.5 text-sm font-black text-pine-ink disabled:opacity-50"
                  >
                    {busyId === slip.id ? "Claiming..." : "Claim on chain"}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        {error && (
          <div className="mt-4">
            <Notice kind="plain">{error}</Notice>
          </div>
        )}

        <div className="mt-6 flex flex-wrap items-center gap-3">
          <h2 className="font-display text-2xl font-black uppercase text-pine-ink">
            Groups ({groups.length})
          </h2>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search groups"
            aria-label="Search groups"
            className="min-w-[180px] flex-1 border-2 border-pine-ink bg-white px-3 py-2 text-sm font-semibold sm:max-w-xs"
          />
          <select
            value={sort}
            onChange={(e) => setSort(e.target.value as typeof sort)}
            aria-label="Sort groups"
            className="border-2 border-pine-ink bg-white px-3 py-2 text-sm font-bold"
          >
            <option value="next">Next payday first</option>
            <option value="name">Name</option>
            <option value="balance">Balance</option>
            <option value="covers">Paydays covered</option>
          </select>
        </div>

        {loading && <p className="mt-4 font-bold text-pine">Loading your groups...</p>}
        {wallet.address && !loading && groups.length === 0 && (
          <div className="mt-4 border-2 border-dashed border-pine-ink bg-white p-6 text-center">
            <p className="font-display text-2xl font-black uppercase text-pine-ink">No groups yet</p>
            <p className="mx-auto mt-1 max-w-md text-pine-ink/70">
              Claim test {ASSET}, create a group, fund it, then watch the countdown here.
            </p>
          </div>
        )}
        {wallet.address && !loading && groups.length > 0 && shownGroups.length === 0 && (
          <p className="mt-4 font-semibold text-pine-ink/70">No group matches that search.</p>
        )}

        <div className="mt-4 space-y-3">
          {shownGroups.map((group) => (
            <article
              key={group.id}
              className="flex flex-wrap items-center gap-x-5 gap-y-2 border-2 border-pine-ink bg-white px-4 py-3 shadow-[4px_4px_0_#02120b]"
            >
              <div className="min-w-[160px] flex-1">
                <h3 className="truncate font-display text-xl font-black uppercase leading-tight text-pine-ink">
                  {group.name}
                </h3>
                <p className="text-xs font-semibold text-pine-ink/60">
                  Every {periodLabel(group.periodSeconds)} · {group.people.length}{" "}
                  {group.people.length === 1 ? "person" : "people"} ·{" "}
                  {group.status === "closed" ? "Closed" : "Open"}
                </p>
              </div>
              <div className="text-sm">
                <span className="block text-[11px] font-bold uppercase tracking-[0.14em] text-pine">Next payday</span>
                <Countdown targetIso={group.nextPaydayAt} />
              </div>
              <div className="text-sm">
                <span className="block text-[11px] font-bold uppercase tracking-[0.14em] text-pine">Balance</span>
                <span className="font-mono font-black">{rusd(group.balanceCents)} {ASSET}</span>
              </div>
              <div className="text-sm">
                <span className="block text-[11px] font-bold uppercase tracking-[0.14em] text-pine">Covers</span>
                <span className={`font-mono font-black ${group.runwayPaydays < 3 && group.status === "open" ? "text-red-700" : ""}`}>
                  {group.runwayPaydays} paydays
                </span>
              </div>
              <div className="text-sm">
                <span className="block text-[11px] font-bold uppercase tracking-[0.14em] text-pine">Auto-run</span>
                <span className="font-bold">{group.autoRun ? "On" : "Off"}{group.owedPeriods > 0 ? ` · ${group.owedPeriods} owed` : ""}</span>
              </div>
              <button
                onClick={() => go(`/group/${group.id}`)}
                className="press ml-auto border-2 border-pine-ink bg-pine px-4 py-2 text-sm font-black text-cream shadow-[3px_3px_0_#02120b]"
              >
                Open
              </button>
            </article>
          ))}
        </div>
      </div>
    </main>
  );
}
