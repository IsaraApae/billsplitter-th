"use client";

import { ChevronLeft, ChevronRight, ClipboardCheck, ReceiptText, SlidersHorizontal, UsersRound } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { calculate } from "@/lib/calc";
import { rememberPeople, rememberPromptPays } from "@/lib/client/friendsStore";
import { claimSplit } from "@/lib/client/claim";
import { getTrips, saveTrip, takeTripPeople } from "@/lib/client/trips";
import { copyWhenReady, markLinkCopied } from "@/lib/client/clipboard";
import { askConfirm } from "@/lib/client/confirm";
import { hasPendingScan, SCAN_EVENT } from "@/lib/client/pendingScan";
import { getProfile, paymentFromProfile } from "@/lib/client/profile";
import {
  getEditToken,
  historyFromDoc,
  load,
  remove,
  save,
  setEditToken,
  upsertHistory,
} from "@/lib/client/storage";
import { billDate, defaultTitle, newDoc, toDay } from "@/lib/draft";
import { toPeople } from "@/lib/friends";
import { inOriginal, setCurrency, toBaht } from "@/lib/fx";
import { isCurrency } from "@/lib/money";
import { paymentSummary, settlesDirectly } from "@/lib/settle";
import { splitVersion } from "@/lib/shareVersion";
import type { Person, SplitDoc } from "@/lib/types";
import { CrewSheet } from "../CrewSheet";
import { Pawn, Queen } from "../Poster";
import { Callout, ICON, Money, cx } from "../ui";
import { ExtrasStep } from "./ExtrasStep";
import { ItemsStep } from "./ItemsStep";
import { PeopleStep } from "./PeopleStep";
import { ReviewStep } from "./ReviewStep";

const STEPS = [
  { label: "Items", Icon: ReceiptText },
  { label: "People", Icon: UsersRound },
  { label: "Extras", Icon: SlidersHorizontal },
  { label: "Review", Icon: ClipboardCheck },
] as const;
const LAST = STEPS.length - 1;
const DRAFT_KEY = "bs:draft";

export interface DraftState {
  doc: SplitDoc;
  step: number;
  /** id of the shared split being edited (set after the first share) */
  editingId: string | null;
  /** the trip this new bill goes into once shared */
  tripId?: string;
}

export type SetDoc = (fn: (d: SplitDoc) => SplitDoc) => void;

function freshState(): DraftState {
  const profile = getProfile();
  const doc = newDoc(paymentFromProfile(profile));
  doc.people = toPeople({ name: profile.name, emoji: profile.emoji, color: profile.color }, []);
  return { doc, step: 0, editingId: null };
}

/**
 * Whether a saved draft has the shape the steps rely on. A draft from an older
 * version, or one damaged in storage, would otherwise break the home page for good.
 * (A light check rather than the full schema, to keep zod off the page.)
 */
function usableDraft(s: DraftState | null): s is DraftState {
  const d = s?.doc as Partial<SplitDoc> | undefined;
  return (
    !!d &&
    d.v === 1 &&
    typeof d.createdAt === "string" &&
    typeof d.title === "string" &&
    typeof d.currency === "string" &&
    Array.isArray(d.items) &&
    Array.isArray(d.people) &&
    typeof d.discount === "object" &&
    d.discount !== null &&
    Array.isArray(d.discount.itemIds) &&
    typeof d.service === "object" &&
    typeof d.vat === "object" &&
    typeof d.payment === "object" &&
    typeof d.receipt === "object" &&
    Number.isInteger(s!.step) &&
    s!.step >= 0 &&
    s!.step <= LAST
  );
}

/** Initial state from localStorage, or a request to load a shared split (?edit=id). */
function boot(editId: string | null, trip: { id: string; currency: string | null } | null): { draft: DraftState; editId: string | null; error: string | null; isNew: boolean } {
  const saved = load<DraftState | null>(DRAFT_KEY, null);
  const isNew = !usableDraft(saved);
  let draft = isNew ? freshState() : saved!;
  // A draft nobody has started (no items, no date picked) belongs to today.
  if (!draft.editingId && draft.doc.items.length === 0 && !draft.doc.date && toDay(new Date(draft.doc.createdAt)) !== toDay(new Date())) {
    draft = { ...draft, doc: { ...draft.doc, createdAt: new Date().toISOString() } };
  }
  if (trip && !draft.editingId) {
    const { doc } = draft;
    // An untouched draft starts in the trip's currency.
    const start = trip.currency && isCurrency(trip.currency) && doc.items.length === 0 && doc.currency === "THB";
    const people = doc.items.length === 0 ? takeTripPeople() : null;
    draft = { ...draft, tripId: trip.id, doc: { ...(start ? setCurrency(doc, trip.currency!) : doc), ...(people ? { people } : {}) } };
  }
  if (!editId) return { draft, editId: null, error: null, isNew };
  if (!getEditToken(editId))
    return { draft, editId: null, error: "You can only edit splits created on this device.", isNew: false };
  return { draft, editId, error: null, isNew: false };
}

export function Wizard() {
  // Read ?edit from the router, not window.location: on a client-side
  // navigation (Shared page → "Edit this split") this component can render
  // before the address bar changes, and would miss the request.
  const search = useSearchParams();
  const editParam = search.get("edit");
  const tripParam = search.get("trip");
  const router = useRouter();
  const [init] = useState(() => boot(editParam, tripParam ? { id: tripParam, currency: search.get("cur") } : null));
  const [state, setState] = useState<DraftState | null>(init.editId ? null : init.draft);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(init.error);
  const [crewOpen, setCrewOpen] = useState(init.isNew && !init.editId && init.draft.doc.people.length < 2);
  const loadingEdit = state === null;

  // Load a shared split for editing.
  useEffect(() => {
    if (window.location.search) window.history.replaceState(null, "", "/");
    const { editId, draft } = init;
    if (!editId) return;
    fetch(`/api/splits/${editId}`, { cache: "no-store" })
      .then(async (r) => {
        const data = await r.json().catch(() => null);
        if (!r.ok || !data?.doc) throw new Error(data?.message ?? "Couldn't load that split.");
        setState({ doc: inOriginal(data.doc), step: 0, editingId: editId });
      })
      .catch((e: Error) => {
        setState(draft);
        setError(navigator.onLine ? e.message : "You're offline — couldn't load the split.");
      });
  }, [init]);

  useEffect(() => {
    if (state) save(DRAFT_KEY, state);
  }, [state]);

  // A photo picked with the navigation's Scan button: open the Items step so it can be read.
  useEffect(() => {
    const open = () => setState((s) => (!s || s.step === 0 ? s : { ...s, step: 0 }));
    if (hasPendingScan()) open();
    window.addEventListener(SCAN_EVENT, open);
    return () => window.removeEventListener(SCAN_EVENT, open);
  }, []);

  // The home poster shrinks to a strip once there's work on the page.
  const working = !!state && (state.step > 0 || state.doc.items.length > 0);
  useEffect(() => {
    document.documentElement.toggleAttribute("data-compact", working);
  }, [working]);

  // Rounding is for what friends pay, so in another currency only the baht amounts are rounded.
  const calc = useMemo(() => (state ? calculate(state.doc.fx ? { ...state.doc, roundUp: false } : state.doc) : null), [state]);
  // What friends pay: the bill in baht (the same bill when it's in baht already).
  const pay = useMemo(() => {
    if (!state) return null;
    const doc = toBaht(state.doc);
    return { doc, calc: calculate(doc) };
  }, [state]);

  if (!state || !calc || !pay || loadingEdit) {
    return (
      <div className="mx-auto max-w-2xl p-6 text-center text-ink-2" aria-live="polite">
        {loadingEdit ? "Loading split…" : ""}
      </div>
    );
  }

  const { doc, step } = state;
  const setDoc: SetDoc = (fn) => setState((s) => (s ? { ...s, doc: fn(s.doc) } : s));
  const go = (n: number) => {
    setError(null);
    setState((s) => (s ? { ...s, step: n } : s));
    window.scrollTo({ top: 0, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  };

  const setPeople = (people: Person[]) =>
    setDoc((d) => {
      const ids = new Set(people.map((p) => p.id));
      return { ...d, people, items: d.items.map((it) => ({ ...it, assigned: it.assigned.filter((a) => ids.has(a)) })) };
    });

  async function startNew() {
    if (
      doc.items.length &&
      !(await askConfirm({ title: "Discard this draft?", message: "Start a new split instead.", confirmLabel: "Discard", destructive: true }))
    )
      return;
    remove(DRAFT_KEY);
    setError(null);
    setState(freshState());
    setCrewOpen(true);
  }

  async function finish() {
    if (!calc?.complete) return;
    setBusy(true);
    setError(null);
    const clean: SplitDoc = toBaht({
      ...doc,
      title: doc.title.trim() || defaultTitle(billDate(doc)),
      people: doc.people.map((p, i) => ({ ...p, name: p.name.trim() || `Person ${i + 1}` })),
      items: doc.items.map((it, i) => ({ ...it, name: it.name.trim() || `Item ${i + 1}` })),
      payment: doc.payment?.custom ? doc.payment : paymentFromProfile(getProfile()),
    });
    // Copy the link as part of this tap (phones only allow copying then); it's filled in once saved.
    let giveLink: (url: string) => void = () => {};
    let noLink: () => void = () => {};
    const link = new Promise<string>((resolve, reject) => {
      giveLink = resolve;
      noLink = () => reject(new Error("not saved"));
    });
    const copied = copyWhenReady(link);
    try {
      const editing = state!.editingId;
      const token = editing ? getEditToken(editing) : null;
      const res = await fetch(editing ? `/api/splits/${editing}` : "/api/splits", {
        method: editing ? "PUT" : "POST",
        headers: { "Content-Type": "application/json", ...(token ? { "x-edit-token": token } : {}) },
        body: JSON.stringify(clean),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.message ?? `Saving failed (${res.status}).`);
      const id: string = editing ?? data.id;
      if (!editing) setEditToken(id, data.token);
      // So friends' "What I owe" finds this bill even if they never get its link.
      const editToken = editing ? token : data.token;
      const claimed = editToken ? claimSplit(id, editToken) : null;
      rememberPeople(clean.people);
      if (settlesDirectly(clean))
        rememberPromptPays([...(clean.prepaid ?? []), ...(clean.paidBy ? [{ ...clean.paidBy, amount: 0 }] : [])]);
      upsertHistory({
        id,
        title: clean.title,
        ...historyFromDoc(clean),
        total: calculate(clean).total,
        currency: clean.currency,
        ...paymentSummary(clean, { paid: [], partial: {} }),
      });
      // The same link as the page's Copy link (?v= refreshes chat previews after an edit).
      giveLink(`${window.location.origin}/s/${id}?v=${splitVersion(clean)}`);
      if (await Promise.race([copied, new Promise<boolean>((done) => setTimeout(() => done(false), 1500))])) markLinkCopied(id);
      // Straight to the bill's own page (it has Share and Copy link); the next split starts fresh.
      remove(DRAFT_KEY);
      // In a trip: put it in, and go back there. If that fails, the bill's page (it can be added from the trip later).
      const trip = !editing && state!.tripId;
      const inTrip =
        trip &&
        (await claimed
          ?.then(() => saveTrip(trip, { add: [id] }))
          .then(() => true)
          .catch(() => false));
      router.push(inTrip ? `/t/${trip}` : `/s/${id}`);
      return; // stays "Saving…" until the page opens
    } catch (e) {
      noLink();
      setError(
        !navigator.onLine
          ? "You're offline. Your draft is saved — try again when you're connected."
          : (e as Error).message || "Saving failed.",
      );
    }
    setBusy(false);
  }

  const canNext = [doc.items.length > 0, doc.people.length > 0, true, calc.complete][step] ?? true;
  const nextHint = [
    "Add at least one item",
    "Add at least one person",
    "",
    doc.people.length === 0 ? "Add people first" : `${calc.unassignedItemIds.length} item(s) not assigned`,
  ][step];

  return (
    <div className="mx-auto max-w-2xl px-4 pb-[150px] md:pb-44">
      {/* The steps are a rank of a chessboard; the pawn walks along it and promotes as the split is saved. */}
      <nav aria-label="Steps" className="mb-6">
        <div className="rank" style={{ "--step": step } as CSSProperties}>
          <span className="rank-track" aria-hidden />
          <ol className="relative grid grid-cols-4">
            {STEPS.map(({ label, Icon }, i) => {
              const current = i === step;
              return (
                <li key={label}>
                  <button
                    type="button"
                    disabled={current}
                    onClick={() => go(i)}
                    aria-current={current ? "step" : undefined}
                    className={cx("rank-square disabled:cursor-default", !current && (i < step ? "text-accent-strong" : "text-ink-2"))}
                  >
                    <Icon size={22} {...ICON} aria-hidden />
                    {label}
                  </button>
                </li>
              );
            })}
          </ol>
          <span className="rank-piece" aria-hidden>
            {busy ? (
              <span className="rank-promote">
                <Queen size={15} />
              </span>
            ) : (
              <Pawn size={15} />
            )}
          </span>
        </div>
      </nav>

      {state.editingId && (
        <div className="mb-4">
          <Callout tone="info">Editing a shared split — saving updates the same link.</Callout>
        </div>
      )}

      {!state.editingId && state.tripId && (
        <div className="mb-4">
          <Callout tone="info">
            Goes into {getTrips().find((t) => t.id === state.tripId)?.title ?? "your trip"}.{" "}
            <button type="button" className="font-bold underline" onClick={() => setState((s) => (s ? { ...s, tripId: undefined } : s))}>
              Not this one
            </button>
          </Callout>
        </div>
      )}

      {/* A new draft (Discard & start over) starts its steps afresh, even on the same step. */}
      <div key={`${step}:${doc.createdAt}`}>
        {step === 0 && <ItemsStep doc={doc} setDoc={setDoc} calc={calc} editing={!!state.editingId} />}
        {step === 1 && <PeopleStep doc={doc} setDoc={setDoc} calc={calc} onPickFriends={() => setCrewOpen(true)} />}
        {step === 2 && <ExtrasStep doc={doc} setDoc={setDoc} calc={calc} pay={pay} />}
        {step === 3 && <ReviewStep doc={pay.doc} setDoc={setDoc} calc={pay.calc} goTo={go} />}
      </div>

      {doc.items.length > 0 && (
        <div className="mt-8 text-center">
          <button type="button" className="btn-ghost text-[15px]" onClick={startNew}>
            Discard draft & start over
          </button>
        </div>
      )}

      <CrewSheet
        open={crewOpen}
        onClose={() => setCrewOpen(false)}
        people={doc.people}
        onConfirm={(people) => {
          setPeople(people);
          setCrewOpen(false);
        }}
      />

      {/* Action bar: above the navigation on phones, at the bottom on desktop. */}
      <div className="pointer-events-none fixed inset-x-0 bottom-[calc(var(--dock-h)+8px)] z-40 px-4 md:bottom-4">
        <div className="raised pointer-events-auto mx-auto max-w-2xl rounded-[10px] p-2">
          {error && (
            <div className="mb-2">
              <Callout tone="error">{error}</Callout>
            </div>
          )}
          <div className="flex items-center gap-2">
            {step > 0 && (
              <button type="button" className="press raised-flat grid size-11 shrink-0 place-items-center rounded-full text-ink" aria-label="Back" onClick={() => go(step - 1)}>
                <ChevronLeft size={22} {...ICON} />
              </button>
            )}
            <div className="min-w-0 flex-1 px-2 leading-tight">
              <span className="block truncate text-[13px] text-ink-2">
                {!canNext && nextHint ? <span className="text-warn">{nextHint}</span> : "Grand total"}
              </span>
              <Money
                value={step === LAST ? pay.calc.total : calc.total}
                currency={step === LAST ? pay.doc.currency : doc.currency}
                className="font-display text-[20px] font-black"
              />
            </div>
            {step < LAST && (
              <button type="button" className="btn-primary h-11 shrink-0 px-5" disabled={!canNext} onClick={() => go(step + 1)}>
                Next
                <ChevronRight size={20} {...ICON} aria-hidden />
              </button>
            )}
            {step === LAST && (
              <button type="button" className="btn-primary h-11 shrink-0 px-5" disabled={!canNext || busy} onClick={finish}>
                {busy ? "Saving…" : state.editingId ? "Save & share" : "Finish & share"}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
