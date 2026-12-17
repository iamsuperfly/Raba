// Server entrypoint. By default this uses the real Fiber rail against a
// local fnn node. The fake rail is used only when RABA_RAIL=fake is set on
// purpose for a local demo with no node, and it says so in the log.
//
// Hosted demo wiring, all from the environment:
// - PORT: the host sets it (Render does), default 8787 locally.
// - RABA_ASSET_SYMBOL and RABA_ASSET_NOTE: what amounts are really
//   paid in, shown on /info and /health. Default RUSD. The hosted
//   demo bootstrap sets TUSD, Test Dollar, a self-issued test
//   stablecoin, because the RUSD faucet is down and no payment here
//   may claim to be RUSD.
// - RABA_STATIC_DIR: built web app to serve beside the API, so the
//   hosted demo is one origin. Unset locally, where Vite serves web.
// - RABA_BOOTSTRAP_STATUS_FILE: small JSON file the bootstrap script
//   updates while it funds nodes and opens the channel, read fresh
//   on each health or info call.
import { readFileSync } from "node:fs";
import {
  assetInfoFromEnv,
  parseBootstrapStatus,
  type BootstrapStatus,
} from "./asset.ts";
import { RabaService } from "./domain.ts";
import { FiberRail } from "./fiberRail.ts";
import { createHttpServer } from "./http.ts";
import { FakeRail, type PaymentRail } from "./rail.ts";
import { SqliteStore, dataDirFromEnv, supabaseStoreFromEnv } from "./store.ts";
import { CkbTreasury, FakeTreasury } from "./treasury.ts";

const port = Number(process.env.PORT ?? 8787);
const dataDir = dataDirFromEnv();
const asset = assetInfoFromEnv();

let rail: PaymentRail;
if (process.env.RABA_RAIL === "fake") {
  console.log(
    "Raba is using the fake payment rail for a local demo. No real payment will be sent.",
  );
  rail = new FakeRail();
} else {
  rail = FiberRail.fromEnv();
  console.log(
    `Raba is using the Fiber rail at ${process.env.FIBER_RPC_URL ?? "http://127.0.0.1:8227"}.`,
  );
}
console.log(`Raba amounts are paid in ${asset.symbol}. ${asset.note}`);

const statusFile = process.env.RABA_BOOTSTRAP_STATUS_FILE?.trim();
const hostedBootstrap = process.env.RABA_HOSTED_BOOTSTRAP === "1";
function bootstrapStatus(): BootstrapStatus {
  if (statusFile) {
    try {
      const parsed = parseBootstrapStatus(readFileSync(statusFile, "utf8"));
      if (parsed) return parsed;
    } catch {
      // No file yet, fall through to the starting state below.
    }
  }
  if (hostedBootstrap) {
    return {
      state: "starting",
      detail: "Demo is starting. Payments are not ready yet.",
    };
  }
  return { state: "local", detail: "Running on this computer." };
}

const staticDir = process.env.RABA_STATIC_DIR?.trim() || undefined;
// Fake treasury only when asked for by name, for a local run with
// no testnet key. It says so in the log and never sends real money.
const treasury =
  process.env.RABA_TREASURY === "fake"
    ? new FakeTreasury()
    : CkbTreasury.fromEnv();
console.log(
  process.env.RABA_TREASURY === "fake"
    ? "Raba is using the fake treasury for a local run. Auto refill balances are local only."
    : treasury
      ? "Raba test TUSD auto refill and wallet payouts are live ."
      : "Raba test money refill is not ready.",
);
const supabaseStore = await supabaseStoreFromEnv();
const store = supabaseStore ?? new SqliteStore(dataDir);
console.log(
  supabaseStore
    ? "Groups, receipts and refill records are saved and survive redeploys."
    : "Raba state is local SQLite. Set RABA_SUPABASE_URL and RABA_SUPABASE_SERVICE_ROLE_KEY for persistent hosted state.",
);
const service = new RabaService({ rail, store, treasury });
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => {
    // One last save attempt, briefly. A storage failure here must
    // not hang shutdown: the pending state retries on next boot
    // only if it landed, and groups already saved stay saved.
    void Promise.race([
      service.flushPersistence(true),
      new Promise<void>((resolve) => setTimeout(resolve, 3_000)),
    ])
      .catch(() => undefined)
      .finally(() => process.exit(0));
  });
}
const server = createHttpServer(service, {
  asset,
  bootstrapStatus,
  staticDir,
});
server.listen(port, () => {
  console.log(`Raba payday service listening on port ${port}. Data dir: ${dataDir}`);
  if (staticDir) console.log(`Serving the web app from ${staticDir}.`);
});

// Automatic payday runner: check due groups every few seconds and
// run the ones with auto-pay on, missed periods oldest first. The
// demo group is never run here, auto-pay stays off for the demo and
// it waits for a person to press Run payday. Manual Run payday
// stays available for anyone and earns that runner the tip.
// RABA_AUTO_PAY_INTERVAL_MS overrides the gap for local checks;
// 0 turns the checker off.
const autoIntervalMs = Number(process.env.RABA_AUTO_PAY_INTERVAL_MS ?? process.env.RABA_AUTO_RUN_INTERVAL_MS ?? 5_000);
if (autoIntervalMs > 0) {
  let autoRunning = false;
  const tick = async () => {
    if (autoRunning) return;
    // Never run paydays before the hosted bootstrap has nodes and a
    // ready channel. On a restart the persisted demo is due at once,
    // and hammering a channel that is not open yet starves the small
    // hosted instance until health checks fail and it is replaced,
    // which restarts bootstrap and loops. Health still answers while
    // bootstrapping; paydays start when bootstrap says ready.
    const bootstrap = bootstrapStatus();
    if (bootstrap.state !== "ready" && bootstrap.state !== "local") return;
    autoRunning = true;
    try {
      const results = await service.autoRunDue();
      // Save only when something ran. Flushing on every tick made
      // health and reads queue behind storage writes.
      if (results.length > 0) await service.flushPersistence();
      for (const result of results) {
        console.log(
          `Auto-pay payday: group ${result.view.group.name}, period ${result.run.period + 1}, ${result.run.paidCount} paid, ${result.run.heldCount} held.`,
        );
      }
    } catch (error) {
      console.log(
        `Auto-pay check failed, will check again: ${error instanceof Error ? error.message : "unknown error"}`,
      );
    } finally {
      autoRunning = false;
    }
  };
  setTimeout(() => void tick(), 1_000).unref?.();
  setInterval(() => void tick(), autoIntervalMs).unref?.();
  console.log(`Automatic payday runner checks due groups every ${autoIntervalMs} ms.`);
}
