import { describe, expect, it, vi } from "vitest";
import { makeBackup } from "@/lib/backup";

vi.mock("server-only", () => ({}));
vi.mock("next/server", () => ({ after: (fn: () => unknown) => void fn() }));
const { GET, PUT } = await import("./route");

const call = (method: string, cookie?: string, body?: unknown) =>
  new Request("http://test/api/keep", { method, headers: cookie ? { cookie } : {}, body: body === undefined ? undefined : JSON.stringify(body) });
const copy = (title: string) => makeBackup({ "bs:history": [{ id: "AbCdEfGhIjKlMnOp", title }], "bs:tokens": { AbCdEfGhIjKlMnOp: "secret-token" } });
const cookieFrom = (r: Response) => r.headers.get("set-cookie")!.split(";")[0];

describe("a browser's safety copy", () => {
  it("comes back to the browser that saved it, newest version, and to no other", async () => {
    const saved = await PUT(call("PUT", undefined, copy("Dinner")));
    expect(saved.headers.get("set-cookie")).toMatch(/HttpOnly; Secure; SameSite=Lax/);
    const mine = cookieFrom(saved);
    expect(cookieFrom(await PUT(call("PUT", `a=1; ${mine}`, copy("Dinner 2"))))).toBe(mine);
    expect((await (await GET(call("GET", `a=1; ${mine}; b=2`))).json()).data["bs:history"][0].title).toBe("Dinner 2");
    expect((await GET(call("GET"))).status).toBe(204);
    const wrongKey = mine.slice(0, -43) + "A".repeat(43);
    expect((await GET(call("GET", wrongKey))).status).toBe(204);
  });

  it("is unreadable in the database", async () => {
    await PUT(call("PUT", undefined, copy("Very private dinner")));
    const store = (globalThis as unknown as { __bsMem: Map<string, unknown> }).__bsMem;
    const kept = [...store].filter(([k]) => k.startsWith("keep:"));
    expect(kept.length).toBeGreaterThan(0);
    expect(JSON.stringify(kept)).not.toMatch(/private|secret-token/);
  });

  it("refuses anything that isn't a backup", async () => {
    expect((await PUT(call("PUT", undefined, { hello: 1 }))).status).toBe(400);
  });
});
