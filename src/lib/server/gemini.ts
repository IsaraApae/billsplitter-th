import "server-only";
import { summariseFailure, type ScanAttempt } from "../scanResult";
import { getModelCooldowns, setModelCooldown } from "./redis";

// Gemini over REST (no SDK): one image + a prompt in, JSON text out, with a
// chain of models, retries and a shared cool-down for models that are out of
// quota or overloaded. Used by receipt scanning and slip checking.

/**
 * Models tried in order, best first; all on the free tier, each with its own
 * quota, so when one is out of quota or overloaded the next one can still
 * answer. Gemini Helium (Dec 2026) is the newest free model and follows Gemini 4
 * Hydrogen; 3.7 Flash and 3.5 Flash are retired (Google routes them to 3.8 and
 * 3.6 Flash), so they're not listed. 3.1 Flash-Lite shuts down in May 2027.
 * Override with GEMINI_MODELS="model-a,model-b,…".
 */
const DEFAULT_MODELS = [
  "gemini-helium",
  "gemini-4-hydrogen",
  "gemini-3.8-flash",
  "gemini-3.6-flash",
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
];
const MODELS = (process.env.GEMINI_MODELS ?? "")
  .split(",")
  .map((m) => m.trim())
  .filter((m) => /^[\w.-]+$/.test(m));
const CHAIN = MODELS.length ? [...new Set(MODELS)] : DEFAULT_MODELS;

export interface ImageJsonRequest {
  /** log event name, e.g. "scan" */
  evt: string;
  prompt: string;
  /** JSON Schema (responseJsonSchema) and the older OpenAPI-style fallback */
  schema: object;
  legacySchema: object;
  mime: string;
  /** base64 image */
  data: string;
  /** ~15 s per call and ~55 s overall by default */
  attemptMs?: number;
  totalMs?: number;
  /** models started straight away (default 2, or 1 with fastFirst), not counting the ones fastFirst adds */
  startWith?: number;
  /** also start the fast (Flash-Lite) models straight away */
  fastFirst?: boolean;
  /**
   * Sanity check on the answers of the Flash-Lite models that fastFirst moved
   * up (bigger models' answers are taken as they are). A rejected answer is
   * kept as a fallback while the other models answer.
   */
  accept?: (text: string) => boolean;
  /** Two rejected quick answers that say the same thing are taken without waiting for a bigger model. */
  agree?: (a: string, b: string) => boolean;
  /** Any model's answer. "bad": unusable, ask the next model. "weak": usable, but worth a second opinion. */
  judge?: (text: string) => "good" | "weak" | "bad";
}

export type ImageJsonResult =
  | { ok: true; text: string; model: string; attempts: ScanAttempt[] }
  | { ok: false; reason: "not_configured" | ReturnType<typeof summariseFailure>; attempts: ScanAttempt[] };

const log = (evt: string, entry: Record<string, unknown>) => console.info(JSON.stringify({ evt, ...entry }));

/** Lowest thinking level each model accepts (Flash-Lite and Helium allow "minimal"; Hydrogen and Flash start at "low"). */
function lowestThinking(model: string): "minimal" | "low" {
  return /flash-lite|helium/.test(model) ? "minimal" : "low";
}

/** Google's error status and, for quota errors, which quota was hit. */
function describeGoogleError(raw: string): Record<string, unknown> {
  try {
    const e = (
      JSON.parse(raw) as {
        error?: { status?: string; message?: string; details?: { violations?: { quotaId?: string; quotaMetric?: string }[]; retryDelay?: string }[] };
      }
    ).error;
    const details = e?.details ?? [];
    return {
      googleStatus: e?.status,
      message: e?.message?.split("\n")[0]?.slice(0, 160),
      quota: details.flatMap((d) => d.violations ?? []).map((v) => v.quotaId ?? v.quotaMetric).filter(Boolean),
      retryDelay: details.find((d) => d.retryDelay)?.retryDelay,
    };
  } catch {
    return { detail: raw.slice(0, 300) };
  }
}

function body(req: ImageJsonRequest, model: string, legacy: boolean) {
  const image = legacy
    ? { inline_data: { mime_type: req.mime, data: req.data } }
    : { inline_data: { mime_type: req.mime, data: req.data }, media_resolution: { level: "MEDIA_RESOLUTION_HIGH" } };
  return JSON.stringify({
    contents: [{ role: "user", parts: [image, { text: req.prompt }] }],
    generationConfig: legacy
      ? { temperature: 0, responseMimeType: "application/json", responseSchema: req.legacySchema }
      : {
          temperature: 0,
          responseMimeType: "application/json",
          responseJsonSchema: req.schema,
          thinkingConfig: { thinkingLevel: lowestThinking(model) },
        },
  });
}

type CallResult = { attempt: ScanAttempt; text?: string; cooldownSec?: number };

/** "32656s" → 32656 */
const seconds = (delay: unknown) => (typeof delay === "string" && /^\d+(\.\d+)?s$/.test(delay) ? parseFloat(delay) : undefined);

/** One Gemini call. A 400 means our request shape was rejected: retried once in the legacy shape. */
async function callModel(
  req: ImageJsonRequest,
  model: string,
  key: string,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<CallResult> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
  const started = Date.now();
  const done = (status: number, outcome: ScanAttempt["outcome"], text?: string): CallResult => ({
    attempt: { model, status, outcome, ms: Date.now() - started },
    text,
  });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  // Another model already answered: stop this one.
  signal.addEventListener("abort", () => controller.abort());
  const call = (legacy: boolean) =>
    fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: body(req, model, legacy),
      signal: controller.signal,
    });
  try {
    let res = await call(false);
    if (res.status === 400) {
      log(req.evt, { model, status: 400, note: "retrying in legacy request shape", ...describeGoogleError(await res.text().catch(() => "")) });
      res = await call(true);
    }
    if (!res.ok) {
      const g = describeGoogleError(await res.text().catch(() => ""));
      log(req.evt, { model, status: res.status, ...g });
      if (res.status === 429) {
        // Out of quota: skip this model until Google says it resets (daily) or for a minute.
        const daily = Array.isArray(g.quota) && g.quota.some((q) => /PerDay/i.test(String(q)));
        return { ...done(429, "quota"), cooldownSec: seconds(g.retryDelay) ?? (daily ? 3600 : 60) };
      }
      // Overloaded: skip it for a minute so the next scans don't wait on it.
      if (res.status === 500 || res.status === 503 || res.status === 504) return { ...done(res.status, "busy"), cooldownSec: 60 };
      // Unknown or retired model name: skip it for a day and try the next one.
      if (res.status === 404) return { ...done(404, "network"), cooldownSec: 86_400 };
      return done(res.status, "api_error"); // 400 etc.: bad image or blocked
    }
    const json = (await res.json()) as {
      candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] }; finishReason?: string }[];
      promptFeedback?: { blockReason?: string };
    };
    const blocked = json.promptFeedback?.blockReason ?? (json.candidates?.[0]?.finishReason === "SAFETY" ? "SAFETY" : undefined);
    if (blocked) {
      log(req.evt, { model, status: 200, blocked });
      return done(200, "api_error");
    }
    const text =
      json.candidates?.[0]?.content?.parts
        ?.filter((p) => !p.thought)
        .map((p) => p.text ?? "")
        .join("") ?? "";
    return done(200, "ok", text);
  } catch (e) {
    const aborted = e instanceof Error && (e.name === "AbortError" || e.name === "TimeoutError");
    log(req.evt, { model, error: aborted ? "timeout" : String(e) });
    return aborted ? { ...done(0, "timeout"), cooldownSec: 120 } : done(0, "network");
  } finally {
    clearTimeout(timer);
  }
}

/** If none has answered by then, the next one starts too. (A busy model can take 3-6 s just to say so.) */
const HEDGE_MS = 2_500;
/** Most models asked at the same time. */
const MAX_PARALLEL = 4;
/** "Weak" answers (e.g. no items) that settle it: two models saw the same. */
const WEAK_ENOUGH = 2;

/**
 * Asks the model chain to read one image, racing for speed: the two best
 * models start together (or the best plus both Flash-Lites, with fastFirst);
 * when one fails (busy, out of quota, timed out) the next starts at once, and if they're merely slow another starts after
 * HEDGE_MS. The first good answer wins and the others are cancelled, except
 * that a fastFirst Flash-Lite answer failing `accept` only wins if no other
 * model answers or another Flash-Lite agrees with it (see `agree`). An unusable answer (see `judge`) or a refused photo counts
 * as that model failing, because another model often reads it fine. Models
 * that recently ran out of quota, timed out or were busy go last.
 */
export async function readImageJson(req: ImageJsonRequest): Promise<ImageJsonResult> {
  const key = process.env.GEMINI_API_KEY;
  if (!key) return { ok: false, reason: "not_configured", attempts: [] };
  const started = Date.now();
  const total = req.totalMs ?? 55_000;
  const left = () => total - (Date.now() - started);
  const attempts: ScanAttempt[] = [];

  const cooling = await getModelCooldowns(CHAIN);
  let order = [...CHAIN.filter((m) => !cooling.has(m)), ...CHAIN.filter((m) => cooling.has(m))];
  // The Flash-Lite models moved up by fastFirst: their answers have to pass `accept`.
  // They usually answer in 1–3 s, the bigger models in 5–8 s, but either Flash-Lite can
  // be overloaded for a while, so both are asked.
  const quick = req.fastFirst ? order.slice(1).filter((m) => !cooling.has(m) && /flash-lite/.test(m)) : [];
  order = [order[0], ...quick, ...order.slice(1).filter((m) => !quick.includes(m))];
  const startWith = (req.startWith ?? (req.fastFirst ? 1 : 2)) + quick.length;
  const stopAll = new AbortController();

  return new Promise<ImageJsonResult>((resolve) => {
    let next = 0;
    let running = 0;
    let finished = false;
    let hedge: ReturnType<typeof setTimeout> | undefined;
    let fallback: { text: string; model: string } | undefined;
    let weakAnswers = 0;
    const rejected: string[] = [];
    const fail = (): ImageJsonResult =>
      fallback ? { ok: true, ...fallback, attempts } : { ok: false, reason: summariseFailure(attempts), attempts };
    const finish = (r: ImageJsonResult) => {
      if (finished) return;
      finished = true;
      clearTimeout(hedge);
      stopAll.abort();
      resolve(r);
    };
    const launch = () => {
      if (finished || running >= MAX_PARALLEL) return;
      if (next >= order.length || left() < 4_000) {
        if (running === 0) finish(fail());
        return;
      }
      const m = order[next++];
      running++;
      clearTimeout(hedge);
      hedge = setTimeout(launch, HEDGE_MS);
      void callModel(req, m, key, Math.min(req.attemptMs ?? 15_000, left()), stopAll.signal).then((r) => {
        running--;
        if (finished) return; // cancelled after another model answered
        attempts.push(r.attempt);
        if (r.cooldownSec) void setModelCooldown(m, r.cooldownSec);
        const verdict = r.attempt.outcome === "ok" ? (req.judge?.(r.text ?? "") ?? "good") : undefined;
        if (verdict === "bad") r.attempt.outcome = "bad_output";
        if (verdict === "weak") {
          fallback ??= { text: r.text ?? "", model: m };
          if (++weakAnswers >= WEAK_ENOUGH) return finish(fail());
        }
        if (verdict === "good" && r.text !== undefined) {
          const text = r.text;
          if (!quick.includes(m) || !req.accept || req.accept(text) || rejected.some((t) => req.agree?.(t, text))) {
            return finish({ ok: true, text, model: m, attempts });
          }
          rejected.push(text);
          log(req.evt, { model: m, note: "quick answer failed the check; waiting for a bigger model" });
          fallback = { text, model: m };
          if (running === 0) launch(); // nothing else is asking: start the next model
          return;
        }
        launch(); // no use: ask the next model now
      });
    };
    for (let i = 0; i < Math.min(startWith, MAX_PARALLEL); i++) launch();
  });
}
