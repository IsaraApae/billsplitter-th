import { after } from "next/server";
import { jsonError, readJson, safely } from "@/lib/server/http";
import { rateLimit } from "@/lib/server/ratelimit";
import { payRecord } from "@/lib/server/board";
import { boardOfSplit, claimSplits, isOrganiserKey, isValidId } from "@/lib/server/redis";

/**
 * The organiser's phone says which splits it made: { owner, splits: [{ id,
 * token }] } (each proven with its edit token). Lets "What I owe" on a
 * friend's phone find the organiser's other bills with that friend in them.
 */
export async function POST(req: Request) {
  const limited = await rateLimit(req, "write");
  if (limited) return limited;
  return safely(async () => {
    const body = (await readJson(req, 60_000)) as { owner?: unknown; splits?: unknown } | undefined;
    const splits = Array.isArray(body?.splits) ? body.splits : null;
    if (typeof body?.owner !== "string" || !isOrganiserKey(body.owner) || !splits || splits.length > 200) {
      return jsonError(400, "bad_request", "Invalid request.");
    }
    const valid = splits.filter(
      (s): s is { id: string; token: string } =>
        !!s && typeof s.id === "string" && isValidId(s.id) && typeof s.token === "string" && s.token.length <= 100,
    );
    const claimed = await claimSplits(body.owner, valid);
    // New bills: a good time to save every bill's pay times, so none expires unsaved.
    const board = claimed > 0 && valid[0] ? await boardOfSplit(valid[0].id) : null;
    if (board) after(() => payRecord(board).then(() => {}, () => {}));
    return Response.json({ claimed });
  });
}
