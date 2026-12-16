// Fiber rail: pays people through a local fnn node over JSON-RPC.
//
// How a payment maps to fnn:
// - If the person supplied an invoice string, we call send_payment with
//   that invoice. Creating an invoice is the receiver side, so Raba never
//   creates invoices for people, it pays the invoice they gave.
// - Otherwise we call send_payment as a keysend payment: target_pubkey is
//   the person's Fiber node pubkey, keysend is true, amount is a hex
//   string of RUSD base units, and udt_type_script names the RUSD token.
// - A CKB address on its own cannot receive a keysend payment, because
//   keysend needs a node pubkey. That payment fails in plain words and
//   the share is held for the person to collect with a node pubkey or
//   an invoice later.
// - After send_payment we poll get_payment with the payment hash until
//   the status is Success or Failed, or the timeout passes. A timeout is
//   reported as a failure to the caller, and the share is held. The
//   payment hash is kept on the payslip either way when fnn gave one.
// - RPC integer fields are hex strings, for example amount "0x5f5e100"
//   for 1 RUSD (100000000 base units).
//
// The asset type script comes from the environment, never from code:
// RABA_ASSET_TYPE_SCRIPT_JSON as one JSON object, or
// RABA_ASSET_CODE_HASH plus RABA_ASSET_HASH_TYPE plus
// RABA_ASSET_ARGS. The older RUSD_ names still work as a fallback,
// because amounts were built for RUSD first. The hosted demo
// bootstrap points these at TUSD, Test Dollar, its self-issued test
// stablecoin, and says so through RABA_ASSET_SYMBOL. See README.md.
import type { PayRequest, PayResult, PaymentRail } from "./rail.ts";

export interface TypeScript {
  code_hash: string;
  hash_type: string;
  args: string;
}

export interface FiberRailOptions {
  rpcUrl?: string;
  rusdTypeScript?: TypeScript;
  assetSymbol?: string;
  timeoutMs?: number;
  pollIntervalMs?: number;
  fetchFn?: typeof fetch;
  sleepFn?: (ms: number) => Promise<void>;
}

export function rusdTypeScriptFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): TypeScript | undefined {
  const json =
    env.RABA_ASSET_TYPE_SCRIPT_JSON?.trim() || env.RUSD_TYPE_SCRIPT_JSON;
  if (json && json.trim() !== "") {
    const parsed = JSON.parse(json) as Partial<TypeScript>;
    if (parsed.code_hash && parsed.hash_type && parsed.args !== undefined) {
      return {
        code_hash: parsed.code_hash,
        hash_type: parsed.hash_type,
        args: parsed.args,
      };
    }
    throw new Error(
      "The asset type script JSON must hold code_hash, hash_type and args.",
    );
  }
  const codeHash = env.RABA_ASSET_CODE_HASH?.trim() || env.RUSD_CODE_HASH;
  const hashType = env.RABA_ASSET_HASH_TYPE?.trim() || env.RUSD_HASH_TYPE;
  if (codeHash && hashType) {
    return {
      code_hash: codeHash,
      hash_type: hashType,
      args: env.RABA_ASSET_ARGS?.trim() || env.RUSD_ARGS || "0x",
    };
  }
  return undefined;
}

export function toHex(value: bigint): string {
  return "0x" + value.toString(16);
}

export function fromHex(value: unknown): bigint {
  if (typeof value === "string" && value.startsWith("0x")) {
    return value === "0x" ? 0n : BigInt(value);
  }
  if (typeof value === "number") return BigInt(value);
  return 0n;
}

interface RpcResponse {
  result?: Record<string, unknown>;
  error?: { code?: number; message?: string };
}

export class FiberRail implements PaymentRail {
  private rpcUrl: string;
  private rusdTypeScript: TypeScript | undefined;
  private assetSymbol: string;
  private timeoutMs: number;
  private pollIntervalMs: number;
  private fetchFn: typeof fetch;
  private sleepFn: (ms: number) => Promise<void>;
  private rpcId = 0;

  constructor(options: FiberRailOptions = {}) {
    this.rpcUrl = options.rpcUrl ?? "http://127.0.0.1:8227";
    this.rusdTypeScript = options.rusdTypeScript;
    this.assetSymbol = options.assetSymbol ?? "RUSD";
    this.timeoutMs = options.timeoutMs ?? 60_000;
    this.pollIntervalMs = options.pollIntervalMs ?? 250;
    this.fetchFn = options.fetchFn ?? fetch;
    this.sleepFn =
      options.sleepFn ??
      ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  static fromEnv(env: NodeJS.ProcessEnv = process.env): FiberRail {
    return new FiberRail({
      rpcUrl: env.FIBER_RPC_URL?.trim() || "http://127.0.0.1:8227",
      rusdTypeScript: rusdTypeScriptFromEnv(env),
      assetSymbol: env.RABA_ASSET_SYMBOL?.trim() || "RUSD",
      timeoutMs: env.FIBER_PAYMENT_TIMEOUT_MS
        ? Number(env.FIBER_PAYMENT_TIMEOUT_MS)
        : undefined,
      pollIntervalMs: env.FIBER_POLL_INTERVAL_MS
        ? Number(env.FIBER_POLL_INTERVAL_MS)
        : undefined,
    });
  }

  private async rpc(
    method: string,
    params: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    this.rpcId += 1;
    const response = await this.fetchFn(this.rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: this.rpcId,
        method,
        params: [params],
      }),
    });
    if (!response.ok) {
      throw new Error(`Fiber node answered with status ${response.status}.`);
    }
    const body = (await response.json()) as RpcResponse;
    if (body.error) {
      throw new Error(body.error.message ?? "Fiber node refused the payment.");
    }
    return body.result ?? {};
  }

  async pay(request: PayRequest): Promise<PayResult> {
    const params: Record<string, unknown> = {
      amount: toHex(request.amountBaseUnits),
    };
    if (request.to.invoice) {
      params.invoice = request.to.invoice;
    } else if (request.to.nodePubkey) {
      if (!this.rusdTypeScript) {
        return {
          ok: false,
          reason: `${this.assetSymbol} is not set up on this service yet, so this payment cannot be sent.`,
        };
      }
      params.target_pubkey = request.to.nodePubkey;
      params.keysend = true;
      params.udt_type_script = this.rusdTypeScript;
    } else {
      return {
        ok: false,
        reason:
          "This person has no Fiber node address or invoice to pay, so the share is held.",
      };
    }

    let sent: Record<string, unknown>;
    try {
      sent = await this.rpc("send_payment", params);
    } catch (error) {
      return {
        ok: false,
        reason:
          error instanceof Error
            ? error.message
            : "The Fiber node could not send this payment.",
      };
    }

    const paymentHash =
      typeof sent.payment_hash === "string" ? sent.payment_hash : undefined;
    if (!paymentHash) {
      return { ok: false, reason: "The Fiber node gave no payment hash." };
    }

    const deadline = Date.now() + this.timeoutMs;
    let current = sent;
    for (;;) {
      const status = String(current.status ?? "").toLowerCase();
      if (status === "success") {
        return {
          ok: true,
          paymentHash,
          feeBaseUnits: fromHex(current.fee),
        };
      }
      if (status === "failed") {
        const reason =
          typeof current.failed_error === "string" && current.failed_error
            ? current.failed_error
            : "The payment failed on Fiber.";
        return { ok: false, reason };
      }
      if (Date.now() >= deadline) {
        return {
          ok: false,
          reason: "The payment did not finish in time, so the share is held.",
        };
      }
      await this.sleepFn(this.pollIntervalMs);
      try {
        current = await this.rpc("get_payment", {
          payment_hash: paymentHash,
        });
      } catch (error) {
        return {
          ok: false,
          reason:
            error instanceof Error
              ? error.message
              : "Could not check this payment on the Fiber node.",
        };
      }
    }
  }
}
