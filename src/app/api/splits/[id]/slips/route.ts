import { jsonError, safely } from "@/lib/server/http";
import { rateLimit } from "@/lib/server/ratelimit";
import { getSlips, getSplit, isValidId } from "@/lib/server/redis";

/** The slips friends uploaded, for everyone with the bill's link: what the page shows of each, not its reference number. */
export async function GET(req: Request, ctx: RouteContext<"/api/splits/[id]/slips">) {
  const limited = await rateLimit(req, "read");
  if (limited) return limited;
  const { id } = await ctx.params;
  if (!isValidId(id)) return jsonError(404, "not_found", "Split not found.");
  return safely(async () => {
    if (!(await getSplit(id))) return jsonError(404, "not_found", "Split not found.");
    const slips = Object.fromEntries(
      Object.entries(await getSlips(id)).map(([who, list]) => [
        who,
        list.map(({ photo, amount, date, receiver, senderName, at }) => ({ photo, amount, date, receiver, senderName, at })),
      ]),
    );
    return Response.json({ slips }, { headers: { "Cache-Control": "no-store" } });
  });
}
