import { scanAddsUp } from "@/lib/draft";
import { cleanScannedItems } from "@/lib/scanFilter";
import { extractJson, sanitizeScan, type ScanAttempt } from "@/lib/scanResult";
import { readImageJson } from "@/lib/server/gemini";
import { jsonError } from "@/lib/server/http";
import { rateLimit } from "@/lib/server/ratelimit";
import { getModelCooldowns } from "@/lib/server/redis";

// Time budget: ~55 s across all Gemini calls; the function may run a little
// longer than that to finish responding.
const TOTAL_MS = 55_000;
export const maxDuration = 60;

const MAX_BYTES = 4_000_000; // Vercel's request body limit is ~4.5 MB
const TYPES = ["image/jpeg", "image/png", "image/webp"];

const PROMPT = `Read the receipt in this photo and return its contents as JSON. The receipt may be in Thai, English or both.

ITEMS — every purchased line:
- name: exactly as printed, character for character. Keep Thai names in Thai script. Never translate, transliterate, correct spelling or expand abbreviations.
- qty: the printed quantity (1 if none).
- price: the LINE price printed on that line (qty × unit price), not the unit price after "@".
- A discount that applies to ONE item (printed directly under that item, e.g. "ส่วนลด -20" under a dish) is its own item with a NEGATIVE price, named as printed.
- A discount on the WHOLE bill is NOT an item: bank/card/member promotions and discount lines printed after the item list or near the subtotal (e.g. "UOB 15%/450  225.00-", "Member 10%", "ส่วนลดท้ายบิล") go in the discount field.
- Skip lines without their own price (set components, modifiers, notes) and lines priced 0.00.
- Never invent or guess text. If part of a name is unreadable, copy only the readable part; if a whole line is unreadable, skip it.
- Read only the receipt paper; ignore bottles, packaging, menus, screens and other papers in the photo.

NEVER put these in items — they have their own fields:
subtotal, total, VAT/tax, service charge, cash, change, payment/card, rounding, points/member lines.

FIELDS (plain numbers: no currency symbols, no thousands separators; null when not printed):
- subtotal: printed subtotal before receipt-wide discount, service and VAT (Sub Total / ยอดรวมย่อย / รวมเงิน).
- discount: a discount on the whole bill, as a positive number (e.g. "UOB 15%  225.00-", "Discount", "ส่วนลด" under the subtotal).
- discountRate: the percentage printed on that discount line (e.g. "Member 10%" → 10, "UOB 15%/450" → 15); null if no percentage is printed.
- items[].discounted: true only for the items that bill-wide discount covers, when the receipt shows it (items marked with *, #, D or a promo code, items listed under the promotion, or a discount line naming them, e.g. "Drinks 20%"). false for every item when the discount covers the whole bill, when there is no discount, or when the receipt doesn't say which items it covers. Never guess.
- serviceCharge: service charge amount (Service Charge / Svc. / ค่าบริการ / เซอร์วิสชาร์จ).
- serviceRate: the percentage printed on the service charge line (e.g. "Service Charge 10%" → 10); null if none is printed.
- vat: the VAT amount printed (VAT / Tax / ภาษีมูลค่าเพิ่ม / ภาษี), whether it is added on top or already included in the prices.
- vatRate: the percentage printed on the VAT line (e.g. "VAT 7%" → 7); null if none is printed.
- vatIncluded: true when the prices already include VAT: the receipt says so ("VAT incl.", "VAT INCLUDED", "รวมภาษีมูลค่าเพิ่มแล้ว", "ราคารวม VAT", "税込", "内税", "内消費税", "GST incl."), or it splits the total into a before-VAT amount and VAT ("Vatable", "Before VAT", "มูลค่าก่อนภาษี", "มูลค่าสินค้า") that add up to the same total as the items; false when VAT is added on top of the items.
- rounding: a rounding adjustment line if printed ("Rounding", "Round adj.", "ปัดเศษ"), signed (e.g. -0.45 or 0.55); null if none.
- total: the final amount paid.
- currency: ISO 4217 code of the prices. A printed code (JPY, USD, HKD) wins, then the symbol together with where the shop is: its address, phone code, tax wording and language. Thai receipt, ฿ or บาท → THB. ¥ / 円 with Japanese text or address → JPY; ¥ / 元 in mainland China → CNY. $ alone: the shop's country decides (US → USD, Hong Kong → HKD, Taiwan / NT$ → TWD, Singapore → SGD, Australia → AUD, New Zealand → NZD, Canada → CAD). ₩ / 원 → KRW, RM → MYR, Rp → IDR, ₱ → PHP, ₫ / đ → VND, ₭ → LAK, ₹ → INR. When a second currency is printed only as a conversion or card payment, use the one the items are priced in. null if you can't tell.
- merchant: the shop or restaurant's BRAND name printed at the top, as printed, Thai or English. Leave out the branch, mall, area or location ("Naklaa Mookata MBK Center" → "Naklaa Mookata", "SWENSEN'S-MBK" → "SWENSEN'S", "Yoshinoya Chamchuree Square" → "Yoshinoya", "ร้านเจ๊ไฝ สาขาสยาม" → "ร้านเจ๊ไฝ"). Not the company's legal name (CO.,LTD / บริษัท) unless that's all there is. null if none.
- date: the date printed on the receipt as YYYY-MM-DD (Gregorian). Thai receipts often print the Buddhist year (พ.ศ.): 2569 or "69" means 2026 — convert it. Thai receipts put the day before the month (05/10/26 = 5 October). null if no date is printed.
If the photo is not a receipt, return an empty items array.`;

const nullableNumber = { type: ["number", "null"] };

// Strict JSON Schema matching the applyScan contract.
const JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          name: { type: "string", description: "Exactly as printed, original language" },
          qty: { type: "integer", minimum: 1 },
          price: { type: "number", description: "Line price; negative for a discount on one item" },
          discounted: { type: "boolean", description: "Covered by the bill-wide discount, as the receipt shows" },
        },
        required: ["name", "qty", "price", "discounted"],
      },
    },
    subtotal: nullableNumber,
    discount: nullableNumber,
    discountRate: { type: ["number", "null"], description: "Percentage printed on the discount line" },
    serviceCharge: nullableNumber,
    serviceRate: { type: ["number", "null"], description: "Percentage printed on the service charge line" },
    vat: nullableNumber,
    vatRate: { type: ["number", "null"], description: "Percentage printed on the VAT line" },
    vatIncluded: { type: "boolean" },
    total: nullableNumber,
    currency: { type: ["string", "null"] },
    date: { type: ["string", "null"], description: "YYYY-MM-DD, Gregorian year" },
    merchant: { type: ["string", "null"], description: "Shop or restaurant name" },
    rounding: { type: ["number", "null"], description: "Printed rounding adjustment, signed" },
  },
  required: ["items", "subtotal", "discount", "discountRate", "serviceCharge", "serviceRate", "vat", "vatRate", "vatIncluded", "total", "currency", "date", "merchant", "rounding"],
};

// Older OpenAPI-style schema, used only if a model rejects the request above.
const LEGACY_SCHEMA = {
  type: "OBJECT",
  properties: {
    items: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: { name: { type: "STRING" }, qty: { type: "INTEGER" }, price: { type: "NUMBER" }, discounted: { type: "BOOLEAN" } },
        required: ["name", "qty", "price"],
      },
    },
    subtotal: { type: "NUMBER", nullable: true },
    discount: { type: "NUMBER", nullable: true },
    discountRate: { type: "NUMBER", nullable: true },
    serviceCharge: { type: "NUMBER", nullable: true },
    serviceRate: { type: "NUMBER", nullable: true },
    vat: { type: "NUMBER", nullable: true },
    vatRate: { type: "NUMBER", nullable: true },
    vatIncluded: { type: "BOOLEAN" },
    total: { type: "NUMBER", nullable: true },
    currency: { type: "STRING", nullable: true },
    date: { type: "STRING", nullable: true },
    merchant: { type: "STRING", nullable: true },
    rounding: { type: "NUMBER", nullable: true },
  },
  required: ["items", "vatIncluded"],
};

type Reason = "not_configured" | ScanAttempt["outcome"];

const MESSAGES: Record<Exclude<Reason, "ok">, string> = {
  not_configured: "Receipt scanning isn't set up (GEMINI_API_KEY missing).",
  quota: "The free scanning quota is used up for now.",
  busy: "The scanning service is busy right now.",
  timeout: "The scanning service took too long.",
  network: "Couldn't reach the scanning service.",
  api_error: "The scanner couldn't read this photo.",
  bad_output: "Couldn't read the scan result.",
};

/** Garbled output is no use; finding no items might be that model misreading the photo. */
function judgeScan(text: string): "good" | "weak" | "bad" {
  try {
    return cleanScannedItems(sanitizeScan(extractJson(text)).items).items.length > 0 ? "good" : "weak";
  } catch {
    return "bad";
  }
}

function log(entry: Record<string, unknown>) {
  console.info(JSON.stringify({ evt: "scan", ...entry }));
}

/** Called when the camera opens: starts this function and its Redis connection before the photo arrives. */
export async function GET() {
  await getModelCooldowns(["wake"]);
  return new Response(null, { status: 204 });
}

export async function POST(req: Request) {
  const started = Date.now();
  const limited = await rateLimit(req, "scan");
  if (limited) return limited;

  const key = process.env.GEMINI_API_KEY;
  if (!key) {
    log({ reason: "not_configured" });
    return jsonError(503, "not_configured", MESSAGES.not_configured, { reason: "not_configured", attempts: [] });
  }

  let file: File | null = null;
  try {
    const f = (await req.formData()).get("image");
    file = f instanceof File ? f : null;
  } catch {
    /* handled below */
  }
  if (!file) return jsonError(400, "bad_request", "No image was uploaded.");
  if (!TYPES.includes(file.type)) return jsonError(415, "bad_type", "Please upload a JPEG, PNG or WebP image.");
  if (file.size > MAX_BYTES) return jsonError(413, "too_large", "That image is too large (max 4 MB).");
  const data = Buffer.from(await file.arrayBuffer()).toString("base64");

  const r = await readImageJson({
    evt: "scan",
    prompt: PROMPT,
    schema: JSON_SCHEMA,
    legacySchema: LEGACY_SCHEMA,
    mime: file.type,
    data,
    totalMs: TOTAL_MS - (Date.now() - started),
    // The Flash-Lites race the best model; an answer of theirs is taken only if the numbers add up.
    fastFirst: true,
    judge: judgeScan,
    accept: (text) => {
      try {
        return scanAddsUp(sanitizeScan(extractJson(text)));
      } catch {
        return false;
      }
    },
  });
  const { attempts } = r;
  const tried = attempts.map((a) => `${a.model}:${a.status || a.outcome}`);
  if (!r.ok) {
    const reason = r.reason;
    log({ engine: "none", reason, tried, ms: Date.now() - started });
    if (reason === "not_configured") {
      return jsonError(503, "not_configured", MESSAGES.not_configured, { reason, attempts });
    }
    return jsonError(reason === "quota" ? 429 : 502, reason === "quota" ? "quota" : "scan_failed", MESSAGES[reason], {
      reason,
      attempts,
    });
  }

  try {
    const result = sanitizeScan(extractJson(r.text));
    log({ engine: "gemini", model: r.model, tried, ms: Date.now() - started, items: result.items.length });
    return Response.json({ ...result, model: r.model, attempts });
  } catch {
    attempts[attempts.length - 1].outcome = "bad_output";
    log({ engine: "none", reason: "bad_output", tried, ms: Date.now() - started });
    return jsonError(502, "scan_failed", MESSAGES.bad_output, { reason: "bad_output", attempts });
  }
}
