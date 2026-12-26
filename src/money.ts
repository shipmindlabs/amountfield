/**
 * Money as an exact integer count of minor units.
 *
 * Three things go wrong in every money input, and only the first one is well
 * known:
 *
 *   1. Floats. 0.1 + 0.2, and a total that is a cent off for reasons the user
 *      cannot see.
 *   2. Minor units. Not every currency has two decimals — JPY has none, KWD has
 *      three — so code that multiplies by 100 is wrong in Tokyo and Kuwait.
 *   3. Separators. "1.234,56" and "1,234.56" are the same amount written by two
 *      people, and a parser that assumes one of them silently reads the other
 *      off by a factor of a hundred.
 */

import { exponentOf, normalizeCurrency, type ExponentOverride } from "./exponents.ts";

/** An exact amount: minor units, and how many of them make one major unit. */
export type Money = {
  /** Cents, satoshi, yen — whatever the currency's smallest unit is. */
  readonly minor: bigint;
  readonly currency: string;
  readonly exponent: number;
};

/** How a locale writes numbers. */
export type Separators = {
  /** Between the whole part and the fraction. */
  readonly decimal: string;
  /** Between groups of thousands. May be empty. */
  readonly group: string;
  /**
   * How many digits a group before the final one has: 3 in en-US, 2 in en-IN,
   * 0 where the locale does not group. The final group always has three.
   */
  readonly secondary: number;
  /** The locale's ten digits in order: "0123456789", or the Arabic-Indic ones. */
  readonly digits: string;
  /** The minus this locale writes, without the bidi marks Intl emits with it. */
  readonly minus: string;
};

const ASCII_DIGITS = "0123456789";

// Intl writes these around a number inside right-to-left text so that it reads
// in the right direction. They are invisible and carry no value, so what
// `format` wrote holds them and what `parse` reads back must not.
const BIDI = /[\u200E\u200F\u061C\u2066-\u2069]/g;

/** Text without the bidi marks Intl emits around a formatted number. */
export function withoutBidi(text: string): string {
  return text.replace(BIDI, "");
}

const separators = new Map<string, Separators>();

/**
 * Read how a locale writes numbers — its separators, its group sizes, its
 * digits and its minus sign — from the platform rather than a table this
 * library would have to maintain and get wrong.
 */
export function separatorsFor(locale: string): Separators {
  // Parsing runs on every keystroke, and building the formatter is the
  // expensive half of this function.
  const known = separators.get(locale);
  if (known) return known;

  const grouped = new Intl.NumberFormat(locale, { useGrouping: true });
  const parts = grouped.formatToParts(1234567.8);
  const decimal = withoutBidi(parts.find((part) => part.type === "decimal")?.value ?? ".");
  const group = withoutBidi(parts.find((part) => part.type === "group")?.value ?? "");

  // Nine digits, so that the second-to-last group is a full one in every locale
  // rather than whatever was left over at the front.
  const integers = grouped.formatToParts(123456789).filter((part) => part.type === "integer");
  const secondary = [...(integers.at(-2)?.value ?? "")].length;

  const plain = new Intl.NumberFormat(locale, { useGrouping: false });
  let written = "";
  for (let digit = 0; digit <= 9; digit++) written += withoutBidi(plain.format(digit));
  const sign = plain.formatToParts(-1).find((part) => part.type === "minusSign")?.value;

  const found = {
    decimal,
    group,
    secondary,
    // A numbering system whose digits were not one character each would make the
    // mapping in asciiNumerals misread an amount rather than refuse it.
    digits: written.length === 10 ? written : ASCII_DIGITS,
    minus: withoutBidi(sign ?? "-") || "-",
  };
  separators.set(locale, found);
  return found;
}

/**
 * The text in the form the rules below read: no bidi marks, the locale's minus
 * written as the ASCII one, and its digits as ASCII digits. ASCII digits are
 * left alone, so both forms are read wherever they are typed.
 */
function asciiNumerals(text: string, { digits, minus }: Separators): string {
  let plain = withoutBidi(text);
  if (minus !== "-" && minus !== "") plain = plain.split(minus).join("-");
  if (digits === ASCII_DIGITS) return plain;

  let mapped = "";
  for (const char of plain) {
    const digit = digits.indexOf(char);
    mapped += digit === -1 ? char : ASCII_DIGITS[digit];
  }
  return mapped;
}

export type ParseOptions = {
  /** Required: the exponent follows from it, and there is no default. */
  readonly currency: string;
  readonly locale?: string;
  /** For a currency the bundled table does not carry, or to overrule it. */
  readonly exponent?: ExponentOverride;
};

export type ParseResult =
  | { readonly ok: true; readonly money: Money }
  | { readonly ok: false; readonly reason: ParseFailure };

export type ParseFailure =
  | "empty"
  | "not-a-number"
  | "too-many-decimals"
  | "too-many-separators"
  /**
   * The group separator is there but the digits are not grouped: "12.34" in
   * de-DE. Nine times out of ten this is a decimal written with the wrong
   * separator, and stripping it would read the amount off by a factor of a
   * hundred — so it is refused instead.
   */
  | "bad-grouping";

/**
 * Read typed text into exact minor units.
 *
 * Everything is done on the digits as text, so no float ever exists: "12.34"
 * becomes 1234 by moving the decimal point, not by multiplying. The currency is
 * the caller's, never read out of the text: "$12.34" in a EUR field is refused
 * rather than quietly turned into dollars.
 */
export function parse(text: string, options: ParseOptions): ParseResult {
  const currency = normalizeCurrency(options.currency);
  const exponent = exponentOf(currency, options.exponent);
  const locale = separatorsFor(options.locale ?? "en-US");
  const { decimal, group, secondary } = locale;

  // The locale's own digits and minus sign are what `format` wrote, so they are
  // read here as well as the ASCII ones.
  let cleaned = asciiNumerals(text, locale).trim();
  if (cleaned === "") return { ok: false, reason: "empty" };

  const negative = cleaned.startsWith("-");
  if (negative) cleaned = cleaned.slice(1).trim();

  // A space groups thousands in several locales — fr-FR writes "1 234,56" with
  // a narrow no-break space — and is a stray one elsewhere. It is never a
  // decimal point, so it is read as grouping and then judged by the grouping
  // rule below, rather than silently removed.
  cleaned = cleaned.replace(/\s+/g, group);

  // The decimal separator is meaning, so it is split off first — before group
  // separators are touched, or "1.234,56" and "12.34" would be indistinguishable.
  const pieces = cleaned.split(decimal);
  if (pieces.length > 2) return { ok: false, reason: "too-many-separators" };

  let [whole = "", fraction = ""] = pieces;

  // A group separator after the decimal point is never a number.
  if (group && fraction.includes(group)) return { ok: false, reason: "not-a-number" };

  // Group separators are decoration, but only where the digits are actually
  // grouped. "1.234" in de-DE is a thousand; "12.34" in de-DE is almost always
  // a decimal written with the wrong separator, and silently stripping the dot
  // would read it as 1234.00 — off by a factor of a hundred, which is the exact
  // failure this module exists to prevent. The rule that separates the two:
  // the final group must be exactly three digits, and the ones before it must
  // have the size this locale writes — three in en-US, two in en-IN, where
  // "1,23,456" is a lakh rather than a slip.
  if (group && whole.includes(group)) {
    const groups = whole.split(group);
    const plausible =
      leadingGroupsFit(groups, secondary) && /^\d{3}$/.test(groups[groups.length - 1]!);
    if (!plausible) return { ok: false, reason: "bad-grouping" };
    whole = groups.join("");
  }

  if (!/^\d*$/.test(whole) || !/^\d*$/.test(fraction)) return { ok: false, reason: "not-a-number" };
  if (whole === "" && fraction === "") return { ok: false, reason: "not-a-number" };
  if (fraction.length > exponent) return { ok: false, reason: "too-many-decimals" };

  const digits = (whole || "0") + fraction.padEnd(exponent, "0");
  const minor = BigInt(digits) * (negative ? -1n : 1n);
  return { ok: true, money: { minor, currency, exponent } };
}

/**
 * Whether text that does not parse is a prefix of an amount rather than a wrong
 * one: "-" on the way to "-5", "1 2" on the way to "1 234". Half-typed input is
 * a transient state, and a field that shows an error for it turns red between
 * the "." and the "5" of "12.50".
 *
 * A complete amount is not incomplete, so "12." — which is twelve — is false.
 */
export function isIncomplete(text: string, options: ParseOptions): boolean {
  if (parse(text, options).ok) return false;

  const exponent = exponentOf(options.currency, options.exponent);
  const locale = separatorsFor(options.locale ?? "en-US");
  const { decimal, group, secondary } = locale;

  let rest = asciiNumerals(text, locale).trim();
  if (rest === "") return true;
  if (rest.startsWith("-")) rest = rest.slice(1).trim();
  if (rest === "") return true;

  const pieces = rest.replace(/\s+/g, group).split(decimal);
  if (pieces.length > 2) return false;

  const [whole = "", fraction = ""] = pieces;
  // More typing only ever adds decimals, so a fraction that is already too long
  // is wrong rather than unfinished.
  if (!/^\d*$/.test(fraction) || fraction.length > exponent) return false;
  return isPrefixOfGrouping(whole, group, secondary);
}

/** Whether a whole part could still grow into a correctly grouped one. */
function isPrefixOfGrouping(whole: string, group: string, secondary: number): boolean {
  if (!group || !whole.includes(group)) return /^\d*$/.test(whole);
  const groups = whole.split(group);
  // Every group but the last is finished, so it has to have its size already.
  // The last one is still being typed: it may be short, or not there at all.
  return leadingGroupsFit(groups, secondary) && /^\d{0,3}$/.test(groups[groups.length - 1]!);
}

/**
 * Whether every group before the final one has the size the locale writes. The
 * first holds whatever digits are left over, so it may be shorter, never empty.
 */
function leadingGroupsFit(groups: readonly string[], secondary: number): boolean {
  return groups
    .slice(0, -1)
    .every(
      (piece, index) =>
        /^\d+$/.test(piece) &&
        (index === 0 ? piece.length <= secondary : piece.length === secondary),
    );
}

export type FormatOptions = {
  readonly locale?: string;
  /** Include the currency symbol or code. Off by default: an input field that
   * writes a symbol into its own value fights the person typing. */
  readonly withCurrency?: boolean;
};

/** Render an exact amount the way the locale writes it. */
export function format(money: Money, options: FormatOptions = {}): string {
  const locale = options.locale ?? "en-US";
  const formatter = new Intl.NumberFormat(locale, {
    minimumFractionDigits: money.exponent,
    maximumFractionDigits: money.exponent,
    ...(options.withCurrency ? { style: "currency", currency: money.currency } : {}),
  });
  // Formatted from the decimal string, not from a number: Number(minor) / 100
  // would reintroduce the float this module exists to avoid.
  //
  // Intl.NumberFormat has accepted a string since the NumberFormat V3 proposal
  // landed, and formats it exactly — the runtime does the right thing, and
  // there is a test for it. TypeScript's bundled lib still declares only the
  // number overload, hence the cast rather than a float.
  const exactly = formatter.format as (value: string) => string;
  return exactly(toDecimalString(money));
}

/** The amount as a plain decimal string: "1234.56". Never a float. */
export function toDecimalString(money: Money): string {
  const negative = money.minor < 0n;
  const digits = (negative ? -money.minor : money.minor).toString().padStart(money.exponent + 1, "0");
  const whole = digits.slice(0, digits.length - money.exponent);
  const fraction = money.exponent > 0 ? "." + digits.slice(digits.length - money.exponent) : "";
  return (negative ? "-" : "") + whole + fraction;
}
