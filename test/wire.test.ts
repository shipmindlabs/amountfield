/**
 * The boundary where a money value usually turns back into a float: JSON.
 *
 * The assertions are about what crosses and what is refused — digits cross, a
 * decimal does not, and the exponent travels with the count rather than being
 * guessed at the far end.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { MissingCurrency, UnknownCurrency } from "../src/exponents.ts";
import { parse, type Money } from "../src/money.ts";
import { fromWire, MalformedAmount, toWire } from "../src/wire.ts";

function amount(text: string, currency = "EUR"): Money {
  const result = parse(text, { currency });
  assert.equal(result.ok, true, `expected "${text}" to parse`);
  return (result as { ok: true; money: Money }).money;
}

test("an amount travels as its count of minor units, not as a decimal", () => {
  assert.deepEqual(toWire(amount("1234.50")), {
    amount: "123450",
    currency: "EUR",
    exponent: 2,
  });
  assert.deepEqual(toWire(amount("-45.60")), {
    amount: "-4560",
    currency: "EUR",
    exponent: 2,
  });
  assert.deepEqual(toWire(amount("1200", "JPY")), {
    amount: "1200",
    currency: "JPY",
    exponent: 0,
  });

  // The whole point of the shape: it survives JSON.stringify, which a bigint
  // does not, and nothing in the text is a decimal.
  const sent = JSON.stringify(toWire(amount("1.234", "KWD")));
  assert.equal(sent, '{"amount":"1234","currency":"KWD","exponent":3}');
  assert.throws(() => JSON.stringify({ minor: 1234n }), TypeError);
});

test("what goes out comes back as the same amount", () => {
  for (const money of [
    amount("1234.50"),
    amount("-45.60"),
    amount("0.00"),
    amount("1200", "JPY"),
    amount("1.234", "KWD"),
    { minor: 1234n, currency: "EUR", exponent: 0 },
  ]) {
    assert.deepEqual(fromWire(JSON.parse(JSON.stringify(toWire(money)))), money);
  }
});

// A count that no JSON number could carry is the reason it is written as text.
test("a count beyond what a float holds crosses intact", () => {
  const huge = fromWire({ amount: "9007199254740993", currency: "EUR", exponent: 2 });
  assert.equal(huge.minor, 9007199254740993n);
  assert.equal(fromWire({ amount: "-0", currency: "EUR" }).minor, 0n);
  assert.equal(fromWire({ amount: "0012", currency: "EUR" }).minor, 12n);
  assert.equal(fromWire({ amount: 123450, currency: "EUR" }).minor, 123450n);
  assert.equal(fromWire({ amount: 123450n, currency: "EUR" }).minor, 123450n);
});

test("a decimal in the count is refused rather than read as a number", () => {
  for (const bad of ["12.34", "1,234", "12e3", "", "   ", "twelve", 12.34, 1e21, Number.NaN, true, null, undefined, {}]) {
    assert.throws(
      () => fromWire({ amount: bad, currency: "EUR", exponent: 2 }),
      MalformedAmount,
      `${String(bad)} was accepted`,
    );
  }
});

test("the exponent travels with the count instead of being assumed", () => {
  // The payload is believed: an override on the sending side needs no agreement
  // from the reading one.
  const whole = fromWire({ amount: "1234", currency: "EUR", exponent: 0 });
  assert.equal(whole.minor, 1234n);
  assert.equal(whole.exponent, 0);

  // A payload with nothing to say falls back to the table, not to two.
  assert.equal(fromWire({ amount: "1200", currency: "jpy" }).exponent, 0);
  assert.equal(fromWire({ amount: "1234", currency: "KWD" }).exponent, 3);
  assert.equal(fromWire({ amount: "1234", currency: "EUR", exponent: null }).exponent, 2);

  // And an unknown currency is refused there as it is everywhere else, unless
  // the payload or the caller says what its count counts.
  assert.throws(() => fromWire({ amount: "1234", currency: "XYZ" }), UnknownCurrency);
  assert.equal(fromWire({ amount: "1234", currency: "XYZ", exponent: 3 }).exponent, 3);
  assert.equal(
    fromWire({ amount: "1234", currency: "XYZ" }, { exponent: { XYZ: 3 } }).exponent,
    3,
  );
});

test("a payload that is not an amount is refused loudly", () => {
  for (const bad of [null, undefined, "12.34", 1234, [], [{ amount: "1", currency: "EUR" }]]) {
    assert.throws(() => fromWire(bad), MalformedAmount, `${String(bad)} was accepted`);
  }

  for (const bad of [undefined, "", "EURO", 978]) {
    assert.throws(
      () => fromWire({ amount: "1234", currency: bad, exponent: 2 }),
      MissingCurrency,
      `${String(bad)} was accepted as a currency`,
    );
  }

  for (const bad of [7, -1, 2.5]) {
    assert.throws(
      () => fromWire({ amount: "1234", currency: "EUR", exponent: bad }),
      RangeError,
      `exponent ${bad} was accepted`,
    );
  }
  assert.throws(
    () => fromWire({ amount: "1234", currency: "EUR", exponent: "2" }),
    MalformedAmount,
  );
});
