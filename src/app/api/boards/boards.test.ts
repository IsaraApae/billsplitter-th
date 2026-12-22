import { beforeEach, describe, expect, it, vi } from "vitest";
import { newDoc } from "@/lib/draft";
import type { SplitDoc } from "@/lib/types";

vi.mock("server-only", () => ({}));
vi.mock("next/server", () => ({ after: (fn: () => unknown) => void fn() }));
// The receipt reader (Gemini) is stood in for: these tests are about who may ask and what's kept.
const { readReceiptTime } = vi.hoisted(() => ({
  readReceiptTime: vi.fn<(photo: string, day: string, budgetMs?: number) => Promise<string | null | undefined>>(),
}));
vi.mock("@/lib/server/receiptTime", () => ({ readReceiptTime }));

// No Redis settings in tests, so the routes run on the in-memory store.
const { boardFor, boardPaidAt, boardOfSplit, boardStarts, claimSplits, createSplit, fastestBoardOfSplit, createTrip, getPayments, setPayment, startReading, doneReading, updateTrip } = await import(
  "@/lib/server/redis"
);
const { fastestRanking } = await import("@/lib/server/board");
const hidden = await import("./[id]/hidden/route");
const receiptTimes = await import("./[id]/receipt-times/route");
const paidTimes = await import("./[id]/paid-times/route");

const doc = (extra: Partial<SplitDoc> = {}): SplitDoc => ({
  ...newDoc(),
  title: "Dinner",
  mode: "equal",
  people: [
    { id: "me", name: "Isara" },
    { id: "mint", name: "Mint" },
  ],
  items: [{ id: "i", name: "x", qty: 1, price: 100000, assigned: [] }],
  ...extra,
});

// Each request comes from its own address, so the rate limit never gets in a test's way.
let caller = 0;
const send = (method: string, body: unknown) =>
  new Request("http://test/api/boards", {
    method,
    headers: { "Content-Type": "application/json", "x-forwarded-for": `10.0.${Math.floor(caller / 250)}.${caller++ % 250}` },
    body: JSON.stringify(body),
  });
const at = (id: string) => ({ params: Promise.resolve({ id }) });

/** A bill as it was stored before share times were kept. */
function forgetShareTime(billId: string) {
  const store = (globalThis as unknown as { __bsMem: Map<string, { sharedAt?: string }> }).__bsMem;
  delete store.get(`split:${billId}`)!.sharedAt;
}

const OWNER = "phone-boards-test-01";
const STRANGER = "phone-boards-test-02";

describe("what counts in Who pays fastest (the organiser's sheet)", () => {
  it("is only for the phone the list belongs to", async () => {
    const list = await boardFor(OWNER);
    expect((await hidden.POST(send("POST", {}), at(list))).status).toBe(400);
    expect((await hidden.POST(send("POST", { owner: STRANGER }), at(list))).status).toBe(403);
    expect((await hidden.PUT(send("PUT", { owner: STRANGER, hidden: [] }), at(list))).status).toBe(403);
    expect((await hidden.POST(send("POST", { owner: OWNER }), at("not-a-list"))).status).toBe(404);
    expect((await hidden.POST(send("POST", { owner: OWNER }), at(list))).status).toBe(200);
  });

  it("refuses a start time in the future, saying so, and saves nothing", async () => {
    const list = await boardFor(OWNER);
    const future = new Date(Date.now() + 3_600_000).toISOString();
    const r = await hidden.PUT(send("PUT", { owner: OWNER, hidden: [], starts: { AbCdEfGhIjKlMnOp: future } }), at(list));
    expect(r.status).toBe(400);
    expect((await r.json()).error).toBe("future_start");
    expect(await boardStarts(list)).toEqual({});
  });

  it("takes as many start times as it says it allows", async () => {
    const list = await boardFor(OWNER);
    const starts = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`bill${String(i).padStart(12, "0")}`, "2026-10-29T04:34:00.000Z"]));
    const r = await hidden.PUT(send("PUT", { owner: OWNER, hidden: [], starts }), at(list));
    expect(r.status).toBe(200);
    expect(Object.keys(await boardStarts(list))).toHaveLength(300);
    await hidden.PUT(send("PUT", { owner: OWNER, hidden: [] }), at(list));
  });

  it("switches the link on the organiser's bills off and on", async () => {
    const list = await boardFor(OWNER);
    const bill = await createSplit(doc());
    await claimSplits(OWNER, [bill]);
    expect(await fastestBoardOfSplit(bill.id)).toBe(list); // on until switched off
    expect((await (await hidden.POST(send("POST", { owner: OWNER }), at(list))).json()).onBills).toBe(true);

    await hidden.PUT(send("PUT", { owner: OWNER, hidden: [], onBills: false }), at(list));
    expect(await fastestBoardOfSplit(bill.id)).toBeNull();
    expect(await boardOfSplit(bill.id)).toBe(list); // the list itself is still theirs
    expect((await (await hidden.POST(send("POST", { owner: OWNER }), at(list))).json()).onBills).toBe(false);

    // A save that doesn't mention it (an older page still open) leaves it as it is.
    await hidden.PUT(send("PUT", { owner: OWNER, hidden: [] }), at(list));
    expect(await fastestBoardOfSplit(bill.id)).toBeNull();

    await hidden.PUT(send("PUT", { owner: OWNER, hidden: [], onBills: true }), at(list));
    expect(await fastestBoardOfSplit(bill.id)).toBe(list);
  });

  it("starts again each year, and keeps past years after their bills expire", async () => {
    const owner = "phone-boards-year-01";
    const list = await boardFor(owner);
    // Bills from before any of this was kept: paid, and unpaid.
    const old = await createSplit(doc({ title: "Old", date: "2026-11-20" }));
    const owed = await createSplit(doc({ title: "Owed", date: "2026-12-30", people: [{ id: "me", name: "Isara" }, { id: "bank", name: "Bank" }] }));
    const next = await createSplit(doc({ title: "New year", date: "2027-01-02" }));
    await claimSplits(owner, [old, owed, next]);
    await setPayment(old.id, "mint", { kind: "full" }, old.token);
    forgetShareTime(old.id);
    const seen = Date.parse("2027-01-10T12:00:00+07:00");
    const titles = async (now: number, year?: number) => (await fastestRanking(list, now, year))!.times.flatMap((p) => p.bills.map((b) => b.title)).sort();
    expect(await titles(seen)).toEqual(["New year"]);
    expect(await titles(seen, 2026)).toEqual(["Old", "Owed"]);
    const before = (await fastestRanking(list, seen, 2026))!;
    expect(before.years).toEqual([2027, 2026]);

    // Months later the bills are gone; 2026 still reads as it did, the unpaid one no longer counting.
    const store = (globalThis as unknown as { __bsMem: Map<string, unknown> }).__bsMem;
    for (const b of [old, owed, next]) store.delete(`split:${b.id}`);
    const after = (await fastestRanking(list, seen + 200 * 86_400_000, 2026))!;
    expect(after.times.map((p) => [p.look.name, Math.round(p.avgMs)])).toEqual(before.times.map((p) => [p.look.name, Math.round(p.avgMs)]));
    expect(after.organiser).toBe("Isara");

    // An expired bill can still be left out, and stays out.
    const sheet = await (await hidden.POST(send("POST", { owner }), at(list))).json();
    expect(sheet.bills.map((b: { title: string; expired: boolean }) => [b.title, b.expired])).toEqual([["New year", true], ["Owed", true], ["Old", true]]);
    await hidden.PUT(send("PUT", { owner, hidden: [], skipped: [owed.id] }), at(list));
    expect(await titles(seen, 2026)).toEqual(["Old"]);
  });

  it("doesn't count a bill while it's in a trip", async () => {
    const owner = "phone-boards-trip-01";
    const list = await boardFor(owner);
    const [alone, tripped] = [await createSplit(doc()), await createSplit(doc())];
    await claimSplits(owner, [alone, tripped]);
    const trip = await createTrip(owner, "Osaka", [tripped.id]);
    const counted = async () => (await fastestRanking(list))!.times[0].bills.map((b) => b.id).sort();
    expect(await counted()).toEqual([alone.id]);
    expect(await fastestBoardOfSplit(tripped.id)).toBeNull();
    expect((await (await hidden.POST(send("POST", { owner }), at(list))).json()).bills).toHaveLength(1);
    await updateTrip(trip, owner, { bills: [] });
    expect(await counted()).toEqual([alone.id, tripped.id].sort());
  });
});

describe("receipt times for older bills", () => {
  const READER = "phone-boards-test-03";
  beforeEach(() => readReceiptTime.mockReset());

  it("reads nothing for anyone but the organiser", async () => {
    const list = await boardFor(READER);
    expect((await receiptTimes.POST(send("POST", { owner: STRANGER }), at(list))).status).toBe(403);
    expect(readReceiptTime).not.toHaveBeenCalled();
  });

  it("reads each photo once, keeps what it found, and asks again only for what it couldn't read", async () => {
    const list = await boardFor(READER);
    const lunch = await createSplit(doc({ title: "Lunch", date: "2026-10-29", photo: "dev:r-00000000000000a1" }));
    const tea = await createSplit(doc({ title: "Tea", date: "2026-10-30", photo: "dev:r-00000000000000a2" }));
    const busy = await createSplit(doc({ title: "Busy", date: "2026-10-31", photo: "dev:r-00000000000000a3" }));
    const noPhoto = await createSplit(doc({ title: "No photo", date: "2026-10-31" }));
    const shared = await createSplit(doc({ title: "New", date: "2026-11-10", photo: "dev:r-00000000000000a4" }));
    await claimSplits(READER, [lunch, tea, busy, noPhoto, shared]);
    for (const b of [lunch, tea, busy, noPhoto]) forgetShareTime(b.id);

    const printed = "2026-10-29T04:34:00.000Z";
    readReceiptTime.mockImplementation(async (photo) => (photo.endsWith("a1") ? printed : photo.endsWith("a2") ? null : undefined));
    const first = await (await receiptTimes.POST(send("POST", { owner: READER }), at(list))).json();
    expect(first.times).toEqual({ [lunch.id]: printed });
    expect([...first.unread].sort()).toEqual([tea.id, noPhoto.id].sort()); // no time on it, and no photo
    expect(first.later).toEqual([busy.id]); // couldn't be read just now
    expect(readReceiptTime).toHaveBeenCalledTimes(3); // never the bill whose share time is kept

    // Asked again: only the one that couldn't be read is read; the rest is remembered.
    readReceiptTime.mockClear();
    readReceiptTime.mockResolvedValue("2026-10-31T12:00:00.000Z");
    const second = await (await receiptTimes.POST(send("POST", { owner: READER }), at(list))).json();
    expect(readReceiptTime).toHaveBeenCalledTimes(1);
    expect(second.times).toEqual({ [lunch.id]: printed, [busy.id]: "2026-10-31T12:00:00.000Z" });
    expect(second.later).toEqual([]);

    // Only the bills asked for.
    const third = await (await receiptTimes.POST(send("POST", { owner: READER, bills: [busy.id] }), at(list))).json();
    expect(third.times).toEqual({ [busy.id]: "2026-10-31T12:00:00.000Z" });
    expect(third.unread).toEqual([]);
  });

  it("says so while an earlier reading is still under way", async () => {
    const list = await boardFor(READER);
    expect(await startReading(list)).toBe(true);
    expect((await receiptTimes.POST(send("POST", { owner: READER }), at(list))).status).toBe(409);
    await doneReading(list);
    expect((await receiptTimes.POST(send("POST", { owner: READER }), at(list))).status).toBe(200);
  });
});

describe("correcting when friends paid", () => {
  const PAYEE = "phone-boards-test-04";

  it("is only for the organiser, and only for people in the paid list", async () => {
    const list = await boardFor(PAYEE);
    const bill = await createSplit(doc({ date: "2026-11-01" }));
    await claimSplits(PAYEE, [bill]);
    await setPayment(bill.id, "mint", { kind: "full" }, bill.token);
    const when = Date.now() - 60_000;
    const times = [
      { bill: bill.id, person: "mint", at: when },
      { bill: bill.id, person: "constructor", at: when }, // not a person
    ];
    expect((await paidTimes.PUT(send("PUT", { owner: STRANGER, times }), at(list))).status).toBe(403);
    const r = await (await paidTimes.PUT(send("PUT", { owner: PAYEE, times }), at(list))).json();
    expect(r.changed.map((c: { person: string }) => c.person)).toEqual(["mint"]);
    expect(await boardPaidAt(list)).toEqual({ [bill.id]: { mint: when } });
    // Kept with the list: the tick itself stays.
    expect((await getPayments(bill.id)).paidAt?.mint).not.toBe(when);

    // null takes it away again; a time that hasn't come yet changes nothing.
    const reset = await (await paidTimes.PUT(send("PUT", { owner: PAYEE, times: [{ bill: bill.id, person: "mint", at: null }] }), at(list))).json();
    expect(reset.changed).toEqual([{ bill: bill.id, person: "mint", at: null, was: when }]);
    const ahead = await (await paidTimes.PUT(send("PUT", { owner: PAYEE, times: [{ bill: bill.id, person: "mint", at: Date.now() + 3_600_000 }] }), at(list))).json();
    expect(ahead.changed).toEqual([]);
    expect(await boardPaidAt(list)).toEqual({});
  });
});
