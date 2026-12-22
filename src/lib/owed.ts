// "What I owe" (a friend's view across the bills they've opened) and "Owed
// to you" (the organiser's view across their History). Pure.

import { calculate, ORGANISER_ID } from "./calc";
import { billDate, billDay } from "./draft";
import { organiserLines, settlesDirectly, transferKey, transfers } from "./settle";
import { slack } from "./slip";
import type { PaymentInfo, Person, SplitDoc } from "./types";

type Look = Pick<Person, "name" | "emoji" | "color">;

const norm = (s: string) => s.normalize("NFC").trim().toLocaleLowerCase();

// ---- What I owe ------------------------------------------------------------

/** A bill as loaded from the server, with its payments. */
export interface LoadedBill {
  id: string;
  doc: SplitDoc;
  paid: string[];
  partial: Record<string, number>;
  /** where to open it */
  href: string;
}

export interface OweLine {
  billId: string;
  title: string;
  /** YYYY-MM-DD-ish date for sorting and display */
  date: Date;
  currency: string;
  /** who they pay */
  to: Look;
  /** still to pay (minor units, > 0) */
  left: number;
  /** paid part of it already */
  part: boolean;
  href: string;
  /** what the bill records my payment under (my person id, or the transfer key) */
  ref: string;
  /** who I pay, as a person id in that bill ("me" = the organiser) */
  toId: string;
  bill: LoadedBill;
}

export interface OweGroup {
  to: Look;
  currency: string;
  total: number;
  lines: OweLine[];
}

/**
 * Which person "I" am in a bill: the one picked there before (`picked`), or
 * the person with my name. Never the organiser (that's the bill's owner).
 */
export function whoAmI(doc: SplitDoc, name: string | null, picked?: string): Person | null {
  const people = doc.people.filter((p) => p.id !== ORGANISER_ID);
  const byPick = picked ? people.find((p) => p.id === picked) : undefined;
  if (byPick) return byPick;
  if (!name?.trim()) return null;
  return people.find((p) => norm(p.name) === norm(name)) ?? null;
}

/** What "I" still owe in one bill: to the organiser, or (paying payers directly) to each payer. */
export function oweLines(bill: LoadedBill, me: Person): OweLine[] {
  const { doc } = bill;
  const base = { billId: bill.id, title: doc.title, date: billDate(doc), currency: doc.currency, href: bill.href, bill };
  const person = (id: string) => doc.people.find((p) => p.id === id);
  const calc = calculate(doc);
  if (settlesDirectly(doc)) {
    return transfers(doc, calc)
      .filter((t) => t.from === me.id)
      .map((t) => {
        const key = transferKey(t.from, t.to);
        const paidPart = bill.partial[key] ?? 0;
        return {
          ...base,
          to: person(t.to) ?? { name: "?" },
          left: bill.paid.includes(key) ? 0 : t.amount - paidPart,
          part: paidPart > 0,
          ref: key,
          toId: t.to,
        };
      })
      .filter((l) => l.left > 0);
  }
  const r = calc.people.find((x) => x.personId === me.id);
  if (!r || r.payable <= 0 || bill.paid.includes(me.id)) return [];
  const paidPart = bill.partial[me.id] ?? 0;
  const left = r.payable - paidPart;
  const organiser = person(ORGANISER_ID) ?? { name: "the organiser" };
  return left > 0 ? [{ ...base, to: organiser, left, part: paidPart > 0, ref: me.id, toId: ORGANISER_ID }] : [];
}

/** Everything "I" owe across bills, grouped by who I pay (largest first). */
export function whatIOwe(bills: LoadedBill[], name: string | null, picks: Record<string, string> = {}): OweGroup[] {
  const groups = new Map<string, OweGroup>();
  for (const bill of bills) {
    const me = whoAmI(bill.doc, name, picks[bill.id]);
    if (!me) continue;
    for (const line of oweLines(bill, me)) {
      const k = `${norm(line.to.name)}|${line.currency}`;
      const g = groups.get(k) ?? { to: line.to, currency: line.currency, total: 0, lines: [] };
      g.total += line.left;
      g.lines.push(line);
      groups.set(k, g);
    }
  }
  for (const g of groups.values()) g.lines.sort((a, b) => b.date.getTime() - a.date.getTime());
  return [...groups.values()].sort((a, b) => b.total - a.total);
}

/**
 * Everyone who still owes something in these bills (to the organiser, or to
 * a payer), by name A–Z, for "Who are you?". People who've paid don't show.
 */
export function unpaidPeople(bills: LoadedBill[]): Look[] {
  const seen = new Map<string, Look>();
  for (const b of bills) {
    for (const p of b.doc.people) {
      if (p.id === ORGANISER_ID || seen.has(norm(p.name))) continue;
      if (oweLines(b, p).length > 0) seen.set(norm(p.name), { name: p.name, emoji: p.emoji, color: p.color });
    }
  }
  return [...seen.values()].sort((a, c) => a.name.localeCompare(c.name, ["th", "en"], { sensitivity: "base" }));
}

/** Everyone (not the organiser) in these bills, by name, for "Who are you?". */
export function namesIn(bills: LoadedBill[]): Look[] {
  const seen = new Map<string, Look>();
  for (const b of bills) for (const p of b.doc.people) if (p.id !== ORGANISER_ID && !seen.has(norm(p.name))) seen.set(norm(p.name), p);
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name, ["th", "en"]));
}

// ---- Owed to you -----------------------------------------------------------

/** What History keeps about a split (see HistoryEntry). */
export interface HistoryLike {
  id: string;
  title: string;
  createdAt: string;
  currency: string;
  members?: (Look & { id: string; amount?: number })[];
  paidIds?: string[];
  partialPaid?: Record<string, number>;
  /** friends pay each payer directly: payments are recorded per transfer */
  direct?: boolean;
}

export interface OwedBill {
  id: string;
  title: string;
  date: string;
  left: number;
  part: boolean;
  /** asked to pay in total, and paid so far */
  amount: number;
  paidSoFar: number;
  /** where the bill records this payment (their id, or the transfer to you) */
  ref: string;
}

export interface OwedFriend {
  /** a friend's id (the first seen); same name across splits counts as one person */
  key: string;
  look: Look;
  currency: string;
  total: number;
  bills: OwedBill[];
}

/** Friends who still owe you, across your splits (largest first). */
export function owedToYou(entries: HistoryLike[]): OwedFriend[] {
  const friends: OwedFriend[] = [];
  const find = (m: { id: string; name: string }, currency: string) =>
    friends.find(
      (f) => f.currency === currency && (f.key === m.id || norm(f.look.name) === norm(m.name)),
    );
  for (const h of entries) {
    for (const m of h.members ?? []) {
      if (m.id === ORGANISER_ID || m.amount === undefined || m.amount <= 0 || h.paidIds?.includes(m.id)) continue;
      const paidPart = h.partialPaid?.[m.id] ?? 0;
      const left = m.amount - paidPart;
      if (left <= 0) continue;
      let f = find(m, h.currency);
      if (!f) {
        f = { key: m.id, look: { name: m.name, emoji: m.emoji, color: m.color }, currency: h.currency, total: 0, bills: [] };
        friends.push(f);
      }
      f.total += left;
      f.bills.push({
        id: h.id,
        title: h.title,
        date: h.createdAt,
        left,
        part: paidPart > 0,
        amount: m.amount,
        paidSoFar: paidPart,
        ref: h.direct ? transferKey(m.id, ORGANISER_ID) : m.id,
      });
    }
  }
  for (const f of friends) f.bills.sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
  return friends.sort((a, b) => b.total - a.total);
}

export const DAY = 86_400_000;

/** Whole days from `from` to `to` (dates as ISO strings or ms). */
export const daysBetween = (from: string | number, to: string | number) =>
  Math.max(0, Math.floor((new Date(to).getTime() - new Date(from).getTime()) / DAY));

/** "today", "1 day", "12 days" */
export const dayCount = (d: number) => (d === 0 ? "today" : `${d} ${d === 1 ? "day" : "days"}`);

/** One bill in someone's pay record. */
export interface PayBill {
  id: string;
  title: string;
  /** the bill's day, YYYY-MM-DD */
  day: string;
  /** what they were asked to pay the organiser (minor units) */
  amount: number;
  currency: string;
  /** when they paid, if they have (see `source`) */
  paidAt?: number;
  /** from when they could pay to when they paid, or to now while unpaid (ms) */
  ms: number;
  /** what the bill records their payment under (their id, or a transfer key) */
  ref: string;
  /** when they could start paying (ms) */
  from: number;
  /** where `paidAt` comes from: the organiser's own time, the time printed on their slip, or the tick */
  source?: PaidSource;
  /** with the organiser's own time: what it would be without it (the slip or the tick) */
  auto?: { at: number; source: Exclude<PaidSource, "organiser"> };
  /** the bill has expired (its times were saved): when it was last read. An unpaid one stops counting then. */
  seen?: number;
}

/** One person's payment on one bill: what the ranking is worked out from, and what's saved of a bill. */
export interface PayLine {
  key: string;
  look: Look;
  bill: Omit<PayBill, "ms">;
}

export interface PayerTimes {
  key: string;
  look: Look;
  /** average of `bills[].ms`: an unpaid bill counts the time so far */
  avgMs: number;
  paid: number;
  unpaid: number;
  /** quickest and slowest paid bill (ms), when any is paid */
  fastestMs?: number;
  slowestMs?: number;
  /** the longest an unpaid bill has waited (ms) */
  waitingMs: number;
  /** newest first */
  bills: PayBill[];
}

type Slip = { amount: number; at: string; paidAt?: string | null };

type StoredBill = {
  id: string;
  doc: SplitDoc;
  paid: string[];
  partial: Record<string, number>;
  paidAt?: Record<string, number>;
  sharedAt?: string;
  slips?: Record<string, Slip[]>;
  /** the organiser's own paid times: payment ref → ms */
  paidFix?: Record<string, number>;
};

export type PaidSource = "organiser" | "slip" | "tick";

/** When a slip's money moved: the time printed on it, or when it was recorded for slips read before times were. */
const slipTime = (s: Slip) => (s.paidAt ? Date.parse(s.paidAt) : Date.parse(s.at));

/**
 * When someone really paid a bill, and how that's known. Once their slips cover what was owed
 * (give or take ฿1, or 1%, for someone who rounded down), the time printed on the slip that
 * covered it counts, before or after their tick: it's when the money moved, even when the
 * slip came in after they were ticked. Slips from before the time was read only kept when
 * they were recorded, so those count only when earlier than the tick (before Nov 2026 a big
 * bill's later payment re-stamped the bills it had already paid). Otherwise, the tick.
 */
export function whenPaid(tick: number | undefined, slips: Slip[] | undefined, owed: number): { at: number; source: "slip" | "tick" } | undefined {
  const ticked = tick ? { at: tick, source: "tick" as const } : undefined;
  if (!slips?.length) return ticked;
  const enough = owed - slack(owed);
  let sum = 0;
  for (const s of [...slips].sort((a, b) => slipTime(a) - slipTime(b))) {
    sum += s.amount;
    if (sum >= enough) {
      const t = slipTime(s);
      if (s.paidAt) return { at: t, source: "slip" };
      return tick && tick < t ? ticked : { at: t, source: "slip" };
    }
  }
  return ticked;
}

/** When someone really paid a bill (see whenPaid). */
export const paidTime = (tick: number | undefined, slips: Slip[] | undefined, owed: number) => whenPaid(tick, slips, owed)?.at;

/**
 * When friends could start paying a bill: when it was shared, as the server recorded it, so
 * "paid 14 hr after" means 14 hours after they got the link. Bills shared before that was
 * kept fall back to when their draft was started, or the start of the bill's day in
 * Thailand if that's later.
 */
export function payFrom(doc: Pick<SplitDoc, "date" | "createdAt">, sharedAt?: string): number {
  if (sharedAt) return Date.parse(sharedAt);
  return Math.max(Date.parse(doc.createdAt), Date.parse(`${billDay(doc)}T00:00:00+07:00`));
}

/** What each friend had to pay the organiser on these bills, and when they did. Ticks made before times were kept are left out. */
export function payLines(bills: StoredBill[]): PayLine[] {
  const out: PayLine[] = [];
  for (const b of bills) {
    const from = payFrom(b.doc, b.sharedAt);
    for (const l of organiserLines(b.doc, { paid: b.paid, partial: b.partial })) {
      const m = b.doc.people.find((p) => p.id === l.personId);
      if (!m || m.id === ORGANISER_ID || l.amount <= 0) continue;
      const isPaid = l.status === "full";
      const known = whenPaid(b.paidAt?.[l.key], b.slips?.[l.key], l.amount);
      const fix = b.paidFix && Object.hasOwn(b.paidFix, l.key) ? b.paidFix[l.key] : undefined;
      const paid = fix !== undefined ? { at: fix, source: "organiser" as const } : known;
      if (isPaid && !paid) continue;
      out.push({
        key: m.id,
        look: { name: m.name, emoji: m.emoji, color: m.color },
        bill: {
          id: b.id,
          title: b.doc.title,
          day: billDay(b.doc),
          amount: l.amount,
          currency: b.doc.currency,
          paidAt: isPaid ? paid!.at : undefined,
          ref: l.key,
          from,
          ...(isPaid ? { source: paid!.source, ...(fix !== undefined && known ? { auto: known } : {}) } : {}),
        },
      });
    }
  }
  return out;
}

/** The ranking from the bills as stored (see rankPayers). */
export const payTimes = (bills: StoredBill[], now = Date.now()) => rankPayers(payLines(bills), now);

/**
 * Friends ranked by how fast they pay the organiser, fastest first. Each bill counts the time
 * from payFrom to the tick; an unpaid bill counts the time so far, so not paying moves them
 * down. Bills are read oldest first and ties go A–Z, so the order they arrive in never
 * changes the ranking.
 */
export function rankPayers(lines: PayLine[], now = Date.now()): PayerTimes[] {
  const all: (PayerTimes & { sum: number })[] = [];
  for (const { key, look, bill } of [...lines].sort((a, b) => a.bill.from - b.bill.from || byText(a.bill.id, b.bill.id))) {
    let p = all.find((x) => x.key === key || norm(x.look.name) === norm(look.name));
    if (!p) {
      p = { key, look, avgMs: 0, paid: 0, unpaid: 0, waitingMs: 0, bills: [], sum: 0 };
      all.push(p);
    }
    const ms = Math.max(0, (bill.paidAt ?? bill.seen ?? now) - bill.from);
    p.sum += ms;
    p.bills.unshift({ ...bill, ms });
    if (bill.paidAt !== undefined) {
      p.paid++;
      p.fastestMs = Math.min(p.fastestMs ?? ms, ms);
      p.slowestMs = Math.max(p.slowestMs ?? ms, ms);
    } else {
      p.unpaid++;
      p.waitingMs = Math.max(p.waitingMs, ms);
    }
  }
  return all
    .map(({ sum, ...p }) => ({ ...p, avgMs: sum / p.bills.length }))
    .sort(
      (a, b) =>
        a.avgMs - b.avgMs ||
        a.unpaid - b.unpaid ||
        b.paid - a.paid ||
        a.look.name.localeCompare(b.look.name, ["th", "en"], { sensitivity: "base" }) ||
        byText(a.key, b.key),
    );
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The ranking through time, for the chart, a day at a time: every day with a bill, oldest
 * first (bills of a day count as one step, in the order they started), and each person's
 * average time to pay at the end of each day and their place then. A day they had no bill
 * keeps their average; null before their first. The last day is today's ranking.
 */
export function payChart(times: PayerTimes[]): {
  days: { day: string; titles: string[] }[];
  lines: { name: string; place: number; vals: (number | null)[]; places: (number | null)[] }[];
} {
  const byId = new Map(times.flatMap((p) => p.bills.map((b) => [b.id, b] as const)));
  const order = [...byId.values()].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0) || a.from - b.from || byText(a.id, b.id));
  const days: { day: string; titles: string[]; last: number }[] = [];
  order.forEach((b, i) => {
    const d = days.at(-1);
    if (d && d.day === b.day) {
      d.titles.push(b.title);
      d.last = i;
    } else days.push({ day: b.day, titles: [b.title], last: i });
  });
  const lines = times.map((p, k) => {
    const mine = new Map(p.bills.map((b) => [b.id, b.ms]));
    let sum = 0;
    let count = 0;
    const perBill = order.map((b) => {
      const ms = mine.get(b.id);
      if (ms !== undefined) {
        sum += ms;
        count++;
      }
      return count ? sum / count : null;
    });
    return { name: p.look.name, place: k + 1, vals: days.map((d) => perBill[d.last]), places: [] as (number | null)[] };
  });
  // Places each day among those who'd had a bill, ties going the way today's ranking does.
  days.forEach((_, i) => {
    for (const l of lines) l.places[i] = null;
    lines
      .filter((l) => l.vals[i] !== null)
      .sort((a, b) => a.vals[i]! - b.vals[i]! || a.place - b.place)
      .forEach((l, rank) => (l.places[i] = rank + 1));
  });
  return { days: days.map(({ day, titles }) => ({ day, titles })), lines };
}

/**
 * For each person in the ranking who still has a bill unpaid: when a friend ranked below them
 * will pass them, and who (the first to). While a bill waits, its time keeps growing, so their
 * average rises by (unpaid bills ÷ bills) for every hour that passes; a friend below passes
 * them once the averages meet. null: paid up, or nobody below catches up.
 */
export function passTimes(times: PayerTimes[], now = Date.now()): ({ at: number; by: Look } | null)[] {
  // An unpaid bill that has expired no longer grows.
  const rate = (p: PayerTimes) => (p.unpaid - p.bills.filter((b) => b.seen && b.paidAt === undefined).length) / p.bills.length;
  return times.map((a, i) => {
    if (rate(a) === 0) return null;
    let first: { at: number; by: Look } | null = null;
    for (const b of times.slice(i + 1)) {
      const closing = rate(a) - rate(b);
      if (closing <= 0) continue; // they're slipping at least as fast
      const at = now + Math.max(0, (b.avgMs - a.avgMs) / closing);
      if (!first || at < first.at) first = { at, by: b.look };
    }
    return first;
  });
}

/** The bills with the organiser's own paid times (billId → payment ref → ms) on them. */
export function withPaidTimes<T extends { id: string }>(bills: T[], fixes: Record<string, Record<string, number>>): (T & { paidFix?: Record<string, number> })[] {
  return bills.map((b) => (fixes[b.id] ? { ...b, paidFix: fixes[b.id] } : b));
}

/** The bills with the organiser's own start times (billId → ISO) in place of when they were shared. */
export function withStarts<T extends { id: string; sharedAt?: string }>(bills: T[], starts: Record<string, string>): T[] {
  return bills.map((b) => (starts[b.id] ? { ...b, sharedAt: starts[b.id] } : b));
}

/** Whether a hidden entry is this person: the same key, or the same name however it's typed. */
export const isHiddenPerson = (h: { key: string; name: string }, key: string, name: string) => h.key === key || norm(h.name) === norm(name);

/** The ranking without the people the organiser chose to hide (matched by key or name). */
export function withoutHidden(times: PayerTimes[], hidden: { key: string; name: string }[]): PayerTimes[] {
  if (hidden.length === 0) return times;
  return times.filter((p) => !hidden.some((h) => isHiddenPerson(h, p.key, p.look.name)));
}

const HOUR = 3_600_000;

/** "2 days 4 hr", "5 hr 20 min", "35 min", "under a minute" */
export function duration(ms: number): string {
  const mins = Math.floor(ms / 60_000);
  if (mins < 1) return "under a minute";
  const d = Math.floor(ms / DAY);
  const h = Math.floor((ms % DAY) / HOUR);
  const m = mins % 60;
  if (d > 0) return `${d} ${d === 1 ? "day" : "days"}${h > 0 ? ` ${h} hr` : ""}`;
  if (h > 0) return `${h} hr${m > 0 && h < 6 ? ` ${m} min` : ""}`;
  return `${m} min`;
}

// ---- Who still owes (the organiser's shareable list) -----------------------

export interface BoardPerson {
  key: string;
  look: Look;
  /** how each spelling/look was seen (the most common one is shown) */
  looks?: Map<string, { look: Look; n: number }>;
  total: number;
  /** `ref`: what the bill records their payment under (their id, or a transfer key) */
  bills: { id: string; title: string; date: Date; left: number; part: boolean; ref: string }[];
}

export interface Board {
  /** the organiser, as they're named in their bills */
  organiser: Look;
  currency: string;
  total: number;
  billCount: number;
  /** A–Z by name */
  people: BoardPerson[];
  /** how to pay the organiser (from their newest bill) */
  payment?: PaymentInfo;
}

/**
 * Everyone who still owes the organiser across these bills (what's left after
 * part payments; paying payers directly, only what's owed to the organiser),
 * merged by id or name and sorted A–Z, each with their unpaid bills (newest
 * first). One currency: bills in others are left out.
 */
export function whoStillOwes(bills: { id: string; doc: SplitDoc; paid: string[]; partial: Record<string, number> }[]): Board {
  const currency = bills[0]?.doc.currency ?? "THB";
  const people: BoardPerson[] = [];
  const unpaidBills = new Set<string>();
  const names = new Map<string, { look: Look; n: number }>();
  for (const b of bills) {
    if (b.doc.currency !== currency) continue;
    const me = b.doc.people.find((p) => p.id === ORGANISER_ID);
    if (me) {
      const k = norm(me.name);
      names.set(k, { look: me, n: (names.get(k)?.n ?? 0) + 1 });
    }
    for (const line of organiserLines(b.doc, { paid: b.paid, partial: b.partial })) {
      if (line.amount <= 0 || line.status === "full") continue;
      const left = line.amount - line.paidSoFar;
      if (left <= 0) continue;
      const p = b.doc.people.find((x) => x.id === line.personId);
      if (!p) continue;
      let person = people.find((x) => x.key === p.id || norm(x.look.name) === norm(p.name));
      if (!person) {
        person = { key: p.id, look: { name: p.name, emoji: p.emoji, color: p.color }, total: 0, bills: [], looks: new Map() };
        people.push(person);
      }
      const seen = person.looks!.get(p.name) ?? { look: { name: p.name, emoji: p.emoji, color: p.color }, n: 0 };
      seen.n++;
      person.looks!.set(p.name, seen);
      person.total += left;
      person.bills.push({ id: b.id, title: b.doc.title, date: billDate(b.doc), left, part: line.paidSoFar > 0, ref: line.key });
      unpaidBills.add(b.id);
    }
  }
  // Show each person as they're most often written ("Mint" over a typed "mint").
  const capital = (n: string) => (n.charAt(0) !== n.charAt(0).toLocaleLowerCase() ? 1 : 0);
  for (const p of people) {
    p.bills.sort((a, c) => c.date.getTime() - a.date.getTime());
    const best = [...p.looks!.values()].sort((a, c) => c.n - a.n || capital(c.look.name) - capital(a.look.name))[0];
    if (best) p.look = best.look;
    delete p.looks;
  }
  people.sort((a, c) => a.look.name.localeCompare(c.look.name, ["th", "en"], { sensitivity: "base" }));
  const organiser = [...names.values()].sort((a, c) => c.n - a.n)[0]?.look ?? { name: "the organiser" };
  const newest = [...bills].filter((b) => b.doc.currency === currency).sort((a, c) => billDate(c.doc).getTime() - billDate(a.doc).getTime())[0];
  return {
    organiser,
    currency,
    total: people.reduce((s, p) => s + p.total, 0),
    billCount: unpaidBills.size,
    people,
    payment: newest?.doc.payment,
  };
}
