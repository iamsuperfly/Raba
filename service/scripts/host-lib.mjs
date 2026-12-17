// Pure helpers for the hosted demo bootstrap. No dependencies, no
// secrets in here: keys arrive through environment variables at run
// time and are written by bootstrap.mjs, never stored in the repo.
//
// What the hosted demo pays in, stated plainly: TUSD, Test Dollar, a
// self-issued xUDT test stablecoin the bootstrap deploys on CKB
// testnet following organiser guidance, because the RUSD faucet is
// down. It is not RUSD and not USDC, and nothing may claim it is.
// Raba is RUSD ready when the faucet returns: the asset is config.
// cWBTC stays as a fallback asset, proven on Fiber testnet on
// 14 Dec 2026. Type scripts below are public chain data, not secrets.

export const CWBTC = {
  symbol: "cWBTC",
  decimals: 8,
  typeScript: {
    code_hash:
      "0x25c29dc317811a6f6f3985a7a9ebc4838bd388d19d0feeecf0bcd60f6c0975bb",
    hash_type: "type",
    args: "0x9a1086531ed6dc69e0bd44cef5278e03faf3015b31aff60b08fb87663ce8507100000000",
  },
  // Cell dep from the proven local node config. Public chain data.
  cellDepTxHash:
    "0xbf6fb538763efec2a70a6a3dcb7242787087e1030c4e7d86585bc63a9d337f5f",
  faucetUrl: "https://faucet-cwbtc.ckb.dev",
};

// Test Dollar. An xUDT whose issuer is the payer node itself: the
// type script args are the payer lock script hash plus the zero
// flags field, exactly as the Nervos create-token tutorial sets it
// up, so bootstrap derives the script from the payer key at boot and
// mints when the payer balance runs low. Same xUDT code hash and
// cell dep as cWBTC. 8 decimals, like RUSD.
export const TEST_DOLLAR = {
  symbol: "TUSD",
  name: "Test Dollar",
  decimals: 8,
  codeHash:
    "0x25c29dc317811a6f6f3985a7a9ebc4838bd388d19d0feeecf0bcd60f6c0975bb",
  cellDepTxHash:
    "0xbf6fb538763efec2a70a6a3dcb7242787087e1030c4e7d86585bc63a9d337f5f",
  // Minted in one cell when the payer holds less than one channel.
  mintBaseUnits: 200_000_000_000_000n, // 2000000 TUSD, test money supply is unlimited
  note: "This live demo pays TUSD, Test Dollar, a self-issued test stablecoin deployed on CKB testnet following organiser guidance because the RUSD faucet is down. It is not RUSD and not USDC. Raba is RUSD ready when the faucet returns.",
};

// Pick the demo asset. TUSD by default, cWBTC only when the host
// sets RABA_DEMO_ASSET=cWBTC. TUSD needs its derived type script
// args, which only the bootstrap can compute from the payer key.
export function demoAsset(env, tusdArgs) {
  if (String(env?.RABA_DEMO_ASSET ?? "").trim() === "cWBTC") {
    return {
      symbol: CWBTC.symbol,
      name: "cWBTC",
      typeScript: CWBTC.typeScript,
      cellDepTxHash: CWBTC.cellDepTxHash,
      note: "Hosted demo pays cWBTC on Fiber testnet, for real, over a Fiber channel. RUSD is not available yet, so no payment here is RUSD.",
    };
  }
  return {
    symbol: TEST_DOLLAR.symbol,
    name: TEST_DOLLAR.name,
    typeScript: {
      code_hash: TEST_DOLLAR.codeHash,
      hash_type: "type",
      args: tusdArgs,
    },
    cellDepTxHash: TEST_DOLLAR.cellDepTxHash,
    note: TEST_DOLLAR.note,
  };
}

export const CKB_RPC_URL = "https://testnet.ckbapp.dev/";
export const CKB_FAUCET_URL = "https://faucet-api.nervos.org/claim_events";

// One payday for the seeded demo group: 1.20 + 0.95 + 0.80 + 0.55 in
// people, plus a 0.05 payday tip, is 3.55. The demo counts down
// 2 minutes with auto-pay off, then waits until someone presses Run
// payday. It used to pay itself every 5 seconds, about 17,000
// paydays a day, which starved the small hosted instance. The group
// is seeded sane, about 1,000 paydays of runway (3,553.55 with the
// first payday owed), not hundreds of thousands: a balance like
// 709,577 covering 199,863 paydays reads as broken, however honest
// the maths. The bootstrap rechecks every few minutes and tops the
// group back up to 1,000 paydays of runway before it drops below
// 800, opening a fresh 10,000 channel first when the old one cannot
// cover the top-up. A demo group found with runway or balance far
// above target (an old huge seed) is closed and reseeded fresh
// once; user groups are never touched. A judge arriving late always
// finds a live group, never an empty one, and payday is never held
// waiting for a refill.
export const DEMO = {
  name: "Demo crew",
  people: [
    { name: "Ada", amountRUSD: "1.20" },
    { name: "Bola", amountRUSD: "0.95" },
    { name: "Chidi", amountRUSD: "0.80" },
    { name: "Dara", amountRUSD: "0.55" },
  ],
  runnerTipRUSD: "0.05",
  periodSeconds: 120,
  perPaydayBaseUnits: 355_000_000n, // 3.55 token units, people plus tip
  fundPaydays: 1001,
  fundRUSD: "3553.55",
  fundBaseUnits: 355_355_000_000n, // 3553.55 token units
  channelFundingBaseUnits: 1_000_000_000_000n, // 10000 token units
  // Runway the bootstrap keeps on the demo group, in paydays beyond
  // money already owed. At one manual payday every 2 minutes at
  // most, 800 paydays in hand is more than a day, so payday never
  // waits on a refill.
  targetRunwayPaydays: 1000,
  topUpBelowRunwayPaydays: 800,
  // Runway or balance far above target means an old huge seed.
  // Close it and reseed fresh at the sane size, once. Normal top-ups
  // land exactly on target, so this never fires on a healthy demo.
  maxRunwayPaydays: 1500,
  // More unpaid started periods than this with no runway left means
  // the group sat empty while periods piled up. Close it and seed a
  // fresh group instead of funding a backlog nobody will run. The
  // demo itself never piles up past one due payday, so this only
  // guards an old-shape group the service has not migrated.
  staleUnpaidPeriods: 3,
  // Held money only means delivery is broken when a full payday of
  // it has sat stuck this long. Mid-payday, held is normally a full
  // payday for the seconds before payments land, and a recheck
  // landing then must never close and reseed the demo.
  staleHeldMs: 120_000,
  // A ready channel must still cover at least one full payday to
  // count as a demo channel at all.
  minChannelLocalBaseUnits: 355_000_000n, // 3.55 token units
};

// Validate and normalize a CKB private key from the environment.
// Accepts 64 hex characters with or without a 0x prefix. Returns
// bare hex, the only plaintext form fnn accepts in its ckb/key file
// (it refuses a 0x prefix, proven in the local boot test), or null
// when the shape is wrong. Never log the value, only whether it was
// present and valid.
export function normalizeCkbKey(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  const hex = trimmed.startsWith("0x") || trimmed.startsWith("0X")
    ? trimmed.slice(2)
    : trimmed;
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) return null;
  return hex.toLowerCase();
}

// --- CKB testnet address from a lock script -------------------------
// fnn node_info returns default_funding_lock_script but no address.
// A CKB address is bech32m (hrp "ckt" on testnet) over a payload of
// format byte 0x00, then code_hash, then one hash_type byte
// (0 data, 1 type, 2 data1, 4 data2), then args. Implemented here
// with no dependencies and checked in tests against the known Raba
// node address from the testnet proof.
const BECH32_CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const BECH32M_CONST = 0x2bc830a3;

function bech32Polymod(values) {
  const generators = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const value of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ value;
    for (let i = 0; i < 5; i++) {
      if ((top >>> i) & 1) chk ^= generators[i];
    }
  }
  return chk >>> 0;
}

function hrpExpand(hrp) {
  const out = [];
  for (const ch of hrp) out.push(ch.charCodeAt(0) >>> 5);
  out.push(0);
  for (const ch of hrp) out.push(ch.charCodeAt(0) & 31);
  return out;
}

function convertBits(data, fromBits, toBits, pad) {
  let acc = 0;
  let bits = 0;
  const out = [];
  const maxValue = (1 << toBits) - 1;
  for (const value of data) {
    acc = (acc << fromBits) | value;
    bits += fromBits;
    while (bits >= toBits) {
      bits -= toBits;
      out.push((acc >>> bits) & maxValue);
    }
  }
  if (pad) {
    if (bits > 0) out.push((acc << (toBits - bits)) & maxValue);
  } else if (bits >= fromBits || ((acc << (toBits - bits)) & maxValue) !== 0) {
    return null;
  }
  return out;
}

function hexToBytes(hex) {
  const clean = hex.startsWith("0x") ? hex.slice(2) : hex;
  if (clean.length % 2 !== 0 || /[^0-9a-fA-F]/.test(clean)) return null;
  const bytes = [];
  for (let i = 0; i < clean.length; i += 2) {
    bytes.push(parseInt(clean.slice(i, i + 2), 16));
  }
  return bytes;
}

export function ckbTestnetAddress(lockScript) {
  if (!lockScript || typeof lockScript !== "object") return null;
  const hashTypeByte = { data: 0, type: 1, data1: 2, data2: 4 }[
    lockScript.hash_type
  ];
  if (hashTypeByte === undefined) return null;
  const codeHash = hexToBytes(String(lockScript.code_hash ?? ""));
  const args = hexToBytes(String(lockScript.args ?? "0x"));
  if (!codeHash || codeHash.length !== 32 || !args) return null;
  const payload = [0x00, ...codeHash, hashTypeByte, ...args];
  const data = convertBits(payload, 8, 5, true);
  const hrp = "ckt";
  const polymod =
    bech32Polymod([...hrpExpand(hrp), ...data, 0, 0, 0, 0, 0, 0]) ^
    BECH32M_CONST;
  const checksum = [];
  for (let i = 0; i < 6; i++) checksum.push((polymod >>> (5 * (5 - i))) & 31);
  return (
    hrp +
    "1" +
    [...data, ...checksum].map((v) => BECH32_CHARSET[v]).join("")
  );
}

// --- fnn node config -------------------------------------------------
// Rendered from the fnn v0.10.1 release testnet config, with the
// changes the hosted demo needs and no others:
// - P2P and RPC listen on 127.0.0.1 only. RPC can move money and is
//   never exposed. P2P stays internal because the demo channel is
//   between the two nodes in this same container.
// - CKB RPC points at the public testnet endpoint directly. Render
//   has direct internet, so no local forwarder is needed here.
// - The demo asset (TUSD by default, cWBTC as fallback) is added to
//   the UDT whitelist beside RUSD, with its cell dep.
//   auto_accept_amount matches the 10,000 unit demo channel
//   (1000000000000 base units) so the receiver node accepts it on
//   its own. It must move with DEMO.channelFundingBaseUnits: left
//   at the old 1,000,000 unit channel value, the receiver never
//   auto-accepts the smaller channel and it stays pending.
export function renderNodeConfig({ name, rpcPort, p2pPort, ckbRpcUrl, asset }) {
  const demoAssetEntry = asset ?? {
    name: CWBTC.symbol,
    typeScript: CWBTC.typeScript,
    cellDepTxHash: CWBTC.cellDepTxHash,
  };
  return `# Raba hosted demo node config, rendered at boot by bootstrap.mjs.
# Based on the fnn v0.10.1 release testnet config. Testnet only.
fiber:
  listening_addr: "/ip4/127.0.0.1/tcp/${p2pPort}"
  announced_node_name: "${name}"
  # No bootnodes on purpose. The demo channel is direct between the
  # two local nodes, and public gossip sync starved the small host
  # until health checks timed out and the instance was replaced.
  bootnode_addrs: []
  announce_listening_addr: false
  announce_private_addr: true
  chain: testnet
  scripts:
    - name: FundingLock
      script:
        code_hash: 0x6c67887fe201ee0c7853f1682c0b77c0e6214044c156c7558269390a8afa6d7c
        hash_type: type
        args: 0x
      cell_deps:
        - type_id:
            code_hash: 0x00000000000000000000000000000000000000000000000000545950455f4944
            hash_type: type
            args: 0x3cb7c0304fe53f75bb5727e2484d0beae4bd99d979813c6fc97c3cca569f10f6
        - cell_dep:
            out_point:
              tx_hash: 0x12c569a258dd9c5bd99f632bb8314b1263b90921ba31496467580d6b79dd14a7
              index: 0x0
            dep_type: code
    - name: CommitmentLock
      script:
        code_hash: 0x740dee83f87c6f309824d8fd3fbdd3c8380ee6fc9acc90b1a748438afcdf81d8
        hash_type: type
        args: 0x
      cell_deps:
        - type_id:
            code_hash: 0x00000000000000000000000000000000000000000000000000545950455f4944
            hash_type: type
            args: 0xf7e458887495cf70dd30d1543cad47dc1dfe9d874177bf19291e4db478d5751b
        - cell_dep:
            out_point:
              tx_hash: 0x12c569a258dd9c5bd99f632bb8314b1263b90921ba31496467580d6b79dd14a7
              index: 0x0
            dep_type: code

rpc:
  listening_addr: "127.0.0.1:${rpcPort}"

ckb:
  rpc_url: "${ckbRpcUrl}"
  udt_whitelist:
    - name: RUSD
      script:
        code_hash: 0x1142755a044bf2ee358cba9f2da187ce928c91cd4dc8692ded0337efa677d21a
        hash_type: type
        args: 0x878fcc6f1f08d48e87bb1c3b3d5083f23f8a39c5d5c764f253b55b998526439b
      cell_deps:
        - type_id:
            code_hash: 0x00000000000000000000000000000000000000000000000000545950455f4944
            hash_type: type
            args: 0x97d30b723c0b2c66e9cb8d4d0df4ab5d7222cbb00d4a9a2055ce2e5d7f0d8b0f
      auto_accept_amount: 1000000000
    - name: ${demoAssetEntry.name}
      script:
        code_hash: "${demoAssetEntry.typeScript.code_hash}"
        hash_type: type
        args: "^${demoAssetEntry.typeScript.args}$"
      cell_deps:
        - cell_dep:
            out_point:
              tx_hash: "${demoAssetEntry.cellDepTxHash}"
              index: "0x0"
            dep_type: code
      auto_accept_amount: 1000000000000

services:
  - fiber
  - rpc
  - ckb
`;
}

// --- channel and balance reading -------------------------------------

export function hexToBigInt(value) {
  if (typeof value === "string" && value.startsWith("0x")) {
    return value === "0x" ? 0n : BigInt(value);
  }
  if (typeof value === "number") return BigInt(value);
  return 0n;
}

function sameTypeScript(a, b) {
  return (
    a &&
    b &&
    String(a.code_hash).toLowerCase() === String(b.code_hash).toLowerCase() &&
    a.hash_type === b.hash_type &&
    String(a.args).toLowerCase() === String(b.args).toLowerCase()
  );
}

// The demo channel is a demo token channel from payer to the receiver
// (demo crew) node. Returns the ready one with enough local balance,
// a pending one still opening, or null when none exists yet. A ready
// channel drained below one payday does not count as ready, the
// bootstrap opens a fresh one beside it.
export function findDemoChannel(channels, receiverPubkey, typeScript = CWBTC.typeScript) {
  const mine = (Array.isArray(channels) ? channels : []).filter(
    (channel) =>
      channel.pubkey === receiverPubkey &&
      sameTypeScript(channel.funding_udt_type_script, typeScript),
  );
  const ready = mine.find(
    (channel) =>
      channel.state?.state_name === "ChannelReady" &&
      hexToBigInt(channel.local_balance) >= DEMO.minChannelLocalBaseUnits,
  );
  if (ready) return { kind: "ready", channel: ready };
  const pending = mine.find((channel) => {
    const state = String(channel.state?.state_name ?? "");
    return state !== "ChannelReady" && !/closed|failed/i.test(state);
  });
  if (pending) return { kind: "pending", channel: pending };
  return { kind: "none", channel: null };
}

// Total spendable demo token on the payer side across every ready demo
// channel to the receiver. Keysend pays over whichever channel holds
// enough for one person, and one person is at most 1.20, so the
// total is the honest cover figure for what the group promises.
export function demoChannelLocalTotal(channels, receiverPubkey, typeScript = CWBTC.typeScript) {
  return (Array.isArray(channels) ? channels : [])
    .filter(
      (channel) =>
        channel.pubkey === receiverPubkey &&
        sameTypeScript(channel.funding_udt_type_script, typeScript) &&
        channel.state?.state_name === "ChannelReady",
    )
    .reduce((sum, channel) => sum + hexToBigInt(channel.local_balance), 0n);
}

// Decimal string for an 8-decimal base unit amount, for API calls
// that take amountRUSD. Trailing zeros trimmed, at least two places.
export function formatBaseUnits(baseUnits) {
  const whole = baseUnits / 100_000_000n;
  const fraction = String(baseUnits % 100_000_000n)
    .padStart(8, "0")
    .replace(/0+$/, "")
    .padEnd(2, "0");
  return `${whole}.${fraction}`;
}

function bigIntField(value) {
  try {
    return BigInt(value ?? 0);
  } catch {
    return 0n;
  }
}

// Decide what the bootstrap must do so the demo group always has
// runway. Input is the service group list (groupJson shape). Only
// the demo group counts: the seeded name under the payer employer.
// A group a visitor created is never touched. Returns the action
// plus the channel local balance that must exist before acting, so
// the group never promises more than the channel can pay:
// - seed: no demo group, or the latest one is closed.
// - reseed: runway is zero and unpaid periods piled up past the
//   stale line, or runway or balance is far above the sane target
//   (an old huge seed). Close the old group, seed a fresh one.
// - topup: runway below the floor. Fund back to the target runway.
// - none: runway is healthy. Channel must still cover the balance.
export function planDemoRunway(groups, employerAddress, receiverPubkey, now = Date.now()) {
  const demoGroups = (Array.isArray(groups) ? groups : [])
    .filter((group) => group.name === DEMO.name)
    .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
  const latest = demoGroups[0];
  if (!latest || latest.closed) {
    return {
      action: "seed",
      groupId: null,
      topUpBaseUnits: 0n,
      requiredChannelLocalBaseUnits: DEMO.fundBaseUnits,
    };
  }
  // Stale demo from an earlier boot: payer or receiver node changed
  // under persistent state, so people point at a node that no longer
  // exists and every payday holds with no path. Reseed clean. A full
  // payday of held people money stuck for minutes means delivery is
  // broken the same way, held shares never retry on their own. Held
  // seconds old is a payday mid-run and must never reseed: that
  // loop closed the demo on its own recheck, repeatedly.
  const staleNode =
    latest.employer !== employerAddress ||
    latest.periodSeconds !== DEMO.periodSeconds ||
    (receiverPubkey &&
      Array.isArray(latest.people) &&
      latest.people.some((person) => person.payeeNodePubkey !== receiverPubkey));
  const held = bigIntField(latest.totalHeldBaseUnits);
  const oldestHeldAt = Number(latest.oldestHeldAt);
  const heldStuck =
    held >= 350_000_000n &&
    Number.isFinite(oldestHeldAt) &&
    oldestHeldAt > 0 &&
    now - oldestHeldAt > DEMO.staleHeldMs;
  if (staleNode || heldStuck) {
    return {
      action: "reseed",
      groupId: latest.id,
      topUpBaseUnits: 0n,
      requiredChannelLocalBaseUnits: DEMO.fundBaseUnits,
    };
  }
  const runway = bigIntField(latest.runwayPeriods);
  const unpaid = Number(latest.unpaidStartedPeriods ?? 0);
  const balance = bigIntField(latest.balanceBaseUnits);
  if (
    runway > BigInt(DEMO.maxRunwayPaydays) ||
    balance > DEMO.fundBaseUnits * 2n
  ) {
    return {
      action: "reseed",
      groupId: latest.id,
      topUpBaseUnits: 0n,
      requiredChannelLocalBaseUnits: DEMO.fundBaseUnits,
    };
  }
  if (runway === 0n && unpaid > DEMO.staleUnpaidPeriods) {
    return {
      action: "reseed",
      groupId: latest.id,
      topUpBaseUnits: 0n,
      requiredChannelLocalBaseUnits: DEMO.fundBaseUnits,
    };
  }
  if (runway < BigInt(DEMO.topUpBelowRunwayPaydays)) {
    const topUpBaseUnits =
      (BigInt(DEMO.targetRunwayPaydays) - runway) * DEMO.perPaydayBaseUnits;
    return {
      action: "topup",
      groupId: latest.id,
      topUpBaseUnits,
      requiredChannelLocalBaseUnits: balance + topUpBaseUnits,
    };
  }
  return {
    action: "none",
    groupId: latest.id,
    topUpBaseUnits: 0n,
    requiredChannelLocalBaseUnits: balance,
  };
}

// Bootstrap status during the routine recheck. Once ready, stay
// ready: the service gates auto-pay on ready, so flipping to
// bootstrapping for every routine recheck pauses payday each time.
// Downgrade only on a
// real failure: a node or channel failure marked downgrade, or
// three rechecks failing in a row. A first transient error (one
// slow RPC answer) keeps the demo paying.
export function recheckFailureAction({ wasReady, failures, downgrade }) {
  if (!wasReady || downgrade || failures >= 3) return "bootstrapping";
  return "keep-ready";
}

// Sum a UDT balance from CKB get_cells objects. The amount is a
// little endian u128 in the first 16 bytes of output_data.
export function udtBalanceFromCells(objects) {
  let total = 0n;
  for (const object of Array.isArray(objects) ? objects : []) {
    const data = String(object.output_data ?? "0x").slice(2);
    if (data.length < 32) continue;
    let value = 0n;
    for (let i = 15; i >= 0; i--) {
      value = (value << 8n) | BigInt(parseInt(data.slice(i * 2, i * 2 + 2), 16));
    }
    total += value;
  }
  return total;
}

// --- demo group seed ---------------------------------------------------
// Seeded through the service API only, when planDemoRunway says seed
// or reseed, so a warm restart never reseeds over real demo history
// and a healthy group is topped up instead of replaced. Every
// person pays to the receiver (demo crew) node pubkey, so keysend
// pays for real over the demo channel. No CKB address is set per
// person: a CKB address belongs to one person in a group, while one
// node may receive for several named people. Amount fields keep the API
// names (amountRUSD) because that is the API shape, while /info and
// the note say plainly what the hosted demo really pays.
export function demoGroupPayload({ employerAddress, receiverPubkey, now }) {
  return {
    name: DEMO.name,
    employer: employerAddress,
    // Auto-pay off for the demo, try it yourself. Your own group
    // starts with auto-pay on.
    autoRun: false,
    periodSeconds: DEMO.periodSeconds,
    // Due now on first load, ready to run. No initial waiting:
    // the 2 minute countdown starts after someone runs it.
    firstPaydayAt: now,
    runnerTipRUSD: DEMO.runnerTipRUSD,
    people: DEMO.people.map((person) => ({
      name: person.name,
      payeeLabel: "Demo crew node",
      payeeNodePubkey: receiverPubkey,
      amountRUSD: person.amountRUSD,
    })),
  };
}
