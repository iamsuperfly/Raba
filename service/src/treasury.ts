// On-chain test dollar treasury. The service holds a CKB testnet
// treasury key from the environment only, mints more TUSD when its
// balance runs low (test money, unlimited supply, stated plainly), and
// sends TUSD to wallet addresses for auto refills, tips, held
// shares and withdrawals. The key never enters the repo, logs or
// responses.
import { ccc } from "@ckb-ccc/core";
import { assetTypeScriptFromEnv } from "./asset.ts";
import { DomainError } from "./types.ts";

export interface Treasury {
  send(address: string, amountBaseUnits: bigint, description: string): Promise<{ txHash: string }>;
  // One transaction, many outputs: a whole payday lands together
  // instead of one waited transaction per person.
  sendMany?(payments: { address: string; amountBaseUnits: bigint }[], description: string): Promise<{ txHash: string }>;
  // Live in your wallet TUSD balance for an address, read from xUDT cells.
  balanceOf(address: string): Promise<bigint>;
}

// Test money supply is unlimited and stated plainly. Mint in large
// cells so auto refills and the demo channel never wait on supply.
const MINT_BASE_UNITS = 1_000_000n * 100_000_000n; // 1000000 TUSD
const LOW_BASE_UNITS = 100_010n * 100_000_000n;

export class CkbTreasury implements Treasury {
  private client: ccc.ClientPublicTestnet;
  private signer: ccc.SignerCkbPrivateKey;
  private typeArgs: string;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(key: string, typeArgs: string, rpcUrl?: string) {
    this.client = new ccc.ClientPublicTestnet(
      rpcUrl ? { url: rpcUrl } : undefined,
    );
    const clean = key.trim().replace(/^0x/, "");
    this.signer = new ccc.SignerCkbPrivateKey(this.client, "0x" + clean);
    this.typeArgs = typeArgs;
  }

  static fromEnv(env: NodeJS.ProcessEnv = process.env): CkbTreasury | undefined {
    const key = env.RABA_TREASURY_CKB_KEY?.trim();
    const typeScript = assetTypeScriptFromEnv(env);
    if (!key || !typeScript?.args) return undefined;
    return new CkbTreasury(key, typeScript.args, env.CKB_RPC_URL?.trim() || undefined);
  }

  private async typeScript(): Promise<ccc.Script> {
    return ccc.Script.fromKnownScript(this.client, ccc.KnownScript.XUdt, this.typeArgs);
  }

  private async balance(
    typeScript: ccc.Script,
    lock?: ccc.Script,
  ): Promise<bigint> {
    lock ??= (await this.signer.getAddressObjSecp256k1()).script;
    let total = 0n;
    for await (const cell of this.client.findCells({
      script: lock,
      scriptType: "lock",
      filter: { script: typeScript },
      scriptSearchMode: "exact",
      withData: true,
    })) {
      const data = ccc.bytesFrom(cell.outputData);
      let value = 0n;
      for (let i = Math.min(data.length, 16) - 1; i >= 0; i--) {
        value = (value << 8n) | BigInt(data[i] as number);
      }
      total += value;
    }
    return total;
  }

  private async mintIfLow(typeScript: ccc.Script, needed: bigint): Promise<void> {
    const balance = await this.balance(typeScript);
    if (balance >= needed && balance >= LOW_BASE_UNITS) return;
    const lock = (await this.signer.getAddressObjSecp256k1()).script;
    const tx = ccc.Transaction.from({
      outputs: [{ lock, type: typeScript }],
      outputsData: [ccc.numLeToBytes(MINT_BASE_UNITS, 16)],
    });
    await tx.addCellDepsOfKnownScripts(this.client, ccc.KnownScript.XUdt);
    await tx.completeInputsByCapacity(this.signer);
    await tx.completeFeeBy(this.signer, 1000);
    const txHash = await this.signer.sendTransaction(tx);
    await this.client.waitTransaction(txHash);
  }

  async balanceOf(address: string): Promise<bigint> {
    let lock: ccc.Script;
    try {
      lock = (await ccc.Address.fromString(address, this.client)).script;
    } catch {
      throw new DomainError("That wallet address does not look right for this test version.", 400);
    }
    return this.balance(await this.typeScript(), lock);
  }

  async send(
    address: string,
    amountBaseUnits: bigint,
    _description: string,
  ): Promise<{ txHash: string }> {
    const work = async () => {
      let recipientLock: ccc.Script;
      try {
        recipientLock = (await ccc.Address.fromString(address, this.client)).script;
      } catch {
        throw new DomainError("That wallet address does not look right for this test version.", 400);
      }
      const typeScript = await this.typeScript();
      await this.mintIfLow(typeScript, amountBaseUnits);
      const tx = ccc.Transaction.from({
        outputs: [{ lock: recipientLock, type: typeScript }],
        outputsData: [ccc.numLeToBytes(amountBaseUnits, 16)],
      });
      await tx.addCellDepsOfKnownScripts(this.client, ccc.KnownScript.XUdt);
      await tx.completeInputsByUdt(this.signer, typeScript);
      await tx.completeInputsByCapacity(this.signer);
      await tx.completeFeeBy(this.signer, 1000);
      const txHash = await this.signer.sendTransaction(tx);
      await this.client.waitTransaction(txHash);
      return { txHash };
    };
    const next = this.queue.then(work, work);
    this.queue = next.catch(() => undefined);
    return next;
  }

  async sendMany(
    payments: { address: string; amountBaseUnits: bigint }[],
    _description: string,
  ): Promise<{ txHash: string }> {
    const work = async () => {
      const typeScript = await this.typeScript();
      const total = payments.reduce((sum, p) => sum + p.amountBaseUnits, 0n);
      await this.mintIfLow(typeScript, total);
      const outputs = [];
      const outputsData = [];
      for (const payment of payments) {
        let recipientLock: ccc.Script;
        try {
          recipientLock = (await ccc.Address.fromString(payment.address, this.client)).script;
        } catch {
          throw new DomainError("That wallet address does not look right for this test version.", 400);
        }
        outputs.push({ lock: recipientLock, type: typeScript });
        outputsData.push(ccc.numLeToBytes(payment.amountBaseUnits, 16));
      }
      const tx = ccc.Transaction.from({ outputs, outputsData });
      await tx.addCellDepsOfKnownScripts(this.client, ccc.KnownScript.XUdt);
      await tx.completeInputsByUdt(this.signer, typeScript);
      await tx.completeInputsByCapacity(this.signer);
      await tx.completeFeeBy(this.signer, 1000);
      const txHash = await this.signer.sendTransaction(tx);
      await this.client.waitTransaction(txHash);
      return { txHash };
    };
    const next = this.queue.then(work, work);
    this.queue = next.catch(() => undefined);
    return next;
  }
}

export class FakeTreasury implements Treasury {
  sends: { address: string; amountBaseUnits: bigint; description: string }[] = [];
  balances = new Map<string, bigint>();
  private counter = 0;
  async balanceOf(address: string) {
    return this.balances.get(address) ?? 0n;
  }
  async send(address: string, amountBaseUnits: bigint, description: string) {
    this.sends.push({ address, amountBaseUnits, description });
    this.balances.set(address, (this.balances.get(address) ?? 0n) + amountBaseUnits);
    this.counter += 1;
    return { txHash: "0x" + this.counter.toString(16).padStart(64, "0") };
  }
  async sendMany(payments: { address: string; amountBaseUnits: bigint }[], description: string) {
    for (const payment of payments) {
      this.sends.push({ address: payment.address, amountBaseUnits: payment.amountBaseUnits, description });
      this.balances.set(payment.address, (this.balances.get(payment.address) ?? 0n) + payment.amountBaseUnits);
    }
    this.counter += 1;
    return { txHash: "0x" + this.counter.toString(16).padStart(64, "0") };
  }
}
