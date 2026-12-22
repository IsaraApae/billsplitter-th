import { z } from "zod";
import { CURRENCIES } from "./money";
import { PERSON_COLORS, type SplitDoc } from "./types";

const id = z.string().min(1).max(40).regex(/^[\w-]+$/);
// "é" can arrive as e + a separate accent: store it as the one letter, for the fonts and name matching.
const nfc = (s: string) => s.normalize("NFC");
const name = z.string().trim().min(1).max(80).transform(nfc);
const money = z.number().int().min(0).max(1_000_000_000_00);
const bp = z.number().int().min(0).max(10000);

/** A stored receipt photo: a Vercel Blob URL under receipts/, or a local-dev key. */
export const RECEIPT_PHOTO_RE =
  /^(https:\/\/[a-z0-9-]+\.public\.blob\.vercel-storage\.com\/(receipts|slips)\/[\w.-]+|dev:[rs]-[0-9a-f]{16})$/i;

/** Every amount of a bill: a bill in another currency keeps them twice, in baht and as entered (`fx.original`). */
const amounts = {
  items: z
    .array(
      z.object({
        id,
        name,
        qty: z.number().int().min(1).max(999),
        price: z.number().int().min(-1_000_000_000_00).max(1_000_000_000_00), // negative = discount on one item
        assigned: z.array(id).max(50),
        shares: z.record(id, z.number().int().min(1).max(999)).optional(),
      }),
    )
    .min(1)
    .max(300),
  discount: z.object({
    enabled: z.boolean(),
    type: z.enum(["percent", "fixed"]),
    value: money,
    scope: z.enum(["all", "selected"]),
    itemIds: z.array(id).max(300),
  }),
  service: z.object({ enabled: z.boolean(), rateBp: bp, amount: money.optional(), base: z.number().int().optional() }),
  vat: z.object({ enabled: z.boolean(), rateBp: bp, amount: money.optional(), base: z.number().int().optional() }),
  receiptRounding: z.object({ amount: z.number().int().min(-1_000_000).max(1_000_000), base: z.number().int() }).optional(),
  receipt: z.object({ subtotal: money.nullable(), total: money.nullable() }),
  prepaid: z
    .array(z.object({ personId: id, amount: money, promptpay: z.string().regex(/^\d{0,15}$/).optional() }))
    .max(50)
    .optional(),
  forEveryone: money.optional(),
};

const rate = z.object({
  currency: z.enum(CURRENCIES),
  rate: z.number().positive().max(100_000),
  mode: z.enum(["now", "average", "own"]),
  date: z.iso.date(),
  from: z.iso.date().optional(),
});

const splitId = z.string().regex(/^[\w-]{16}$/);

/** What the organiser can change about a trip (any part of it); `add` puts more bills in (anyone with the link, their own bills). */
export const tripPatchSchema = z
  .object({
    title: z.string().trim().min(1).max(80).transform(nfc),
    bills: z.array(splitId).max(100),
    add: z.array(splitId).max(100),
    rates: z.partialRecord(z.enum(CURRENCIES), rate),
    paid: z
      .array(z.object({ from: id, to: id, amount: money, at: z.iso.datetime(), done: z.boolean().optional() }))
      .max(500),
    settled: z.array(splitId).max(100),
  })
  .partial();

export const splitDocSchema = z
  .object({
    v: z.literal(1),
    title: z.string().trim().max(80).default("").transform(nfc),
    createdAt: z.iso.datetime(),
    date: z.iso.date().optional(),
    currency: z.enum(CURRENCIES),
    fx: rate.extend({ original: z.object(amounts).optional() }).optional(),
    ...amounts,
    mode: z.enum(["equal", "itemized", "people"]),
    people: z
      .array(
        z.object({
          id,
          name,
          emoji: z.string().max(16).optional(),
          color: z.enum(PERSON_COLORS).optional(),
        }),
      )
      .min(1)
      .max(50),
    payment: z.object({
      promptpay: z.string().regex(/^\d{0,15}$/).default(""),
      note: z.string().max(300).default(""),
      qrMode: z.enum(["none", "upload", "generate"]).optional(),
      ownerId: z.string().regex(/^[\w-]{16}$/).optional(),
      custom: z.boolean().optional(),
    }),
    roundUp: z.boolean().optional(),
    paidBy: z
      .object({
        personId: id,
        promptpay: z.string().regex(/^\d{0,15}$/).optional(),
        qrMode: z.enum(["upload", "generate"]).optional(),
        ownerId: z.string().regex(/^[\w-]{16}$/).optional(),
      })
      .optional(),
    forEveryoneSame: z.boolean().optional(),
    settle: z.enum(["organiser", "direct"]).optional(),
    leftoverToFriends: z.boolean().optional(),
    photo: z.string().max(300).regex(RECEIPT_PHOTO_RE).optional(),
  })
  .superRefine((doc, ctx) => {
    const ids = new Set(doc.people.map((p) => p.id));
    if (ids.size !== doc.people.length) ctx.addIssue({ code: "custom", message: "Duplicate person id" });
    if (doc.discount.type === "percent" && doc.discount.value > 10000)
      ctx.addIssue({ code: "custom", message: "Discount over 100%" });
    if (doc.mode !== "equal") {
      for (const it of doc.items) {
        if (!it.assigned.some((a) => ids.has(a)))
          ctx.addIssue({ code: "custom", message: `Item "${it.name}" is not assigned to anyone` });
      }
    }
  });

/** Validates and normalises a split (drops dangling person references). */
export function parseSplitDoc(input: unknown): { ok: true; doc: SplitDoc } | { ok: false; error: string } {
  const r = splitDocSchema.safeParse(input);
  if (!r.success) {
    const first = r.error.issues[0];
    return { ok: false, error: `${first.path.join(".") || "split"}: ${first.message}` };
  }
  const doc = r.data as SplitDoc;
  const ids = new Set(doc.people.map((p) => p.id));
  const itemIds = new Set(doc.items.map((i) => i.id));
  doc.items = doc.items.map((it) => {
    const assigned = [...new Set(it.assigned)].filter((a) => ids.has(a));
    const shares = it.shares && Object.fromEntries(Object.entries(it.shares).filter(([pid, n]) => assigned.includes(pid) && n > 1));
    // Only keep shares that make a difference (missing = 1).
    return shares && Object.keys(shares).length > 0 ? { ...it, assigned, shares } : { ...it, assigned, shares: undefined };
  });
  doc.discount.itemIds = doc.discount.itemIds.filter((i) => itemIds.has(i));
  if (doc.prepaid) doc.prepaid = doc.prepaid.filter((p) => ids.has(p.personId) && p.amount > 0);
  if (doc.paidBy && (!ids.has(doc.paidBy.personId) || doc.paidBy.personId === "me")) doc.paidBy = undefined;
  return { ok: true, doc };
}
