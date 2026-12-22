import { z } from "zod";
import { jsonError } from "@/lib/server/http";
import { isCurrency } from "@/lib/money";
import { rateLimit } from "@/lib/server/ratelimit";

const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const date = z.iso.date();

/**
 * Baht for one unit of ?c=JPY, from daily central bank rates (Frankfurter: free, no key):
 * the newest one, and the average from ?from= to ?to= (a year at most; else the last 30 days).
 */
export async function GET(req: Request) {
  const limited = await rateLimit(req, "read");
  if (limited) return limited;
  const q = new URL(req.url).searchParams;
  const c = q.get("c") ?? "";
  const from = q.get("from") ?? iso(Date.now() - 30 * DAY);
  const to = q.get("to") ?? iso(Date.now() + DAY); // Thailand's day can be ahead of UTC's
  if (!isCurrency(c) || c === "THB") return jsonError(400, "bad_request", "Unknown currency.");
  if (!date.safeParse(from).success || !date.safeParse(to).success || from > to || Date.parse(to) - Date.parse(from) > 366 * DAY)
    return jsonError(400, "bad_request", "Pick up to a year of days.");
  try {
    const r = await fetch(`https://api.frankfurter.dev/v2/rates?base=${c}&quotes=THB&from=${from}&to=${to}`, {
      signal: AbortSignal.timeout(6_000),
      next: { revalidate: 3600 },
    });
    const days = ((await r.json()) as { date: string; rate: number }[]).filter((d) => d.rate > 0).sort((a, b) => a.date.localeCompare(b.date));
    const last = days[days.length - 1];
    return Response.json({ now: last.rate, average: days.reduce((s, d) => s + d.rate, 0) / days.length, date: last.date });
  } catch {
    return jsonError(502, "no_rate", "Couldn't get the exchange rate.");
  }
}
