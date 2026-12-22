// A trip: several bills settled together. What people owe each other cancels
// out within each currency first; what's left becomes baht, with the fewest
// payments. Pure.

import { calculate, ORGANISER_ID } from "./calc";
import { billDate } from "./draft";
import { convert, inOriginal } from "./fx";
import { fewestTransfers, settlesDirectly, transferKey, transfers, type Transfer } from "./settle";
import type { Fx, Person, SplitDoc } from "./types";

export interface TripPayment extends Transfer {
  /** when it was ticked (ISO) */
  at: string;
  /** from a round of settling up that's finished: only kept to show */
  done?: boolean;
}

export interface Trip {
  title: string;
  bills: string[];
  /** rates chosen for the whole trip, by currency; else the newest bill's own rate */
  rates: Record<string, Fx>;
  /** payments ticked on the trip, in satang */
  paid: TripPayment[];
  /** bills settled in a finished round: they no longer count */
  settled: string[];
}

export interface TripBill {
  id: string;
  doc: SplitDoc;
  paid: string[];
  partial: Record<string, number>;
  /** which phone made it: 0 the trip's organiser, 1 and up friends ("me" there is that friend) */
  host: number;
}

/** Who owes whom in one bill, each with the key its payment is recorded under. */
function linesOf(doc: SplitDoc): (Transfer & { key: string })[] {
  if (settlesDirectly(doc)) return transfers(doc).map((t) => ({ ...t, key: transferKey(t.from, t.to) }));
  return calculate(doc)
    .people.filter((p) => p.personId !== ORGANISER_ID && p.payable !== 0)
    .map((p) => {
      const [from, to] = p.payable > 0 ? [p.personId, ORGANISER_ID] : [ORGANISER_ID, p.personId];
      return { from, to, amount: Math.abs(p.payable), key: p.personId };
    });
}

/** What a bill still leaves to pay, in the currency it was entered in. */
export function unpaidLines(b: TripBill): (Transfer & { key: string })[] {
  const inBaht = new Map(linesOf(b.doc).map((l) => [l.key, l.amount]));
  const own = b.doc.fx?.original ? { ...inOriginal(b.doc), roundUp: false } : b.doc;
  return linesOf(own)
    .filter((l) => !b.paid.includes(l.key))
    .map((l) => {
      // Part payments are recorded in baht: the same part of the original amount is paid.
      const whole = inBaht.get(l.key) ?? 0;
      const part = b.partial[l.key] ?? 0;
      return part > 0 && whole > 0 ? { ...l, amount: Math.round((l.amount * Math.max(0, whole - part)) / whole) } : l;
    })
    .filter((l) => l.amount > 0);
}

const norm = (s: string) => s.normalize("NFC").trim().toLocaleLowerCase();

export interface TripResult {
  people: Person[];
  /** who each bill's people are in `people`: bill id → person id there → id */
  who: Map<string, Map<string, string>>;
  /** each currency after cancelling: who's owed (+) and who owes (−), in that currency */
  nets: { currency: string; people: { id: string; net: number }[] }[];
  /** rates used, by currency */
  rates: Record<string, Fx>;
  /** currencies with no rate yet; their bills aren't in `transfers` */
  missing: string[];
  /** who's left to pay whom, in satang */
  transfers: Transfer[];
  /** how many payments it would take bill by bill */
  before: number;
}

export function settleTrip(trip: Trip, bills: TripBill[]): TripResult {
  const open = bills.filter((b) => !trip.settled.includes(b.id)).sort((a, b) => billDate(b.doc).getTime() - billDate(a.doc).getTime());
  // The same person in every bill: by id, or by name (typed in by hand, or a bill made on
  // another phone). "me" is whoever's phone made the bill, so it only matches bills from there.
  const people: Person[] = [];
  const ids = new Map<string, string>();
  const who = new Map<string, Map<string, string>>();
  for (const b of bills) {
    const here = new Map<string, string>();
    const taken = new Set<string>();
    const key = (pid: string) => (pid === ORGANISER_ID ? `me|${b.host}` : pid);
    // Known ids first, so someone with the same name can't take their place.
    for (const p of b.doc.people) {
      const known = ids.get(key(p.id));
      if (!known || taken.has(known)) continue;
      taken.add(known);
      here.set(p.id, known);
    }
    for (const p of b.doc.people) {
      if (here.has(p.id)) continue;
      let known = people.find((x) => !taken.has(x.id) && norm(x.name) === norm(p.name))?.id;
      if (!known) {
        known = p.id === ORGANISER_ID && b.host > 0 ? `me-${b.host}` : p.id;
        people.push({ ...p, id: known });
      }
      taken.add(known);
      here.set(p.id, known);
      if (!ids.has(key(p.id))) ids.set(key(p.id), known);
    }
    who.set(b.id, here);
  }

  const byCurrency = new Map<string, Map<string, number>>();
  const rates: Record<string, Fx> = { ...trip.rates };
  let before = 0;
  for (const b of open) {
    const currency = b.doc.fx?.currency ?? b.doc.currency;
    if (b.doc.fx) rates[currency] ??= { currency, rate: b.doc.fx.rate, mode: b.doc.fx.mode, date: b.doc.fx.date };
    const net = byCurrency.get(currency) ?? new Map<string, number>();
    byCurrency.set(currency, net);
    for (const l of unpaidLines(b)) {
      const here = who.get(b.id)!;
      const [from, to] = [here.get(l.from) ?? l.from, here.get(l.to) ?? l.to];
      if (from === to) continue;
      before++;
      net.set(from, (net.get(from) ?? 0) - l.amount);
      net.set(to, (net.get(to) ?? 0) + l.amount);
    }
  }

  const missing: string[] = [];
  const baht = new Map<string, number>();
  const add = (id: string, v: number) => baht.set(id, (baht.get(id) ?? 0) + v);
  for (const [currency, net] of byCurrency) {
    const rate = currency === "THB" ? 1 : rates[currency]?.rate;
    if (!rate) {
      if ([...net.values()].some((v) => v !== 0)) missing.push(currency);
      continue;
    }
    const each = [...net].map(([id, v]) => ({ id, v: convert(v, currency, rate) }));
    // Rounding can leave a satang over: it goes to whoever has the biggest amount.
    const over = each.reduce((s, x) => s + x.v, 0);
    if (over) each.reduce((a, x) => (Math.abs(x.v) > Math.abs(a.v) ? x : a)).v -= over;
    for (const x of each) add(x.id, x.v);
  }
  for (const p of trip.paid) {
    if (p.done) continue;
    add(p.from, p.amount);
    add(p.to, -p.amount);
  }

  return {
    people,
    who,
    nets: [...byCurrency]
      .map(([currency, net]) => ({
        currency,
        people: [...net].map(([id, v]) => ({ id, net: v })).filter((x) => x.net !== 0).sort((a, b) => b.net - a.net),
      }))
      .filter((n) => n.people.length > 0),
    rates,
    missing,
    transfers: fewestTransfers([...baht].map(([id, net]) => ({ id, net }))),
    before,
  };
}
