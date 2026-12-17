// Payment rail interface. The domain depends only on this shape.
// A real rail talks to a Fiber node (see fiberRail.ts). The fake rail in
// this file is for tests and explicit local demos only.

export interface PayTarget {
  label: string;
  nodePubkey?: string;
  ckbAddress?: string;
  invoice?: string;
}

export interface PayRequest {
  to: PayTarget;
  amountBaseUnits: bigint;
  description: string;
  idempotencyKey: string;
}

export type PayResult =
  | { ok: true; paymentHash: string; feeBaseUnits: bigint }
  | { ok: false; reason: string };

export interface PaymentRail {
  pay(request: PayRequest): Promise<PayResult>;
}

// Deterministic fake rail for tests only. It never touches a network.
// Failures are controlled by the test: failFor matches a label, node pubkey,
// CKB address, or invoice. failNext fails the next N payments to anyone.
export class FakeRail implements PaymentRail {
  calls: PayRequest[] = [];
  failFor = new Set<string>();
  failNext = 0;
  delayMs = 0;
  onPay: ((request: PayRequest) => void) | undefined;
  private counter = 0;
  private succeededKeys = new Map<string, PayResult>();

  async pay(request: PayRequest): Promise<PayResult> {
    this.calls.push(request);
    if (this.onPay) this.onPay(request);
    if (this.delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    }
    const prior = this.succeededKeys.get(request.idempotencyKey);
    if (prior) return prior;
    const identities = [
      request.to.label,
      request.to.nodePubkey ?? "",
      request.to.ckbAddress ?? "",
      request.to.invoice ?? "",
    ];
    if (this.failNext > 0) {
      this.failNext -= 1;
      return { ok: false, reason: "This test payment could not be sent." };
    }
    if (identities.some((value) => value !== "" && this.failFor.has(value))) {
      return { ok: false, reason: "This test payment could not be sent." };
    }
    this.counter += 1;
    const paymentHash =
      "0x" + this.counter.toString(16).padStart(64, "0");
    const result: PayResult = { ok: true, paymentHash, feeBaseUnits: 0n };
    this.succeededKeys.set(request.idempotencyKey, result);
    return result;
  }
}
