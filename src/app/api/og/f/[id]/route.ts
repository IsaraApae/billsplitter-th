import { duration } from "@/lib/owed";
import { askedYear, fastestRanking } from "@/lib/server/board";
import { isValidId, storageReady } from "@/lib/server/redis";
import { rateLimit } from "@/lib/server/ratelimit";
import { shareImage } from "@/lib/server/shareImage";

/** Link preview for "Who pays fastest" (?year= for a past one; ?v= only changes the URL, so previews refresh). */
export async function GET(req: Request, ctx: RouteContext<"/api/og/f/[id]">) {
  const limited = await rateLimit(req, "og");
  if (limited) return limited;
  const { id } = await ctx.params;
  // The same ranking as the page.
  const ranking = isValidId(id) && storageReady ? await fastestRanking(id, undefined, askedYear(new URL(req.url).searchParams.get("year"))).catch(() => null) : null;
  let img: Response;
  if (!ranking) img = await shareImage(null);
  else {
    const { organiser, times, year } = ranking;
    const first = times[0];
    const n = times.length;
    img = await shareImage({
      kicker: "", // no date: the ranking is what matters
      title: `Who pays ${organiser} fastest, ${year}`,
      total: 0,
      currency: "THB",
      people: times.map((p) => p.look),
      // The top five on a podium; with nobody ranked yet, the plain card.
      podium: n > 0 ? times.slice(0, 5).map((p) => ({ name: p.look.name, color: p.look.color, time: duration(p.avgMs) })) : undefined,
      headline: n > 0 ? undefined : "No payments yet",
      detail: first ? `${duration(first.avgMs)} on average · ${n} ${n === 1 ? "person" : "people"}` : "Nobody has paid yet",
      cta: "See the ranking →",
      tagline: "Everyone ranked by how fast they pay, bill by bill",
    });
  }
  // Kept only briefly: someone the organiser has just hidden shouldn't stay on an older preview for an hour.
  img.headers.set("Cache-Control", "public, max-age=300, s-maxage=300");
  return img;
}
