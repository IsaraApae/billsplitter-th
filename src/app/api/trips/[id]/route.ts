import { tripPatchSchema } from "@/lib/schema";
import { jsonError, readJson, safely } from "@/lib/server/http";
import { rateLimit } from "@/lib/server/ratelimit";
import { isOrganiserKey, isValidId, updateTrip } from "@/lib/server/redis";

/** Changes part of a trip: { owner, title?, bills?, rates?, paid?, settled? } by its organiser, or { owner, add } by anyone adding bills they made. */
export async function PUT(req: Request, ctx: RouteContext<"/api/trips/[id]">) {
  const limited = await rateLimit(req, "write");
  if (limited) return limited;
  const { id } = await ctx.params;
  if (!isValidId(id)) return jsonError(404, "not_found", "Trip not found.");
  return safely(async () => {
    const body = (await readJson(req, 100_000)) as { owner?: unknown } | undefined;
    const p = tripPatchSchema.safeParse(body);
    if (!p.success || typeof body?.owner !== "string" || !isOrganiserKey(body.owner)) return jsonError(400, "bad_request", "Invalid request.");
    const r = await updateTrip(id, body.owner, p.data);
    if (r === "not_found") return jsonError(404, "not_found", "This trip doesn't exist or has expired.");
    if (r === "forbidden") return jsonError(403, "forbidden", "Only the person who made this trip can change that. You can add bills made on this phone.");
    if (r === "full") return jsonError(409, "full", "A trip holds up to 100 bills.");
    return Response.json({ id });
  });
}
