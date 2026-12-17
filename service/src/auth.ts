// Wallet signature checks for employer and collect actions.
// The web app signs one plain message per action. The service rebuilds
// the exact message from the request fields, checks it is fresh, checks
// the signature with CCC, and checks the signing identity belongs to
// the CKB testnet address named in the action. A signature can be used
// once only, the domain records its hash.
import { createHash } from "node:crypto";
import { ccc } from "@ckb-ccc/core";
import { DomainError } from "./types.ts";

export interface ActionSignature {
  signature: string;
  identity: string;
  signType: string;
}

export interface ActionAuth {
  issuedAt: number;
  signature: ActionSignature;
}

export type SignatureVerifier = (
  address: string,
  message: string,
  signature: ActionSignature,
) => Promise<boolean>;

export function actionMessage(
  action: string,
  address: string,
  details: string[],
  issuedAt: number,
): string {
  return [
    "Raba action",
    `Action: ${action}`,
    `Address: ${address}`,
    ...details,
    `Issued: ${issuedAt}`,
  ].join("\n");
}

export function signatureHash(message: string, signature: ActionSignature): string {
  return createHash("sha256")
    .update(message)
    .update("\n")
    .update(signature.signType)
    .update("\n")
    .update(signature.identity)
    .update("\n")
    .update(signature.signature)
    .digest("hex");
}

const client = new ccc.ClientPublicTestnet();

async function identityMatchesAddress(
  address: string,
  signature: ActionSignature,
): Promise<boolean> {
  const identity = signature.identity.trim();
  if (identity === address) return true;
  try {
    const addressObj = await ccc.Address.fromString(address, client);
    const script = addressObj.script;
    if (signature.signType === "CkbSecp256k1") {
      const expected = await ccc.Script.fromKnownScript(
        client,
        ccc.KnownScript.Secp256k1Blake160,
        ccc.hashCkb(ccc.bytesFrom(identity)).slice(0, 42),
      );
      return script.eq(expected);
    }
    if (signature.signType === "EvmPersonal") {
      const eth = identity.toLowerCase().replace(/^0x/, "");
      if (!/^[0-9a-f]{40}$/.test(eth)) return false;
      for (const flag of [18, 1]) {
        const expected = await ccc.Script.fromKnownScript(
          client,
          ccc.KnownScript.OmniLock,
          ccc.hexFrom([flag, ...ccc.bytesFrom("0x" + eth), 0]),
        );
        if (script.eq(expected)) return true;
      }
      return false;
    }
    if (signature.signType === "JoyId") {
      // JoyID identity is the CKB address itself in CCC. The equality
      // check above covers it, anything else is not this address.
      return false;
    }
  } catch {
    return false;
  }
  return false;
}

export const verifyWalletSignature: SignatureVerifier = async (
  address,
  message,
  signature,
) => {
  if (!signature.signature || !signature.identity || !signature.signType) {
    return false;
  }
  if (!(await identityMatchesAddress(address, signature))) return false;
  try {
    return await ccc.Signer.verifyMessage(
      message,
      new ccc.Signature(
        signature.signature,
        signature.identity,
        signature.signType as ccc.SignerSignType,
      ),
    );
  } catch {
    return false;
  }
};

export function readAuth(body: Record<string, unknown>): ActionAuth | undefined {
  const auth = body.auth as Record<string, unknown> | undefined;
  if (!auth || typeof auth !== "object") return undefined;
  const sig = auth.signature as Record<string, unknown> | undefined;
  if (!sig || typeof sig !== "object") return undefined;
  const issuedAt = Number(auth.issuedAt);
  if (!Number.isFinite(issuedAt)) return undefined;
  return {
    issuedAt,
    signature: {
      signature: String(sig.signature ?? ""),
      identity: String(sig.identity ?? ""),
      signType: String(sig.signType ?? ""),
    },
  };
}

export async function requireSignedAction(options: {
  action: string;
  address: string;
  details: string[];
  auth: ActionAuth | undefined;
  verifier: SignatureVerifier;
  now: number;
  isUsed: (hash: string) => boolean;
  markUsed: (hash: string) => void;
}): Promise<void> {
  if (!options.auth) {
    throw new DomainError(
      "Use the wallet that owns this group first. A test wallet does this by itself, a connected wallet asks you to approve.",
      401,
    );
  }
  if (Math.abs(options.now - options.auth.issuedAt) > 10 * 60 * 1000) {
    throw new DomainError("That wallet check is old. Try again.", 401);
  }
  const message = actionMessage(
    options.action,
    options.address,
    options.details,
    options.auth.issuedAt,
  );
  const hash = signatureHash(message, options.auth.signature);
  if (options.isUsed(hash)) {
    throw new DomainError("That wallet check was already used. Try again.", 401);
  }
  const ok = await options.verifier(
    options.address,
    message,
    options.auth.signature,
  );
  if (!ok) {
    throw new DomainError(
      "That wallet check does not match this address. Use the wallet that owns this group and try again.",
      401,
    );
  }
  options.markUsed(hash);
}
