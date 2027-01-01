import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import { parseBackup } from "@/lib/backup";
import { jsonError, readJson, safely } from "@/lib/server/http";
import { rateLimit } from "@/lib/server/ratelimit";
import { getKept, setKept } from "@/lib/server/redis";

/**
 * A safety copy of what a browser keeps (History, friends, edit rights): Safari erases a site's saved data after a week of
 * not visiting it, but not a cookie its server set. The copy is encrypted, and its key is only in that cookie (scripts can't
 * read it), so nobody can open what the database holds without the browser it came from.
 */
const COOKIE = "__Host-bs-keep";
const AGE = 60 * 60 * 24 * 400; // the longest browsers allow; renewed on every save
const MAX_BYTES = 1_000_000;

/** The cookie: `<id>.<key>`, 16 and 32 random bytes. */
function cookieOf(req: Request): { id: string; key: Buffer } | null {
  const m = new RegExp(`(?:^|;\\s*)${COOKIE}=([\\w-]{22})\\.([\\w-]{43})(?:;|$)`).exec(req.headers.get("cookie") ?? "");
  return m && { id: m[1], key: Buffer.from(m[2], "base64url") };
}

function seal(text: string, key: Buffer): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([c.update(gzipSync(text)), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString("base64");
}

function open(sealed: string, key: Buffer): string | null {
  try {
    const b = Buffer.from(sealed, "base64");
    const d = createDecipheriv("aes-256-gcm", key, b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    return gunzipSync(Buffer.concat([d.update(b.subarray(28)), d.final()])).toString();
  } catch {
    return null;
  }
}

/** This browser's copy (a backup file's contents), or 204 when it has none. */
export async function GET(req: Request) {
  const limited = await rateLimit(req, "read");
  if (limited) return limited;
  return safely(async () => {
    const cookie = cookieOf(req);
    const sealed = cookie && (await getKept(cookie.id));
    const text = sealed ? open(sealed, cookie.key) : null;
    const headers = { "Cache-Control": "no-store", "Content-Type": "application/json" };
    return text ? new Response(text, { headers }) : new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
  });
}

/** Replaces this browser's copy. */
export async function PUT(req: Request) {
  const limited = await rateLimit(req, "write");
  if (limited) return limited;
  return safely(async () => {
    const body = await readJson(req, MAX_BYTES);
    const backup = body === undefined ? null : parseBackup(JSON.stringify(body));
    if (!backup) return jsonError(400, "bad_request", "Invalid request.");
    const { id, key } = cookieOf(req) ?? { id: randomBytes(16).toString("base64url"), key: randomBytes(32) };
    await setKept(id, seal(JSON.stringify(backup), key), AGE);
    return Response.json(
      { ok: true },
      { headers: { "Set-Cookie": `${COOKIE}=${id}.${key.toString("base64url")}; Path=/; Max-Age=${AGE}; HttpOnly; Secure; SameSite=Lax` } },
    );
  });
}
