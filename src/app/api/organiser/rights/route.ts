import { jsonError, readJson, safely } from "@/lib/server/http";
import { rateLimit } from "@/lib/server/ratelimit";
import { isOrganiserKey, isValidId, makerTokens } from "@/lib/server/redis";

/**
 * Gives a phone back the edit tokens of bills it made, after its browser erased them: { owner, splits: [id] } →
 * { tokens: { id: token } }, only for bills already recorded as this phone's (api/organiser/claim).
 */
export async function POST(req: Request) {
  const limited = await rateLimit(req, "write");
  if (limited) return limited;
  return safely(async () => {
    const body = (await readJson(req, 10_000)) as { owner?: unknown; splits?: unknown } | undefined;
    if (typeof body?.owner !== "string" || !isOrganiserKey(body.owner) || !Array.isArray(body.splits) || body.splits.length > 100) {
      return jsonError(400, "bad_request", "Invalid request.");
    }
    const ids = body.splits.filter((id): id is string => typeof id === "string" && isValidId(id));
    return Response.json({ tokens: await makerTokens(body.owner, ids) }, { headers: { "Cache-Control": "no-store" } });
  });
}
