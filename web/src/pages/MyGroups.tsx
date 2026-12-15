import React from "react";
import { api, type Group, type HeldSlip, type WalletInfo } from "../api";
import { Countdown, Notice, PrimaryButton, Stamp, go } from "../components/ui";
import { ASSET, periodLabel, rusd, shortAddress } from "../lib";
import { useWallet } from "../wallet";

export function ClaimPanel({
  groupsCount,
  heldCount,
  heldCents,
}: {
  groupsCount?: number;
  heldCount?: number;
  heldCents?: number;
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
    <div className="border-2 border-pine-ink bg-white p-5 shadow-[6px_6px_0_#02120b]">
      <p className="text-[12px] font-bold uppercase tracking-[0.2em] text-pine">Your wallet</p>
      <h2 className="mt-2 font-display text-3xl font-black uppercase text-pine-ink">
        {info ? `${rusd(info.balanceCents)} ${ASSET}` : "Claim test dollars"}
      </h2>
      {info && (
        <dl className="mt-4 grid grid-cols-2 gap-px border-2 border-pine-ink bg-pine-ink text-sm">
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
      <p className="mt-2 leading-relaxed text-pine-ink/75">
        Wallet {ASSET} balance on chain, read live from your wallet cells, minus {ASSET} already
        committed to your groups. Claim 10001 test {ASSET} once every 24 hours, sent on chain to
        your wallet. Test money only, not RUSD and not USDC.
      </p>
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

  const run = async (group: Group) => {
    setBusyId(group.id);
    setError(null);
    try {
      const result = await api.runPayday(group.id, wallet.address ?? "");
      if (!result.ok) setError(result.reason);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Payday could not run.");
    } finally {
      setBusyId(null);
    }
  };

  const toggleAuto = async (group: Group) => {
    if (!wallet.address) return;
    setBusyId(group.id);
    setError(null);
    try {
      await api.setAutoRun(group.id, !group.autoRun, wallet.address, wallet.signMessage);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Auto-run could not be changed.");
    } finally {
      setBusyId(null);
    }
  };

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

  return (
    <main className="ledger-bg">
      <div className="mx-auto max-w-[1240px] px-4 py-10">
        <p className="text-[13px] font-bold uppercase tracking-[0.22em] text-pine">My Groups</p>
        <h1 className="mt-3 font-display text-5xl font-black uppercase tracking-tight text-pine-ink sm:text-6xl">
          Your payday, <span className="italic text-pine">your wallet.</span>
        </h1>
        <p className="mt-4 max-w-2xl text-lg leading-relaxed text-pine-ink/75">
          Payday runs automatically when the countdown lands. Free balance covers means future
          paydays beyond money already owed or held, same in every browser. No money is pulled
          from your wallet automatically.
        </p>

        <div className="mt-8 grid gap-6 lg:grid-cols-[1fr_1.4fr]">
          <ClaimPanel
            groupsCount={groups.length}
            heldCount={held.length}
            heldCents={held.reduce((sum, slip) => sum + slip.amountCents, 0)}
          />
          <section className="border-2 border-pine-ink bg-pine p-5 text-cream shadow-[6px_6px_0_#02120b]">
            <p className="text-[12px] font-bold uppercase tracking-[0.2em] text-cream/70">
              Held for you
            </p>
            <h2 className="mt-2 font-display text-3xl font-black uppercase">
              Tips and shares to claim
            </h2>
            {!wallet.address && <p className="mt-3 text-cream/80">Connect a wallet to see held tips and shares.</p>}
            {wallet.address && held.length === 0 && (
              <p className="mt-3 text-cream/80">Nothing held for this wallet right now.</p>
            )}
            <ul className="mt-4 space-y-3">
              {held.map((slip) => (
                <li key={slip.id} className="flex flex-wrap items-center justify-between gap-3 border border-cream/40 bg-pine-ink/30 p-3">
                  <span>
                    <strong>{slip.personName}</strong> · payday {slip.periodIndex} ·{" "}
                    <span className="font-mono font-bold">{rusd(slip.amountCents)} {ASSET}</span>
                  </span>
                  <button
                    onClick={() => void claimSlip(slip)}
                    disabled={busyId === slip.id}
                    className="press bg-cream px-4 py-2 text-sm font-black text-pine-ink disabled:opacity-50"
                  >
                    {busyId === slip.id ? "Claiming..." : "Claim on chain"}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        </div>

        {error && (
          <div className="mt-6">
            <Notice kind="plain">{error}</Notice>
          </div>
        )}
        {loading && <p className="mt-8 font-bold text-pine">Loading your groups...</p>}
        {wallet.address && !loading && groups.length === 0 && (
          <div className="mt-8 border-2 border-dashed border-pine-ink bg-white p-8 text-center">
            <p className="font-display text-3xl font-black uppercase text-pine-ink">No groups yet</p>
            <p className="mx-auto mt-2 max-w-md text-pine-ink/70">
              Claim test {ASSET}, create a group, fund it from your wallet balance on chain, then watch the
              countdown here.
            </p>
            <PrimaryButton onClick={() => go("/create")} className="mt-5 px-6 py-3">
              Create my group
            </PrimaryButton>
          </div>
        )}

        <div className="mt-8 grid gap-6 md:grid-cols-2">
          {groups.map((group) => (
            <article key={group.id} className="card-lift border-2 border-pine-ink bg-white p-5 shadow-[6px_6px_0_#02120b]">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 className="font-display text-3xl font-black uppercase leading-tight text-pine-ink">
                    {group.name}
                  </h2>
                  <p className="mt-1 text-sm font-semibold text-pine-ink/65">
                    Every {periodLabel(group.periodSeconds)} · {group.people.length}{" "}
                    {group.people.length === 1 ? "person" : "people"}
                  </p>
                </div>
                <Stamp>{group.status === "closed" ? "CLOSED" : "OPEN"}</Stamp>
              </div>
              <div className="mt-5 bg-pine p-4 text-cream">
                <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-cream/70">
                  Next payday
                </p>
                <Countdown targetIso={group.nextPaydayAt} />
              </div>
              <dl className="mt-4 grid grid-cols-3 gap-2 text-center">
                <div className="border border-pine-ink bg-cream p-3">
                  <dt className="text-[11px] font-bold uppercase text-pine-ink/60">Balance</dt>
                  <dd className="font-mono font-black">{rusd(group.balanceCents)} {ASSET}</dd>
                </div>
                <div className="border border-pine-ink bg-cream p-3">
                  <dt className="text-[11px] font-bold uppercase text-pine-ink/60">Free covers</dt>
                  <dd className="font-mono font-black">{group.runwayPaydays} paydays</dd>
                </div>
                <div className="border border-pine-ink bg-cream p-3">
                  <dt className="text-[11px] font-bold uppercase text-pine-ink/60">Held</dt>
                  <dd className="font-mono font-black">{rusd(group.heldCents)} {ASSET}</dd>
                </div>
              </dl>
              <p className="mt-3 text-sm font-bold text-pine-ink">
                Auto-run {group.autoRun ? "on, pays itself" : "off, manual only"} ·{" "}
                {group.owedPeriods} period{group.owedPeriods === 1 ? "" : "s"} owed · next payday{" "}
                {new Date(group.nextPaydayAt).toLocaleString()}
              </p>
              {group.runwayPaydays < 3 && group.status === "open" && (
                <p className="mt-3 border border-pine-ink bg-cream p-3 text-sm font-bold text-pine-ink">
                  Free balance covers under 3 future paydays. Top up from wallet {ASSET} before
                  balance runs out. If a payday starts short, shares are held and owed, never auto
                  debited.
                </p>
              )}
              <div className="mt-4 flex flex-wrap gap-3">
                <PrimaryButton
                  onClick={() => void run(group)}
                  disabled={busyId === group.id || group.owedPeriods === 0}
                  className="px-5 py-2.5"
                >
                  {busyId === group.id ? "Running..." : group.owedPeriods > 0 ? "Run payday" : "Not due yet"}
                </PrimaryButton>
                <button
                  onClick={() => void toggleAuto(group)}
                  disabled={busyId === group.id}
                  className="press border-2 border-pine-ink bg-cream px-5 py-2.5 font-bold text-pine-ink shadow-[4px_4px_0_#02120b] disabled:opacity-50"
                >
                  Auto-run {group.autoRun ? "on" : "off"}
                </button>
                <button
                  onClick={() => go(`/group/${group.id}`)}
                  className="press border-2 border-pine-ink bg-white px-5 py-2.5 font-bold text-pine-ink shadow-[4px_4px_0_#02120b]"
                >
                  Open group
                </button>
                <button
                  onClick={() => go(`/proof/${group.id}`)}
                  className="press border-2 border-pine-ink bg-cream px-5 py-2.5 font-bold text-pine-ink shadow-[4px_4px_0_#02120b]"
                >
                  Proof
                </button>
              </div>
            </article>
          ))}
        </div>
      </div>
    </main>
  );
}
