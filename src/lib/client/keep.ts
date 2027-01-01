"use client";

import { BACKUP_KEYS, makeBackup, mergeBackup, parseBackup, type BackupData } from "../backup";
import { getHistory, load, save } from "./storage";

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
      const had = getHistory().length;
      if (copy) restoreAll(copy.data);
      kept = { sum: "", at: 0 };
      save(KEPT, kept);
      // Every page reads these on load.
      if (getHistory().length > had) return window.location.reload();
    }
    // Only for someone with splits of their own (or who had some): friends opening a bill have nothing to lose.
    if (getHistory().length === 0 && !kept.sum) return;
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
