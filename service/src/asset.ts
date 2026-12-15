// Which asset payday amounts are paid in, stated plainly.
//
// Raba amounts are built for RUSD, the dollar asset, so RUSD is the
// default symbol. The hosted demo pays TUSD, Test Dollar, instead: a
// self-issued xUDT test stablecoin deployed following organiser
// guidance because the RUSD faucet is down, same 8 decimals. It is
// not RUSD and not USDC. The symbol and the plain note
// beside it come from the environment, so the service never claims a
// payment was RUSD when it was not. GET /info and GET /health carry
// this, and the web app can show it as written.

export interface AssetInfo {
  symbol: string;
  decimals: number;
  note: string;
  network: string;
}

export const DEFAULT_ASSET_NOTE =
  "Amounts are in RUSD. RUSD payments are not proven on testnet yet.";

export function assetInfoFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): AssetInfo {
  const symbol = env.RABA_ASSET_SYMBOL?.trim() || "RUSD";
  const note =
    env.RABA_ASSET_NOTE?.trim() ||
    (symbol === "RUSD"
      ? DEFAULT_ASSET_NOTE
      : `Amounts are paid in ${symbol} on Fiber testnet. RUSD is not available yet, so no payment here is RUSD.`);
  return {
    symbol,
    decimals: 8,
    note,
    network: "Fiber testnet (CKB testnet, Aggron)",
  };
}

// Bootstrap state for the hosted demo, written by the bootstrap script
// to a small JSON file. The service reads it on each health or info
// call, so the state shown is the state the bootstrap last reached.
// Without a status file the service is a plain local run and reports
// ready, unless RABA_HOSTED_BOOTSTRAP=1 says a bootstrap should be
// writing one, in which case no file yet means still starting.
export interface BootstrapStatus {
  state: "starting" | "bootstrapping" | "ready" | "blocked" | "local";
  detail: string;
  updatedAt?: string;
}

export function parseBootstrapStatus(text: string): BootstrapStatus | null {
  try {
    const parsed = JSON.parse(text) as Partial<BootstrapStatus>;
    const states = ["starting", "bootstrapping", "ready", "blocked", "local"];
    if (
      typeof parsed.state === "string" &&
      states.includes(parsed.state) &&
      typeof parsed.detail === "string"
    ) {
      return {
        state: parsed.state as BootstrapStatus["state"],
        detail: parsed.detail,
        ...(typeof parsed.updatedAt === "string"
          ? { updatedAt: parsed.updatedAt }
          : {}),
      };
    }
  } catch {
    // A half written file reads as no file. The next write fixes it.
  }
  return null;
}

export interface AssetTypeScript {
  code_hash: string;
  hash_type: string;
  args: string;
}

export function assetTypeScriptFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): AssetTypeScript | undefined {
  const args = env.RABA_ASSET_ARGS?.trim();
  if (!args) return undefined;
  return {
    code_hash: env.RABA_ASSET_CODE_HASH?.trim() || "",
    hash_type: env.RABA_ASSET_HASH_TYPE?.trim() || "type",
    args,
  };
}
