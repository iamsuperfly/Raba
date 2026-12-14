// Amount parsing for the HTTP layer. The API speaks integer base units as
// strings, for example "100000000" for 1 RUSD, because JSON numbers cannot
// hold every bigint safely. A decimal RUSD string is also accepted where
// the field name says so, for example amountRUSD "1.5".
import { BASE_UNITS_PER_RUSD, DomainError, RUSD_DECIMALS } from "./types.ts";

export function parseBaseUnits(value: unknown, field: string): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) {
      throw new DomainError(
        `${field} must be a whole number of base units, sent as a string.`,
      );
    }
    return BigInt(value);
  }
  if (typeof value === "string" && /^-?\d+$/.test(value.trim())) {
    return BigInt(value.trim());
  }
  throw new DomainError(
    `${field} must be a whole number of base units, sent as a string.`,
  );
}

export function parseRusd(value: unknown, field: string): bigint {
  if (typeof value === "number") value = String(value);
  if (typeof value !== "string") {
    throw new DomainError(`${field} must be an amount like "1.5".`);
  }
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value.trim());
  if (!match) throw new DomainError(`${field} must be an amount like "1.5".`);
  const fraction = match[3] ?? "";
  if (fraction.length > RUSD_DECIMALS) {
    throw new DomainError(
      `${field} can have at most ${RUSD_DECIMALS} decimal places.`,
    );
  }
  const whole = BigInt(match[2] ?? "0") * BASE_UNITS_PER_RUSD;
  const part = BigInt(fraction.padEnd(RUSD_DECIMALS, "0") || "0");
  const total = whole + part;
  return match[1] === "-" ? -total : total;
}

// Read an amount from a request body. Prefers <name>BaseUnits, then
// <name>RUSD, then a bare <name> treated as base units.
export function readAmount(
  body: Record<string, unknown>,
  name: string,
  required = true,
): bigint | undefined {
  const base = body[`${name}BaseUnits`];
  if (base !== undefined) return parseBaseUnits(base, `${name}BaseUnits`);
  const rusd = body[`${name}RUSD`];
  if (rusd !== undefined) return parseRusd(rusd, `${name}RUSD`);
  const bare = body[name];
  if (bare !== undefined) return parseBaseUnits(bare, name);
  if (required) {
    throw new DomainError(
      `Add ${name}BaseUnits, for example "100000000" for 1 RUSD.`,
    );
  }
  return undefined;
}

export function formatRusd(baseUnits: bigint): string {
  const sign = baseUnits < 0n ? "-" : "";
  const abs = baseUnits < 0n ? -baseUnits : baseUnits;
  const whole = abs / BASE_UNITS_PER_RUSD;
  const part = (abs % BASE_UNITS_PER_RUSD)
    .toString()
    .padStart(RUSD_DECIMALS, "0")
    .replace(/0+$/, "");
  return part ? `${sign}${whole}.${part}` : `${sign}${whole}`;
}
