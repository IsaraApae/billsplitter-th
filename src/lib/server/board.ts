import "server-only";
import { DAY, payLines, rankPayers, whoStillOwes, withoutHidden, withPaidTimes, withStarts, type PayerTimes, type PayLine } from "../owed";
import { ORGANISER_ID } from "../calc";
import { jsonError, readJson } from "./http";
import { billsInTrips, boardBills, boardHidden, boardPaidAt, boardSkipped, boardStarts, isOrganiserKey, isValidId, ownsBoard, savedTimes, saveTimes, type SavedTimes } from "./redis";

type Bills = NonNullable<Awaited<ReturnType<typeof boardBills>>>;

/** The year in Thailand. */
export const thaiYear = (now = Date.now()) => new Date(now + 7 * 3_600_000).getUTCFullYear();

/**
 * Every payment on a list's bills: those still stored (with the organiser's own start and paid
 * times on them; not bills in trips), and what was saved of those that have since expired. Reading
 * it saves the times of any bill that's new or changed, bills from before times were saved included.
 */
export async function payRecord(id: string, now = Date.now()): Promise<{ bills: Bills; lines: PayLine[]; organiser: string } | null> {
  const [bills, starts, paidAt, saved] = await Promise.all([boardBills(id), boardStarts(id), boardPaidAt(id), savedTimes(id)]);
  if (!bills) return null;
  const inTrips = await billsInTrips(bills.map((b) => b.id));
  const lines: PayLine[] = [];
  const changes: Record<string, SavedTimes | null> = {};
  for (const b of withPaidTimes(withStarts(bills, starts), paidAt)) {
    const mine = inTrips.has(b.id) ? [] : payLines([b]);
    const was = saved[b.id];
    delete saved[b.id]; // what's left at the end has expired
    lines.push(...mine);
    if (mine.length === 0) {
      if (was) changes[b.id] = null;
      continue;
    }
    // An unpaid bill counts up to when it was last read, so that's kept fresh to the day.
    const stale = mine.some((l) => l.bill.paidAt === undefined) && was && now - was.seen > DAY;
    if (!was || stale || JSON.stringify(was.lines) !== JSON.stringify(mine)) {
      changes[b.id] = { seen: now, by: b.doc.people.find((p) => p.id === ORGANISER_ID)?.name ?? "", lines: mine };
    }
  }
  const gone = Object.values(saved);
  lines.push(...gone.flatMap((s) => s.lines.map((l) => ({ ...l, bill: { ...l.bill, seen: s.seen } }))));
  await saveTimes(id, changes).catch((e) => console.error("Saving pay times failed", e)); // the next read tries again
  const last = gone.sort((a, b) => b.seen - a.seen)[0];
  return { bills, lines, organiser: bills.length > 0 || !last ? whoStillOwes(bills).organiser.name : last.by };
}

/**
 * "Who pays fastest" for a list in one year (this one, unless asked), for the page and its link
 * preview alike: the ranking starts again each year, by the bills' dates. Bills the organiser left
 * out and bills in trips don't count, their own start and paid times do, and people they chose to
 * hide aren't ranked. Null if there's no such list.
 */
export async function fastestRanking(
  id: string,
  now = Date.now(),
  year = thaiYear(now),
): Promise<{ bills: Bills; organiser: string; times: PayerTimes[]; billCount: number; year: number; years: number[] } | null> {
  const [record, hidden, skipped] = await Promise.all([payRecord(id, now), boardHidden(id), boardSkipped(id)]);
  if (!record) return null;
  const counted = record.lines.filter((l) => !skipped.includes(l.bill.id));
  const yearOf = (l: PayLine) => Number(l.bill.day.slice(0, 4));
  const lines = counted.filter((l) => yearOf(l) === year);
  return {
    bills: record.bills,
    organiser: record.organiser,
    times: withoutHidden(rankPayers(lines, now), hidden),
    billCount: new Set(lines.map((l) => l.bill.id)).size,
    year,
    years: [...new Set([thaiYear(now), year, ...counted.map(yearOf)])].sort((a, b) => b - a),
  };
}

/** The year asked for in ?year=, if it is one. */
export const askedYear = (v: unknown) => (typeof v === "string" && /^20\d\d$/.test(v) ? Number(v) : undefined);

/**
 * Reads a request's JSON body and checks it comes from the phone list `id` belongs to
 * (the phone's key goes in the body as `owner`, never in the URL).
 */
export async function ownerBody<T extends object>(
  req: Request,
  id: string,
  maxBytes: number,
): Promise<{ ok: true; body: T & { owner: string } } | { ok: false; res: Response }> {
  if (!isValidId(id)) return { ok: false, res: jsonError(404, "not_found", "List not found.") };
  const body = (await readJson(req, maxBytes)) as (T & { owner?: unknown }) | undefined;
  if (typeof body?.owner !== "string" || !isOrganiserKey(body.owner)) return { ok: false, res: jsonError(400, "bad_request", "Invalid request.") };
  if (!(await ownsBoard(id, body.owner))) return { ok: false, res: jsonError(403, "forbidden", "Only the organiser can do this.") };
  return { ok: true, body: body as T & { owner: string } };
}
