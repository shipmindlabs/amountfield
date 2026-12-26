import { test } from "node:test";
import assert from "node:assert/strict";

import { exponentOf, UnknownCurrency } from "../src/exponents.ts";
import {
  format,
  isIncomplete,
  parse,
  separatorsFor,
  toDecimalString,
  type Money,
} from "../src/money.ts";
import { blurred, initial, typed, type FieldOptions } from "../src/field.ts";

const eur: FieldOptions = { currency: "EUR", locale: "en-US" };
const de: FieldOptions = { currency: "EUR", locale: "de-DE" };
const fr: FieldOptions = { currency: "EUR", locale: "fr-FR" };
const jpy: FieldOptions = { currency: "JPY", locale: "ja-JP" };
const india: FieldOptions = { currency: "EUR", locale: "en-IN" };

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

test("amounts are exact minor units, never floats", () => {
  assert.equal(amount("12.34", eur).minor, 1234n);
  assert.equal(amount("0.10", eur).minor + amount("0.20", eur).minor, 30n);
  assert.equal(amount("999999999999.99", eur).minor, 99999999999999n);
});

// The bug that multiplying by 100 cannot avoid.
test("currencies without two decimals are handled, not assumed", () => {
  assert.equal(amount("1200", jpy).minor, 1200n);
  assert.equal(exponentOf("JPY"), 0);
  assert.equal(exponentOf("KWD"), 3);

  const kwd = amount("1.234", { currency: "KWD" });
  assert.equal(kwd.minor, 1234n);
  assert.equal(toDecimalString(kwd), "1.234");
});

test("an unknown currency is refused rather than guessed at two decimals", () => {
  assert.throws(() => parse("10.00", { currency: "XYZ" }), UnknownCurrency);
  // Unless the caller supplies the exponent themselves.
  assert.equal(amount("10.00", { currency: "XYZ", exponent: 2 }).minor, 1000n);
});

// The currency belongs to the field, not to the text in it. A symbol or a code
// in the string is refused rather than believed.
test("the currency comes from the caller, never from the string", () => {
  assert.equal(amount("12.34", eur).currency, "EUR");
  for (const text of ["$12.34", "12.34 USD", "\u20AC12,34"]) {
    assert.equal(parse(text, eur).ok, false, `"${text}" was accepted`);
    assert.equal(isIncomplete(text, eur), false, `"${text}" should not look unfinished`);
  }
});

// "1.234,56" and "1,234.56" are the same amount written by two people.
test("both separator conventions read to the same amount", () => {
  assert.equal(amount("1,234.56", eur).minor, 123456n);
  assert.equal(amount("1.234,56", de).minor, 123456n);
  assert.equal(amount("1234.56", eur).minor, amount("1234,56", de).minor);
});

// fr-FR groups with a narrow no-break space, and people paste ordinary ones.
test("a space is grouping, and still has to be grouping", () => {
  assert.equal(amount("1 234,56", fr).minor, 123456n);
  assert.equal(amount("1\u00A0234,56", fr).minor, 123456n);
  assert.equal(amount("1\u202F234,56", fr).minor, 123456n);
  // The same space in a locale that groups with something else is grouping too.
  assert.equal(amount("1 234.56", eur).minor, 123456n);
  assert.equal(amount("1 234,56", de).minor, 123456n);
  // But it is judged by the grouping rule rather than quietly dropped.
  assert.equal(failure("12 34", eur), "bad-grouping");
});

// The headline failure: a decimal written with the wrong separator for the
// locale. Stripping the dot as "grouping" would read 12.34 as 1234.00 — off by
// a factor of a hundred, silently.
test("a decimal disguised as grouping is refused, not read a hundredfold", () => {
  assert.equal(failure("12.34", de), "bad-grouping");
  assert.equal(failure("12,34", eur), "bad-grouping");

  // Real grouping still reads: the final group has three digits.
  assert.equal(amount("1.234", de).minor, 123400n);
  assert.equal(amount("12.345.678", de).minor, 1234567800n);
  // Lakh-style grouping is what several locales genuinely write.
  assert.equal(amount("1,23,456.78", { currency: "EUR", locale: "en-IN" }).minor, 12345678n);
});

test("the size of a middle group is the locale's own", () => {
  assert.equal(separatorsFor("en-US").secondary, 3);
  assert.equal(separatorsFor("de-DE").secondary, 3);
  assert.equal(separatorsFor("en-IN").secondary, 2);
});

test("lakh grouping is refused where the locale writes groups of three", () => {
  assert.equal(failure("1,23,456.78", eur), "bad-grouping");
  assert.equal(failure("1,2,345", eur), "bad-grouping");
  assert.equal(failure("12.34.567", de), "bad-grouping");

  // And the other way round: a group of three in the middle is not en-IN.
  assert.equal(amount("12,34,567.89", india).minor, 123456789n);
  assert.equal(failure("1,234,567", india), "bad-grouping");
  assert.equal(failure("123,456", india), "bad-grouping");
});

test("a finished middle group of the wrong size is wrong, not unfinished", () => {
  for (const text of ["1,23,456", "1,23,"]) {
    const state = typed(text, eur);
    assert.equal(state.incomplete, false, `"${text}" should be wrong`);
    assert.equal(state.problem, "bad-grouping", `for "${text}"`);
  }

  for (const text of ["1,2", "12,345,", "12,345,6"]) {
    assert.equal(isIncomplete(text, eur), true, `"${text}" should be unfinished`);
  }

  // The same characters are on their way to a lakh in en-IN.
  assert.equal(isIncomplete("1,23,", india), true);
  assert.equal(isIncomplete("1,23,4", india), true);
  assert.equal(isIncomplete("1,234,", india), false);
});

test("a group separator in the fraction is not a number", () => {
  const result = parse("1.23,45", eur);
  assert.equal(result.ok, false);
});

test("what is not an amount comes back with a reason", () => {
  const cases: Record<string, string> = {
    "": "empty",
    abc: "not-a-number",
    "12.34.56": "too-many-separators",
    "12.345": "too-many-decimals",
    "1,2,3.4.5": "too-many-separators",
  };
  for (const [text, reason] of Object.entries(cases)) {
    assert.equal(failure(text, eur), reason, `for "${text}"`);
  }
});

test("negative amounts survive the round trip", () => {
  const money = amount("-45.60", eur);
  assert.equal(money.minor, -4560n);
  assert.equal(toDecimalString(money), "-45.60");
});

test("formatting goes through the decimal string, so nothing is a float", () => {
  const money = amount("1234567.89", eur);
  assert.equal(toDecimalString(money), "1234567.89");
  assert.equal(format(money, { locale: "en-US" }), "1,234,567.89");
  assert.equal(format(money, { locale: "de-DE" }), "1.234.567,89");
  assert.equal(format(amount("1200", jpy), { locale: "ja-JP" }), "1,200");
});

// Showing an error to someone who is halfway through typing is the most common
// bug in these components.
test("an unfinished amount is incomplete, not invalid", () => {
  for (const text of ["", "  ", "-"]) {
    const state = typed(text, eur);
    assert.equal(state.incomplete, true, `"${text}" should be incomplete`);
    assert.equal(state.problem, null, `"${text}" should carry no error`);
  }

  // "1," on the way to "1,234": the group has not reached three digits yet,
  // which is unfinished, not wrong.
  for (const text of ["1,", "1,2", "1,23"]) {
    const state = typed(text, eur);
    assert.equal(state.incomplete, true, `"${text}" should be incomplete`);
    assert.equal(state.problem, null, `"${text}" should carry no error`);
  }

  // The same half-typed group, written with the space fr-FR groups by.
  for (const text of ["1 2", "1 23"]) {
    const state = typed(text, fr);
    assert.equal(state.incomplete, true, `"${text}" should be incomplete`);
    assert.equal(state.problem, null, `"${text}" should carry no error`);
  }

  const wrong = typed("12.345", eur);
  assert.equal(wrong.incomplete, false);
  assert.equal(wrong.problem, "too-many-decimals");
});

test("incompleteness is asked of the locale, not of a fixed set of shapes", () => {
  assert.equal(isIncomplete("", eur), true);
  assert.equal(isIncomplete("-", eur), true);
  assert.equal(isIncomplete("1,", eur), true);
  // "12." is twelve, so it is complete rather than unfinished.
  assert.equal(isIncomplete("12.", eur), false);
  assert.equal(isIncomplete("12.345", eur), false);
  assert.equal(isIncomplete("abc", eur), false);
  // A currency with no decimals has nothing to wait for after the separator.
  assert.equal(isIncomplete("12.5", jpy), false);
});

// A separator with nothing after it yet is a complete amount, not a broken one:
// "12." is twelve. Treating it as an error would put a red border on the field
// between the "." and the "5" of "12.50".
test("a trailing separator reads as the whole amount", () => {
  const state = typed("12.", eur);
  assert.equal(state.problem, null);
  assert.equal(state.money?.minor, 1200n);

  const german = typed("12,", de);
  assert.equal(german.money?.minor, 1200n);
});

test("a half-typed fraction is read with the locale's decimal separator", () => {
  assert.equal(typed("12,5", de).money?.minor, 1250n);
  assert.equal(typed("12.5", eur).money?.minor, 1250n);
  assert.equal(typed("1 234,56", fr).money?.minor, 123456n);
});

// Reformatting while someone types is what makes a field jump the caret.
test("typing leaves the text alone and only derives the amount", () => {
  const state = typed("1234.5", eur);
  assert.equal(state.text, "1234.5", "the text must not be rewritten mid-typing");
  assert.equal(state.money?.minor, 123450n);
});

test("reformatting happens on blur, when the value has stopped moving", () => {
  const afterTyping = typed("1234.5", eur);
  const afterBlur = blurred(afterTyping, eur);
  assert.equal(afterBlur.text, "1,234.50");
  assert.equal(afterBlur.money?.minor, 123450n);

  // A trailing separator is completed rather than left ragged.
  assert.equal(blurred(typed("12.", eur), eur).text, "12.00");

  // A field with no amount at all is left exactly as the person left it.
  const empty = typed("-", eur);
  assert.equal(blurred(empty, eur).text, "-");
});

test("a field can start with an amount already in it", () => {
  const state = initial(de, amount("1234.56", eur));
  assert.equal(state.text, "1.234,56");
  assert.equal(state.incomplete, false);
});
