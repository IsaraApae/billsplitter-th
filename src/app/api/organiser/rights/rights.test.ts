import { expect, it, vi } from "vitest";
import { newDoc } from "@/lib/draft";
import type { SplitDoc } from "@/lib/types";

vi.mock("server-only", () => ({}));
vi.mock("next/server", () => ({ after: (fn: () => unknown) => void fn() }));
const { canEditSplit, claimSplits, createSplit, updateSplit } = await import("@/lib/server/redis");
const { POST } = await import("./route");

const doc: SplitDoc = { ...newDoc(), title: "Dinner", mode: "equal", people: [{ id: "me", name: "Isara" }, { id: "mint", name: "Mint" }], items: [{ id: "i", name: "x", qty: 1, price: 1000, assigned: [] }] };
const ask = async (owner: string, splits: string[]) =>
  (await (await POST(new Request("http://test", { method: "POST", body: JSON.stringify({ owner, splits }) }))).json()).tokens as Record<string, string>;
const ME = "phone-rights-test-01";
const OTHER = "phone-rights-test-02";

it("gives the maker's phone its edit right back, on its own bills only", async () => {
  const mine = await createSplit(doc);
  const unclaimed = await createSplit(doc);
  await claimSplits(ME, [mine]);
  expect(await ask(OTHER, [mine.id, unclaimed.id])).toEqual({});
  const got = await ask(ME, [mine.id, unclaimed.id]);
  expect(Object.keys(got)).toEqual([mine.id]);
  expect(await canEditSplit(mine.id, got[mine.id])).toBe(true);
  expect(await canEditSplit(unclaimed.id, got[mine.id])).toBe(false);
  expect(await updateSplit(mine.id, got[mine.id], { ...doc, title: "Dinner 2" })).toBe("ok");
  expect(await canEditSplit(mine.id, mine.token)).toBe(true); // the first token still works
});
