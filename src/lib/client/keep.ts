"use client";

import { BACKUP_KEYS, makeBackup, mergeBackup, parseBackup, type BackupData } from "../backup";
import { getDeviceKey, getEditToken, getHistory, getSeen, load, save, setEditToken } from "./storage";

/** What was last saved: erased along with everything else, so without it this browser first asks for its copy. */
const KEPT = "bs:kept";
type Kept = { sum: string; at: number };
/** Saved again after this long even if nothing changed, so the cookie and the copy don't run out. */
const AGAIN_MS = 7 * 86_400_000;

/** Everything a backup holds. */
export function readAll(): BackupData {
  const data: BackupData = {};
  for (const k of BACKUP_KEYS) {
    const v = load<unknown>(k, undefined);
    if (v !== undefined) data[k] = v;
  }
  return data;
}

/** Adds a backup to what's here. */
export function restoreAll(data: BackupData): void {
  const merged = mergeBackup(readAll(), data);
  for (const k of BACKUP_KEYS) if (merged[k] !== undefined) save(k, merged[k]);
}

function sumOf(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 33) ^ s.charCodeAt(i)) >>> 0;
  return `${s.length}.${h.toString(36)}`;
}

const ASKED = "bs:rights";

/**
 * Edit rights for History's bills that lack them (the browser erased them): with them come ticking, editing and the slips
 * friends uploaded. Asked at most twice a day; says whether any came back.
 */
async function rightsBack(): Promise<boolean> {
  const ids = getHistory().map((h) => h.id).filter((id) => !getEditToken(id));
  const asked = load<{ n: number; at: number; owner: string } | null>(ASKED, null);
  const owner = getDeviceKey();
  if (ids.length === 0 || (asked && asked.n === ids.length && asked.owner === owner.slice(0, 6) && Date.now() - asked.at < 12 * 3_600_000)) return false;
  const r = await fetch("/api/organiser/rights", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ owner, splits: ids }) });
  if (!r.ok) return false;
  const { tokens } = (await r.json()) as { tokens: Record<string, string> };
  for (const [id, t] of Object.entries(tokens)) setEditToken(id, t);
  save(ASKED, { n: ids.length - Object.keys(tokens).length, at: Date.now(), owner: owner.slice(0, 6) });
  return Object.keys(tokens).length > 0;
}

let busy = false;

/**
 * Brings History back if the browser erased it, else saves the copy when something changed. Nothing is saved until this
 * browser's copy has been asked for, so an emptied History never replaces a full one.
 */
export async function keepSafe(): Promise<void> {
  if (busy) return;
  busy = true;
  try {
    let kept = load<Kept | null>(KEPT, null);
    if (!kept) {
      const r = await fetch("/api/keep", { cache: "no-store" });
      if (!r.ok) return; // (offline, or the server's busy: asked again later)
      const copy = r.status === 204 ? null : parseBackup(await r.text());
      const count = () => getHistory().length + getSeen().length;
      const had = count();
      if (copy) restoreAll(copy.data);
      kept = { sum: "", at: 0 };
      save(KEPT, kept);
      // Every page reads these on load.
      if (count() > had) return window.location.reload();
    }
    if (await rightsBack()) return window.location.reload();
    // Only for someone with bills, their own or friends' (or who had some).
    if (getHistory().length === 0 && getSeen().length === 0 && !kept.sum) return;
    const data = readAll();
    const sum = sumOf(JSON.stringify(data));
    if (sum === kept.sum && Date.now() - kept.at < AGAIN_MS) return;
    const r = await fetch("/api/keep", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(makeBackup(data)) });
    if (r.ok) save(KEPT, { sum, at: Date.now() });
  } catch {
    /* offline: next time */
  } finally {
    busy = false;
  }
}
