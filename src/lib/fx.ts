// Bills in another currency. While a bill is being made it stays in its own
// currency; once shared it's in baht (so QRs, slips and "What I owe" work as
// for any bill) and keeps the amounts it was entered in, under `fx.original`. Pure.

import { calculate, type CalcResult } from "./calc";
import { currencyExponent, formatMoney } from "./money";
import type { Fx, SplitDoc } from "./types";

/** Baht for an amount in another currency, both in minor units. `rate` = baht for one whole unit. */
export function convert(minor: number, currency: string, rate: number): number {
  return Math.sign(minor) * Math.round((Math.abs(minor) * rate * 100) / 10 ** currencyExponent(currency)) || 0;
}

/** Every amount of the bill through `f`, in `currency`. Printed service and VAT stay tied to the new subtotal. */
function withMoney(doc: SplitDoc, currency: string, f: (minor: number) => number): SplitDoc {
  const base = calculate(doc).discountedSubtotal;
  const opt = (v: number | null) => (v === null ? null : f(v));
  const out: SplitDoc = {
    ...doc,
    currency,
    items: doc.items.map((it) => ({ ...it, price: f(it.price) })),
    discount: doc.discount.type === "fixed" ? { ...doc.discount, value: f(doc.discount.value) } : doc.discount,
    receipt: { subtotal: opt(doc.receipt.subtotal), total: opt(doc.receipt.total) },
    prepaid: doc.prepaid?.map((p) => ({ ...p, amount: f(p.amount) })),
    forEveryone: doc.forEveryone === undefined ? undefined : f(doc.forEveryone),
  };
  const newBase = calculate(out).discountedSubtotal;
  // A printed amount no longer in use (the items changed since) is dropped for its percentage.
  const rate = (r: SplitDoc["vat"]) =>
    r.amount !== undefined && r.base === base
      ? { ...r, amount: f(r.amount), base: newBase }
      : { enabled: r.enabled, rateBp: r.rateBp };
  out.service = rate(doc.service);
  out.vat = rate(doc.vat);
  out.receiptRounding =
    doc.receiptRounding?.base === base ? { amount: f(doc.receiptRounding.amount), base: newBase } : undefined;
  return out;
}

/** The bill in another currency with the same numbers typed (100.00 baht → 100 yen); its rate is chosen afresh. */
export function setCurrency(doc: SplitDoc, currency: string): SplitDoc {
  if (currency === doc.currency) return doc;
  const scale = 10 ** (currencyExponent(currency) - currencyExponent(doc.currency));
  return { ...withMoney(doc, currency, (v) => Math.round(v * scale)), fx: undefined };
}

/** The bill as friends pay it: in baht, keeping the original amounts. Unchanged when it's in baht or has no rate. */
export function toBaht(doc: SplitDoc): SplitDoc {
  const { fx } = doc;
  if (!fx || doc.currency === "THB" || fx.currency !== doc.currency) return doc;
  const { items, discount, service, vat, receipt, receiptRounding, prepaid, forEveryone } = doc;
  return {
    ...withMoney(doc, "THB", (v) => convert(v, doc.currency, fx.rate)),
    fx: { ...fx, original: { items, discount, service, vat, receipt, receiptRounding, prepaid, forEveryone } },
  };
}

/** A shared bill in the currency it was entered in, for editing and for its own amounts. */
export function inOriginal(doc: SplitDoc): SplitDoc {
  if (!doc.fx?.original) return doc;
  const { original, ...fx } = doc.fx;
  // Only the amounts: names, payment details and the rest may have changed since.
  return { ...doc, ...original, currency: fx.currency, fx };
}

/** The bill's maths in the currency it was entered in, to show next to the baht; null for a baht bill. */
export function originalCalc(doc: SplitDoc): { currency: string; calc: CalcResult } | null {
  if (!doc.fx?.original) return null;
  return { currency: doc.fx.currency, calc: calculate({ ...inOriginal(doc), roundUp: false }) };
}

/** How many units a rate is quoted for: ¥100, ₫1,000, $1. */
export const ratePer = (currency: string) =>
  ["KRW", "IDR", "VND", "LAK"].includes(currency) ? 1000 : currency === "JPY" ? 100 : 1;

/** A rate as typed or shown, for `ratePer` units ("21.108"). */
export const rateText = (currency: string, rate: number) => String(Number((rate * ratePer(currency)).toPrecision(5)));

/** "¥100 = ฿21.108" */
export function rateLine(fx: Pick<Fx, "currency" | "rate">): string {
  const per = formatMoney(ratePer(fx.currency) * 10 ** currencyExponent(fx.currency), fx.currency).replace(/\.0+$/, "");
  return `${per} = ฿${rateText(fx.currency, fx.rate)}`;
}

/** Where the rate came from: "rate of 22 Dec", "average 10 Dec – 18 Dec", "own rate". */
export function rateSource(fx: Pick<Fx, "mode" | "date" | "from">): string {
  if (fx.mode === "own") return "own rate";
  const day = (s: string) => new Date(`${s}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
  return fx.mode === "average" ? `average ${fx.from && fx.from !== fx.date ? `${day(fx.from)} – ` : ""}${day(fx.date)}` : `rate of ${day(fx.date)}`;
}
