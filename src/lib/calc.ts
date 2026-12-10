// The bill-splitting maths. Pure and deterministic: no I/O, no floats for money.
//
// Order: items → discount → service charge on the discounted subtotal →
// VAT on (discounted subtotal + service charge).
//
// Every time an amount is divided, it goes through `allocate` (largest-remainder
// method on integers), so the parts always sum exactly to the whole.

import { currencyExponent } from "./money";
import type { Discount, Item, Person, Prepaid, Rate, ReceiptRounding, SplitMode } from "./types";

export interface CalcInput {
  mode: SplitMode;
  people: Person[];
  items: Item[];
  discount: Discount;
  service: Rate;
  vat: Rate;
  /** Split by shares: each person's number of shares (missing = 1). */
  shares?: Record<string, number>;
  /** Used to round everyone's amount up to one whole unit (฿1, $1…). */
  currency?: string;
  /** Round payers to whole units without the organiser losing money. Off unless true. */
  roundUp?: boolean;
  /** Friends who paid part of the bill themselves (ignored for the organiser). */
  prepaid?: Prepaid[];
  /** The receipt's printed rounding line, used while the subtotal still matches. */
  receiptRounding?: ReceiptRounding;
  /** Paid for everyone (deposit, voucher): comes off what everyone pays, after their share is worked out. */
  forEveryone?: number;
  /** The same part of it for each person, instead of by share. */
  forEveryoneSame?: boolean;
  /**
   * When an amount doesn't divide evenly, the leftover satang go to the
   * friends, so the organiser's part is the smaller one (new splits). Off for
   * older splits, which keep their amounts.
   */
  leftoverToFriends?: boolean;
}

/** Smallest whole-unit step for a currency, in minor units (THB → 100 satang, JPY → 1). */
export function wholeUnit(currency = "THB"): number {
  return 10 ** currencyExponent(currency);
}

/**
 * Cheapest whole-unit rounding that never loses the organiser money: the
 * group's total is rounded *up* to a whole unit, then shared out in whole
 * units — everyone gets their share rounded down, and the leftover units go
 * to the largest remainders (so some round up, some down). Each amount is
 * within one unit of the exact share, and together they're never less than
 * the exact total (surplus < 1 unit).
 */
export function roundToWholeUnits(exact: number[], unit: number): number[] {
  if (unit <= 1) return [...exact];
  const target = Math.ceil(exact.reduce((a, b) => a + b, 0) / unit);
  const floors = exact.map((v) => Math.floor(v / unit));
  let left = target - floors.reduce((a, b) => a + b, 0);
  const rem = (v: number) => ((v % unit) + unit) % unit; // works for negative shares too
  const order = exact.map((_, i) => i).sort((a, b) => rem(exact[b]) - rem(exact[a]) || a - b);
  const units = [...floors];
  for (let k = 0; left > 0; k++, left--) units[order[k]] += 1;
  return units.map((u) => u * unit);
}

/**
 * Equal split, rounded: everyone's share is the largest exact share rounded
 * up to a whole unit (exact equal shares differ by at most one minor unit).
 */
function equalWholeShare(people: { total: number }[], unit: number): number {
  return Math.ceil(Math.max(...people.map((r) => r.total)) / unit) * unit;
}

/** The person who paid the bill (the device owner in new splits). */
export const ORGANISER_ID = "me";

export interface ItemLine {
  itemId: string;
  name: string;
  lineTotal: number;
  discount: number;
  discounted: number;
}

export interface PersonItemShare {
  itemId: string;
  name: string;
  /** number of people sharing this item */
  sharedBy: number;
  /** this person's shares of the item, out of `totalShares` (both = 1 / sharedBy when even) */
  shares: number;
  totalShares: number;
  /** share of the pre-discount line total */
  amount: number;
}

export interface PersonResult {
  personId: string;
  name: string;
  items: PersonItemShare[];
  subtotal: number; // pre-discount
  discount: number;
  discounted: number;
  service: number;
  vat: number;
  /** share of the receipt's own rounding line (usually 0) */
  rounding: number;
  /** their part of what was paid for everyone (comes off what they pay, like `prepaid`) */
  forEveryone: number;
  /** exact share of the bill */
  total: number;
  /** what they paid towards the bill themselves (friends only; needs an organiser) */
  prepaid: number;
  /**
   * What they're asked to pay: `total − prepaid − forEveryone`, negative when the organiser
   * owes them money back. With rounding on, payers pay whole units (some up,
   * some down) and the organiser's amount is what's left of the bill (never
   * more than their exact share), shown to the nearest whole unit.
   */
  payable: number;
}

export interface CalcResult {
  lines: ItemLine[];
  itemsSubtotal: number;
  discount: number;
  discountedSubtotal: number;
  service: number;
  vat: number;
  /** the receipt's own rounding line, when used (usually 0) */
  rounding: number;
  /** paid for everyone (never more than the bill): the bill stays `total`, it comes off what people pay */
  forEveryone: number;
  total: number;
  people: PersonResult[];
  /** sum of everyone's `payable` (with rounding: the bill to the nearest whole unit) */
  collected: number;
  /**
   * How much more the payers pay in total than their exact shares because of
   * rounding (0 ≤ extra < 1 unit). It reduces the organiser's share.
   */
  roundingExtra: number;
  unassignedItemIds: string[];
  /** true when the split can be finalised (people present, every item assigned) */
  complete: boolean;
}

/** Integer round-half-up of amount × bp / 10000 (bp = basis points). */
export function applyBp(amount: number, bp: number): number {
  if (amount <= 0 || bp <= 0) return 0;
  return Number((BigInt(amount) * BigInt(bp) + 5000n) / 10000n);
}

/**
 * Split `amount` into integer parts proportional to `weights`, summing exactly
 * to `amount`. Leftover units go to the largest remainders; ties are broken in
 * index order starting at `offset` (so equal splits can rotate who gets the
 * extra unit). All-zero weights fall back to an equal split.
 *
 * `least` (an index) never gets a leftover unit, so its part is the smallest
 * value (50 / 3 → 16.67, 16.67, 16.66); `most` gets one first, so its part is
 * the largest. Used to keep the leftovers off the organiser.
 */
export function allocate(amount: number, weights: number[], offset = 0, least = -1, most = -1): number[] {
  const n = weights.length;
  if (n === 0) return [];
  // Negative amounts (e.g. a discount line) split exactly like positive ones;
  // the smallest value is then the largest part.
  if (amount < 0) return allocate(-amount, weights, offset, most, least).map((x) => (x === 0 ? 0 : -x));
  const w = weights.some((x) => x > 0) ? weights.map((x) => Math.max(0, x)) : weights.map(() => 1);
  const total = BigInt(w.reduce((a, b) => a + b, 0));
  const amt = BigInt(amount);
  const parts: number[] = [];
  const rems: bigint[] = [];
  for (let i = 0; i < n; i++) {
    const num = amt * BigInt(w[i]);
    parts.push(Number(num / total));
    rems.push(num % total);
  }
  let left = amount - parts.reduce((a, b) => a + b, 0);
  const rot = (i: number) => (((i - offset) % n) + n) % n;
  const rank = (i: number) => (i === most ? 0 : i === least ? 2 : 1);
  const order = parts
    .map((_, i) => i)
    .sort((a, b) => rank(a) - rank(b) || (rems[a] === rems[b] ? rot(a) - rot(b) : rems[b] > rems[a] ? 1 : -1));
  for (let k = 0; left > 0; k = (k + 1) % n, left--) parts[order[k]] += 1;
  return parts;
}

const equalWeights = (n: number) => Array.from({ length: n }, () => 1);

export function lineTotal(item: Pick<Item, "qty" | "price">): number {
  return item.qty * item.price;
}

export function itemsSubtotal(items: Pick<Item, "qty" | "price">[]): number {
  return items.reduce((s, it) => s + lineTotal(it), 0);
}

/** Per-item discount amounts (same order as `items`). */
export function itemDiscounts(items: Item[], discount: Discount): number[] {
  const zeros = items.map(() => 0);
  if (!discount.enabled || discount.value <= 0) return zeros;
  const selected = items.map((it) => discount.scope === "all" || discount.itemIds.includes(it.id));
  const base = items.map((it, i) => (selected[i] ? lineTotal(it) : 0));
  const eligible = base.reduce((a, b) => a + b, 0);
  if (eligible <= 0) return zeros;
  const total =
    discount.type === "percent"
      ? applyBp(eligible, Math.min(discount.value, 10000))
      : Math.min(discount.value, eligible);
  return allocate(total, base);
}

/** A person's number of shares when splitting by shares (1 unless set). */
export function shareCount(shares: Record<string, number> | undefined, personId: string): number {
  return Math.max(1, Math.round(shares?.[personId] ?? 1));
}

export function calculate(input: CalcInput): CalcResult {
  const { people } = input;
  // By shares is "by item" with every item split between everyone by their shares,
  // so discounts, service, VAT and rounding follow the shares too.
  const byShares = input.mode === "shares";
  const mode = byShares ? "itemized" : input.mode;
  const items = byShares
    ? input.items.map((it) => ({
        ...it,
        assigned: people.map((p) => p.id),
        shares: Object.fromEntries(people.map((p) => [p.id, shareCount(input.shares, p.id)])),
      }))
    : input.items;
  const discounts = itemDiscounts(items, input.discount);
  const lines: ItemLine[] = items.map((it, i) => {
    const lt = lineTotal(it);
    return { itemId: it.id, name: it.name, lineTotal: lt, discount: discounts[i], discounted: lt - discounts[i] };
  });

  const itemsSub = lines.reduce((s, l) => s + l.lineTotal, 0);
  const discount = lines.reduce((s, l) => s + l.discount, 0);
  const discountedSubtotal = itemsSub - discount;
  // As printed on the receipt while the bill is unchanged, else by percentage.
  const asPrinted = (r: Rate) => (r.amount !== undefined && r.base === discountedSubtotal ? r.amount : null);
  const service = input.service.enabled ? (asPrinted(input.service) ?? applyBp(discountedSubtotal, input.service.rateBp)) : 0;
  const vat = input.vat.enabled ? (asPrinted(input.vat) ?? applyBp(discountedSubtotal + service, input.vat.rateBp)) : 0;
  const rounding =
    input.receiptRounding && input.receiptRounding.base === discountedSubtotal ? input.receiptRounding.amount : 0;
  const total = discountedSubtotal + service + vat + rounding;
  // Paid for everyone doesn't change the bill (or its service and VAT): like
  // a payment, it comes off what each person pays.
  const forEveryone = Math.max(0, Math.min(input.forEveryone ?? 0, total));

  const n = people.length;
  const personIndex = new Map(people.map((p, i) => [p.id, i]));
  const unassignedItemIds =
    mode === "itemized"
      ? items.filter((it) => !it.assigned.some((id) => personIndex.has(id))).map((it) => it.id)
      : [];

  const results: PersonResult[] = people.map((p) => ({
    personId: p.id,
    name: p.name,
    items: [],
    subtotal: 0,
    discount: 0,
    discounted: 0,
    service: 0,
    vat: 0,
    rounding: 0,
    forEveryone: 0,
    total: 0,
    prepaid: 0,
    payable: 0,
  }));

  // The organiser's index when leftovers are kept off them, else -1.
  const me = input.leftoverToFriends ? (personIndex.get(ORGANISER_ID) ?? -1) : -1;

  if (n > 0) {
    if (mode === "equal") {
      // Chain the equal splits with a rotating start so that, per person,
      // discounted + service + vat equals an equal split of the grand total
      // (everyone pays the same, give or take one minor unit).
      const ones = equalWeights(n);
      const ds = allocate(discountedSubtotal, ones, 0);
      const offSc = discountedSubtotal % n;
      const sc = allocate(service, ones, offSc);
      const vt = allocate(vat, ones, (offSc + (service % n)) % n);
      const rd = allocate(rounding, ones, (offSc + (service % n) + (((vat % n) + n) % n)) % n);
      const sub = allocate(itemsSub, ones, 0);
      results.forEach((r, i) => {
        r.subtotal = sub[i];
        r.discounted = ds[i];
        r.discount = sub[i] - ds[i];
        r.service = sc[i];
        r.vat = vt[i];
        r.rounding = rd[i];
        r.items = items.map((it) => ({ itemId: it.id, name: it.name, sharedBy: n, shares: 1, totalShares: n, amount: 0 }));
      });
      // Show each person's even share of every line.
      lines.forEach((l, li) => {
        allocate(l.lineTotal, ones, li % n, me).forEach((a, i) => (results[i].items[li].amount = a));
      });
      if (me >= 0) {
        // Everyone's share is an equal split of the grand total with the
        // organiser's the smaller one; the difference goes in their items.
        const each = allocate(total, ones, 0, me);
        results.forEach((r, i) => {
          const delta = each[i] - (r.discounted + r.service + r.vat + r.rounding);
          r.discounted += delta;
          r.discount -= delta;
        });
      }
    } else {
      items.forEach((it, li) => {
        const who = [...new Set(it.assigned)].filter((id) => personIndex.has(id))
          .sort((a, b) => personIndex.get(a)! - personIndex.get(b)!);
        if (who.length === 0) return;
        const k = who.length;
        // Even by default; "Mint had 2 of the 3 beers" gives Mint weight 2.
        const weights = who.map((id) => Math.max(1, Math.round(it.shares?.[id] ?? 1)));
        const totalShares = weights.reduce((a, b) => a + b, 0);
        const off = li % k;
        const mine = who.indexOf(ORGANISER_ID);
        const lineShares = allocate(lines[li].lineTotal, weights, off, me >= 0 ? mine : -1);
        // Split the line's discount the same way, so nobody's discount is
        // negative and the shares still sum exactly (the organiser gets the
        // bigger part of a discount).
        const discShares = allocate(lines[li].lineTotal - lines[li].discounted, weights, off, -1, me >= 0 ? mine : -1);
        who.forEach((pid, j) => {
          const r = results[personIndex.get(pid)!];
          r.subtotal += lineShares[j];
          r.discounted += lineShares[j] - discShares[j];
          r.discount += discShares[j];
          r.items.push({ itemId: it.id, name: it.name, sharedBy: k, shares: weights[j], totalShares, amount: lineShares[j] });
        });
      });
      const weights = results.map((r) => r.discounted);
      const sc = allocate(service, weights, 0, me);
      const vt = allocate(vat, weights, 0, me);
      const rd = allocate(rounding, weights, 0, me);
      results.forEach((r, i) => {
        r.service = sc[i];
        r.vat = vt[i];
        r.rounding = rd[i];
      });
    }
    results.forEach((r) => (r.total = r.discounted + r.service + r.vat + r.rounding));
    if (forEveryone > 0) {
      // Each person's part: the same for everyone when chosen (฿80 for 4: ฿20
      // each), equal when splitting equally (what's left to pay stays equal),
      // else in proportion to their share. The organiser gets the bigger part
      // of uneven satang.
      const off = input.forEveryoneSame
        ? allocate(forEveryone, equalWeights(n), 0, -1, me)
        : mode === "equal"
          ? allocate(total - forEveryone, equalWeights(n), 0, me).map((left, i) => results[i].total - left)
          : allocate(forEveryone, results.map((r) => Math.max(0, r.total)), 0, -1, me);
      results.forEach((r, i) => (r.forEveryone = off[i]));
    }
  }

  const organiser = results.find((r) => r.personId === ORGANISER_ID);
  const payers = results.filter((r) => r !== organiser);
  // Money settles through the organiser, so upfront payments need one.
  if (organiser) {
    for (const p of input.prepaid ?? []) {
      const r = payers.find((x) => x.personId === p.personId);
      if (r && p.amount > 0) r.prepaid += p.amount;
    }
  }
  const prepaidTotal = payers.reduce((s, r) => s + r.prepaid, 0);
  // What each still owes: their share less what was paid for them (paid for everyone, or upfront).
  const owes = (r: PersonResult) => r.total - r.prepaid - r.forEveryone;
  for (const r of results) r.payable = owes(r);
  if (input.roundUp && payers.length > 0) {
    const unit = wholeUnit(input.currency);
    // Split equally: everyone's share is the same whole amount, the
    // organiser's too (each share rounded up, so the organiser never loses);
    // friends pay it less anything they paid upfront. Otherwise the cheapest
    // group rounding (some up, some down).
    const each = mode === "equal" && organiser && unit > 1 ? equalWholeShare(results, unit) : null;
    const whole =
      each !== null
        ? payers.map((r) => Math.ceil((each - r.prepaid - r.forEveryone) / unit) * unit)
        : roundToWholeUnits(payers.map(owes), unit);
    payers.forEach((r, i) => (r.payable = whole[i]));
    // The organiser paid the rest of the bill: what's left after the friends
    // pay is never more than their exact share (they never lose money). It's
    // shown to the nearest whole unit, so everyone's amounts add up.
    if (organiser && each !== null) {
      // Split equally: the organiser's share is the same as everyone's (what
      // they really pay after the friends' payments is never more than that).
      organiser.payable = each - organiser.forEveryone;
    } else if (organiser) {
      // What the organiser paid at the table (the bill less what was already
      // paid for everyone or upfront) less what the friends pay them.
      const left = Math.round((total - forEveryone - prepaidTotal - payers.reduce((s, r) => s + r.payable, 0)) / unit) * unit;
      // Friends' rounding up can leave an organiser who ate (almost) nothing
      // slightly ahead; show that as ฿0, not a negative share.
      organiser.payable = owes(organiser) >= 0 ? Math.max(0, left) : left || 0;
    }
  }
  const collected = results.reduce((s, r) => s + r.payable, 0);
  const roundingExtra = payers.reduce((s, r) => s + (r.payable - owes(r)), 0);

  return {
    lines,
    itemsSubtotal: itemsSub,
    discount,
    discountedSubtotal,
    service,
    vat,
    rounding,
    forEveryone,
    total,
    people: results,
    collected,
    roundingExtra,
    unassignedItemIds,
    complete: n > 0 && items.length > 0 && unassignedItemIds.length === 0,
  };
}
