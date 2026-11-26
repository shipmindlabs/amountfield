/**
 * An amount across a wire.
 *
 * This is where the care the rest of the library takes is usually undone.
 * `JSON.stringify` refuses a `bigint`, so the count becomes `Number(minor) / 100`
 * on the way out — and the float is back, in the payload a payment API is
 * charged from. The way back in is worse, because it is silent: `JSON.parse`
 * reads `12.34` into a number that is not 12.34, and the amount is a cent off
 * before anyone has done arithmetic with it.
 *
 * So an amount travels as what it is: the count of minor units written as
 * digits, the currency beside it, and the exponent saying what the count
 * counts. No decimal point ever reaches `JSON.parse`, and the two sides need no
 * agreement about how many decimals a currency has — the payload says.
 */

import { exponentOf, normalizeCurrency, type ExponentOverride } from "./exponents.ts";
import type { Money } from "./money.ts";

/** An amount as it travels: the count of minor units, and what one of them is. */
export type WireAmount = {
  /** The count written out: "123450", "-45", "0". Digits, never a decimal. */
  readonly amount: string;
  readonly currency: string;
  readonly exponent: number;
};

export type FromWireOptions = {
  /** For a payload that carries no exponent and a currency the table lacks. */
  readonly exponent?: ExponentOverride;
};

export class MalformedAmount extends Error {
  readonly received: unknown;
  constructor(received: unknown, explanation: string) {
    super(`${show(received)} is not an amount on the wire: ${explanation}`);
    this.received = received;
  }
}

/** The amount in the shape it is sent in. Safe to hand to `JSON.stringify`. */
export function toWire(money: Money): WireAmount {
  return {
    amount: money.minor.toString(),
    currency: normalizeCurrency(money.currency),
    exponent: money.exponent,
  };
}

/** Read a payload back into an exact amount, or refuse it. */
export function fromWire(value: unknown, options: FromWireOptions = {}): Money {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new MalformedAmount(value, "an amount is an object with amount and currency on it");
  }

  const wire = value as { amount?: unknown; currency?: unknown; exponent?: unknown };
  const currency = normalizeCurrency(wire.currency as string);
  const minor = countOf(wire.amount);
  return { minor, currency, exponent: exponentFor(currency, wire.exponent, options.exponent) };
}

function countOf(amount: unknown): bigint {
  if (typeof amount === "bigint") return amount;

  if (typeof amount === "string") {
    const digits = amount.trim();
    if (!/^[+-]?\d+$/.test(digits)) {
      throw new MalformedAmount(
        amount,
        `the amount is a count of minor units written as digits ("123450"). A decimal is ` +
          `ambiguous until the exponent is read, and reading one as a number is the float this ` +
          `library exists to avoid.`,
      );
    }
    return BigInt(digits.replace(/^\+/, ""));
  }

  if (typeof amount === "number") {
    // A JSON number is exact while it is a safe integer, and past that it has
    // already dropped digits by the time it is looked at — so it is refused
    // there rather than rounded to something nobody sent.
    if (!Number.isSafeInteger(amount)) {
      throw new MalformedAmount(
        amount,
        `a JSON number carries the count exactly only up to ${Number.MAX_SAFE_INTEGER}; ` +
          `send the count as a string of digits instead`,
      );
    }
    return BigInt(amount);
  }

  throw new MalformedAmount(amount, "the amount is a string of digits, a bigint or a whole number");
}

/**
 * A payload that says how many decimals its count has is believed: the sender
 * may hold a currency this table has never heard of, and the exponent is how
 * the count is read at all. One that says nothing falls back to the override
 * and then to the table, which refuses an unknown currency rather than giving
 * it two decimals.
 */
function exponentFor(currency: string, carried: unknown, override?: ExponentOverride): number {
  if (carried === undefined || carried === null) return exponentOf(currency, override);
  if (typeof carried !== "number") {
    throw new MalformedAmount(carried, "the exponent is a whole number of decimals, such as 2");
  }
  return exponentOf(currency, carried);
}

function show(received: unknown): string {
  try {
    const written = JSON.stringify(received, (_key, value) =>
      typeof value === "bigint" ? `${value}` : value,
    );
    return written ?? String(received);
  } catch {
    return String(received);
  }
}
