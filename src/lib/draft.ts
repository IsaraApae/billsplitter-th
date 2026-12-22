// Draft helpers used by the editor. Pure (ids come from crypto but no I/O).

import { applyBp, calculate, itemsSubtotal } from "./calc";
import { reconcileCharges } from "./charges";
import { setCurrency } from "./fx";
import { currencyExponent, isCurrency, parseMoney } from "./money";
import type { ScanResult } from "./scanResult";
import { cleanScannedItems, type DroppedLine } from "./scanFilter";
import type { Item, PaymentInfo, SplitDoc } from "./types";
import { scanDiscountItems } from "./discountMatch";

export function uid(): string {
  const a = new Uint8Array(6);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(36).padStart(2, "0")).join("").slice(0, 10);
}

export function newDoc(payment: PaymentInfo = { promptpay: "", note: "" }): SplitDoc {
  return {
    v: 1,
    title: "",
    createdAt: new Date().toISOString(),
    currency: "THB",
    // New splits keep the leftover satang off the organiser.
    leftoverToFriends: true,
    mode: "itemized",
    people: [],
    items: [],
    discount: { enabled: false, type: "percent", value: 1000, scope: "all", itemIds: [] },
    // Off by default; rates are pre-filled for when they're switched on.
    service: { enabled: false, rateBp: 1000 },
    vat: { enabled: false, rateBp: 700 },
    roundUp: false,
    payment,
    receipt: { subtotal: null, total: null },
  };
}

const pad = (n: number) => String(n).padStart(2, "0");

/** A date as YYYY-MM-DD in the local time zone (the value of a date input). */
export function toDay(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** The bill's day: the picked date, else the day the split was started. */
export function billDay(doc: Pick<SplitDoc, "date" | "createdAt">): string {
  return doc.date ?? toDay(new Date(doc.createdAt));
}

/** The bill's day as a local-midnight Date, for display. */
export function billDate(doc: Pick<SplitDoc, "date" | "createdAt">): Date {
  const [y, m, d] = billDay(doc).split("-").map(Number);
  return new Date(y, m - 1, d);
}

/** Most an item can be split into separate lines. */
export const MAX_SPLIT_QTY = 20;

/**
 * "2× Water" → "Water (1)" and "Water (2)", one unit each, so each can be
 * shared by different people. They start with the same people ticked, and
 * stay in a receipt-wide discount on selected items if the original was.
 */
export function splitItem(doc: SplitDoc, itemId: string): SplitDoc {
  const i = doc.items.findIndex((it) => it.id === itemId);
  const it = doc.items[i];
  if (!it || it.qty < 2 || it.qty > MAX_SPLIT_QTY) return doc;
  const parts = Array.from({ length: it.qty }, (_, n) => ({
    id: n === 0 ? it.id : uid(),
    name: `${it.name || "Item"} (${n + 1})`,
    qty: 1,
    price: it.price,
    assigned: [...it.assigned],
  }));
  const inDiscount = doc.discount.itemIds.includes(it.id);
  return {
    ...doc,
    items: [...doc.items.slice(0, i), ...parts, ...doc.items.slice(i + 1)],
    discount: inDiscount
      ? { ...doc.discount, itemIds: [...doc.discount.itemIds, ...parts.slice(1).map((p) => p.id)] }
      : doc.discount,
  };
}

export function defaultTitle(date = new Date()): string {
  return `Bill · ${date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}`;
}

/**
 * After a scan: does the split's total (items − discount + service + VAT, as
 * calculated) match the receipt's printed total? Differences up to one whole
 * unit (฿1) are rounding. Returns the gap when it's bigger, otherwise null.
 */
export function totalMismatch(calculatedTotal: number, printedTotal: number | null, currency: string): number | null {
  if (printedTotal === null) return null;
  const gap = calculatedTotal - printedTotal;
  return Math.abs(gap) > 10 ** currencyExponent(currency) ? gap : null;
}

/**
 * A scan worth accepting without waiting for a second opinion: it found items
 * and, applied to a new split, they come to the printed total (the same check
 * that shows the "doesn't match the receipt" warning). True when no total is printed.
 */
export function scanAddsUp(scan: ScanResult): boolean {
  if (!scan.items.length) return false;
  const { doc } = applyScan({ ...newDoc(), people: [{ id: "me", name: "Me" }] }, scan);
  return totalMismatch(calculate(doc).total, doc.receipt.total, doc.currency) === null;
}

/** Nearest sensible percentage (bp) for a printed amount over a base. */
function inferRateBp(amount: number, base: number): number | null {
  if (base <= 0 || amount <= 0) return null;
  const bp = Math.round((amount / base) * 10000);
  const whole = Math.round(bp / 100) * 100;
  return Math.abs(bp - whole) <= 20 ? whole : bp;
}

/**
 * The percentage (bp) that gives exactly `discount` on these items (`ids`, or
 * all of them): the printed rate when there is one, else the nearest whole
 * percent. null when only a fixed amount fits: a printed rate that doesn't
 * (a capped "15% up to ฿450") never becomes some other percentage.
 */
function percentOf(items: Item[], ids: string[] | null, discount: number, printedBp: number | null): number | null {
  const eligible = items.filter((it) => !ids || ids.includes(it.id)).reduce((s, it) => s + it.qty * it.price, 0);
  if (eligible <= 0) return null;
  const whole = Math.round((discount / eligible) * 100) * 100;
  const bp = printedBp ?? whole;
  return bp > 0 && bp < 10000 && applyBp(eligible, bp) === discount ? bp : null;
}

/**
 * Merge a scan into the draft. Returns the new doc plus human-readable notes
 * about anything we inferred (so nothing changes silently).
 */
export function applyScan(
  doc: SplitDoc,
  scan: ScanResult,
): { doc: SplitDoc; notes: string[]; added: number; dropped: DroppedLine[] } {
  const notes: string[] = [];
  // Same clean-up whichever engine read the receipt.
  const { items: scannedItems, dropped } = cleanScannedItems(scan.items);
  // The first receipt sets a new bill's currency; one picked by hand stays.
  const read = scan.currency && isCurrency(scan.currency) ? scan.currency : null;
  if (read && read !== doc.currency) {
    if (doc.items.length === 0 && doc.currency === "THB") {
      doc = setCurrency(doc, read);
      notes.push(`Receipt is in ${read}: friends pay in baht at the rate above.`);
    } else if (read !== "THB") {
      notes.push(`This receipt looks like ${read}, but the bill is in ${doc.currency}. Check the currency.`);
    }
  }
  const currency = doc.currency;
  // The shop's name becomes the title, unless the user already typed one.
  const title = !doc.title.trim() && scan.merchant ? scan.merchant : doc.title;
  if (title !== doc.title) notes.push(`Title set to "${title}" from the receipt.`);
  const m = (v: number | null) => (v === null ? null : parseMoney(v, currency));

  const items: Item[] = scannedItems.map((s) => {
    // Negative lines are discounts on one item; keep the sign.
    const abs = parseMoney(Math.abs(s.price), currency) ?? 0;
    const line = s.price < 0 ? -abs : abs;
    if (s.qty > 1 && line % s.qty === 0) {
      return { id: uid(), name: s.name, qty: s.qty, price: line / s.qty, assigned: [] };
    }
    // Line total doesn't divide evenly by qty — keep the exact line total.
    return { id: uid(), name: s.qty > 1 ? `${s.name} ×${s.qty}` : s.name, qty: 1, price: line, assigned: [] };
  });

  const subtotal = m(scan.subtotal);
  const discount = m(scan.discount);
  const service = m(scan.serviceCharge);
  const vat = m(scan.vat);
  const next: SplitDoc = {
    ...doc,
    currency,
    title,
    items: [...doc.items, ...items],
    receipt: {
      subtotal: doc.items.length === 0 ? subtotal : null,
      total: doc.items.length === 0 ? m(scan.total) : null,
    },
  };

  // Only infer extras on the first scan, so a second receipt page can't clobber choices.
  if (doc.items.length === 0 && items.length > 0) {
    const base = (subtotal ?? itemsSubtotal(items)) - (discount ?? 0);
    if (discount && discount > 0) {
      // Which items it covers: the receipt's own marks, or the only set the printed rate fits.
      const lines = items.map((it, i) => ({ id: it.id, total: it.qty * it.price, name: it.name, marked: scannedItems[i].discounted }));
      const rate = scan.discountRate ? Math.round(scan.discountRate * 100) : null;
      const some = scanDiscountItems(lines, discount, rate);
      const ids = some?.ids ?? null;
      // A discount that's exactly a percentage of what it covers is kept as that percentage.
      const bp = percentOf(items, ids, discount, some?.rateBp ?? rate);
      next.discount = {
        enabled: true,
        type: bp ? "percent" : "fixed",
        value: bp ?? discount,
        scope: ids ? "selected" : "all",
        itemIds: ids ?? [],
      };
      const what = bp ? `a ${bp / 100}% discount` : "a fixed discount";
      if (some) {
        const names = items.filter((it) => some.ids.includes(it.id)).map((it) => it.name);
        notes.push(
          `Receipt's ${some.rateBp / 100}% discount is on ${names.join(", ")}${some.from === "receipt" ? " (as marked on the receipt)" : ""}: added it as ${what} — check it in Extras.`,
        );
      } else {
        notes.push(`Receipt shows a discount — added it as ${what} on all items.`);
      }
    }
    // Service and VAT as read, unless the printed total says otherwise.
    const printedRounding = scan.rounding ? (m(Math.abs(scan.rounding)) ?? 0) * Math.sign(scan.rounding) : 0;
    const bpOf = (r: number | null | undefined) => (r ? Math.round(r * 100) : null);
    const { charges, note } = reconcileCharges(
      itemsSubtotal(items) - (discount ?? 0),
      { service, vat, vatIncluded: scan.vatIncluded },
      printedRounding,
      m(scan.total),
      { serviceBp: bpOf(scan.serviceRate), vatBp: bpOf(scan.vatRate) },
    );
    if (note) notes.push(note);
    if (charges.service !== null && charges.service > 0) {
      const bp = charges.serviceBp ?? bpOf(scan.serviceRate) ?? inferRateBp(charges.service, base);
      next.service = { enabled: true, rateBp: bp ?? doc.service.rateBp, amount: charges.service };
      notes.push(`Service charge found on receipt (${(next.service.rateBp / 100).toString()}%) — using the printed amount.`);
    } else if (doc.service.enabled && (subtotal !== null || scan.total !== null)) {
      next.service = { ...doc.service, enabled: false };
      notes.push("No service charge on the receipt — turned it off (you can change this in Extras).");
    }
    if (charges.vatIncluded) {
      if (doc.vat.enabled) notes.push("Receipt says prices include VAT — VAT turned off so it isn't added twice.");
      next.vat = { ...doc.vat, enabled: false };
    } else if (charges.vat !== null && charges.vat > 0) {
      const svc = next.service.enabled ? (charges.service ?? 0) : 0;
      const bp = charges.vatBp ?? bpOf(scan.vatRate) ?? inferRateBp(charges.vat, base + svc);
      next.vat = { enabled: true, rateBp: bp ?? doc.vat.rateBp, amount: charges.vat };
      notes.push(`VAT found on receipt (${(next.vat.rateBp / 100).toString()}%) — using the printed amount.`);
    } else if (doc.vat.enabled && (subtotal !== null || scan.total !== null)) {
      notes.push("No VAT line found — check the VAT setting in Extras.");
    }
    const rounding = scan.rounding ? m(Math.abs(scan.rounding)) : null;
    if (rounding) {
      next.receiptRounding = { amount: scan.rounding! < 0 ? -rounding : rounding, base: 0 };
      notes.push("The receipt rounds its total — included the same rounding.");
    }
    // Printed amounts apply to this exact bill: tie them to its discounted
    // subtotal so they fall back to percentages if the items change later.
    const ds = calculate(next).discountedSubtotal;
    if (next.service.amount !== undefined) next.service = { ...next.service, base: ds };
    if (next.vat.amount !== undefined) next.vat = { ...next.vat, base: ds };
    if (next.receiptRounding) next.receiptRounding = { ...next.receiptRounding, base: ds };
  }
  return { doc: next, notes, added: items.length, dropped };
}
