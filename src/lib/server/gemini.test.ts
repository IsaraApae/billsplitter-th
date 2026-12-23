import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("./redis", () => ({ getModelCooldowns: async () => new Set<string>(), setModelCooldown: async () => {} }));

const { readImageJson } = await import("./gemini");

/** Fake Gemini: each model answers `text` (or fails with `status`) after `ms`. */
function fakeGemini(models: Record<string, { ms: number; text?: string; status?: number }>) {
  const started: string[] = [];
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    const model = /models\/([^:]+):/.exec(url)![1];
    started.push(model);
    const m = models[model] ?? { ms: 10, status: 503 };
    return new Promise<Response>((resolve, reject) => {
      const t = setTimeout(() => {
        if (m.status) return resolve(new Response("{}", { status: m.status }));
        resolve(Response.json({ candidates: [{ content: { parts: [{ text: m.text }] } }] }));
      }, m.ms);
      init.signal?.addEventListener("abort", () => {
        clearTimeout(t);
        reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
      });
    });
  });
  return started;
}

const req = (accept?: (t: string) => boolean) => ({
  evt: "test",
  prompt: "read it",
  schema: {},
  legacySchema: {},
  mime: "image/jpeg",
  data: "",
  fastFirst: true,
  accept,
});

describe("readImageJson with fastFirst", () => {
  beforeEach(() => {
    process.env.GEMINI_API_KEY = "test";
    vi.spyOn(console, "info").mockImplementation(() => {});
  });
  afterEach(() => vi.unstubAllGlobals());

  it("doesn't wait for a slow Flash-Lite when the other one answers", async () => {
    fakeGemini({
      "gemini-helium": { ms: 300, text: "best" },
      "gemini-3.5-flash-lite": { ms: 300, text: "lite" },
      "gemini-3.1-flash-lite": { ms: 20, text: "older lite" },
    });
    expect(await readImageJson(req())).toMatchObject({ ok: true, text: "older lite", model: "gemini-3.1-flash-lite" });
  });

  it("checks both Flash-Lites' answers", async () => {
    fakeGemini({
      "gemini-helium": { ms: 80, text: "good" },
      "gemini-3.5-flash-lite": { ms: 30, text: "bad" },
      "gemini-3.1-flash-lite": { ms: 20, text: "bad" },
    });
    expect(await readImageJson(req((t) => t === "good"))).toMatchObject({ ok: true, text: "good", model: "gemini-helium" });
  });

  it("starts both Flash-Lites with the best model and takes the quickest answer", async () => {
    const started = fakeGemini({
      "gemini-helium": { ms: 200, text: "best" },
      "gemini-3.5-flash-lite": { ms: 20, text: "lite" },
    });
    const r = await readImageJson(req());
    expect(started.slice(0, 3)).toEqual(["gemini-helium", "gemini-3.5-flash-lite", "gemini-3.1-flash-lite"]);
    expect(r).toMatchObject({ ok: true, text: "lite", model: "gemini-3.5-flash-lite" });
  });

  it("waits for the best model when the quick answer fails the check", async () => {
    const started = fakeGemini({
      "gemini-helium": { ms: 80, text: "good" },
      "gemini-3.5-flash-lite": { ms: 20, text: "bad" },
      "gemini-3.1-flash-lite": { ms: 200, text: "bad" },
    });
    const r = await readImageJson(req((t) => t === "good"));
    expect(r).toMatchObject({ ok: true, text: "good", model: "gemini-helium" });
    expect(started).toHaveLength(3); // no extra model started for the rejected answer
  });

  it("takes two quick answers that agree without waiting for the best model", async () => {
    fakeGemini({
      "gemini-helium": { ms: 300, text: "best" },
      "gemini-3.5-flash-lite": { ms: 30, text: "part" },
      "gemini-3.1-flash-lite": { ms: 20, text: "part" },
    });
    const r = await readImageJson({ ...req(() => false), agree: (a, b) => a === b });
    expect(r).toMatchObject({ ok: true, text: "part", model: "gemini-3.5-flash-lite" });
  });

  it("waits for the best model when the quick answers differ", async () => {
    fakeGemini({
      "gemini-helium": { ms: 80, text: "best" },
      "gemini-3.5-flash-lite": { ms: 30, text: "121" },
      "gemini-3.1-flash-lite": { ms: 20, text: "127" },
    });
    const r = await readImageJson({ ...req(() => false), agree: (a, b) => a === b });
    expect(r).toMatchObject({ ok: true, text: "best", model: "gemini-helium" });
  });

  it("takes a bigger model's answer even when it fails the check (e.g. a part payment)", async () => {
    fakeGemini({
      "gemini-helium": { ms: 80, text: "part" },
      "gemini-3.5-flash-lite": { ms: 20, text: "lite-part" },
    });
    const r = await readImageJson(req((t) => t === "good"));
    expect(r).toMatchObject({ ok: true, text: "part", model: "gemini-helium" });
  });

  it("after a rejected quick answer, still replaces a busy model with the next one", async () => {
    const started = fakeGemini({
      "gemini-helium": { ms: 40, status: 503 },
      "gemini-3.5-flash-lite": { ms: 20, text: "bad" },
      "gemini-4-hydrogen": { ms: 40, text: "good" },
    });
    const r = await readImageJson(req((t) => t === "good"));
    expect(started.slice(0, 4)).toEqual(["gemini-helium", "gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-4-hydrogen"]);
    expect(r).toMatchObject({ ok: true, text: "good", model: "gemini-4-hydrogen" });
  });

  it("falls back to the rejected answer when nothing better comes", async () => {
    fakeGemini({
      "gemini-helium": { ms: 80, status: 503 },
      "gemini-3.5-flash-lite": { ms: 20, text: "bad" },
    });
    const r = await readImageJson(req((t) => t === "good"));
    expect(r).toMatchObject({ ok: true, text: "bad", model: "gemini-3.5-flash-lite" });
  });
});

describe("readImageJson with judge", () => {
  const judge = (text: string) => (text === "good" ? "good" : text === "none" ? "weak" : "bad") as "good" | "weak" | "bad";
  const judged = () => readImageJson({ evt: "test", prompt: "", schema: {}, legacySchema: {}, mime: "image/jpeg", data: "", judge });

  beforeEach(() => {
    process.env.GEMINI_API_KEY = "test";
    vi.spyOn(console, "info").mockImplementation(() => {});
  });
  afterEach(() => vi.unstubAllGlobals());

  it("asks the next model when one's answer is garbled", async () => {
    fakeGemini({
      "gemini-helium": { ms: 5, text: "{garbled" },
      "gemini-4-hydrogen": { ms: 5, text: "{garbled" },
      "gemini-3.8-flash": { ms: 20, text: "good" },
    });
    expect(await judged()).toMatchObject({ ok: true, text: "good", model: "gemini-3.8-flash" });
  });

  it("asks the next model when one refuses the photo", async () => {
    fakeGemini({
      "gemini-helium": { ms: 5, status: 403 },
      "gemini-4-hydrogen": { ms: 20, text: "good" },
    });
    expect(await judged()).toMatchObject({ ok: true, text: "good", model: "gemini-4-hydrogen" });
  });

  it("gets a second opinion when a model finds nothing", async () => {
    fakeGemini({
      "gemini-helium": { ms: 5, text: "none" },
      "gemini-4-hydrogen": { ms: 20, text: "good" },
    });
    expect(await judged()).toMatchObject({ ok: true, text: "good" });
  });

  it("accepts nothing found once two models agree", async () => {
    const started = fakeGemini({
      "gemini-helium": { ms: 5, text: "none" },
      "gemini-4-hydrogen": { ms: 5, text: "none" },
    });
    expect(await judged()).toMatchObject({ ok: true, text: "none" });
    expect(started.length).toBeLessThan(6);
  });

  it("says why when every model fails", async () => {
    const all = ["helium", "4-hydrogen", "3.8-flash", "3.6-flash", "3.5-flash-lite", "3.1-flash-lite"];
    fakeGemini(Object.fromEntries(all.map((m) => [`gemini-${m}`, { ms: 1, text: "{garbled" }])));
    expect(await judged()).toMatchObject({ ok: false, reason: "bad_output" });
  });
});
