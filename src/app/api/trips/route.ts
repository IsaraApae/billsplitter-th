import { tripPatchSchema } from "@/lib/schema";
import { jsonError, readJson, safely } from "@/lib/server/http";
import { rateLimit } from "@/lib/server/ratelimit";
import { createTrip, isOrganiserKey } from "@/lib/server/redis";

/** A new trip: { owner, title, bills } → { id }. */
export async function POST(req: Request) {
  const limited = await rateLimit(req, "write");
  if (limited) return limited;
  return safely(async () => {
    const body = (await readJson(req, 10_000)) as { owner?: unknown } | undefined;
    const p = tripPatchSchema.required({ title: true, bills: true }).safeParse(body);
    if (!p.success || typeof body?.owner !== "string" || !isOrganiserKey(body.owner)) return jsonError(400, "bad_request", "Invalid request.");
    return Response.json({ id: await createTrip(body.owner, p.data.title, p.data.bills) });
  });
}
