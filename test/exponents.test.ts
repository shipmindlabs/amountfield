import { test } from "node:test";
import assert from "node:assert/strict";

import {
  EXPONENTS,
  exponentOf,
  MissingCurrency,
  UnknownCurrency,
} from "../src/exponents.ts";
import { parse } from "../src/money.ts";

test("the bundled table knows that two decimals is not a law", () => {
  assert.equal(exponentOf("EUR"), 2);
  assert.equal(exponentOf("JPY"), 0);
  assert.equal(exponentOf("KWD"), 3);
  assert.equal(exponentOf("CLF"), 4);
  // A code is a code, however it was typed or pasted.
  assert.equal(exponentOf("jpy"), 0);
  assert.equal(exponentOf(" eur "), 2);
});

test("every row of the table is a plausible one", () => {
  for (const [code, exponent] of Object.entries(EXPONENTS)) {
    assert.match(code, /^[A-Z]{3}$/);
    assert.ok(Number.isInteger(exponent) && exponent >= 0 && exponent <= 4, code);
  }
});

// The override is a parameter, not a hole in the table.
test("the table cannot be edited in place", () => {
  assert.throws(() => {
    (EXPONENTS as Record<string, number>)["XYZ"] = 2;
  });
});

test("a currency code is required rather than defaulted", () => {
  for (const bad of ["", "   ", "EU", "EURO", "E1R", "\u20AC", undefined as unknown as string]) {
    assert.throws(() => exponentOf(bad), MissingCurrency, `"${bad}" was accepted`);
  }
});

test("a currency the table does not carry is refused, never given two decimals", () => {
  assert.throws(() => exponentOf("XYZ"), UnknownCurrency);
  assert.throws(() => exponentOf("XYZ", () => undefined), UnknownCurrency);
  assert.throws(() => exponentOf("XYZ", {}), UnknownCurrency);
});

test("the override answers in whichever shape the caller has", () => {
  assert.equal(exponentOf("XYZ", 3), 3);
  assert.equal(exponentOf("XYZ", { XYZ: 3 }), 3);
  assert.equal(exponentOf("xyz", (code) => (code === "XYZ" ? 3 : undefined)), 3);
  // An override outranks the table when it has something to say.
  assert.equal(exponentOf("JPY", 2), 2);
  assert.equal(exponentOf("EUR", { EUR: 0 }), 0);
  // And a lookup with nothing to say defers to the table, not to two.
  assert.equal(exponentOf("JPY", () => undefined), 0);
});

test("an implausible override is refused rather than used", () => {
  for (const bad of [2.5, -1, 7, Number.NaN]) {
    assert.throws(() => exponentOf("XYZ", bad), RangeError, `${bad} was accepted`);
  }
});

test("parsing carries the override all the way to the amount", () => {
  const result = parse("1.234", { currency: "xyz", exponent: { XYZ: 3 } });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.money.minor, 1234n);
  assert.equal(result.money.exponent, 3);
  assert.equal(result.money.currency, "XYZ");
});

test("parsing refuses a missing currency as loudly as an unknown one", () => {
  assert.throws(() => parse("10.00", { currency: "" }), MissingCurrency);
  assert.throws(() => parse("10.00", { currency: "XYZ" }), UnknownCurrency);
});

/**
 * The bundled table read back from the platform's own currency data.
 *
 * A table of seventy rows typed by hand is where a typo lives quietly: KWD with
 * two decimals instead of three is wrong by a factor of ten in every amount and
 * wrong in no assertion anyone wrote. Intl carries the same question's answer,
 * so every row is compared with it rather than trusted.
 *
 * Where the two genuinely disagree, the code is listed below with the reason
 * rather than skipped — the reason is the interesting part. The platform's
 * data is CLDR's, and CLDR answers what the smallest coin in circulation is,
 * which stopped being the smallest unit a ledger counts in once the fillér, the
 * haléř and the øre went out of use. The table stays on ISO 4217, because that
 * is the unit a payment API is charged in.
 */
const DIFFERENCES: Readonly<Record<string, string>> = Object.freeze({
  CLF: "a unit of account indexed to inflation rather than money in a pocket: the platform ships no fraction digits for it, ISO 4217 gives four.",
  COP: "the centavo is out of circulation, so the platform prices pesos whole; ISO 4217 keeps two.",
  CZK: "the haléř is withdrawn, so the platform rounds koruny whole; ISO 4217 keeps two decimals.",
  HUF: "the fillér was withdrawn in 1999 and the platform follows the cash; ISO 4217 gives HUF two.",
  IDR: "the sen is long gone from circulation, so rupiah come back whole; ISO 4217 gives IDR two.",
  IQD: "inflation took the fils out of use, so the platform prices dinars whole; ISO 4217 keeps the three decimals a payment API counts in.",
  NOK: "no øre coin is left, so the platform rounds kroner whole; ISO 4217 keeps the two decimals.",
  PKR: "the paisa is out of circulation and rupees come back whole; ISO 4217 gives PKR two decimals.",
  RSD: "the para is not in use, so the platform carries no decimals at all; ISO 4217 gives RSD two.",
  SEK: "the öre is out of circulation, so kronor come back whole; ISO 4217 keeps the two decimals.",
  TWD: "small change is rounded away in cash, so dollars come back whole; ISO 4217 gives TWD two.",
  UYW: "an indexed unit of account like CLF, with no platform currency data behind it and four decimals in ISO 4217.",
  UZS: "the tiyin is out of circulation, so the platform rounds som whole; ISO 4217 gives UZS two.",
});

const PLATFORM_CODES = new Set(Intl.supportedValuesOf("currency"));

/** What Intl keeps for a code — which is two for a code it has never heard of. */
function platformExponentOf(code: string): number {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: code }).resolvedOptions()
    .maximumFractionDigits;
}

// Every disagreement is collected rather than thrown at the first one: a table
// read back a row at a time is a table repaired a row at a time, and the
// interesting question is which codes the two sources answer differently.
test("every code in the table is checked against the platform's currency data", () => {
  const disagreeing: string[] = [];

  for (const [code, exponent] of Object.entries(EXPONENTS)) {
    if (code in DIFFERENCES) continue;

    const platform = platformExponentOf(code);
    if (platform === exponent) continue;

    const unknown = PLATFORM_CODES.has(code) ? "" : ", and it has no currency data for the code";
    disagreeing.push(
      `${code}: the table gives ${exponent} decimals, this platform gives ${platform}${unknown}`,
    );
  }

  assert.deepEqual(
    disagreeing,
    [],
    `the table and this platform disagree about ${disagreeing.length} code(s):\n  ` +
      `${disagreeing.join("\n  ")}\nOne of the two is wrong; where the difference is real, record ` +
      `the code in DIFFERENCES with its reason rather than skipping it.`,
  );
});

// A list of exceptions is only honest while each line of it is about a row that
// exists and says why it is there.
test("each known difference names a row of the table and gives its reason", () => {
  for (const [code, reason] of Object.entries(DIFFERENCES)) {
    assert.match(code, /^[A-Z]{3}$/);
    assert.ok(code in EXPONENTS, `${code} is listed as a difference but the table does not carry it`);
    assert.ok(reason.length > 30, `${code} is listed without a reason worth reading`);
  }

  // And the exceptions stay a short list rather than becoming the way around
  // the check: most of the table is read back from the platform.
  const codes = Object.keys(EXPONENTS);
  const checked = codes.filter((code) => !(code in DIFFERENCES));
  assert.ok(
    checked.length > codes.length * 0.75,
    `only ${checked.length} of ${codes.length} codes are still checked against the platform`,
  );
});
