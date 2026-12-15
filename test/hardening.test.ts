/**
 * The edges and the failure modes of the parts added last: the digits and the
 * minus sign a locale writes, the rule that tells grouping from a decimal, the
 * field's own bounds, a retarget, showing an amount, and the shape an amount
 * travels in.
 *
 * Each of these has a quiet way to be wrong — a digit half-read, a dot stripped
 * as grouping, a bound compared against the wrong unit, a count that lost its
 * sign on the wire — and quiet is the only way being wrong about money really
 * matters.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { display, placementOf } from "../src/display.ts";
import { exponentOf, MissingCurrency } from "../src/exponents.ts";
import {
  blurred,
  caretAfter,
  initial,
  retarget,
  sanitise,
  typed,
  type FieldOptions,
} from "../src/field.ts";
import {
  format,
  isIncomplete,
  parse,
  separatorsFor,
  toDecimalString,
  withoutBidi,
  type Money,
} from "../src/money.ts";
import { fromWire, toWire } from "../src/wire.ts";

const eur: FieldOptions = { currency: "EUR", locale: "en-US" };
const de: FieldOptions = { currency: "EUR", locale: "de-DE" };
const usd: FieldOptions = { currency: "USD", locale: "en-US" };
const kwd: FieldOptions = { currency: "KWD", locale: "en-US" };
const yen: FieldOptions = { currency: "JPY", locale: "en-US" };

const BIDI = /[\u200E\u200F\u061C\u2066-\u2069]/;

function amount(text: string, options: FieldOptions): Money {
  const result = parse(text, options);
  assert.equal(result.ok, true, `expected "${text}" to parse`);
  return (result as { ok: true; money: Money }).money;
}

function failure(text: string, options: FieldOptions): string {
  const result = parse(text, options);
  assert.equal(result.ok, false, `"${text}" was accepted`);
  return (result as { ok: false; reason: string }).reason;
}

test("a locale's separators are read once and carry no invisible marks", () => {
  const american = separatorsFor("en-US");
  assert.equal(american.decimal, ".");
  assert.equal(american.group, ",");
  assert.equal(american.digits, "0123456789");
  assert.equal(american.minus, "-");
  // Parsing asks on every keystroke, so the answer is kept rather than rebuilt.
  assert.equal(separatorsFor("en-US"), american);

  for (const locale of ["de-DE", "fr-FR", "sv-SE", "ja-JP", "ar-EG", "fa-IR", "bn-BD"]) {
    const found = separatorsFor(locale);
    for (const piece of [found.decimal, found.group, found.digits, found.minus]) {
      assert.ok(!BIDI.test(piece), `${locale} kept a bidi mark`);
    }
    assert.notEqual(found.decimal, "", locale);
    assert.notEqual(found.minus, "", locale);
    // Ten digits of one character each, or mapping them would misread an amount
    // rather than refuse it.
    assert.equal(found.digits.length, 10, locale);
    assert.equal([...found.digits].length, 10, locale);
  }
});

test("the bidi marks Intl writes around a number are the only thing dropped", () => {
  assert.equal(withoutBidi("\u200F-\u2066\u0661\u0662\u2069\u200E"), "-\u0661\u0662");
  assert.equal(withoutBidi("1.234,56"), "1.234,56");
  assert.equal(withoutBidi(""), "");
  // A no-break space is grouping in several locales, so it is not a mark to drop.
  assert.equal(withoutBidi("1\u00A0234"), "1\u00A0234");
});

test("the minus a locale writes is read as a minus, whatever character it is", () => {
  for (const locale of ["en-US", "de-DE", "sv-SE", "fa-IR", "ar-EG"]) {
    const options: FieldOptions = { currency: "EUR", locale };
    const { minus, decimal } = separatorsFor(locale);
    const written = `${minus}12${decimal}34`;

    assert.equal(amount(written, options).minor, -1234n, `${locale} "${written}"`);
    // And the field writes it as the ASCII one rather than leaving two forms in
    // the text under the caret.
    assert.ok(sanitise(written, options).startsWith("-"), locale);
  }
});

// A keyboard switched halfway through a number leaves both forms in the text.
test("locale digits and ASCII ones are read together", () => {
  const fa: FieldOptions = { currency: "EUR", locale: "fa-IR" };
  const { digits, decimal } = separatorsFor("fa-IR");
  const mixed = `${digits[1]}2${decimal}${digits[3]}4`;

  assert.equal(amount(mixed, fa).minor, 1234n, mixed);
  const state = typed(mixed, fa);
  assert.equal(state.money?.minor, 1234n);
  assert.equal(state.text, mixed, "the digits are not rewritten under the caret");
});

test("a group separator is only stripped where the digits are really grouped", () => {
  assert.equal(amount("12,345,678.90", eur).minor, 1234567890n);
  assert.equal(amount("12,34,567.89", { currency: "EUR", locale: "en-IN" }).minor, 123456789n);

  // A final group that is not three digits is not grouping at all.
  assert.equal(failure("1,2345", eur), "bad-grouping");
  assert.equal(failure("1,234,56", eur), "bad-grouping");
  assert.equal(failure("1,2345,678", eur), "bad-grouping");
  // A separator with nothing in front of it, or two of them in a row.
  assert.equal(failure(",234", eur), "bad-grouping");
  assert.equal(failure("1,,234", eur), "bad-grouping");
  // Behind the decimal point it is never grouping.
  assert.equal(failure("1.234,567", eur), "not-a-number");
});

test("a group still being typed is unfinished, a finished wrong one is not", () => {
  for (const text of ["1,", "1,2", "1,23", "12,345,", "-1,"]) {
    const state = typed(text, eur);
    assert.equal(state.incomplete, true, `"${text}" should be unfinished`);
    assert.equal(state.problem, null, `"${text}" should carry no error`);
  }

  for (const text of ["1,2345", ",1", "1,,2"]) {
    const state = typed(text, eur);
    assert.equal(state.incomplete, false, `"${text}" should be wrong`);
    assert.ok(state.problem !== null, text);
  }

  // Trailing whitespace is not a group that has not arrived yet: the amount is
  // already complete.
  assert.equal(typed("1 ", eur).money?.minor, 100n);
});

test("a minus anywhere but in front of the number is not a number", () => {
  for (const text of ["--5", "5-", "1-2"]) {
    assert.equal(failure(text, eur), "not-a-number");
    assert.equal(isIncomplete(text, eur), false, `"${text}" should not look unfinished`);
  }
  // A lone minus is still on its way to an amount.
  assert.equal(isIncomplete("-", eur), true);
  // And two separators are wrong rather than half-typed.
  assert.equal(isIncomplete("1.2.3", eur), false);
});

test("nothing is a float, however many digits there are and however few", () => {
  const huge: Money = { minor: 123456789012345678901n, currency: "EUR", exponent: 2 };
  assert.equal(toDecimalString(huge), "1234567890123456789.01");
  const written = format(huge, { locale: "en-US" });
  assert.equal(written, "1,234,567,890,123,456,789.01");
  assert.equal(amount(written, eur).minor, huge.minor, "the round trip lost a digit");

  // The smallest unit there is, in a currency that has a thousand of them.
  assert.equal(toDecimalString({ minor: 1n, currency: "KWD", exponent: 3 }), "0.001");
  assert.equal(format({ minor: 1n, currency: "KWD", exponent: 3 }, { locale: "en-US" }), "0.001");
  assert.equal(toDecimalString({ minor: -1n, currency: "KWD", exponent: 3 }), "-0.001");
  assert.equal(toDecimalString({ minor: 0n, currency: "JPY", exponent: 0 }), "0");
});

// Bounds are counts of minor units, so zero and the far side of it need no
// special case.
test("a bound works where it is tightest: at itself, at zero, and below it", () => {
  const exact: FieldOptions = { ...eur, min: amount("10.00", eur), max: amount("10.00", eur) };
  assert.equal(typed("10", exact).problem, null);
  assert.equal(typed("10.01", exact).problem, "above-maximum");
  assert.equal(typed("9.99", exact).problem, null, "short of the minimum waits for blur");
  assert.equal(typed("9.99", exact).incomplete, true);
  assert.equal(blurred(typed("9.99", exact), exact).problem, "below-minimum");

  const overdraft: FieldOptions = { ...eur, min: amount("-10.00", eur), max: amount("0", eur) };
  assert.equal(typed("-10", overdraft).problem, null);
  assert.equal(typed("0", overdraft).problem, null);
  assert.equal(typed("0.01", overdraft).problem, "above-maximum");
  // Past the minimum is reported when the value has stopped moving, on the
  // negative side as on the positive one.
  assert.equal(typed("-10.01", overdraft).problem, null);
  assert.equal(typed("-10.01", overdraft).incomplete, true);
  assert.equal(blurred(typed("-10.01", overdraft), overdraft).problem, "below-minimum");
});

test("blur has nothing to rewrite when there is no amount", () => {
  const wrong = typed("$12.34", eur);
  assert.equal(wrong.problem, "not-a-number");
  assert.equal(blurred(wrong, eur), wrong, "a text that does not read is left alone");

  const half = typed("1,2", eur);
  assert.equal(blurred(half, eur).text, "1,2");
  assert.equal(blurred(half, eur).incomplete, true);
  assert.equal(blurred(half, eur).problem, null);
});

// unitOf normalises the code, so "eur" is not a different currency that would
// have the text read again — and "1.234,56" is not an en-US number.
test("the same currency written differently is the same unit, so only the locale moved", () => {
  const start = blurred(typed("1234,56", de, 7), de);
  assert.equal(start.text, "1.234,56");

  const moved = retarget(start, de, { currency: " eur ", locale: "en-US" });
  assert.equal(moved.text, "1,234.56", "the amount was written again, not read again");
  assert.equal(moved.money?.minor, 123456n);
  assert.equal(moved.problem, null);

  // An override that lands on the exponent the table already gives is no change
  // of unit either.
  const same = retarget(start, de, { ...de, exponent: 2 });
  assert.equal(same.text, "1.234,56");
  assert.equal(same.money?.minor, 123456n);
});

test("a currency with more decimals reads the same digits as a different amount", () => {
  const cents = typed("12.5", eur);
  assert.equal(cents.money?.minor, 1250n);

  const fils = retarget(cents, eur, kwd);
  assert.equal(fils.text, "12.5");
  assert.equal(fils.money?.minor, 12500n);
  assert.equal(fils.money?.exponent, 3);
  assert.equal(fils.problem, null);

  // The other way, the third decimal has nowhere to go.
  const dinar = blurred(typed("1.234", kwd), kwd);
  assert.equal(dinar.text, "1.234");
  const back = retarget(dinar, kwd, eur);
  assert.equal(back.money, null);
  assert.equal(back.problem, "too-many-decimals");
  assert.equal(back.incomplete, false);
});

test("the caret counts what someone is aiming at and nothing else", () => {
  assert.equal(caretAfter("1,234.56", 2, "1234.56", eur), 1);
  assert.equal(caretAfter("1234.56", 7, "1,234.56", eur), 8);
  assert.equal(caretAfter("-1234", 5, "-1,234", eur), 6);
  // Nothing meaningful in front of it, so it goes to the first thing there is.
  assert.equal(caretAfter("$", 1, "", eur), 0);
  assert.equal(caretAfter("", 0, "1,234.00", eur), 0);
});

test("the field's own code is stripped however it was written", () => {
  assert.equal(sanitise("EUR12.34", eur), "12.34");
  assert.equal(sanitise("12.34 eur", eur), "12.34 ");
  assert.equal(typed("12.34 eur", eur).money?.minor, 1234n);
  assert.equal(typed("\u20AC12.34", eur).money?.minor, 1234n);

  // Another currency's mark stays in the text and is refused there.
  assert.equal(sanitise("$12.34", eur), "$12.34");
  assert.equal(typed("US$12.34", eur).problem, "not-a-number");
});

test("a field handed an amount is settled at once, decimals and caret included", () => {
  const start = initial(kwd, amount("1.2", kwd));
  assert.equal(start.text, "1.200");
  assert.equal(start.caret, 5);
  assert.equal(start.incomplete, false);
  assert.equal(start.problem, null);
});

test("display is keyed by the amount's own exponent, not by its code", () => {
  const cents: Money = { minor: 1234n, currency: "EUR", exponent: 2 };
  const whole: Money = { minor: 1234n, currency: "EUR", exponent: 0 };
  assert.ok(display(cents, { locale: "en-US" }).includes("12.34"));
  assert.ok(display(whole, { locale: "en-US" }).includes("1,234"));
  assert.ok(!display(whole, { locale: "en-US" }).includes("12.34"));

  // A currency the bundled table never heard of is shown as the override says.
  const own: Money = { minor: 1234n, currency: "XYZ", exponent: 3 };
  assert.ok(display(own, { locale: "en-US" }).includes("1.234"), display(own));
});

test("the display options compose rather than overwrite one another", () => {
  const refund: Money = { minor: -123450n, currency: "EUR", exponent: 2 };
  const shown = display(refund, { locale: "en-US", negative: "accounting", grouping: false });
  assert.ok(shown.startsWith("(") && shown.endsWith(")"), shown);
  assert.ok(shown.includes("1234.50"), shown);
  assert.ok(!shown.includes(","), shown);
});

test("a code that is not a code is refused by display as it is by parse", () => {
  assert.throws(() => display({ minor: 1n, currency: "EU", exponent: 2 }), MissingCurrency);
  assert.throws(() => placementOf("euro"), MissingCurrency);
  assert.throws(() => placementOf(""), MissingCurrency);
});

// marksFor asks Intl for the symbol, the narrow symbol and the code, and strips
// the longest first — or "F CFA" is left as a stray "F" that reads as nothing.
test("whatever a locale writes the currency as comes off whole", () => {
  for (const [currency, locale] of [
    ["USD", "en-US"],
    ["EUR", "de-DE"],
    ["JPY", "ja-JP"],
    ["XOF", "fr-FR"],
    ["EGP", "ar-EG"],
  ] as const) {
    const options: FieldOptions = { currency, locale };
    const parts = new Intl.NumberFormat(locale, { style: "currency", currency }).formatToParts(1234);
    const written = withoutBidi(parts.map((part) => part.value).join(""));
    const mark = withoutBidi(
      parts
        .filter((part) => part.type === "currency")
        .map((part) => part.value)
        .join(""),
    );

    const cleaned = sanitise(written, options);
    for (const char of mark) {
      if (!/[\p{L}\p{Sc}]/u.test(char)) continue;
      assert.ok(!cleaned.includes(char), `${locale} left "${char}" of "${mark}" behind`);
    }

    const expected = 1234n * 10n ** BigInt(exponentOf(currency));
    assert.equal(typed(written, options).money?.minor, expected, `${locale} "${written}"`);
  }
});

test("format writes the amount's own decimals, and a currency only when asked", () => {
  const whole: Money = { minor: 1234n, currency: "EUR", exponent: 0 };
  assert.equal(format(whole, { locale: "en-US" }), "1,234");

  const withMark = format(whole, { locale: "en-US", withCurrency: true });
  assert.ok(withMark.startsWith("\u20AC"), withMark);
  assert.ok(withMark.includes("1,234") && !withMark.includes("."), withMark);

  // Intl keeps two decimals for the code; the amount's exponent overrules it.
  const tokyo: Money = { minor: 1200n, currency: "JPY", exponent: 0 };
  assert.equal(format(tokyo, { locale: "en-US" }), "1,200");
  const shown = format(tokyo, { locale: "en-US", withCurrency: true });
  assert.ok(shown.includes("1,200") && !shown.includes("."), shown);
});

// A sign in front of nothing is the one amount where -0 could survive into a
// payload and come back as something a reader has to interpret.
test("a negative nothing is nothing, with no minus left anywhere", () => {
  const nothing = amount("-0.00", eur);
  assert.equal(nothing.minor, 0n);
  assert.equal(toDecimalString(nothing), "0.00");
  assert.equal(format(nothing, { locale: "en-US" }), "0.00");
  assert.equal(toWire(nothing).amount, "0");
  assert.equal(blurred(typed("-0.00", eur), eur).text, "0.00");
  assert.equal(toDecimalString(amount("-0", yen)), "0");
});

test("the wire shape normalises the code and the count, and refuses neither quietly", () => {
  assert.deepEqual(toWire({ minor: -4560n, currency: "eur ", exponent: 2 }), {
    amount: "-4560",
    currency: "EUR",
    exponent: 2,
  });
  assert.throws(() => toWire({ minor: 1n, currency: "EURO", exponent: 2 }), MissingCurrency);

  // A sign, padding or whitespace on the way in; one canonical count on the way
  // back out, so the two sides never compare strings that differ by a zero.
  for (const [sent, count] of [["+12", "12"], ["  -0012  ", "-12"], ["-0", "0"]] as const) {
    assert.equal(toWire(fromWire({ amount: sent, currency: "EUR" })).amount, count, sent);
  }
});

test("a caret outside the text is brought back inside it", () => {
  assert.equal(caretAfter("1234.56", 99, "1234.56", eur), 7);
  assert.equal(caretAfter("1234.56", -3, "1234.56", eur), 0);
  // And across a rewrite, where it is the count of digits that is kept.
  assert.equal(caretAfter("1,234.56", 99, "1234.56", eur), 7);
  assert.equal(caretAfter("1234.56", -3, "1,234.56", eur), 0);
  assert.equal(typed("12.34", eur, 99).caret, 5);
});

test("a retarget that changes nothing changes nothing", () => {
  const half = typed("1,", eur);
  assert.equal(retarget(half, eur, eur), half, "a half-typed text was rewritten for nothing");

  const settled = blurred(typed("1234.5", eur), eur);
  const again = retarget(settled, eur, { currency: "eur", locale: "en-US" });
  assert.equal(again.text, settled.text);
  assert.equal(again.caret, settled.caret);
  assert.equal(again.money?.minor, 123450n);
  assert.equal(again.problem, null);
});

// Two codes with the same exponent still mean different money, so the text is
// read again — it just happens to read.
test("a currency change with the same decimals reads the text again under the new code", () => {
  const price = blurred(typed("1234.56", eur), eur);
  assert.equal(price.text, "1,234.56");

  const dollars = retarget(price, eur, usd);
  assert.equal(dollars.text, "1,234.56");
  assert.equal(dollars.money?.minor, 123456n);
  assert.equal(dollars.money?.currency, "USD");
  assert.equal(dollars.problem, null);
});

test("two decimal points are two decimal points, whichever character they are", () => {
  assert.equal(failure("1.2.3", eur), "too-many-separators");
  assert.equal(failure("1,2,3", de), "too-many-separators");
  assert.equal(typed("1.2.3", eur).incomplete, false);
  // In de-DE a dot is grouping, so the same characters are judged by grouping.
  assert.equal(failure("1.2.3", de), "bad-grouping");
});

test("blur rewrites once and has nothing left to do the second time", () => {
  const once = blurred(typed("1234.5", eur, 6), eur);
  const twice = blurred(once, eur);
  assert.equal(twice.text, once.text);
  assert.equal(twice.caret, once.caret);
  assert.equal(twice.money?.minor, once.money?.minor);
  assert.equal(twice.problem, null);
});

test("a currency with no decimals takes the separator but not a digit behind it", () => {
  assert.equal(amount("1200.", yen).minor, 1200n);
  assert.equal(failure("1200.0", yen), "too-many-decimals");
  // More typing only adds decimals, so a fraction yen has no room for is wrong.
  assert.equal(isIncomplete("1200.0", yen), false);
  assert.equal(blurred(typed("1200.", yen), yen).text, "1,200");
});
