// Hosted demo bootstrap and supervisor. One container runs three
// processes: the Raba service (public, on PORT), a payer fnn node and
// a receiver (demo crew) fnn node (both localhost only). This script
// starts all three, then in the background funds the nodes from the
// testnet faucets if needed, connects them, opens the cWBTC channel
// if none is ready, and seeds the demo group through the service API
// if no group exists. The service answers /health from the first
// second, and /health plus /info report the bootstrap state plainly
// while that background work runs.
//
// Honesty rules for the hosted demo:
// - It pays cWBTC on Fiber testnet, for real, over a real channel.
//   RUSD is not available yet, so nothing here claims a RUSD payment.
// - Keys come from environment variables only, are written mode 600
//   at run time inside the container, and are never logged. The
//   service process does not receive them at all.
// - fnn RPC and P2P listen on 127.0.0.1 only. Only the service port
//   is public.
//
// The host filesystem is ephemeral and the free service spins down,
// so every cold boot runs this again from scratch. Each step checks
// before it acts (balance before faucet, channel before open, groups
// before seed), which makes a warm restart a no-op and a cold boot
// self-healing. Testnet funds locked in a channel from a wiped boot
// cannot be recovered without its state, the faucets refill the demo.
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CKB_FAUCET_URL,
  CKB_RPC_URL,
  CWBTC,
  DEMO,
  ckbTestnetAddress,
  demoGroupPayload,
  findDemoChannel,
  hexToBigInt,
  normalizeCkbKey,
  renderNodeConfig,
  udtBalanceFromCells,
} from "./host-lib.mjs";

const serviceDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const appDir = resolve(serviceDir, "..");
const hostDataDir =
  process.env.RABA_HOST_DATA_DIR?.trim() || join(appDir, "data", "host");
const statusFile =
  process.env.RABA_BOOTSTRAP_STATUS_FILE?.trim() ||
  join(hostDataDir, "bootstrap-status.json");
const servicePort = Number(process.env.PORT ?? 8787);
const payerRpcPort = Number(process.env.RABA_PAYER_RPC_PORT ?? 8227);
const payerP2pPort = Number(process.env.RABA_PAYER_P2P_PORT ?? 8228);
const receiverRpcPort = Number(process.env.RABA_RECEIVER_RPC_PORT ?? 8237);
const receiverP2pPort = Number(process.env.RABA_RECEIVER_P2P_PORT ?? 8238);
const payerRpc = `http://127.0.0.1:${payerRpcPort}`;
const receiverRpc = `http://127.0.0.1:${receiverRpcPort}`;
const ckbRpcUrl = process.env.CKB_RPC_URL?.trim() || CKB_RPC_URL;
const fnnBin = process.env.FNN_BIN?.trim() || "fnn";

const ASSET_NOTE =
  "Hosted demo pays cWBTC on Fiber testnet, for real, over a Fiber channel. RUSD is not available yet, so no payment here is RUSD.";

function log(message) {
  console.log(`[bootstrap] ${message}`);
}

function setStatus(state, detail) {
  try {
    mkdirSync(dirname(statusFile), { recursive: true });
    const tmp = statusFile + ".tmp";
    writeFileSync(
      tmp,
      JSON.stringify({ state, detail, updatedAt: new Date().toISOString() }),
    );
    renameSync(tmp, statusFile);
  } catch (error) {
    log(`Could not write bootstrap status: ${error.message}`);
  }
  log(`${state}: ${detail}`);
}

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

async function fetchJson(url, options = {}, timeoutMs = 20_000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    const text = await response.text();
    let body = null;
    try {
      body = JSON.parse(text);
    } catch {
      // Plain text error body, handled by the caller through status.
    }
    return { status: response.status, ok: response.ok, body, text };
  } finally {
    clearTimeout(timer);
  }
}

let rpcId = 0;
async function rpc(url, method, params) {
  rpcId += 1;
  const { ok, status, body } = await fetchJson(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: rpcId, method, params }),
  });
  if (!ok || !body) throw new Error(`${method} answered with status ${status}.`);
  if (body.error) {
    throw new Error(body.error.message ?? `${method} was refused.`);
  }
  return body.result;
}

const fnnRpc = (url, method, params = {}) => rpc(url, method, [params]);
const ckbRpc = (method, params) => rpc(ckbRpcUrl, method, params);

// --- child processes ---------------------------------------------------

const children = new Map();
let shuttingDown = false;

function startChild(name, command, args, options, restart) {
  const child = spawn(command, args, {
    ...options,
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.set(name, child);
  const prefix = (chunk, stream) => {
    for (const line of String(chunk).split("\n")) {
      if (line.trim()) stream.write(`[${name}] ${line}\n`);
    }
  };
  child.stdout.on("data", (chunk) => prefix(chunk, process.stdout));
  child.stderr.on("data", (chunk) => prefix(chunk, process.stderr));
  child.on("error", (error) => log(`${name} could not start: ${error.message}`));
  child.on("exit", (code, signal) => {
    children.delete(name);
    if (shuttingDown) return;
    log(`${name} exited (code ${code}, signal ${signal}).`);
    if (restart) {
      // fnn can die when the CKB RPC endpoint is briefly unreachable.
      // Restart it with backoff and keep the service answering health
      // in the meantime, instead of crash looping the whole container.
      const delay = Math.min(restart.delayMs * 2, 60_000);
      log(`Restarting ${name} in ${Math.round(restart.delayMs / 1000)}s.`);
      setTimeout(() => {
        if (!shuttingDown) {
          startChild(name, command, args, options, { delayMs: delay });
        }
      }, restart.delayMs);
    } else {
      // The service is the public face. If it dies, exit so the host
      // restarts the container clean.
      setStatus("blocked", "The Raba service stopped. The host will restart it.");
      shutdown(1);
    }
  });
  return child;
}

function shutdown(code) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children.values()) child.kill("SIGTERM");
  setTimeout(() => process.exit(code), 1500).unref();
  setTimeout(() => process.exit(code), 4000);
}

process.on("SIGTERM", () => shutdown(0));
process.on("SIGINT", () => shutdown(0));

// --- node files ----------------------------------------------------------

function prepareNode(name, keyValue, rpcPort, p2pPort) {
  const dir = join(hostDataDir, name);
  mkdirSync(join(dir, "ckb"), { recursive: true, mode: 0o700 });
  const keyPath = join(dir, "ckb", "key");
  if (!existsSync(keyPath)) {
    // Written once, mode 600, at run time only. fnn encrypts this
    // file in place with FIBER_SECRET_KEY_PASSWORD on first start,
    // so a later boot on the same filesystem must not overwrite it.
    writeFileSync(keyPath, keyValue + "\n", { mode: 0o600 });
  }
  chmodSync(keyPath, 0o600);
  writeFileSync(
    join(dir, "config.yml"),
    renderNodeConfig({
      name: `raba-${name}`,
      rpcPort,
      p2pPort,
      ckbRpcUrl,
    }),
  );
  return dir;
}

// --- funding ---------------------------------------------------------------

const lastClaimAt = new Map();
function claimAllowed(kind, address) {
  const key = `${kind}:${address}`;
  const last = lastClaimAt.get(key) ?? 0;
  if (Date.now() - last < 10 * 60_000) return false;
  lastClaimAt.set(key, Date.now());
  return true;
}

async function ckbBalance(lockScript) {
  const result = await ckbRpc("get_cells_capacity", [
    { script: lockScript, script_type: "lock" },
  ]);
  return hexToBigInt(result.capacity);
}

async function cwbtcBalance(lockScript) {
  const result = await ckbRpc("get_cells", [
    {
      script: lockScript,
      script_type: "lock",
      filter: { script: CWBTC.typeScript },
    },
    "asc",
    "0x64",
  ]);
  return udtBalanceFromCells(result.objects);
}

async function waitForBalance(label, read, enough, timeoutMs = 180_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const balance = await read();
    if (balance >= enough) return balance;
    if (Date.now() >= deadline) {
      throw new Error(`${label} balance is still below what the demo needs.`);
    }
    await sleep(10_000);
  }
}

const SHANNONS = 100_000_000n;

async function ensureCkb(label, address, lockScript) {
  const balance = await ckbBalance(lockScript);
  if (balance >= 1000n * SHANNONS) {
    log(`${label} holds enough testnet CKB.`);
    return;
  }
  if (claimAllowed("ckb", address)) {
    log(`${label} CKB is low, claiming 10000 from the testnet faucet.`);
    const { ok, status } = await fetchJson(
      CKB_FAUCET_URL,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          claim_event: { address_hash: address, amount: "10000" },
        }),
      },
      30_000,
    );
    log(`CKB faucet claim for ${label} answered ${status}${ok ? "" : ", continuing to balance check"}.`);
  }
  await waitForBalance(label + " CKB", () => ckbBalance(lockScript), 400n * SHANNONS);
}

async function ensureCwbtc(address, lockScript) {
  const balance = await cwbtcBalance(lockScript);
  if (balance >= DEMO.channelFundingBaseUnits) {
    log("Payer holds enough cWBTC for the demo channel.");
    return;
  }
  if (claimAllowed("cwbtc", address)) {
    log("Payer cWBTC is low, claiming 100 from the cWBTC faucet.");
    const { ok, status } = await fetchJson(
      `${CWBTC.faucetUrl}/api/claims`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ address, turnstileToken: "" }),
      },
      30_000,
    );
    log(`cWBTC faucet claim answered ${status}${ok ? "" : ", continuing to balance check"}.`);
  }
  await waitForBalance(
    "Payer cWBTC",
    () => cwbtcBalance(lockScript),
    DEMO.channelFundingBaseUnits,
  );
}

// --- setup -------------------------------------------------------------------

async function waitForNode(label, url, timeoutMs = 180_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = "no answer yet";
  while (Date.now() < deadline) {
    try {
      return await rpc(url, "node_info", []);
    } catch (error) {
      lastError = error.message;
      await sleep(3000);
    }
  }
  throw new Error(`${label} node did not answer RPC: ${lastError}`);
}

async function seedIfNeeded(payerAddress, receiverInfo) {
  const base = `http://127.0.0.1:${servicePort}`;
  const list = await fetchJson(`${base}/groups`);
  if (!list.ok) throw new Error("The service did not list groups for seeding.");
  if (Array.isArray(list.body.groups) && list.body.groups.length > 0) {
    log("A group already exists, demo seed skipped.");
    return;
  }
  const created = await fetchJson(`${base}/groups`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(
      demoGroupPayload({
        employerAddress: payerAddress,
        receiverPubkey: receiverInfo.pubkey,
        now: Date.now(),
      }),
    ),
  });
  if (!created.ok) {
    throw new Error(
      `Demo group seed was refused: ${created.body?.error ?? created.status}.`,
    );
  }
  const groupId = created.body.group.id;
  const funded = await fetchJson(`${base}/groups/${groupId}/fund`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ from: payerAddress, amountRUSD: DEMO.fundRUSD }),
  });
  if (!funded.ok) {
    throw new Error(
      `Demo group funding was refused: ${funded.body?.error ?? funded.status}.`,
    );
  }
  log(`Seeded the demo crew group, funded for three paydays (${DEMO.fundRUSD} cWBTC).`);
}

async function setupOnce() {
  setStatus(
    "bootstrapping",
    "Starting Fiber nodes. The demo channel and group are not ready yet.",
  );
  const payerInfo = await waitForNode("Payer", payerRpc);
  const receiverInfo = await waitForNode("Receiver", receiverRpc);
  const payerAddress = ckbTestnetAddress(payerInfo.default_funding_lock_script);
  const receiverAddress = ckbTestnetAddress(
    receiverInfo.default_funding_lock_script,
  );
  if (!payerAddress || !receiverAddress) {
    throw new Error("Could not derive node CKB addresses from node_info.");
  }
  log(`Payer node ${payerInfo.pubkey} at ${payerAddress}.`);
  log(`Receiver node ${receiverInfo.pubkey} at ${receiverAddress}.`);

  // Connect the two local nodes. The receiver announces no address
  // (announce_listening_addr is false), so dial the known local P2P
  // port directly, proven in the local boot test. Already connected
  // is fine. Then wait until the peer shows in list_peers, because
  // open_channel refuses a peer whose Init message has not landed.
  try {
    await fnnRpc(payerRpc, "connect_peer", {
      address: `/ip4/127.0.0.1/tcp/${receiverP2pPort}`,
      pubkey: receiverInfo.pubkey,
      save: true,
    });
  } catch (error) {
    log(`Connect payer to receiver: ${error.message}`);
  }
  const peerDeadline = Date.now() + 60_000;
  for (;;) {
    const peers = (await fnnRpc(payerRpc, "list_peers")).peers ?? [];
    if (peers.some((peer) => peer.pubkey === receiverInfo.pubkey)) break;
    if (Date.now() >= peerDeadline) {
      throw new Error("Receiver node did not connect as a peer in time.");
    }
    await sleep(2000);
  }
  log("Payer connected to the receiver node.");
  await sleep(2000);

  const channels = (await fnnRpc(payerRpc, "list_channels")).channels ?? [];
  const found = findDemoChannel(channels, receiverInfo.pubkey);

  if (found.kind !== "ready") {
    setStatus(
      "bootstrapping",
      "Funding the demo nodes from the testnet faucets and opening the cWBTC channel. This takes a few minutes on a cold start.",
    );
    await ensureCkb("Payer", payerAddress, payerInfo.default_funding_lock_script);
    await ensureCkb(
      "Receiver",
      receiverAddress,
      receiverInfo.default_funding_lock_script,
    );
    await ensureCwbtc(payerAddress, payerInfo.default_funding_lock_script);

    if (found.kind === "none") {
      log("Opening a 20 cWBTC channel from payer to receiver.");
      await fnnRpc(payerRpc, "open_channel", {
        pubkey: receiverInfo.pubkey,
        funding_amount: "0x" + DEMO.channelFundingBaseUnits.toString(16),
        public: true,
        funding_udt_type_script: CWBTC.typeScript,
      });
    } else {
      log("A demo channel is already opening, waiting for it.");
    }

    const deadline = Date.now() + 12 * 60_000;
    for (;;) {
      const current =
        (await fnnRpc(payerRpc, "list_channels")).channels ?? [];
      const state = findDemoChannel(current, receiverInfo.pubkey);
      if (state.kind === "ready") break;
      if (Date.now() >= deadline) {
        throw new Error("The demo channel did not become ready in time.");
      }
      await sleep(10_000);
    }
    log("Demo cWBTC channel is ready.");
  } else {
    log("Demo cWBTC channel is already ready.");
  }

  await seedIfNeeded(payerAddress, receiverInfo);

  // Optional realism: connect to the public testnet relay. The demo
  // channel is direct and local, so nothing depends on this.
  try {
    await fnnRpc(payerRpc, "connect_peer", {
      address:
        "/dns4/bottle.fiber.channel/tcp/8119/p2p/QmXen3eUHhywmutEzydCsW4hXBoeVmdET2FJvMX69XJ1Eo",
      pubkey: "02b6d4e3ab86a2ca2fad6fae0ecb2e1e559e0b911939872a90abdda6d20302be71",
      save: false,
    });
    log("Payer also connected to the public testnet relay.");
  } catch (error) {
    log(`Public relay connect skipped: ${error.message}`);
  }

  setStatus(
    "ready",
    "Demo crew group is live. Payday pays cWBTC on Fiber testnet, not RUSD.",
  );
}

async function setupLoop() {
  for (;;) {
    try {
      await setupOnce();
      // Stay self-healing: recheck now and then. A drained or lost
      // channel gets a fresh one, an existing group is never reseeded.
      await sleep(5 * 60_000);
    } catch (error) {
      setStatus(
        "bootstrapping",
        `Demo setup is retrying. Last step said: ${error.message}`,
      );
      await sleep(30_000);
    }
  }
}

// --- main ----------------------------------------------------------------------

function main() {
  mkdirSync(hostDataDir, { recursive: true });
  setStatus("starting", "Hosted demo is starting.");

  const payerKey = normalizeCkbKey(process.env.RABA_PAYER_CKB_KEY);
  const receiverKey = normalizeCkbKey(process.env.RABA_RECEIVER_CKB_KEY);
  const password = process.env.FIBER_SECRET_KEY_PASSWORD;
  const missing = [];
  if (!payerKey) missing.push("RABA_PAYER_CKB_KEY");
  if (!receiverKey) missing.push("RABA_RECEIVER_CKB_KEY");
  if (!password) missing.push("FIBER_SECRET_KEY_PASSWORD");

  // The service starts first and never receives the keys, so health
  // answers at once and honestly even when setup cannot proceed.
  const serviceEnv = { ...process.env };
  delete serviceEnv.RABA_PAYER_CKB_KEY;
  delete serviceEnv.RABA_RECEIVER_CKB_KEY;
  delete serviceEnv.FIBER_SECRET_KEY_PASSWORD;
  serviceEnv.PORT = String(servicePort);
  serviceEnv.FIBER_RPC_URL = payerRpc;
  serviceEnv.RABA_HOSTED_BOOTSTRAP = "1";
  serviceEnv.RABA_BOOTSTRAP_STATUS_FILE = statusFile;
  serviceEnv.RABA_DATA_DIR =
    process.env.RABA_DATA_DIR?.trim() || join(appDir, "data", "service");
  const staticDir =
    process.env.RABA_STATIC_DIR?.trim() || join(appDir, "web", "dist");
  if (existsSync(join(staticDir, "index.html"))) {
    serviceEnv.RABA_STATIC_DIR = staticDir;
  } else {
    log(`No built web app at ${staticDir}, service runs API only.`);
    delete serviceEnv.RABA_STATIC_DIR;
  }
  // Asset honesty defaults for the hosted demo. The host may set the
  // same values explicitly, they must stay cWBTC while RUSD is not
  // available.
  serviceEnv.RABA_ASSET_SYMBOL =
    process.env.RABA_ASSET_SYMBOL?.trim() || CWBTC.symbol;
  serviceEnv.RABA_ASSET_NOTE = process.env.RABA_ASSET_NOTE?.trim() || ASSET_NOTE;
  if (
    !process.env.RABA_ASSET_CODE_HASH &&
    !process.env.RABA_ASSET_TYPE_SCRIPT_JSON &&
    !process.env.RUSD_CODE_HASH
  ) {
    serviceEnv.RABA_ASSET_CODE_HASH = CWBTC.typeScript.code_hash;
    serviceEnv.RABA_ASSET_HASH_TYPE = CWBTC.typeScript.hash_type;
    serviceEnv.RABA_ASSET_ARGS = CWBTC.typeScript.args;
  }
  serviceEnv.NO_PROXY = "127.0.0.1,localhost";

  startChild("service", process.execPath, ["src/main.ts"], {
    cwd: serviceDir,
    env: serviceEnv,
  });

  if (missing.length > 0) {
    setStatus(
      "blocked",
      `Hosted demo setup needs these environment variables set on the host: ${missing.join(", ")}. The page and API are up, payday cannot pay until they are set.`,
    );
    return;
  }

  const payerDir = prepareNode("payer", payerKey, payerRpcPort, payerP2pPort);
  const receiverDir = prepareNode(
    "receiver",
    receiverKey,
    receiverRpcPort,
    receiverP2pPort,
  );
  const fnnEnv = {
    ...process.env,
    FIBER_SECRET_KEY_PASSWORD: password,
    RUST_LOG: process.env.RUST_LOG?.trim() || "info",
    NO_PROXY: "127.0.0.1,localhost",
  };
  delete fnnEnv.RABA_PAYER_CKB_KEY;
  delete fnnEnv.RABA_RECEIVER_CKB_KEY;

  startChild(
    "payer",
    fnnBin,
    ["-c", join(payerDir, "config.yml"), "-d", payerDir],
    { cwd: hostDataDir, env: fnnEnv },
    { delayMs: 5000 },
  );
  startChild(
    "receiver",
    fnnBin,
    ["-c", join(receiverDir, "config.yml"), "-d", receiverDir],
    { cwd: hostDataDir, env: fnnEnv },
    { delayMs: 5000 },
  );

  setupLoop().catch((error) => log(`Setup loop stopped: ${error.message}`));
}

main();
