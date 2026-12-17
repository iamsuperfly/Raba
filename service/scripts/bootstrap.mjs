// Hosted demo bootstrap and supervisor. One container runs three
// processes: the Raba service (public, on PORT), a payer fnn node and
// a receiver (demo crew) fnn node (both localhost only). This script
// starts all three, then in the background funds the nodes from the
// testnet faucets if needed, connects them, opens the demo token channel
// if the demo group needs more cover than the channel holds, and
// keeps the demo group funded through the service API: seed when
// none exists, top up before runway runs low, close and reseed when
// an empty group sat while periods piled up. The service answers
// /health from the first second, and /health plus /info report the
// bootstrap state plainly
// while that background work runs.
//
// Honesty rules for the hosted demo:
// - It pays TUSD, Test Dollar, a self-issued xUDT test stablecoin
//   deployed following organiser guidance because the RUSD faucet is
//   down. It is not RUSD and not USDC. Raba is RUSD ready when the
//   faucet returns. RABA_DEMO_ASSET=cWBTC falls back to cWBTC.
// - Keys come from environment variables only, are written mode 600
//   at run time inside the container, and are never logged. The
//   service receives the payer key as its testnet treasury key only,
//   so it can mint and send test TUSD for wallet auto top-ups.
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
import { ccc } from "@ckb-ccc/core";
import {
  CKB_FAUCET_URL,
  CKB_RPC_URL,
  CWBTC,
  DEMO,
  TEST_DOLLAR,
  ckbTestnetAddress,
  demoAsset,
  demoChannelLocalTotal,
  demoGroupPayload,
  findDemoChannel,
  formatBaseUnits,
  hexToBigInt,
  normalizeCkbKey,
  planDemoRunway,
  recheckFailureAction,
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

// Demo asset, resolved in main once the payer key is known: TUSD
// type script args derive from the payer lock, cWBTC is fixed.
let asset = demoAsset(process.env, null);

function log(message) {
  console.log(`[bootstrap] ${message}`);
}

// True once the demo has reached ready. A routine recheck must not
// flip status back to bootstrapping: the service gates auto-pay on
// ready, so that paused payday on every recheck. Only a real node
// or channel failure downgrades.
let bootstrapReady = false;

function setStatus(state, detail) {
  bootstrapReady = state === "ready";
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
      asset,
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

async function tokenBalance(lockScript) {
  const result = await ckbRpc("get_cells", [
    {
      script: lockScript,
      script_type: "lock",
      filter: { script: asset.typeScript },
    },
    "desc",
    "0x3e8",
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
    await sleep(3_000);
  }
}

const SHANNONS = 100_000_000n;

async function ensureCkb(label, address, lockScript) {
  const balance = await ckbBalance(lockScript);
  if (balance >= 5000n * SHANNONS) {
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
  await waitForBalance(label + " CKB", () => ckbBalance(lockScript), 4000n * SHANNONS);
}

// Mint Test Dollar to the payer, following the Nervos create-token
// tutorial: xUDT type script args are the issuer lock hash plus the
// zero flags field, amount little endian in cell data, owner mode
// through the issuer lock on the inputs. The payer is the issuer, so
// supply is whatever the demo mints, stated plainly in the README.
async function mintTestDollar(payerKey) {
  const client = new ccc.ClientPublicTestnet({ url: ckbRpcUrl });
  const signer = new ccc.SignerCkbPrivateKey(client, "0x" + payerKey);
  const lockScript = (await signer.getAddressObjSecp256k1()).script;
  const typeScript = await ccc.Script.fromKnownScript(
    client,
    ccc.KnownScript.XUdt,
    asset.typeScript.args,
  );
  const tx = ccc.Transaction.from({
    outputs: [{ lock: lockScript, type: typeScript }],
    outputsData: [ccc.numLeToBytes(TEST_DOLLAR.mintBaseUnits, 16)],
  });
  await tx.addCellDepsOfKnownScripts(client, ccc.KnownScript.XUdt);
  await tx.completeInputsByCapacity(signer);
  await tx.completeFeeBy(signer, 1000);
  const txHash = await signer.sendTransaction(tx);
  log(
    `Minted ${formatBaseUnits(TEST_DOLLAR.mintBaseUnits)} TUSD to the payer, tx ${txHash}.`,
  );
  await client.waitTransaction(txHash);
  log("TUSD mint committed on CKB testnet.");
}

async function ensureDemoToken(address, lockScript, payerKey) {
  const balance = await tokenBalance(lockScript);
  if (balance >= DEMO.channelFundingBaseUnits) {
    log(`Payer holds enough ${asset.symbol} for the demo channel.`);
    return;
  }
  if (asset.symbol === TEST_DOLLAR.symbol) {
    log(`Payer ${asset.symbol} is low, minting Test Dollar.`);
    await mintTestDollar(payerKey);
  } else if (claimAllowed("cwbtc", address)) {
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
    `Payer ${asset.symbol}`,
    () => tokenBalance(lockScript),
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
      await sleep(1000);
    }
  }
  const error = new Error(`${label} node did not answer RPC: ${lastError}`);
  error.downgrade = true;
  throw error;
}

async function listGroups() {
  const base = `http://127.0.0.1:${servicePort}`;
  const list = await fetchJson(`${base}/groups`);
  if (!list.ok) throw new Error("The service did not list groups.");
  return Array.isArray(list.body.groups) ? list.body.groups : [];
}

async function seedDemoGroup(payerAddress, receiverInfo) {
  const base = `http://127.0.0.1:${servicePort}`;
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
  log(
    `Seeded the demo crew group, funded for ${DEMO.fundPaydays} paydays (${DEMO.fundRUSD} ${asset.symbol}), period ${DEMO.periodSeconds} seconds.`,
  );
}

// Run the runway plan. Channel cover is ensured before this is
// called, so a top-up or a fresh seed never promises more than the
// channel can pay.
async function ensureDemoGroup(payerAddress, receiverInfo, plan) {
  const base = `http://127.0.0.1:${servicePort}`;
  if (plan.action === "none") {
    log("Demo group runway is healthy, nothing to fund.");
    return;
  }
  if (plan.action === "topup") {
    const amount = formatBaseUnits(plan.topUpBaseUnits);
    const funded = await fetchJson(`${base}/groups/${plan.groupId}/fund`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ from: payerAddress, amountRUSD: amount }),
    });
    if (!funded.ok) {
      throw new Error(
        `Demo group top-up was refused: ${funded.body?.error ?? funded.status}.`,
      );
    }
    log(
      `Topped the demo group up by ${amount} ${asset.symbol}, runway back to ${DEMO.targetRunwayPaydays} paydays.`,
    );
    return;
  }
  if (plan.action === "reseed") {
    const existing = (await listGroups()).find((g) => g.id === plan.groupId);
    const closed = await fetchJson(`${base}/groups/${plan.groupId}/close`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ employer: existing?.employer ?? payerAddress }),
    });
    if (!closed.ok) {
      throw new Error(
        `Closing the empty demo group was refused: ${closed.body?.error ?? closed.status}.`,
      );
    }
    log("Closed the old demo group, seeding a fresh one.");
  }
  await seedDemoGroup(payerAddress, receiverInfo);
}

// Light recheck once ready. The full setup talks to both nodes,
// reconnects the peer, checks treasury CKB on chain and lists
// channels; doing all of that every minute on a 0.1 CPU host
// starved health checks. When the demo is healthy this only lists
// groups and channels, and anything that needs work falls through
// to the full setup below. Returns true when nothing needed doing.
let knownNodes = null;
async function lightRecheck() {
  if (!knownNodes) return false;
  const plan = planDemoRunway(
    await listGroups(),
    knownNodes.payerAddress,
    knownNodes.receiverPubkey,
  );
  if (plan.action !== "none") return false;
  const peers = (await fnnRpc(payerRpc, "list_peers")).peers ?? [];
  if (!peers.some((peer) => peer.pubkey === knownNodes.receiverPubkey)) return false;
  const channels = (await fnnRpc(payerRpc, "list_channels")).channels ?? [];
  const channelLocal = demoChannelLocalTotal(
    channels,
    knownNodes.receiverPubkey,
    asset.typeScript,
  );
  if (channelLocal < plan.requiredChannelLocalBaseUnits) return false;
  log("Demo recheck: group and channel healthy, nothing to do.");
  return true;
}

async function setupOnce(payerKey, { recheck = false } = {}) {
  if (recheck && (await lightRecheck())) return;
  if (recheck) {
    // Already ready: stay ready through the routine recheck so
    // auto-pay keeps paying. Status only drops below if the
    // channel cannot cover the group, or the recheck fails for
    // real (see setupLoop).
    log("Rechecking demo runway and channel, staying ready.");
  } else {
    setStatus(
      "bootstrapping",
      "Demo getting ready. Wait a few minutes.",
    );
  }
  const payerInfo = await waitForNode("Payer", payerRpc);
  const receiverInfo = await waitForNode("Receiver", receiverRpc);
  const payerAddress = ckbTestnetAddress(payerInfo.default_funding_lock_script);
  const receiverAddress = ckbTestnetAddress(
    receiverInfo.default_funding_lock_script,
  );
  knownNodes = { payerAddress, receiverPubkey: receiverInfo.pubkey };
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
      const error = new Error("Receiver node did not connect as a peer in time.");
      error.downgrade = true;
      throw error;
    }
    await sleep(500);
  }
  log("Payer connected to the receiver node.");

  // Runway first: the plan says what the demo group needs and how
  // much channel cover must exist before funding it. A healthy group
  // needs cover for its balance only, a seed or top-up needs cover
  // for the new balance, so the group never promises more than the
  // channel can actually pay.
  await ensureCkb("Payer treasury", payerAddress, payerInfo.default_funding_lock_script);
  const plan = planDemoRunway(await listGroups(), payerAddress, receiverInfo.pubkey);
  const channels = (await fnnRpc(payerRpc, "list_channels")).channels ?? [];
  const channelLocal = demoChannelLocalTotal(channels, receiverInfo.pubkey, asset.typeScript);
  log(
    `Demo runway plan: ${plan.action}. Channel holds ${formatBaseUnits(channelLocal)} ${asset.symbol} spendable, cover needed ${formatBaseUnits(plan.requiredChannelLocalBaseUnits)} ${asset.symbol}.`,
  );

  if (channelLocal < plan.requiredChannelLocalBaseUnits) {
    setStatus(
      "bootstrapping",
      "Demo getting ready. Wait a few minutes.",
    );
    await Promise.all([
      ensureCkb("Payer", payerAddress, payerInfo.default_funding_lock_script),
      ensureCkb(
        "Receiver",
        receiverAddress,
        receiverInfo.default_funding_lock_script,
      ),
    ]);
    await ensureDemoToken(payerAddress, payerInfo.default_funding_lock_script, payerKey);

    const found = findDemoChannel(channels, receiverInfo.pubkey, asset.typeScript);
    if (found.kind === "pending") {
      log("A demo channel is already opening, waiting for it.");
    } else {
      log(
        `Opening a ${formatBaseUnits(DEMO.channelFundingBaseUnits)} ${asset.symbol} channel from payer to receiver.`,
      );
      await fnnRpc(payerRpc, "open_channel", {
        pubkey: receiverInfo.pubkey,
        funding_amount: "0x" + DEMO.channelFundingBaseUnits.toString(16),
        public: true,
        funding_udt_type_script: asset.typeScript,
      });
    }

    const deadline = Date.now() + 12 * 60_000;
    for (;;) {
      const current =
        (await fnnRpc(payerRpc, "list_channels")).channels ?? [];
      const local = demoChannelLocalTotal(current, receiverInfo.pubkey, asset.typeScript);
      if (local >= plan.requiredChannelLocalBaseUnits) break;
      if (Date.now() >= deadline) {
        const error = new Error("The demo channel did not cover the group in time.");
        error.downgrade = true;
        throw error;
      }
      await sleep(2_000);
    }
    log(`Demo ${asset.symbol} channel covers the group.`);
  } else {
    log(`Demo ${asset.symbol} channel already covers the group.`);
  }

  await ensureDemoGroup(payerAddress, receiverInfo, plan);

  // No public relay connection. Gossip sync from public peers
  // starved the small host until health checks timed out. The demo
  // channel is direct and local, so nothing depends on the relay.

  setStatus(
    "ready",
    `Demo crew group is live. Payday pays ${asset.symbol} on Fiber testnet. ${asset.note}`,
  );
}

async function setupLoop(payerKey) {
  let failures = 0;
  for (;;) {
    try {
      await setupOnce(payerKey, { recheck: bootstrapReady });
      failures = 0;
      // Stay self-healing: recheck every 5 minutes once ready. The
      // demo is manual now, one payday every 2 minutes at most, and
      // runway is kept near 1,000 paydays, so 5 minutes is plenty:
      // runway is topped up before it runs low, a drained channel
      // gets a fresh one beside it, and a stale or absurdly
      // overfunded group is closed and reseeded, so judges never
      // find a dead demo or a six figure demo balance. Rechecking
      // every minute starved the small host for no gain.
      await sleep(bootstrapReady ? 120_000 : 30_000);
    } catch (error) {
      failures += 1;
      const action = recheckFailureAction({
        wasReady: bootstrapReady,
        failures,
        downgrade: Boolean(error.downgrade),
      });
      if (action === "keep-ready") {
        // Transient recheck error. Stay ready and keep paying; a
        // real failure downgrades on its own mark or after three
        // failed rechecks in a row.
        log(
          `Demo recheck failed (${failures} in a row), staying ready: ${error.message}`,
        );
      } else {
        setStatus(
          "bootstrapping",
          `Demo setup is retrying. Last step said: ${error.message}`,
        );
      }
      await sleep(30_000);
    }
  }
}

// --- main ----------------------------------------------------------------------

async function main() {
  mkdirSync(hostDataDir, { recursive: true });
  setStatus("starting", "Hosted demo is starting.");

  const payerKey = normalizeCkbKey(process.env.RABA_PAYER_CKB_KEY);
  const receiverKey = normalizeCkbKey(process.env.RABA_RECEIVER_CKB_KEY);
  const password = process.env.FIBER_SECRET_KEY_PASSWORD;
  const missing = [];
  if (!payerKey) missing.push("RABA_PAYER_CKB_KEY");
  if (!receiverKey) missing.push("RABA_RECEIVER_CKB_KEY");
  if (!password) missing.push("FIBER_SECRET_KEY_PASSWORD");

  // Resolve the demo asset before anything starts. TUSD args derive
  // from the payer lock script hash plus zero flags, so the token is
  // the same on every cold boot with the same payer key, and both
  // node configs whitelist it from the first start.
  if (payerKey && String(process.env.RABA_DEMO_ASSET ?? "").trim() !== "cWBTC") {
    const client = new ccc.ClientPublicTestnet({ url: ckbRpcUrl });
    const signer = new ccc.SignerCkbPrivateKey(client, "0x" + payerKey);
    const lockScript = (await signer.getAddressObjSecp256k1()).script;
    asset = demoAsset(process.env, lockScript.hash() + "00000000");
    log(
      `Demo asset TUSD, Test Dollar, type script args ${asset.typeScript.args}.`,
    );
  } else {
    asset = demoAsset(process.env, null);
    log(`Demo asset ${asset.symbol}.`);
  }

  // The service starts first, so health
  // answers at once and honestly even when setup cannot proceed.
  const serviceEnv = { ...process.env };
  if (payerKey) serviceEnv.RABA_TREASURY_CKB_KEY = payerKey;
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
  // Asset honesty for the hosted demo: symbol, note and type script
  // all come from the resolved demo asset, never from stale host
  // values, so the service cannot label a TUSD payment as anything
  // else.
  serviceEnv.RABA_ASSET_SYMBOL = asset.symbol;
  serviceEnv.RABA_ASSET_NOTE = asset.note;
  delete serviceEnv.RABA_ASSET_TYPE_SCRIPT_JSON;
  delete serviceEnv.RUSD_TYPE_SCRIPT_JSON;
  delete serviceEnv.RUSD_CODE_HASH;
  if (asset.typeScript.args) {
    serviceEnv.RABA_ASSET_CODE_HASH = asset.typeScript.code_hash;
    serviceEnv.RABA_ASSET_HASH_TYPE = asset.typeScript.hash_type;
    serviceEnv.RABA_ASSET_ARGS = asset.typeScript.args;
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
    RUST_LOG: process.env.RUST_LOG?.trim() || "off",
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

  setupLoop(payerKey).catch((error) => log(`Setup loop stopped: ${error.message}`));
}

main().catch((error) => {
  setStatus("blocked", `Hosted demo could not start: ${error.message}`);
  log(`Main failed: ${error.message}`);
});
