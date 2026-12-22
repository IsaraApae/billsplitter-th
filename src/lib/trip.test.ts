import { describe, expect, it } from "vitest";
import { newDoc } from "./draft";
import { toBaht } from "./fx";
import { settleTrip, type Trip, type TripBill } from "./trip";
import type { SplitDoc } from "./types";

const people = [{ id: "me", name: "Isara" }, { id: "a", name: "Mint" }, { id: "b", name: "Bank" }];
const fx = { currency: "JPY", rate: 0.2, mode: "now" as const, date: "2026-12-22" };
const bill = (id: string, price: number, paidBy?: string, currency = "JPY"): TripBill => {
  const doc: SplitDoc = {
    ...newDoc(), title: id, mode: "equal", currency, people, ...(currency === "THB" ? {} : { fx }),
    items: [{ id: "1", name: "x", qty: 1, price, assigned: [] }],
    ...(paidBy ? { paidBy: { personId: paidBy } } : {}),
  };
  return { id, doc: toBaht(doc), paid: [], partial: {}, host: 0 };
};
const trip: Trip = { title: "Osaka", bills: [], rates: {}, paid: [], settled: [] };

describe("a trip", () => {
  it("cancels in yen first, then turns what's left into baht", () => {
    // I paid ¥9,000 and Mint ¥6,000, each for three: Mint owes me 3,000 and I owe her 2,000.
    const r = settleTrip(trip, [bill("dinner", 9000), bill("lunch", 6000, "a")]);
    expect(r.nets).toEqual([{ currency: "JPY", people: [{ id: "me", net: 4000 }, { id: "a", net: 1000 }, { id: "b", net: -5000 }] }]);
    expect(r.before).toBe(4);
    expect(r.transfers).toEqual([{ from: "b", to: "me", amount: 80000 }, { from: "b", to: "a", amount: 20000 }]);
    // The trip's own rate wins over the bills'.
    expect(settleTrip({ ...trip, rates: { JPY: { ...fx, rate: 0.25 } } }, [bill("dinner", 9000)]).transfers[0].amount).toBe(75000);
  });

  it("cancels baht bills against what's left of the yen ones", () => {
    // ¥3,000 each to me = ฿600; ฿600 each to Mint.
    const r = settleTrip(trip, [bill("dinner", 9000), bill("taxi", 180000, "a", "THB")]);
    expect(r.transfers).toEqual([{ from: "b", to: "a", amount: 60000 }, { from: "b", to: "me", amount: 60000 }]);
  });

  it("counts payments on the bills and on the trip, and leaves settled bills out", () => {
    const dinner = { ...bill("dinner", 9000), paid: ["a"], partial: { b: 30000 } };
    const r = settleTrip(trip, [dinner]);
    expect(r.transfers).toEqual([{ from: "b", to: "me", amount: 30000 }]);
    const paid = [{ ...r.transfers[0], at: "2026-12-23T00:00:00.000Z" }];
    expect(settleTrip({ ...trip, paid }, [dinner]).transfers).toEqual([]);
    const done = { ...trip, paid: [{ ...paid[0], done: true }], settled: ["dinner"] };
    expect(settleTrip(done, [dinner]).transfers).toEqual([]);
  });

  it("takes bills friends make on their own phones", () => {
    // On Mint's phone Mint is "me" and the others have that phone's ids.
    const lunch = bill("lunch", 6000);
    lunch.host = 1;
    lunch.doc = { ...lunch.doc, people: [{ id: "me", name: "Mint" }, { id: "x1", name: "Isara" }, { id: "x2", name: "bank " }] };
    const r = settleTrip(trip, [bill("dinner", 9000), lunch]);
    expect(r.people.map((p) => p.id)).toEqual(["me", "a", "b"]);
    expect(r.transfers).toEqual([{ from: "b", to: "me", amount: 80000 }, { from: "b", to: "a", amount: 20000 }]);
    // Someone new, on a phone the trip hasn't seen, isn't taken for the organiser.
    const taxi = { ...bill("taxi", 3000), host: 2 };
    taxi.doc = { ...taxi.doc, people: [{ id: "me", name: "Ploy" }, { id: "y", name: "Isara" }, { id: "z", name: "Mint" }] };
    expect(settleTrip(trip, [taxi]).transfers).toEqual([{ from: "y", to: "me-2", amount: 20000 }, { from: "z", to: "me-2", amount: 20000 }]);
  });

  it("says when a currency has no rate", () => {
    const b = bill("dinner", 9000);
    b.doc = { ...b.doc, currency: "JPY", fx: undefined };
    expect(settleTrip(trip, [b]).missing).toEqual(["JPY"]);
  });
});
