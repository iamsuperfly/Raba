import React from "react";
import { api, type Group, type HeldSlip, type WalletInfo } from "../api";
import { Countdown, Notice, PrimaryButton, go } from "../components/ui";
import { ASSET, periodLabel, rusd, shortAddress } from "../lib";
import { useWallet } from "../wallet";

export function WalletPanel({
  groupsCount,
  heldCount,
  heldCents,
  compact = false,
  strip = false,
}: {
  groupsCount?: number;
  heldCount?: number;
  heldCents?: number;
  compact?: boolean;
  // One compact row for My Groups, so groups show early instead of
  // sitting under a huge wallet box.
  strip?: boolean;
} = {}) {
  const wallet = useWallet();
  const [info, setInfo] = React.useState<WalletInfo | null>(null);
  const [ownCounts, setOwnCounts] = React.useState<{
    groups: number;
    held: number;
    heldCents: number;
  } | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const load = React.useCallback(async () => {
    if (!wallet.address) return;
    try {
      const [{ wallet: next }, mine, heldResult] = await Promise.all([
        api.walletInfo(wallet.address),
        groupsCount === undefined
          ? api.myGroups(wallet.address)
          : Promise.resolve(null),
        heldCount === undefined
          ? api.heldFor(wallet.address)
          : Promise.resolve(null),
      ]);
      setInfo(next);
      if (mine && heldResult) {
        setOwnCounts({
          groups: mine.groups.length,
          held: heldResult.held.length,
          heldCents: heldResult.held.reduce(
            (sum, slip) => sum + slip.amountCents,
            0,
          ),
        });
      }
      setError(null);
    } catch (e) {
      setInfo(null);
      setError(
        e instanceof Error ? e.message : "Wallet balance could not load.",
      );
    }
  }, [wallet.address, groupsCount, heldCount]);

  React.useEffect(() => {
    void load();
  }, [load, wallet.topUpVersion]);

  if (!wallet.address && strip) {
    return (
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-2 border-pine-ink bg-white px-4 py-3 shadow-[4px_4px_0_#02120b]">
        <p className="text-sm font-bold text-pine-ink">
          Get a test wallet to see your groups. One click, refilled to 10001 test {ASSET} daily.
        </p>
        <PrimaryButton onClick={() => void wallet.getTestWallet()} className="px-3 py-1.5 text-sm">
          {wallet.hasTestWallet ? "Open my test wallet" : "Get test wallet"}
        </PrimaryButton>
        <button onClick={wallet.connect} className="press border-2 border-pine-ink bg-cream px-3 py-1.5 text-sm font-bold text-pine-ink shadow-[3px_3px_0_#02120b]">
          Connect existing wallet
        </button>
        {error && <Notice kind="plain">{error}</Notice>}
      </div>
    );
  }

  if (!wallet.address) {
    return (
      <div className="border-2 border-pine-ink bg-white p-5 shadow-[6px_6px_0_#02120b]">
        <p className="text-[12px] font-bold uppercase tracking-[0.2em] text-pine">
          Your wallet
        </p>
        <h2 className="mt-2 font-display text-3xl font-black uppercase text-pine-ink">
          Get a test wallet
        </h2>
        <p className="mt-2 leading-relaxed text-pine-ink/75">
          One click. The wallet is made in this browser and stays in this
          browser only. Test money only, refilled automatically to 10001
          test {ASSET} once a day, no approval needed to receive. The demo
          payday needs no wallet and stays separate.
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <PrimaryButton
            onClick={() => {
              setBusy(true);
              void wallet
                .getTestWallet()
                .catch((e: unknown) =>
                  setError(
                    e instanceof Error
                      ? e.message
                      : "The test wallet could not be made.",
                  ),
                )
                .finally(() => setBusy(false));
            }}
            disabled={busy}
            className="px-6 py-3"
          >
            {busy
              ? "Making your test wallet..."
              : wallet.hasTestWallet
                ? "Open my test wallet"
                : "Get test wallet"}
          </PrimaryButton>
          <button
            onClick={wallet.connect}
            className="press border-2 border-pine-ink bg-cream px-5 py-3 font-bold text-pine-ink shadow-[4px_4px_0_#02120b]"
          >
            Connect existing wallet
          </button>
        </div>
        <p className="mt-3 text-sm text-pine-ink/65">
          Existing wallet means JoyID Passkey, MetaMask or SubWallet for
          this test version. It gets the same automatic refill.
        </p>
        {error && (
          <div className="mt-3">
            <Notice kind="plain">{error}</Notice>
          </div>
        )}
      </div>
    );
  }

  const shownGroups = groupsCount ?? ownCounts?.groups;
  const shownHeld = heldCount ?? ownCounts?.held;
  const shownHeldCents = heldCents ?? ownCounts?.heldCents ?? 0;
  const refillLine = !info
    ? null
    : info.topUpDue
      ? `Automatic refill to 10001 test ${ASSET} is due. It runs when the wallet opens, no button and no approval needed to receive.`
      : info.balanceCents >= info.topUpTargetCents
        ? `Topped up to 10001 test ${ASSET}. Next automatic refill ${
            info.nextTopUpAt
              ? new Date(info.nextTopUpAt).toLocaleString()
              : "tomorrow"
          }.`
        : `Next automatic refill back to 10001 test ${ASSET}: ${
            info.nextTopUpAt
              ? new Date(info.nextTopUpAt).toLocaleString()
              : "tomorrow"
          }. No button, no approval needed to receive.`;

  if (strip) {
    const cells: [string, string][] = info
      ? [
          ["Ready to use", `${rusd(info.balanceCents)} ${ASSET}`],
          ["In your wallet", `${rusd(info.onChainCents)} ${ASSET}`],
          ["Already put into groups", `${rusd(info.spentCents)} ${ASSET}`],
          [
            "Waiting to collect",
            shownHeld === undefined ? "Loading..." : `${shownHeld} (${rusd(shownHeldCents)} ${ASSET})`,
          ],
          [
            "Next refill",
            info.topUpDue
              ? "Due now, automatic"
              : info.nextTopUpAt
                ? new Date(info.nextTopUpAt).toLocaleString()
                : "Automatic daily",
          ],
        ]
      : [];
    return (
      <div className="border-2 border-pine-ink bg-white px-4 py-3 shadow-[4px_4px_0_#02120b]">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <div>
            <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-pine">
              {wallet.kind === "test" ? "Test wallet, this browser only" : wallet.walletName ?? "Connected wallet"}
            </p>
            <p className="font-mono text-xs font-semibold text-pine-ink/60" title={wallet.address}>
              {shortAddress(wallet.address)}
            </p>
          </div>
          {cells.map(([label, value]) => (
            <div key={label} className="text-sm">
              <span className="block text-[11px] font-bold uppercase tracking-[0.14em] text-pine">{label}</span>
              <span className="font-mono font-black text-pine-ink">{value}</span>
            </div>
          ))}
          {!info && <p className="text-sm font-bold text-pine">Loading wallet...</p>}
        </div>
        {error && (
          <div className="mt-2">
            <Notice kind="plain">{error}</Notice>
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      className={`@container border-2 border-pine-ink bg-white shadow-[6px_6px_0_#02120b] ${compact ? "p-4" : "p-5"}`}
    >
      <p className="text-[12px] font-bold uppercase tracking-[0.2em] text-pine">
        {wallet.kind === "test"
          ? "Test wallet, this browser only, test money"
          : `${wallet.walletName ?? "Connected wallet"} `}
      </p>
      <h2
        className={`mt-1 font-display font-black uppercase text-pine-ink ${compact ? "text-2xl" : "text-3xl"}`}
      >
        {info ? `${rusd(info.balanceCents)} ${ASSET}` : "Loading wallet..."}
      </h2>
      {info && (
        <dl
          className={`mt-3 grid gap-px border-2 border-pine-ink bg-pine-ink text-sm ${compact ? "grid-cols-2 @lg:grid-cols-4" : "grid-cols-2"}`}
        >
          {[
            ["Wallet", shortAddress(wallet.address)],
            ["In your wallet", `${rusd(info.onChainCents)} ${ASSET}`],
            ["Already put into groups", `${rusd(info.spentCents)} ${ASSET}`],
            ["Ready to use", `${rusd(info.balanceCents)} ${ASSET}`],
            [
              "My groups",
              shownGroups === undefined ? "Loading..." : String(shownGroups),
            ],
            [
              "Waiting for you to collect",
              shownHeld === undefined
                ? "Loading..."
                : `${shownHeld} (${rusd(shownHeldCents)} ${ASSET})`,
            ],
            [
              "Next automatic refill",
              info.topUpDue
                ? "Due now, automatic"
                : info.nextTopUpAt
                  ? new Date(info.nextTopUpAt).toLocaleString()
                  : "Automatic daily",
            ],
          ].map(([label, value]) => (
            <div key={label} className="bg-cream px-3 py-2">
              <dt className="text-[11px] font-bold uppercase tracking-[0.14em] text-pine">
                {label}
              </dt>
              <dd
                className="mt-0.5 break-all font-mono font-bold text-pine-ink"
                title={label === "Wallet" ? (wallet.address ?? undefined) : undefined}
              >
                {value}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {!compact && (
        <p className="mt-2 leading-relaxed text-pine-ink/75">
          Wallet {ASSET} balance in your wallet, read live from your wallet,
          minus {ASSET} already committed to your groups. Test money only,
          not RUSD and not USDC.
        </p>
      )}
      {refillLine && <p className="mt-2 text-sm font-bold text-pine">{refillLine}</p>}
      {!compact && wallet.topUpMessage && (
        <div className="mt-3">
          <Notice kind="plain">{wallet.topUpMessage}</Notice>
        </div>
      )}
      {error && (
        <div className="mt-3">
          <Notice kind="plain">{error}</Notice>
        </div>
      )}
      <div className="mt-4 flex flex-wrap gap-3">
        <PrimaryButton onClick={() => go("/create")} className="px-6 py-3">
          Create my group
        </PrimaryButton>
        {wallet.kind === "test" ? (
          <button
            onClick={wallet.connect}
            className="press border-2 border-pine-ink bg-cream px-5 py-3 font-bold text-pine-ink shadow-[4px_4px_0_#02120b]"
          >
            Connect existing wallet instead
          </button>
        ) : (
          <button
            onClick={() => void wallet.getTestWallet()}
            className="press border-2 border-pine-ink bg-cream px-5 py-3 font-bold text-pine-ink shadow-[4px_4px_0_#02120b]"
          >
            {wallet.hasTestWallet ? "Open my test wallet" : "Get test wallet"}
          </button>
        )}
      </div>
      {info?.lastTopUpExplorerUrl && (
        <p className="mt-3 break-all text-sm">
          Last refill record:{" "}
          <a
            className="font-bold text-pine underline"
            href={info.lastTopUpExplorerUrl}
            target="_blank"
            rel="noreferrer"
          >
            {info.lastTopUpExplorerUrl}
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

  const collectSlip = async (slip: HeldSlip) => {
    if (!wallet.address) return;
    setBusyId(slip.id);
    setError(null);
    try {
      await api.collectSlip(slip.groupId, slip.id, wallet.address, wallet.signMessage);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "That money waiting could not be collected yet.");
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
      <div className="mx-auto max-w-[1240px] px-3 pb-28 pt-4 sm:px-4 md:pb-10">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="font-display text-[28px] font-black uppercase leading-none tracking-tight text-pine-ink sm:text-4xl">
              My <span className="text-pine">Groups</span>
            </h1>
            <p className="mt-1 text-sm text-pine-ink/70">Your wallet, your groups, next payday for each one.</p>
          </div>
          <PrimaryButton onClick={() => go("/create")} className="px-5 py-2.5">
            Create group
          </PrimaryButton>
        </div>

        <div className="mt-3">
          <WalletPanel
            strip
            groupsCount={groups.length}
            heldCount={held.length}
            heldCents={held.reduce((sum, slip) => sum + slip.amountCents, 0)}
          />
        </div>

        {held.length > 0 && (
          <section className="mt-4 border-2 border-pine-ink bg-pine p-4 text-cream shadow-[6px_6px_0_#02120b]">
            <h2 className="text-sm font-extrabold uppercase tracking-[0.14em]">
              Waiting for you to collect: {held.length} to collect
            </h2>
            <ul className="mt-3 space-y-2">
              {held.map((slip) => (
                <li key={slip.id} className="flex flex-wrap items-center justify-between gap-3 border border-cream/40 bg-pine-ink/30 px-3 py-2">
                  <span className="text-sm">
                    <strong>{slip.personName}</strong> · payday #{slip.periodIndex} ·{" "}
                    <span className="font-mono font-bold">{rusd(slip.amountCents)} {ASSET}</span>
                  </span>
                  <button
                    onClick={() => void collectSlip(slip)}
                    disabled={busyId === slip.id}
                    className="press bg-cream px-3 py-1.5 text-sm font-black text-pine-ink disabled:opacity-50"
                  >
                    {busyId === slip.id ? "Collecting..." : "Collect now"}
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

        <div className="mt-4 flex flex-wrap items-center gap-3">
          <h2 className="font-display text-xl font-black uppercase text-pine-ink">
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
              Your wallet is refilled automatically. Create a group, put money in, then watch the countdown here.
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
                  {group.finished ? "Finished" : group.status === "closed" ? "Closed" : "Open"}
                  {group.totalPaydays ? ` · Payday ${Math.min(group.processedPeriods + (group.finished ? 0 : 1), group.totalPaydays)} of ${group.totalPaydays}` : ""}
                  {group.endsAt ? ` · ends ${new Date(group.endsAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}` : ""}
                </p>
              </div>
              <div className="text-sm">
                <span className="block text-[11px] font-bold uppercase tracking-[0.14em] text-pine">{group.finished ? "Payday" : "Next payday"}</span>
                {group.finished ? <span className="font-black">Finished</span> : <Countdown targetIso={group.nextPaydayAt} periodSeconds={group.periodSeconds} />}
              </div>
              <div className="text-sm">
                <span className="block text-[11px] font-bold uppercase tracking-[0.14em] text-pine">Balance</span>
                <span className="font-mono font-black">{rusd(group.balanceCents)} {ASSET}</span>
              </div>
              <div className="text-sm">
                <span className="block text-[11px] font-bold uppercase tracking-[0.14em] text-pine">Money left for</span>
                <span className={`font-mono font-black ${group.runwayPaydays < 3 && group.status === "open" ? "text-red-700" : ""}`}>
                  {group.runwayPaydays} paydays
                </span>
              </div>
              <div className="text-sm">
                <span className="block text-[11px] font-bold uppercase tracking-[0.14em] text-pine">Auto-pay</span>
                <span className="font-bold">{group.finished ? "Off, Finished" : group.autoRun ? "On" : "Off"}{group.owedPeriods > 0 ? ` · ${group.owedPeriods} waiting` : ""}</span>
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
