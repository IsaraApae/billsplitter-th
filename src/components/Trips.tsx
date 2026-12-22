"use client";

import { Check, ChevronRight, Luggage, Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { byBillDate, getEditToken, getHistory } from "@/lib/client/storage";
import { createTrip, getTrips } from "@/lib/client/trips";
import { langOf } from "@/lib/lang";
import { Callout, ICON, Money, Section, Sheet, cx } from "./ui";

/** Ticks for the bills this phone made (`not`: ones already in the trip). */
export function BillPicker({ picked, onChange, not = [] }: { picked: string[]; onChange: (ids: string[]) => void; not?: string[] }) {
  const [bills] = useState(() => byBillDate(getHistory()).filter((h) => getEditToken(h.id)));
  const shown = bills.filter((h) => !not.includes(h.id));
  if (shown.length === 0) return <p className="card p-5 text-[15px] text-ink-2">No bills to add yet. You can add them later.</p>;
  return (
    <ul className="card rows overflow-hidden" role="group" aria-label="Bills in this trip">
      {shown.map((h) => {
        const on = picked.includes(h.id);
        return (
          <li key={h.id}>
            <button
              type="button"
              role="checkbox"
              aria-checked={on}
              className="flex min-h-[56px] w-full items-center gap-3 py-2 pr-5 pl-4 text-left"
              onClick={() => onChange(on ? picked.filter((x) => x !== h.id) : [...picked, h.id])}
            >
              <span
                aria-hidden
                className={cx("grid size-7 shrink-0 place-items-center rounded-full", on ? "bg-accent-fill text-accent-ink" : "border-2 border-[var(--line)]")}
              >
                {on && <Check size={16} {...ICON} />}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-semibold" {...langOf(h.title)}>{h.title}</span>
                <span className="block text-[13px] text-ink-2">
                  {new Date(h.createdAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}
                </span>
              </span>
              <Money value={h.total} currency={h.currency} />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** On History: this phone's trips, and making a new one. */
export function Trips() {
  const router = useRouter();
  const [trips] = useState(getTrips);
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function create() {
    if (busy || !title.trim()) return;
    setBusy(true);
    setError(null);
    try {
      router.push(`/t/${await createTrip(title.trim(), picked)}`);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <Section title="Trips">
      <ul className="card rows overflow-hidden">
        {trips.map((t) => (
          <li key={t.id}>
            <Link href={`/t/${t.id}`} className="flex min-h-[56px] items-center gap-3 pr-4 pl-5">
              <Luggage size={22} {...ICON} className="shrink-0 text-accent" aria-hidden />
              <span className="min-w-0 flex-1 truncate font-semibold" {...langOf(t.title)}>{t.title}</span>
              <ChevronRight size={20} {...ICON} className="shrink-0 text-ink-3" aria-hidden />
            </Link>
          </li>
        ))}
        <li>
          <button type="button" className="flex min-h-[56px] w-full items-center gap-3 px-5 text-left font-semibold text-accent" onClick={() => setOpen(true)}>
            <Plus size={22} {...ICON} aria-hidden /> New trip
          </button>
        </li>
      </ul>
      {trips.length === 0 && (
        <p className="px-5 text-[13px] text-ink-2">Put several bills together: what you owe each other cancels out, and what&apos;s left is paid in baht.</p>
      )}
      <Sheet open={open} onClose={() => setOpen(false)} title="New trip" onConfirm={create} confirmLabel="Create trip" confirmDisabled={busy || !title.trim()}>
        <div className="space-y-4">
          <input
            className="input font-semibold"
            placeholder="Name, e.g. Osaka 2026"
            aria-label="Trip name"
            maxLength={80}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
          {error && <Callout tone="error">{error}</Callout>}
          <Section title="Bills">
            <BillPicker picked={picked} onChange={setPicked} />
          </Section>
          <button type="button" className="btn-primary h-12 w-full" disabled={busy || !title.trim()} onClick={create}>
            {busy ? "Creating…" : "Create trip"}
          </button>
        </div>
      </Sheet>
    </Section>
  );
}
