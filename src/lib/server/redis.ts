import "server-only";
import { Redis } from "@upstash/redis";
import type { RedisClientType } from "redis";
import { after } from "next/server";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { billDay } from "../draft";
import { oweLines, type PayLine } from "../owed";
import { paymentKeys } from "../settle";
import type { Trip } from "../trip";
import type { SplitDoc } from "../types";

// Two supported backends:
// - Upstash (REST): KV_REST_API_* from the Marketplace integration, or UPSTASH_REDIS_REST_*.
// - Any Redis over TCP (e.g. Redis Cloud from the Marketplace): REDIS_URL.
const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const tcpUrl = process.env.REDIS_URL;

/** Upstash REST client (also used by the Upstash rate limiter), or null. */
export const redis: Redis | null = url && token ? new Redis({ url, token, enableAutoPipelining: true }) : null;

export const TTL_SECONDS = 60 * 60 * 24 * 90; // 90 days, refreshed on every write

/** The few storage operations the app needs. */
interface Kv {
  get<T>(key: string): Promise<T | null>;
  set(key: string, value: unknown, opts: { ex: number; nx?: boolean }): Promise<boolean>;
  hkeys(key: string): Promise<string[]>;
  hgetall(key: string): Promise<Record<string, string>>;
  hset(key: string, field: string, value: string): Promise<void>;
  /** Adds `by` to an integer field (0 if missing) and returns the new value, atomically. */
  hincrby(key: string, field: string, by: number): Promise<number>;
  hdel(key: string, ...fields: string[]): Promise<void>;
  expire(key: string, seconds: number): Promise<void>;
  del(key: string): Promise<void>;
}

function upstashKv(r: Redis): Kv {
  return {
    get: (k) => r.get(k),
    set: async (k, v, o) => (await (o.nx ? r.set(k, v, { ex: o.ex, nx: true }) : r.set(k, v, { ex: o.ex }))) !== null,
    hkeys: (k) => r.hkeys(k),
    // Upstash decodes values that look like JSON (numbers, and the slip lists), so turn
    // them back into the strings that were stored. (String() would give "[object Object]".)
    hgetall: async (k) =>
      Object.fromEntries(
        Object.entries((await r.hgetall<Record<string, unknown>>(k)) ?? {}).map(([f, v]) => [f, typeof v === "string" ? v : JSON.stringify(v)]),
      ),
    hset: async (k, f, v) => void (await r.hset(k, { [f]: v })),
    hincrby: (k, f, by) => r.hincrby(k, f, by),
    hdel: async (k, ...f) => void (f.length && (await r.hdel(k, ...f))),
    expire: async (k, s) => void (await r.expire(k, s)),
    del: async (k) => void (await r.del(k)),
  };
}

type TcpClient = RedisClientType;
let tcpClient: Promise<TcpClient> | null = null;

/**
 * One connection per warm serverless instance, reconnecting after failures. The TCP client is a
 * large library, so it's only loaded when this backend is in use: with Upstash, a cold start would
 * otherwise read it all in before answering the first visitor.
 * While Redis can't be reached, requests fail quickly instead of waiting on it: a first connect
 * gives up after two retries (the next request tries again), and commands sent while the client
 * is reconnecting are rejected rather than queued.
 */
function tcp(): Promise<TcpClient> {
  if (!tcpClient) {
    tcpClient = import("redis")
      .then(({ createClient }) => {
        let ready = false;
        const client: TcpClient = createClient({
          url: tcpUrl,
          disableOfflineQueue: true,
          socket: {
            connectTimeout: 3000,
            reconnectStrategy: (n, cause) => (!ready && n >= 2 ? cause : Math.min(n * 200, 2000)),
          },
        });
        client.on("error", (e) => console.error("Redis error", e?.message ?? e));
        return client.connect().then(() => {
          ready = true;
          return client;
        });
      })
      .catch((e) => {
        tcpClient = null;
        throw e;
      });
  }
  return tcpClient;
}

function tcpKv(): Kv {
  return {
    get: async <T,>(k: string) => {
      const v = await (await tcp()).get(k);
      return v === null ? null : (JSON.parse(v) as T);
    },
    set: async (k, v, o) =>
      (await (await tcp()).set(k, JSON.stringify(v), {
        expiration: { type: "EX", value: o.ex },
        ...(o.nx ? { condition: "NX" as const } : {}),
      })) !== null,
    hkeys: async (k) => (await tcp()).hKeys(k),
    hgetall: async (k) => ({ ...(await (await tcp()).hGetAll(k)) }),
    hset: async (k, f, v) => void (await (await tcp()).hSet(k, f, v)),
    hincrby: async (k, f, by) => (await tcp()).hIncrBy(k, f, by),
    hdel: async (k, ...f) => void (f.length && (await (await tcp()).hDel(k, f))),
    expire: async (k, s) => void (await (await tcp()).expire(k, s)),
    del: async (k) => void (await (await tcp()).del(k)),
  };
}

/**
 * Fixed-window counter for rate limiting on a TCP Redis (Upstash uses its own
 * limiter). Returns the hit count in the current window, or null if unavailable.
 */
export async function countHit(key: string, windowSec: number): Promise<number | null> {
  if (!tcpUrl || redis) return null;
  const c = await tcp();
  const k = `rl:${key}:${Math.floor(Date.now() / 1000 / windowSec)}`;
  const [n] = await c.multi().incr(k).expire(k, windowSec + 1).exec();
  return Number(n);
}

/** Dev-only in-memory store so the whole flow works locally without Redis. */
function memoryKv(): Kv {
  const g = globalThis as unknown as { __bsMem?: Map<string, unknown> };
  const m = (g.__bsMem ??= new Map<string, unknown>());
  const hash = (k: string) => {
    let h = m.get(k) as Map<string, string> | undefined;
    if (!h) m.set(k, (h = new Map()));
    return h;
  };
  return {
    get: async <T,>(k: string) => (m.has(k) ? (structuredClone(m.get(k)) as T) : null),
    set: async (k, v, o) => {
      if (o.nx && m.has(k)) return false;
      m.set(k, structuredClone(v));
      return true;
    },
    hkeys: async (k) => [...hash(k).keys()],
    hgetall: async (k) => Object.fromEntries(hash(k)),
    hset: async (k, f, v) => void hash(k).set(f, v),
    hincrby: async (k, f, by) => {
      const n = (Number(hash(k).get(f)) || 0) + by;
      hash(k).set(f, String(n));
      return n;
    },
    hdel: async (k, ...f) => f.forEach((x) => hash(k).delete(x)),
    expire: async () => {},
    del: async (k) => void m.delete(k),
  };
}

const kv: Kv | null = redis
  ? upstashKv(redis)
  : tcpUrl
    ? tcpKv()
    : process.env.NODE_ENV !== "production"
      ? memoryKv()
      : null;

export const storageReady = kv !== null;

export class StorageNotConfiguredError extends Error {
  constructor() {
    super("Storage is not configured (set REDIS_URL, or KV_REST_API_URL + KV_REST_API_TOKEN).");
  }
}

function db(): Kv {
  if (!kv) throw new StorageNotConfiguredError();
  return kv;
}

const docKey = (id: string) => `split:${id}`;
const paidKey = (id: string) => `split:${id}:paid`;
/** People who paid part of their amount: personId → amount paid so far (minor units). */
const partKey = (id: string) => `split:${id}:part`;

interface StoredSplit {
  doc: SplitDoc;
  editHash: string;
  updatedAt: string;
  /**
   * When the split was first shared (saved here), so when friends could first get its link.
   * doc.createdAt is when its draft was started on the phone, which can be days earlier.
   * Absent on splits shared before this was kept.
   */
  sharedAt?: string;
}

export const newId = () => randomBytes(12).toString("base64url"); // 96 bits, 16 chars
export const newToken = () => randomBytes(32).toString("base64url");
const hash = (s: string) => createHash("sha256").update(s).digest("hex");

export function isValidId(id: string): boolean {
  return /^[\w-]{16}$/.test(id);
}

export async function createSplit(doc: SplitDoc): Promise<{ id: string; token: string }> {
  const token = newToken();
  for (let attempt = 0; attempt < 3; attempt++) {
    const id = newId();
    const now = new Date().toISOString();
    const stored: StoredSplit = { doc, editHash: hash(token), updatedAt: now, sharedAt: now };
    if (await db().set(docKey(id), stored, { ex: TTL_SECONDS, nx: true })) {
      await linkPhoto(id, doc);
      return { id, token };
    }
  }
  throw new Error("Could not allocate an id");
}

export async function getSplit(id: string): Promise<{ doc: SplitDoc; updatedAt: string } | null> {
  const s = await db().get<StoredSplit>(docKey(id));
  if (!s) return null;
  // Also covers photos on splits saved before photos were linked. Once the response has gone, so
  // opening a bill (or its link preview) doesn't wait for this write.
  if (s.doc.photo) after(() => linkPhoto(id, s.doc).catch(() => {}));
  return { doc: s.doc, updatedAt: s.updatedAt };
}

/** Who's paid in full, and when each was ticked (ms; the value stored with the tick). */
export async function getPaid(id: string): Promise<Record<string, number>> {
  const raw = (await db().hgetall(paidKey(id))) ?? {};
  return Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, Number(v) || 0]));
}

export type UpdateResult = "ok" | "not_found" | "forbidden";

function tokenMatches(token: string, editHash: string): boolean {
  const a = Buffer.from(hash(token));
  const b = Buffer.from(editHash);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * A bill's second edit token, for the phone that made it: worked out from that phone's private id, so it can be given again
 * when the browser erased the first one. Nothing extra is stored.
 */
const makerToken = (owner: string, id: string) => createHmac("sha256", owner).update(`edit:${id}`).digest("base64url");

/** Whether this token may edit the bill: the one given when it was made, or its maker's. */
async function mayEdit(id: string, s: StoredSplit, token: string): Promise<boolean> {
  if (tokenMatches(token, s.editHash)) return true;
  const owner = await db().get<string>(splitOwnerKey(id));
  return !!owner && tokenMatches(token, hash(makerToken(owner, id)));
}

/** Edit tokens for the bills among `ids` that this phone made (it proved that with each one's first token, see claimSplits). */
export async function makerTokens(owner: string, ids: string[]): Promise<Record<string, string>> {
  const owners = await Promise.all(ids.map((id) => db().get<string>(splitOwnerKey(id))));
  return Object.fromEntries(ids.filter((_, i) => owners[i] === owner).map((id) => [id, makerToken(owner, id)]));
}

export async function updateSplit(id: string, token: string, doc: SplitDoc): Promise<UpdateResult> {
  const s = await db().get<StoredSplit>(docKey(id));
  if (!s) return "not_found";
  if (!(await mayEdit(id, s, token))) return "forbidden";
  // Keep the original creation date and share time.
  const next: StoredSplit = {
    doc: { ...doc, createdAt: s.doc.createdAt },
    editHash: s.editHash,
    updatedAt: new Date().toISOString(),
    ...(s.sharedAt ? { sharedAt: s.sharedAt } : {}),
  };
  const removed = s.doc.people.map((p) => p.id).filter((pid) => !doc.people.some((p) => p.id === pid));
  await Promise.all([
    db().set(docKey(id), next, { ex: TTL_SECONDS }),
    db().hdel(paidKey(id), ...removed),
    db().hdel(partKey(id), ...removed),
    db().expire(paidKey(id), TTL_SECONDS),
    db().expire(partKey(id), TTL_SECONDS),
    linkPhoto(id, next.doc),
  ]);
  return "ok";
}

// ---- Owner profile (the creator's device) — holds the uploaded PromptPay QR --

const ownerKey = (id: string) => `owner:${id}`;
const OWNER_TTL = 60 * 60 * 24 * 400; // refreshed whenever the owner shares a split

export interface OwnerRecord {
  editHash: string;
  qrUrl: string | null; // Vercel Blob URL (or "dev:<key>" locally)
  version: number; // bumps on every change, used to bust image caches
}

export const isValidOwnerId = isValidId;

export async function getOwner(id: string): Promise<OwnerRecord | null> {
  return isValidOwnerId(id) ? db().get<OwnerRecord>(ownerKey(id)) : null;
}

/** Returns the record if `token` owns it, "forbidden" if not, null if it doesn't exist. */
export async function getOwnerForWrite(id: string, token: string): Promise<OwnerRecord | "forbidden" | null> {
  const o = await getOwner(id);
  if (!o) return null;
  const a = Buffer.from(hash(token));
  const b = Buffer.from(o.editHash);
  return a.length === b.length && timingSafeEqual(a, b) ? o : "forbidden";
}

export async function createOwner(): Promise<{ id: string; token: string }> {
  const token = newToken();
  for (let attempt = 0; attempt < 3; attempt++) {
    const id = newId();
    const rec: OwnerRecord = { editHash: hash(token), qrUrl: null, version: 0 };
    if (await db().set(ownerKey(id), rec, { ex: OWNER_TTL, nx: true })) return { id, token };
  }
  throw new Error("Could not allocate an owner id");
}

export async function saveOwner(id: string, rec: OwnerRecord): Promise<void> {
  await db().set(ownerKey(id), rec, { ex: OWNER_TTL });
}

export async function touchOwner(id: string): Promise<void> {
  if (isValidOwnerId(id)) await db().expire(ownerKey(id), OWNER_TTL);
}

// Dev-only image storage when Vercel Blob isn't configured.
export async function devImagePut(key: string, dataUrl: string) {
  await db().set(`devimg:${key}`, dataUrl, { ex: OWNER_TTL });
}
export async function devImageGet(key: string) {
  return db().get<string>(`devimg:${key}`);
}
export async function devImageDel(key: string) {
  await db().del(`devimg:${key}`);
}

/** Part-payments so far: personId → amount paid (minor units). */
export async function getPartial(id: string): Promise<Record<string, number>> {
  const raw = await db().hgetall(partKey(id));
  return Object.fromEntries(
    Object.entries(raw)
      .map(([pid, v]) => [pid, Math.round(Number(v))] as const)
      .filter(([, n]) => Number.isFinite(n) && n > 0),
  );
}

/** Paid in full (the big tick), part of it (the small tick), or not yet. */
export type Payment = { kind: "full" } | { kind: "part"; amount: number } | { kind: "none" };

export interface PaidState {
  paid: string[];
  partial: Record<string, number>;
  /** when each payment in `paid` was ticked (ms since 1970) */
  paidAt?: Record<string, number>;
}

/** Current payments of a split's people, or transfers when settling directly (ignoring ones no longer in it). */
export async function getPaidState(id: string, doc: SplitDoc): Promise<PaidState> {
  return paidStateOf(doc, await getPayments(id));
}

/** A split's payments as stored. Needs no split, so it can be read alongside it rather than after it. */
export async function getPayments(id: string): Promise<PaidState> {
  const [paidAt, partial] = await Promise.all([getPaid(id), getPartial(id)]);
  return { paid: Object.keys(paidAt), partial, paidAt };
}

/** The payments of people (or transfers) still in the split. */
export function paidStateOf(doc: SplitDoc, { paid, partial, paidAt = {} }: PaidState): PaidState {
  const ids = paymentKeys(doc);
  return {
    paid: paid.filter((p) => ids.has(p)),
    paidAt: Object.fromEntries(Object.entries(paidAt).filter(([p, t]) => ids.has(p) && t > 0)),
    partial: Object.fromEntries(Object.entries(partial).filter(([p]) => ids.has(p) && !paid.includes(p))),
  };
}

/** Writes one person's payment; no token check (callers check ownership). */
async function writePayment(id: string, doc: SplitDoc, personId: string, payment: Payment): Promise<void> {
  if (payment.kind === "full") {
    // Keep the time they were first ticked paid. Saving them as paid again (ticking twice)
    // mustn't move it later, or "Who pays fastest" makes them look slower than they were.
    const already = (await getPaid(id))[personId];
    await Promise.all([already ? null : db().hset(paidKey(id), personId, String(Date.now())), db().hdel(partKey(id), personId)]);
  } else if (payment.kind === "part") {
    await Promise.all([db().hdel(paidKey(id), personId), db().hset(partKey(id), personId, String(payment.amount))]);
  } else {
    await Promise.all([db().hdel(paidKey(id), personId), db().hdel(partKey(id), personId)]);
  }
  await Promise.all([
    db().expire(paidKey(id), TTL_SECONDS),
    db().expire(partKey(id), TTL_SECONDS),
    db().expire(docKey(id), TTL_SECONDS),
    linkPhoto(id, doc),
  ]);
}

/** Only the creator (edit token) can record who has paid, and how much. */
export async function setPayment(
  id: string,
  personId: string,
  payment: Payment,
  token: string | null,
): Promise<PaidState | "not_found" | "forbidden"> {
  const s = await db().get<StoredSplit>(docKey(id));
  if (!s || !paymentKeys(s.doc).has(personId)) return "not_found";
  if (!(token && (await mayEdit(id, s, token)))) return "forbidden";
  await writePayment(id, s.doc, personId, payment);
  return getPaidState(id, s.doc);
}

// ---- Slips: friends' transfer slips that ticked them as paid ----------------

const slipsKey = (id: string) => `split:${id}:slips`;
const slipRefKey = (ref: string) => `slipref:${ref}`;
const SLIP_REF_TTL = 60 * 60 * 24 * 400;

export interface SlipRecord {
  /** who it ticked (a person id, or a transfer key) */
  personId?: string;
  /** stored picture (see /api/receipt) */
  photo: string;
  /** minor units */
  amount: number;
  date: string;
  reference: string;
  /** whether the receiver could be matched to the organiser */
  receiver: "match" | "unknown";
  senderName: string | null;
  /** when it was recorded here */
  at: string;
  /**
   * When the money was sent, from the date and time printed on it (ISO): null when it shows no
   * time; absent on slips kept before their time was read.
   */
  paidAt?: string | null;
}

/**
 * Claims a slip's reference so the same transfer can't tick anyone twice.
 * Returns false if it was already used.
 */
export async function claimSlipReference(reference: string, owner: string): Promise<boolean> {
  return db().set(slipRefKey(reference), owner, { ex: SLIP_REF_TTL, nx: true });
}

/** Each slip is its own field (`slip|<reference>`), so two slips arriving together both stay. */
export async function addSlip(id: string, personId: string, slip: SlipRecord): Promise<void> {
  await db().hset(slipsKey(id), `slip|${slip.reference}`, JSON.stringify({ ...slip, personId }));
  await db().expire(slipsKey(id), TTL_SECONDS);
}

/** Slips per person, oldest first, the last 10 each (organiser-only data: they show bank names). */
export async function getSlips(id: string): Promise<Record<string, SlipRecord[]>> {
  const raw = await db().hgetall(slipsKey(id));
  const out: Record<string, SlipRecord[]> = {};
  for (const [field, v] of Object.entries(raw)) {
    try {
      const parsed = JSON.parse(v) as unknown;
      if (field.startsWith("slip|")) {
        const slip = parsed as SlipRecord;
        if (slip?.personId) (out[slip.personId] ??= []).push(slip);
      } else if (Array.isArray(parsed)) {
        // Older bills: one field per person holding their list.
        (out[field] ??= []).push(...(parsed as SlipRecord[]));
      }
    } catch {
      /* ignore a bad record */
    }
  }
  for (const pid of Object.keys(out)) out[pid] = out[pid].sort((a, b) => a.at.localeCompare(b.at)).slice(-10);
  return out;
}

/** Who has a slip on this split (person ids or transfer keys): only that, none of what the slips show. */
export async function slipRefs(id: string): Promise<string[]> {
  return Object.keys(await getSlips(id));
}

/** True if `token` is this split's edit token. */
export async function canEditSplit(id: string, token: string | null): Promise<boolean> {
  const s = await db().get<StoredSplit>(docKey(id));
  return !!(s && token && (await mayEdit(id, s, token)));
}

/**
 * Adds a checked slip's money to what this person has paid on a split — no edit token, so only
 * after a slip has been checked. The addition is atomic, so two slips sent at the same time
 * both count. Gives the big tick once they've paid `owed` in all.
 */
export async function addCheckedPayment(
  id: string,
  personId: string,
  amount: number,
  owed: number,
): Promise<{ paidSoFar: number; full: boolean; state: PaidState } | "not_found"> {
  const s = await db().get<StoredSplit>(docKey(id));
  if (!s || !paymentKeys(s.doc).has(personId)) return "not_found";
  const paidSoFar = await db().hincrby(partKey(id), personId, amount);
  const full = paidSoFar >= owed;
  if (full) await writePayment(id, s.doc, personId, { kind: "full" });
  else await Promise.all([db().expire(partKey(id), TTL_SECONDS), db().expire(docKey(id), TTL_SECONDS), linkPhoto(id, s.doc)]);
  return { paidSoFar, full, state: await getPaidState(id, s.doc) };
}

// ---- Receipt photos: which split shows each one, so unused photos can be deleted

// A photo's URL can end up in more than one split (it's in every shared bill), so
// photos:<url> holds every split id that has shown it. Older photo:<url> keys hold one.
const legacyPhotoKey = (url: string) => `photo:${url}`;
const photoKey = (url: string) => `photos:${url}`;
const PHOTO_TTL = TTL_SECONDS + 60 * 60 * 24 * 30; // outlives the split; refreshed with it

async function linkPhoto(splitId: string, doc: SplitDoc): Promise<void> {
  if (!doc.photo) return;
  await db().hset(photoKey(doc.photo), splitId, "1");
  await db().expire(photoKey(doc.photo), PHOTO_TTL);
}

/** True while any live split still shows this receipt photo. */
export async function photoInUse(url: string): Promise<boolean> {
  const [ids, legacy] = await Promise.all([db().hkeys(photoKey(url)), db().get<string>(legacyPhotoKey(url))]);
  for (const splitId of new Set(legacy ? [...ids, legacy] : ids)) {
    const s = await db().get<StoredSplit>(docKey(splitId));
    if (s?.doc.photo === url) return true;
  }
  return false;
}

export async function forgetPhoto(url: string): Promise<void> {
  await Promise.all([db().del(photoKey(url)), db().del(legacyPhotoKey(url))]);
}

/** Lets the photo clean-up run at most once per `seconds` (when no CRON_SECRET guards it). */
export async function claimCleanupRun(seconds: number): Promise<boolean> {
  return db().set("cron:cleanup-photos", Date.now(), { ex: seconds, nx: true });
}

// ---- Gemini model cooldowns (circuit breaker shared by all instances) -----

const coolKey = (model: string) => `gemcool:${model}`;
const memoryCool = new Map<string, number>(); // fallback when storage isn't configured

/** Models currently cooling down (skip-first), with seconds left. */
export async function getModelCooldowns(models: string[]): Promise<Set<string>> {
  const cooling = new Set<string>();
  const now = Date.now();
  for (const m of models) if ((memoryCool.get(m) ?? 0) > now) cooling.add(m);
  if (!kv) return cooling;
  try {
    const flags = await Promise.all(models.map((m) => kv.get<number>(coolKey(m))));
    flags.forEach((until, i) => until && until > now && cooling.add(models[i]));
  } catch {
    /* storage hiccup: fall back to what this instance knows */
  }
  return cooling;
}

export async function setModelCooldown(model: string, seconds: number): Promise<void> {
  const s = Math.max(10, Math.min(Math.round(seconds), 6 * 60 * 60));
  const until = Date.now() + s * 1000;
  memoryCool.set(model, until);
  if (!kv) return;
  try {
    await kv.set(coolKey(model), until, { ex: s });
  } catch {
    /* best effort */
  }
}

// ---- Organisers: which phone made which splits ("What I owe" finds a
// friend's other bills from the same organiser) ------------------------------

/**
 * An organiser's phone id: random, made on the phone and only ever sent in a request body.
 * It's what shows a phone owns its list (who's hidden, start times, paid times), so it's
 * never put in a link and no response gives it out.
 */
export const isOrganiserKey = (k: string) => /^[\w-]{16,32}$/.test(k);
const organiserKey = (owner: string) => `organiser:${owner}`;
const splitOwnerKey = (id: string) => `split:${id}:owner`;
const ORGANISER_TTL = 60 * 60 * 24 * 400;

/**
 * Records that these splits were made on the `owner` phone. Each must be
 * proven with its edit token. Returns how many were recorded.
 */
export async function claimSplits(owner: string, splits: { id: string; token: string }[]): Promise<number> {
  let n = 0;
  for (const { id, token } of splits) {
    const s = await db().get<StoredSplit>(docKey(id));
    if (!s || !(await mayEdit(id, s, token))) continue;
    await Promise.all([db().set(splitOwnerKey(id), owner, { ex: TTL_SECONDS }), db().hset(organiserKey(owner), id, "1")]);
    n++;
  }
  if (n > 0) await db().expire(organiserKey(owner), ORGANISER_TTL);
  return n;
}

const norm = (s: string) => s.normalize("NFC").trim().toLocaleLowerCase();

/**
 * The other splits by the organiser of split `id` that include this person
 * (same person id, or the same name for people typed in by hand), with their
 * payments. The organiser themselves never matches.
 */
export async function otherSplitsWith(
  id: string,
  personId: string,
): Promise<{ id: string; doc: SplitDoc; paid: string[]; partial: Record<string, number>; paidAt?: Record<string, number> }[]> {
  const [owner, base] = await Promise.all([db().get<string>(splitOwnerKey(id)), db().get<StoredSplit>(docKey(id))]);
  // Only about someone who is in the bill the caller holds, by the name that bill gives them
  // (not any name the caller likes), so one link can't be used to look up anyone else.
  const person = base?.doc.people.find((p) => p.id === personId && p.id !== "me");
  if (!owner || !person) return [];
  const ids = (await db().hkeys(organiserKey(owner))).filter((x) => x !== id && isValidId(x)).slice(0, 200);
  const out: { id: string; doc: SplitDoc; paid: string[]; partial: Record<string, number>; paidAt?: Record<string, number> }[] = [];
  await Promise.all(
    ids.map(async (sid) => {
      const s = await db().get<StoredSplit>(docKey(sid));
      if (!s) {
        await db().hdel(organiserKey(owner), sid); // expired
        return;
      }
      const there = s.doc.people.find(
        (p) => p.id !== "me" && (p.id === person.id || norm(p.name) === norm(person.name)),
      );
      if (!there) return;
      const state = await getPaidState(sid, s.doc);
      // Only bills they still owe on: What I owe needs nothing else, and nothing else need be shown.
      if (oweLines({ id: sid, doc: s.doc, paid: state.paid, partial: state.partial, href: `/s/${sid}` }, there).length === 0) return;
      out.push({ id: sid, doc: s.doc, ...state });
    }),
  );
  return out;
}

// ---- ป้าคีน: a private, read-only link to this organiser's newest bills -----
// ป้าคีน (a LINE bot that records spending from bank alerts) matches an alert to the bill just made for it here, to
// take the bill's name and the organiser's own share. Only a hash of the link's secret is kept, and making a new
// link ends the old one, so the organiser can cut it off.

const feedKey = (hashed: string) => `feed:${hashed}`;
const organiserFeedKey = (owner: string) => `organiser:${owner}:feed`;
/** newToken(): 32 random bytes, base64url */
export const isFeedToken = (t: string) => /^[\w-]{43}$/.test(t);

/** A new link secret for this organiser; the one before stops working. */
export async function makeFeed(owner: string): Promise<string> {
  const old = await db().get<string>(organiserFeedKey(owner));
  if (old) await db().del(feedKey(old));
  const token = newToken();
  const hashed = hash(token);
  await Promise.all([db().set(feedKey(hashed), owner, { ex: ORGANISER_TTL }), db().set(organiserFeedKey(owner), hashed, { ex: ORGANISER_TTL })]);
  return token;
}

/** Ends this organiser's link, if any. */
export async function dropFeed(owner: string): Promise<void> {
  const old = await db().get<string>(organiserFeedKey(owner));
  if (old) await db().del(feedKey(old));
  await db().del(organiserFeedKey(owner));
}

export async function hasFeed(owner: string): Promise<boolean> {
  const hashed = await db().get<string>(organiserFeedKey(owner));
  return !!hashed && (await db().get<string>(feedKey(hashed))) === owner;
}

/** The organiser a link secret belongs to; each use keeps the link alive. */
export async function feedOwner(token: string): Promise<string | null> {
  if (!isFeedToken(token)) return null;
  const owner = await db().get<string>(feedKey(hash(token)));
  if (owner) await Promise.all([db().expire(feedKey(hash(token)), ORGANISER_TTL), db().expire(organiserFeedKey(owner), ORGANISER_TTL)]);
  return owner;
}

/** This organiser's bills saved or changed since `since` (ms), newest first, at most `max`. */
export async function recentOwnerSplits(owner: string, since: number, max = 20): Promise<{ id: string; doc: SplitDoc; savedAt: number }[]> {
  const ids = (await db().hkeys(organiserKey(owner))).filter(isValidId).slice(-300);
  const found = await Promise.all(
    ids.map(async (id) => {
      const s = await db().get<StoredSplit>(docKey(id));
      if (!s) return null;
      const savedAt = Math.max(...[s.sharedAt, s.updatedAt, s.doc.createdAt].map((t) => (t ? Date.parse(t) : 0)).filter(Number.isFinite));
      return savedAt >= since ? { id, doc: s.doc, savedAt } : null;
    }),
  );
  return found.filter((x) => x !== null).sort((a, b) => b.savedAt - a.savedAt).slice(0, max);
}

// ---- "Who still owes" lists: one shareable link per organiser ---------------

// A browser's encrypted safety copy (api/keep); the id is hashed, so the database alone doesn't say whose it is.
const keepKey = (id: string) => `keep:${hash(id)}`;
export const getKept = (id: string) => db().get<string>(keepKey(id));
export const setKept = (id: string, sealed: string, seconds: number) => db().set(keepKey(id), sealed, { ex: seconds });

const boardKey = (id: string) => `board:${id}`;
const organiserBoardKey = (owner: string) => `organiser:${owner}:board`;

/** The list link id of the organiser of split `id`, if they've made one (never makes one). */
export async function boardOfSplit(id: string): Promise<string | null> {
  const owner = await db().get<string>(splitOwnerKey(id));
  if (!owner) return null;
  const board = await db().get<string>(organiserBoardKey(owner));
  return board && (await db().get<string>(boardKey(board))) === owner ? board : null;
}

/** This organiser's list link id (made once, then the same one). */
export async function boardFor(owner: string): Promise<string> {
  const existing = await db().get<string>(organiserBoardKey(owner));
  if (existing && (await db().get<string>(boardKey(existing))) === owner) {
    // The list's own settings live as long as the list: otherwise someone hidden long ago would reappear.
    await Promise.all(
      [boardKey(existing), organiserBoardKey(owner), hiddenKey(existing), skippedKey(existing), startsKey(existing), offBillsKey(existing), paidAtKey(existing), timesKey(existing)].map((k) =>
        db().expire(k, ORGANISER_TTL),
      ),
    );
    return existing;
  }
  const id = newId();
  await Promise.all([
    db().set(boardKey(id), owner, { ex: ORGANISER_TTL }),
    db().set(organiserBoardKey(owner), id, { ex: ORGANISER_TTL }),
  ]);
  return id;
}

// ---- Trips: several of an organiser's bills settled together ---------------

const tripKey = (id: string) => `trip:${id}`;
const tripOfKey = (billId: string) => `split:${billId}:trip`;
/** `by`: which phone made each bill (the organiser's or a friend's), never given out. */
type StoredTrip = Trip & { owner: string; by: Record<string, string> };

/** Only bills proven to be made on this phone, each once. */
async function ownBills(owner: string, ids: string[]): Promise<string[]> {
  const unique = [...new Set(ids)].filter(isValidId);
  const owners = await Promise.all(unique.map((id) => db().get<string>(splitOwnerKey(id))));
  return unique.filter((_, i) => owners[i] === owner);
}

const storeTrip = (id: string, trip: StoredTrip) =>
  Promise.all([
    db().set(tripKey(id), trip, { ex: ORGANISER_TTL }),
    ...trip.bills.map((b) => db().set(tripOfKey(b), id, { ex: ORGANISER_TTL })),
  ]);

export async function createTrip(owner: string, title: string, bills: string[]): Promise<string> {
  const id = newId();
  const own = await ownBills(owner, bills);
  await storeTrip(id, { owner, title, bills: own, by: Object.fromEntries(own.map((b) => [b, owner])), rates: {}, paid: [], settled: [] });
  return id;
}

/**
 * A trip without its phones' keys, which no response may give out: `hosts` numbers them
 * instead (0 = the organiser), so "me" in a friend's bill isn't taken for the organiser.
 */
export async function getTrip(id: string): Promise<(Trip & { hosts: Record<string, number> }) | null> {
  const t = isValidId(id) ? await db().get<StoredTrip>(tripKey(id)) : null;
  if (!t) return null;
  const phones = [...new Set([t.owner, ...t.bills.map((b) => t.by[b])])];
  const hosts = Object.fromEntries(t.bills.map((b) => [b, phones.indexOf(t.by[b])]));
  return { title: t.title, bills: t.bills, rates: t.rates, paid: t.paid, settled: t.settled, hosts };
}

/** The organiser changes anything; anyone else with the link can only `add` bills they made. */
export async function updateTrip(
  id: string,
  owner: string,
  { add = [], ...patch }: Partial<Trip> & { add?: string[] },
): Promise<UpdateResult | "full"> {
  const t = await db().get<StoredTrip>(tripKey(id));
  if (!t) return "not_found";
  const own = await ownBills(owner, add);
  if (t.owner !== owner && (Object.keys(patch).length > 0 || own.length === 0)) return "forbidden";
  // `bills` only takes bills out; new ones come in through `add`.
  const kept = patch.bills ? t.bills.filter((b) => patch.bills!.includes(b)) : t.bills;
  const bills = [...new Set([...kept, ...own])];
  if (bills.length > 100) return "full";
  await Promise.all(t.bills.filter((b) => !bills.includes(b)).map((b) => db().del(tripOfKey(b))));
  await storeTrip(id, { ...t, ...patch, bills, by: Object.fromEntries(bills.map((b) => [b, t.by[b] ?? owner])) });
  return "ok";
}

/** Which of these bills are in a trip: it settles them together, so they don't count in Who pays fastest. */
export async function billsInTrips(ids: string[]): Promise<Set<string>> {
  const trips = await Promise.all(ids.map((b) => db().get<string>(tripOfKey(b))));
  return new Set(ids.filter((_, i) => trips[i]));
}

/** The trip a bill is in, for the link on the bill's page. */
export async function tripOfBill(billId: string): Promise<{ id: string; title: string } | null> {
  const id = await db().get<string>(tripOfKey(billId));
  const t = id ? await getTrip(id) : null;
  return id && t?.bills.includes(billId) ? { id, title: t.title } : null;
}

// ---- "Who pays fastest": people the organiser leaves out --------------------

const hiddenKey = (id: string) => `board:${id}:hidden`;

/** Someone left out of "Who pays fastest", by their key in the ranking and their name. */
export interface HiddenPerson {
  key: string;
  name: string;
}

/** Whether `owner` is the phone this list belongs to (only it may change what's hidden). */
export async function ownsBoard(id: string, owner: string): Promise<boolean> {
  const real = await db().get<string>(boardKey(id));
  if (!real) return false;
  const a = Buffer.from(real);
  const b = Buffer.from(owner);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function boardHidden(id: string): Promise<HiddenPerson[]> {
  return (await db().get<HiddenPerson[]>(hiddenKey(id))) ?? [];
}

export async function setBoardHidden(id: string, hidden: HiddenPerson[]): Promise<void> {
  if (hidden.length === 0) await db().del(hiddenKey(id));
  else await db().set(hiddenKey(id), hidden, { ex: ORGANISER_TTL });
}

// Bills the organiser leaves out of the count (e.g. one ticked long after it was paid).
const skippedKey = (id: string) => `board:${id}:skipped`;

export async function boardSkipped(id: string): Promise<string[]> {
  return (await db().get<string[]>(skippedKey(id))) ?? [];
}

export async function setBoardSkipped(id: string, billIds: string[]): Promise<void> {
  if (billIds.length === 0) await db().del(skippedKey(id));
  else await db().set(skippedKey(id), billIds, { ex: ORGANISER_TTL });
}

// When the organiser says a bill was really shared (billId → ISO time), for bills from before
// the server kept that, or whose kept time is off.
const startsKey = (id: string) => `board:${id}:starts`;

export async function boardStarts(id: string): Promise<Record<string, string>> {
  return (await db().get<Record<string, string>>(startsKey(id))) ?? {};
}

export async function setBoardStarts(id: string, starts: Record<string, string>): Promise<void> {
  if (Object.keys(starts).length === 0) await db().del(startsKey(id));
  else await db().set(startsKey(id), starts, { ex: ORGANISER_TTL });
}

// Whether the organiser's bills link to their "Who pays fastest" (they do unless switched off).
const offBillsKey = (id: string) => `board:${id}:offbills`;

export async function boardOnBills(id: string): Promise<boolean> {
  return (await db().get<string>(offBillsKey(id))) === null;
}

export async function setBoardOnBills(id: string, on: boolean): Promise<void> {
  if (on) await db().del(offBillsKey(id));
  else await db().set(offBillsKey(id), "1", { ex: ORGANISER_TTL });
}

/** The list whose "Who pays fastest" a bill links to: its organiser's, unless they've switched that off or it's in a trip (so not ranked). */
export async function fastestBoardOfSplit(id: string): Promise<string | null> {
  const board = await boardOfSplit(id);
  return board && (await boardOnBills(board)) && !(await billsInTrips([id])).size ? board : null;
}

// The time printed on a bill's receipt photo, kept once read so it isn't read (and paid for) again.
const receiptTimeKey = (id: string) => `split:${id}:receipttime`;

/** The kept reading for this photo: an ISO time, null (no usable time on it), or undefined if it hasn't been read. */
export async function receiptTimeOf(id: string, photo: string): Promise<string | null | undefined> {
  const kept = await db().get<{ photo: string; time: string | null }>(receiptTimeKey(id));
  return kept && kept.photo === photo ? kept.time : undefined;
}

export async function keepReceiptTime(id: string, photo: string, time: string | null): Promise<void> {
  await db().set(receiptTimeKey(id), { photo, time }, { ex: TTL_SECONDS });
}

// One reading of a list's receipts at a time (a second press, or another tab, waits for the first).
const readingKey = (id: string, what: Reading) => (what === "receipts" ? `board:${id}:reading` : `board:${id}:reading:${what}`);
type Reading = "receipts" | "slips";

/** Marks list `id` as having its receipts (or older slips) read; false if that's already under way. */
export async function startReading(id: string, what: Reading = "receipts"): Promise<boolean> {
  return db().set(readingKey(id, what), "1", { ex: 90, nx: true });
}

export async function doneReading(id: string, what: Reading = "receipts"): Promise<void> {
  await db().del(readingKey(id, what));
}

// Each bill's pay times, saved with the list because bills themselves expire: Who pays fastest
// keeps every year's ranking. Bill id → SavedTimes as JSON.
// ponytail: one hash with every year in it, read whole; split by year if a list reaches thousands of bills.
const timesKey = (id: string) => `board:${id}:times`;

export interface SavedTimes {
  /** when the bill was last read (ms) */
  seen: number;
  /** the organiser's name on it */
  by: string;
  lines: PayLine[];
}

export async function savedTimes(id: string): Promise<Record<string, SavedTimes>> {
  const raw = await db().hgetall(timesKey(id));
  return Object.fromEntries(Object.entries(raw).map(([bill, v]) => [bill, JSON.parse(v) as SavedTimes]));
}

/** Saves these bills' times; null forgets a bill's. */
export async function saveTimes(id: string, changes: Record<string, SavedTimes | null>): Promise<void> {
  const all = Object.entries(changes);
  if (all.length === 0) return;
  await Promise.all(all.map(([bill, t]) => (t ? db().hset(timesKey(id), bill, JSON.stringify(t)) : db().hdel(timesKey(id), bill))));
  await db().expire(timesKey(id), ORGANISER_TTL);
}

/** When someone paid a bill (ms), as the organiser says (e.g. from their bank statement); `at: null` removes it. */
export interface PaidTimeFix {
  bill: string;
  person: string;
  at: number | null;
}

// The organiser's own paid times on a list ("billId|person" → ms): they count over ticks and slips.
const paidAtKey = (id: string) => `board:${id}:paidat`;

/** The organiser's own paid times on list `id`: billId → person (as the bill records their payment) → ms. */
export async function boardPaidAt(id: string): Promise<Record<string, Record<string, number>>> {
  const flat = (await db().get<Record<string, number>>(paidAtKey(id))) ?? {};
  const out: Record<string, Record<string, number>> = {};
  for (const [k, at] of Object.entries(flat)) {
    const i = k.indexOf("|");
    if (i > 0 && typeof at === "number" && Number.isFinite(at)) (out[k.slice(0, i)] ??= {})[k.slice(i + 1)] = at;
  }
  return out;
}

/**
 * Sets (or, with `at: null`, removes) when people paid, on bills behind list `id`. Kept with the
 * list, so the tick and any slips stay as they were and the organiser's time counts over them.
 * Only for people ticked paid in full on the organiser's own bills, and only to a moment from
 * the day before the bill's date up to now. Returns each change with the organiser's time it
 * replaced (null: there was none); anything else is left as it was.
 */
export async function setPaidTimes(id: string, fixes: PaidTimeFix[]): Promise<(PaidTimeFix & { was: number | null })[]> {
  const owner = await db().get<string>(boardKey(id));
  if (!owner) return [];
  const [mine, stored] = await Promise.all([db().hkeys(organiserKey(owner)), db().get<Record<string, number>>(paidAtKey(id))]);
  const all = { ...(stored ?? {}) };
  const done: (PaidTimeFix & { was: number | null })[] = [];
  for (const bill of new Set(fixes.map((f) => f.bill))) {
    if (!mine.includes(bill)) continue;
    const [s, paid] = await Promise.all([db().get<StoredSplit>(docKey(bill)), getPaid(bill)]);
    if (!s) continue;
    const people = paymentKeys(s.doc);
    const earliest = Date.parse(`${billDay(s.doc)}T00:00:00+07:00`) - 86_400_000;
    for (const f of fixes) {
      // Only someone in the paid list itself ("constructor" and the like are not people).
      if (f.bill !== bill || !people.has(f.person) || !Object.hasOwn(paid, f.person)) continue;
      const k = `${bill}|${f.person}`;
      const was = Object.hasOwn(all, k) ? all[k] : null;
      if (f.at === null) {
        if (was === null) continue;
        delete all[k];
      } else {
        if (f.at < earliest || f.at > Date.now() + 5 * 60_000) continue;
        all[k] = f.at;
      }
      done.push({ ...f, was });
    }
  }
  if (done.length > 0) {
    if (Object.keys(all).length === 0) await db().del(paidAtKey(id));
    else await db().set(paidAtKey(id), all, { ex: ORGANISER_TTL });
  }
  return done;
}

/** Slips on the organiser's bills behind list `id` that were kept before their time was read. */
export async function slipsWithoutTime(id: string): Promise<{ bill: string; reference: string; photo: string; date: string | null }[]> {
  const owner = await db().get<string>(boardKey(id));
  if (!owner) return [];
  const ids = (await db().hkeys(organiserKey(owner))).filter(isValidId).slice(0, 300);
  const lists = await Promise.all(ids.map((sid) => getSlips(sid).catch(() => ({}) as Record<string, SlipRecord[]>)));
  return ids.flatMap((bill, i) =>
    Object.values(lists[i])
      .flat()
      .filter((x) => x.paidAt === undefined && x.reference)
      .map((x) => ({ bill, reference: x.reference, photo: x.photo, date: x.date || null })),
  );
}

/** Keeps when a slip's money was sent (ISO), or null once its picture showed no time. */
export async function setSlipTime(splitId: string, reference: string, paidAt: string | null): Promise<void> {
  const raw = await db().hgetall(slipsKey(splitId));
  for (const [field, v] of Object.entries(raw)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(v);
    } catch {
      continue;
    }
    if (field.startsWith("slip|")) {
      if ((parsed as SlipRecord | null)?.reference !== reference) continue;
      await db().hset(slipsKey(splitId), field, JSON.stringify({ ...(parsed as SlipRecord), paidAt }));
      return;
    }
    // Older bills: one field per person holding their list.
    if (Array.isArray(parsed) && parsed.some((x: SlipRecord | null) => x?.reference === reference)) {
      const next = parsed.map((x: SlipRecord | null) => (x?.reference === reference ? { ...x, paidAt } : x));
      await db().hset(slipsKey(splitId), field, JSON.stringify(next));
      return;
    }
  }
}

/** The organiser's splits (with payments) behind a list link, or null if there's no such list. */
export async function boardBills(id: string): Promise<OwnerBill[] | null> {
  const owner = await db().get<string>(boardKey(id));
  return owner ? ownerBills(owner) : null;
}

/** Every split by the organiser of split `id` (just that split if its organiser isn't known), with payments. */
export async function sameOrganiserBills(
  id: string,
): Promise<{ id: string; doc: SplitDoc; paid: string[]; partial: Record<string, number>; paidAt?: Record<string, number> }[]> {
  const owner = await db().get<string>(splitOwnerKey(id));
  if (owner) return ownerBills(owner);
  const s = await db().get<StoredSplit>(docKey(id));
  return s ? [{ id, doc: s.doc, ...(await getPaidState(id, s.doc)) }] : [];
}

type OwnerBill = {
  id: string;
  doc: SplitDoc;
  paid: string[];
  partial: Record<string, number>;
  paidAt?: Record<string, number>;
  sharedAt?: string;
  /** each payer's slips (amount, when recorded, when sent), so pay times can be checked against them */
  slips?: Record<string, { amount: number; at: string; paidAt?: string | null }[]>;
};

async function ownerBills(owner: string): Promise<OwnerBill[]> {
  const ids = (await db().hkeys(organiserKey(owner))).filter(isValidId).slice(0, 300);
  const out: OwnerBill[] = [];
  await Promise.all(
    ids.map(async (sid) => {
      const [s, payments, slips] = await Promise.all([db().get<StoredSplit>(docKey(sid)), getPayments(sid), getSlips(sid).catch(() => ({}))]);
      if (!s) {
        await db().hdel(organiserKey(owner), sid);
        return;
      }
      const slipTimes = Object.fromEntries(Object.entries(slips).map(([ref, list]) => [ref, list.map((x) => ({ amount: x.amount, at: x.at, paidAt: x.paidAt }))]));
      out.push({ id: sid, doc: s.doc, ...paidStateOf(s.doc, payments), slips: slipTimes, ...(s.sharedAt ? { sharedAt: s.sharedAt } : {}) });
    }),
  );
  return out;
}
