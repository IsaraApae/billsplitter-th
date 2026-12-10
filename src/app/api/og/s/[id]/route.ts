import { calculate, ORGANISER_ID } from "@/lib/calc";
import { billDate } from "@/lib/draft";
import { rateLimit } from "@/lib/server/ratelimit";
import { shareImage } from "@/lib/server/shareImage";
import { loadSplit } from "@/lib/server/splits";
import { splitLabel } from "@/lib/types";

/** Link preview image for a split (?v= only changes the URL, so previews refresh after edits). */
export async function GET(req: Request, ctx: RouteContext<"/api/og/s/[id]">) {
  const limited = await rateLimit(req, "og");
  if (limited) return limited;
  const { id } = await ctx.params;
  const s = await loadSplit(id).catch(() => null);
  const img = s
    ? await shareImage({
        kicker: billDate(s.doc).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric" }),
        title: s.doc.title,
        total: calculate(s.doc).total,
        currency: s.doc.currency,
        people: s.doc.people.map((p) => ({ ...p, organiser: p.id === ORGANISER_ID })),
        detail: `${s.doc.people.length} ${s.doc.people.length === 1 ? "person" : "people"} · ${splitLabel(s.doc.mode)}`,
      })
    : await shareImage(null);
  img.headers.set("Cache-Control", "public, max-age=300, s-maxage=86400");
  return img;
}
