import { describe, expect, it } from "vitest";
import { calculate } from "./calc";
import { newDoc } from "./draft";
import { convert, inOriginal, rateLine, setCurrency, toBaht } from "./fx";
import { parseSplitDoc } from "./schema";
import type { SplitDoc } from "./types";

const fx = { currency: "JPY", rate: 0.21088, mode: "now" as const, date: "2026-12-22" };
const yen: SplitDoc = {
  ...newDoc(),
  title: "Ramen",
  currency: "JPY",
  fx,
  people: [{ id: "me", name: "Me" }, { id: "a", name: "Mint" }],
  items: [
    { id: "1", name: "Ramen", qty: 2, price: 1200, assigned: ["me", "a"] },
    { id: "2", name: "Beer", qty: 1, price: 601, assigned: ["a"] },
  ],
  vat: { enabled: true, rateBp: 1000, amount: 299, base: 3001 },
  prepaid: [{ personId: "a", amount: 1000 }],
};

describe("a bill in another currency", () => {
  it("is paid in baht and edits in its own currency", () => {
    expect(convert(1000, "JPY", 0.21088)).toBe(21088);
    expect(convert(-1050, "USD", 33.5)).toBe(-35175);
    const baht = toBaht(yen);
    expect(baht.currency).toBe("THB");
    expect(baht.prepaid![0].amount).toBe(21088);
    const c = calculate(baht);
    // The printed VAT still counts, and the total is within a few satang of the yen total.
    expect(c.vat).toBe(convert(299, "JPY", fx.rate));
    expect(Math.abs(c.total - convert(3300, "JPY", fx.rate))).toBeLessThanOrEqual(3);
    expect(c.people.reduce((s, p) => s + p.total, 0)).toBe(c.total);
    expect(toBaht(baht)).toBe(baht);

    const saved = parseSplitDoc(JSON.parse(JSON.stringify(baht)));
    if (!saved.ok) throw new Error(saved.error);
    const back = inOriginal(saved.doc);
    expect([back.currency, back.items.map((i) => i.price), back.fx]).toEqual(["JPY", [1200, 601], fx]);
    expect(calculate(back).total).toBe(3300);
  });

  it("keeps the numbers typed when the currency changes", () => {
    const d = setCurrency({ ...newDoc(), items: [{ id: "1", name: "x", qty: 1, price: 12000, assigned: [] }] }, "JPY");
    expect(d.items[0].price).toBe(120);
    expect(setCurrency(d, "USD").items[0].price).toBe(12000);
  });

  it("writes rates per 100 or 1,000 of small units", () => {
    expect(rateLine(fx)).toBe("¥100 = ฿21.088");
    expect(rateLine({ currency: "VND", rate: 0.0013157 })).toBe("₫1,000 = ฿1.3157");
    expect(rateLine({ currency: "USD", rate: 33.5 })).toBe("$1 = ฿33.5");
  });
});
