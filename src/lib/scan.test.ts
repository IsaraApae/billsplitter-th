import { describe, expect, it } from "vitest";
import { isValidPromptPayId } from "./promptpay";
import { addFriend, findByName, lastSplitDates, markUsed, sameAsLastTime, sortFriends, toPeople, type Friend } from "./friends";
import { readJpegInfo, swapsAxes } from "./jpeg";
import { brandName, receiptDate, sanitizeScan, summariseFailure, type ScanAttempt } from "./scanResult";
import { promptPayPayload } from "./promptpay";
import { cleanScannedItems, isSummaryLine } from "./scanFilter";
import { calculate } from "./calc";
import { applyScan, newDoc, scanAddsUp, totalMismatch } from "./draft";

/** Independent CRC-16/CCITT-FALSE reference to check the library's output. */
function crc16(data: string): string {
  let crc = 0xffff;
  for (let i = 0; i < data.length; i++) {
    crc ^= data.charCodeAt(i) << 8;
    for (let b = 0; b < 8; b++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, "0");
}

it("CRC reference matches the standard check value", () => expect(crc16("123456789")).toBe("29B1"));

describe("cleanScannedItems", () => {
  it("drops summary lines only on an exact keyword match", () => {
    const { items, dropped } = cleanScannedItems([
      { name: "Pad Thai", qty: 1, price: 120 },
      { name: "ข้าวผัดรวมมิตร", qty: 1, price: 80 }, // contains รวม but is a dish
      { name: "Tea (change to hot)", qty: 1, price: 40 },
      { name: "Service Set A", qty: 1, price: 199 }, // starts with "service" but is food
      { name: "Total Wipeout Burger", qty: 1, price: 259 },
      { name: "Subtotal", qty: 1, price: 240 },
      { name: "Service Charge 10%", qty: 1, price: 24 },
      { name: "VAT 7%", qty: 1, price: 18.48 },
      { name: "TOTAL:", qty: 1, price: 282.48 },
      { name: "Cash", qty: 1, price: 300 },
      { name: "Change", qty: 1, price: 17.52 },
      { name: "ยอดรวม", qty: 1, price: 282.48 },
      { name: "ภาษีมูลค่าเพิ่ม", qty: 1, price: 18.48 },
      { name: "เงินทอน", qty: 1, price: 17.52 },
      { name: "Free water", qty: 1, price: 0 },
      { name: "12345", qty: 1, price: 10 },
    ]);
    expect(items.map((i) => i.name)).toEqual([
      "Pad Thai",
      "ข้าวผัดรวมมิตร",
      "Tea (change to hot)",
      "Service Set A",
      "Total Wipeout Burger",
    ]);
    expect(dropped.filter((d) => d.reason === "summary_line")).toHaveLength(9);
    expect(dropped.map((d) => d.reason)).toEqual(expect.arrayContaining(["no_price", "no_text"]));
  });

  it("keeps negative lines (a discount on one item), even if named like a summary", () => {
    const { items } = cleanScannedItems([
      { name: "Tom Yum", qty: 1, price: 300 },
      { name: "ส่วนลด", qty: 1, price: -30 },
      { name: "Discount", qty: 1, price: -15 },
    ]);
    expect(items.map((i) => i.price)).toEqual([300, -30, -15]);
  });

  it("isSummaryLine ignores amounts, percentages and punctuation", () => {
    expect(isSummaryLine("Grand Total")).toBe(true);
    expect(isSummaryLine("ค่าบริการ 10%")).toBe(true);
    expect(isSummaryLine("Service Charge (10%) :")).toBe(true);
    expect(isSummaryLine("Totally Tofu")).toBe(false);
    expect(isSummaryLine("Cash & Carry Combo")).toBe(false);
  });
});

describe("sanitizeScan", () => {
  it("reads the camelCase contract, keeps negative item prices, and normalises the discount", () => {
    const r = sanitizeScan({
      items: [
        { name: " Beef Bowl ", qty: 2, price: 318 },
        { name: "Member discount", qty: 1, price: -20 },
        { name: "", qty: 1, price: 0 },
      ],
      subtotal: 1500,
      discount: -225,
      serviceCharge: null,
      vat: null,
      vatIncluded: true,
      total: "1,275.00",
      currency: "THB",
    });
    expect(r.items).toEqual([
      { name: "Beef Bowl", qty: 2, price: 318 },
      { name: "Member discount", qty: 1, price: -20 },
    ]);
    expect([r.discount, r.vatIncluded, r.total, r.currency]).toEqual([225, true, 1275, "THB"]);
  });

  it("still accepts older snake_case fields", () => {
    const r = sanitizeScan({ items: [], service_charge: 63, vat_included: true });
    expect([r.serviceCharge, r.vatIncluded]).toEqual([63, true]);
  });
});

describe("summariseFailure", () => {
  const a = (outcome: ScanAttempt["outcome"]): ScanAttempt => ({ model: "m", status: 0, outcome, ms: 1 });
  it("reports quota only when every model was out of quota, otherwise busy", () => {
    expect(summariseFailure([a("quota"), a("quota"), a("quota")])).toBe("quota");
    expect(summariseFailure([a("quota"), a("busy"), a("busy")])).toBe("busy");
    expect(summariseFailure([a("timeout"), a("quota")])).toBe("quota");
    expect(summariseFailure([a("busy"), a("api_error")])).toBe("api_error");
    expect(summariseFailure([a("timeout")])).toBe("timeout");
    expect(summariseFailure([])).toBe("network");
  });
});

describe("JPEG orientation", () => {
  function jpeg(orientation: number | null, w = 400, h = 300, little = false): ArrayBuffer {
    const bytes: number[] = [0xff, 0xd8];
    if (orientation !== null) {
      const u16 = (n: number) => (little ? [n & 0xff, n >> 8] : [n >> 8, n & 0xff]);
      const u32 = (n: number) =>
        little ? [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, n >>> 24] : [n >>> 24, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
      const tiff = [...(little ? [0x49, 0x49] : [0x4d, 0x4d]), ...u16(42), ...u32(8), ...u16(1), ...u16(0x0112), ...u16(3), ...u32(1), ...u16(orientation), 0, 0, ...u32(0)];
      const payload = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
      bytes.push(0xff, 0xe1, (payload.length + 2) >> 8, (payload.length + 2) & 0xff, ...payload);
    }
    bytes.push(0xff, 0xc0, 0, 17, 8, h >> 8, h & 0xff, w >> 8, w & 0xff, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1);
    bytes.push(0xff, 0xd9);
    return new Uint8Array(bytes).buffer;
  }

  it("reads orientation and stored size (big and little endian)", () => {
    expect(readJpegInfo(jpeg(6))).toEqual({ orientation: 6, width: 400, height: 300 });
    expect(readJpegInfo(jpeg(3, 640, 480, true))).toEqual({ orientation: 3, width: 640, height: 480 });
    expect(readJpegInfo(jpeg(null))).toEqual({ orientation: 1, width: 400, height: 300 });
    expect(readJpegInfo(new Uint8Array([0x89, 0x50, 0x4e, 0x47]).buffer)).toBeNull();
    expect(swapsAxes(6)).toBe(true);
    expect(swapsAxes(3)).toBe(false);
  });
});

describe("PromptPay (promptpay-qr library)", () => {
  it("builds a valid dynamic payload with amount and a correct CRC", async () => {
    const p = await promptPayPayload("081-234-5678", 15050);
    expect(p).toContain("0016A000000677010111");
    expect(p).toContain("01130066812345678");
    expect(p).toContain("5406150.50");
    expect(p).toContain("010212");
    expect(p.slice(-8, -4)).toBe("6304");
    expect(p.slice(-4)).toBe(crc16(p.slice(0, -4)));
  });

  it("builds a static payload for a national ID", async () => {
    const p = await promptPayPayload("1234567890123");
    expect(p).toContain("02131234567890123");
    expect(p).toContain("010211");
    expect(p).not.toContain("5406");
    expect(p.slice(-4)).toBe(crc16(p.slice(0, -4)));
  });

  it("validates ids", () => {
    expect(isValidPromptPayId("0812345678")).toBe(true);
    expect(isValidPromptPayId("1234567890123")).toBe(true);
    expect(isValidPromptPayId("12345")).toBe(false);
  });
});

describe("friends", () => {
  const base: Friend[] = [
    { id: "a", name: "Ann", lastUsed: 100 },
    { id: "b", name: "Bee", lastUsed: 300 },
    { id: "c", name: "Cat", lastUsed: 0 },
    { id: "d", name: "Aom", lastUsed: 0 },
  ];

  it("sorts by most recently used, then name, with search", () => {
    expect(sortFriends(base).map((f) => f.id)).toEqual(["b", "a", "d", "c"]);
    expect(sortFriends(base, "a").map((f) => f.id)).toEqual(["a", "d", "c"]); // Ann (used) first, then Aom, Cat alphabetically
    expect(sortFriends(base, "  BEE ").map((f) => f.id)).toEqual(["b"]);
  });

  it("adds without duplicating names", () => {
    const r1 = addFriend(base, { name: " ann " }, "x");
    expect(r1.created).toBe(false);
    expect(r1.friend.id).toBe("a");
    const r2 = addFriend(base, { name: "Dan", emoji: "🍜" }, "x");
    expect(r2.created).toBe(true);
    expect(r2.friends).toHaveLength(5);
    expect(findByName(r2.friends, "dan")?.emoji).toBe("🍜");
  });

  it("marks usage, restores last crew and builds people with Me first", () => {
    const used = markUsed(base, ["c"], 999);
    expect(sortFriends(used)[0].id).toBe("c");
    expect(sameAsLastTime(base, ["a", "gone", "c"])).toEqual(["a", "c"]);
    const people = toPeople({ name: "" }, [base[1]]);
    expect(people.map((p) => [p.id, p.name])).toEqual([
      ["me", "Me"],
      ["b", "Bee"],
    ]);
  });
});

describe("applyScan + totalMismatch", () => {
  const doc = () => ({ ...newDoc(), people: [{ id: "me", name: "Me" }] });
  it("keeps a negative per-item discount line with its sign", () => {
    const r = applyScan(doc(), {
      items: [
        { name: "Tom Yum", qty: 1, price: 300 },
        { name: "ส่วนลด", qty: 1, price: -30 },
      ],
      subtotal: 270, serviceCharge: null, vat: null, vatIncluded: true, discount: null, total: 270, currency: "THB",
    });
    expect(r.doc.items.map((i) => [i.name, i.qty * i.price])).toEqual([
      ["Tom Yum", 30000],
      ["ส่วนลด", -3000],
    ]);
  });

  it("puts a receipt's drinks discount on the drinks it marks, when the sum fits", () => {
    const raw = sanitizeScan({
      items: [
        { name: "Singha", qty: 1, price: 300, discounted: true },
        { name: "Coke", qty: 1, price: 100, discounted: true },
        { name: "หมูสามชั้น", qty: 1, price: 250, discounted: false },
        { name: "Omelette", qty: 1, price: 150, discounted: "yes" },
      ],
      subtotal: 800, discount: 80, discountRate: "20", total: 720, currency: "THB",
    });
    expect(raw.discountRate).toBe(20);
    expect(raw.items.map((i) => !!i.discounted)).toEqual([true, true, false, false]);
    const r = applyScan(doc(), raw);
    expect(r.doc.discount.scope).toBe("selected");
    expect(r.doc.discount.itemIds.map((id) => r.doc.items.find((i) => i.id === id)!.name)).toEqual(["Singha", "Coke"]);
    expect(calculate(r.doc).total).toBe(72000);
  });

  it("keeps a discount that's exactly a percentage as that percentage", () => {
    const scan = (discount: number, discountRate: number | null = null) =>
      applyScan(doc(), {
        items: [{ name: "Set", qty: 1, price: 599 }, { name: "Tea", qty: 1, price: 401 }],
        subtotal: 1000, serviceCharge: null, vat: null, vatIncluded: true, discount, discountRate, total: 1000 - discount, currency: "THB",
      }).doc.discount;
    expect(scan(100)).toMatchObject({ type: "percent", value: 1000, scope: "all" });
    expect(scan(150, 15)).toMatchObject({ type: "percent", value: 1500 });
    // "UOB 15% up to ฿100": not 15% of ฿1,000, so it stays an amount (not "10%").
    expect(scan(100, 15)).toMatchObject({ type: "fixed", value: 10000 });
    expect(scan(123.45)).toMatchObject({ type: "fixed", value: 12345 });
  });

  it("turns VAT off when the receipt's VAT is already in the prices", () => {
    const r = applyScan(doc(), {
      items: [{ name: "Pad Thai", qty: 1, price: 600 }, { name: "Tea", qty: 2, price: 400 }],
      subtotal: 934.58, serviceCharge: null, vat: 65.42, vatIncluded: false, discount: null, total: 1000, currency: "THB",
    });
    expect(r.doc.vat.enabled).toBe(false);
    expect(calculate(r.doc).total).toBe(100000);
  });

  it("keeps the discount on everything when it can't tell which items", () => {
    const r = applyScan(doc(), {
      items: [{ name: "A", qty: 1, price: 300 }, { name: "B", qty: 1, price: 100 }],
      subtotal: 400, serviceCharge: null, vat: null, vatIncluded: true, discount: 40, total: 360, currency: "THB",
    });
    expect(r.doc.discount.scope).toBe("all");
  });

  it("flags a printed total that doesn't match beyond ฿1 of rounding", () => {
    expect(totalMismatch(127500, 127500, "THB")).toBeNull();
    expect(totalMismatch(127550, 127500, "THB")).toBeNull(); // 50 satang = rounding
    expect(totalMismatch(131400, 127500, "THB")).toBe(3900);
    expect(totalMismatch(100, null, "THB")).toBeNull();
    expect(totalMismatch(1002, 1000, "JPY")).toBe(2);
  });
});

describe("scanAddsUp (accepting a quick scan)", () => {
  const scan = (total: number | null, items = [{ name: "Pad Thai", qty: 1, price: 100 }, { name: "Tea", qty: 2, price: 100 }]) => ({
    // 200 + 10% service + 7% VAT = 235.40
    items, subtotal: 200, serviceCharge: 20, vat: 15.4, vatIncluded: false, discount: null, total, currency: "THB",
  });
  it("accepts items that add up to the printed total with service and VAT", () => expect(scanAddsUp(scan(235.4))).toBe(true));
  it("rejects a total the items don't reach", () => expect(scanAddsUp(scan(335.4))).toBe(false));
  it("accepts when no total is printed", () => expect(scanAddsUp(scan(null))).toBe(true));
  it("rejects a scan with no items", () => expect(scanAddsUp(scan(0, []))).toBe(false));
});

describe("receipt date", () => {
  const now = new Date(2026, 9, 5, 12); // 5 Oct 2026

  it("keeps a Gregorian date and converts a Buddhist-era year", () => {
    expect(receiptDate("2026-10-04", now)).toBe("2026-10-04");
    expect(receiptDate("2569-10-04", now)).toBe("2026-10-04");
    expect(receiptDate("2026-9-8", now)).toBe("2026-09-08");
  });

  it("rejects impossible, future and very old dates", () => {
    expect(receiptDate("2026-02-30", now)).toBeNull();
    expect(receiptDate("2026-10-07", now)).toBeNull(); // two days ahead
    expect(receiptDate("2026-10-06", now)).toBe("2026-10-06"); // server clock may lag Thailand
    expect(receiptDate("2019-01-01", now)).toBeNull();
    expect(receiptDate("04/10/2026", now)).toBeNull();
    expect(receiptDate(null, now)).toBeNull();
  });

  it("sanitizeScan reads it", () => {
    expect(sanitizeScan({ items: [], date: "2569-10-04" }, now).date).toBe("2026-10-04");
  });

  it("a receipt doesn't change the split's date (it stays the day the split was made)", () => {
    const scan = { items: [{ name: "Rice", qty: 1, price: 50 }], subtotal: null, serviceCharge: null, vat: null, vatIncluded: false, discount: null, total: null, currency: "THB", date: "2026-09-28" };
    const doc = { ...newDoc(), date: "2026-10-20" };
    const first = applyScan(doc, scan);
    expect(first.doc.date).toBe("2026-10-20");
    expect(first.notes.join(" ")).not.toContain("Date set");
  });
});

describe("friends' last split date", () => {
  it("is the newest bill date among the splits they're in", () => {
    const last = lastSplitDates([
      { createdAt: new Date(2026, 9, 1).toISOString(), personIds: ["me", "mint"] },
      { createdAt: new Date(2026, 8, 23).toISOString(), personIds: ["me", "mint", "ploy"] },
      { createdAt: new Date(2026, 9, 4).toISOString() }, // older entry: people unknown
    ]);
    expect(new Date(last.get("mint")!).getDate()).toBe(1);
    expect(new Date(last.get("ploy")!).getDate()).toBe(23);
    expect(last.has("boss")).toBe(false);
  });
});

describe("receipt in another currency", () => {
  const scan = { items: [{ name: "ラーメン", qty: 2, price: 1960 }], subtotal: null, serviceCharge: null, vat: null, vatIncluded: true, discount: null, total: 1960, currency: "JPY" };

  it("sets a new bill's currency, but never changes one picked by hand", () => {
    const { doc } = applyScan(newDoc(), scan);
    expect([doc.currency, doc.items[0].price, doc.receipt.total]).toEqual(["JPY", 980, 1960]);
    const picked = applyScan({ ...newDoc(), currency: "CNY" }, scan);
    expect(picked.doc.currency).toBe("CNY");
    expect(picked.notes.join(" ")).toContain("looks like JPY");
    expect(applyScan(newDoc(), { ...scan, currency: null }).doc.currency).toBe("THB");
  });
});

describe("receipt merchant name", () => {
  const scan = { items: [{ name: "Rice", qty: 1, price: 50 }], subtotal: null, serviceCharge: null, vat: null, vatIncluded: false, discount: null, total: null, currency: "THB", merchant: "Yoshinoya Chamchuree Square" };

  it("becomes the title when none was typed", () => {
    const r = applyScan(newDoc(), scan);
    expect(r.doc.title).toBe("Yoshinoya Chamchuree Square");
    expect(r.notes.join(" ")).toContain("Title set to");
  });

  it("doesn't replace a title the user typed", () => {
    expect(applyScan({ ...newDoc(), title: "Lunch with Mint" }, scan).doc.title).toBe("Lunch with Mint");
  });

  it("is cleaned up by sanitizeScan", () => {
    expect(sanitizeScan({ items: [], merchant: "  Yoshinoya \n Chamchuree  Square " }).merchant).toBe("Yoshinoya");
    expect(sanitizeScan({ items: [], merchant: "" }).merchant).toBeNull();
  });
});

describe("brandName drops the branch", () => {
  it.each([
    ["Naklaa Mookata MBK Center", "Naklaa Mookata"],
    ["SWENSEN'S-MBK", "SWENSEN'S"],
    ["After You - Siam Paragon", "After You"],
    ["Bonchon Terminal 21", "Bonchon"],
    ["Starbucks (EmQuartier)", "Starbucks"],
    ["ร้านเจ๊ไฝ สาขาสยาม", "ร้านเจ๊ไฝ"],
    ["MK Restaurants Branch Ladprao", "MK Restaurants"],
  ])("%s → %s", (raw, brand) => expect(brandName(raw)).toBe(brand));

  it.each([
    "Mo-Mo-Paradise", // hyphens inside the brand
    "Bar B Q Plaza", // "Plaza" is part of the brand
    "Café 99",
    "Siam Steak", // a place word that IS the brand stays
    "Central", // never empties the name
    "Baan Mai",
  ])("keeps %s", (name) => expect(brandName(name)).toBe(name));
});

describe("printed service charge, VAT and rounding", () => {
  it("are kept exactly as on the receipt", () => {
    const r = applyScan(
      { ...newDoc(), people: [{ id: "me", name: "Me" }] },
      {
        items: [{ name: "Set", qty: 1, price: 850.45 }],
        subtotal: 850.45,
        serviceCharge: 85,
        vat: 65,
        vatIncluded: false,
        discount: null,
        total: 1000,
        currency: "THB",
        rounding: -0.45,
      },
    );
    expect(r.doc.service).toMatchObject({ enabled: true, amount: 8500, base: 85045 });
    expect(r.doc.vat).toMatchObject({ enabled: true, amount: 6500, base: 85045 });
    expect(r.doc.receiptRounding).toEqual({ amount: -45, base: 85045 });
    expect(totalMismatch(calculate(r.doc).total, r.doc.receipt.total, "THB")).toBeNull();
  });
});
