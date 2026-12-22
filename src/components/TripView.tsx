"use client";

import { ChevronRight, PartyPopper, Plus, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { calculate, ORGANISER_ID } from "@/lib/calc";
import { askConfirm } from "@/lib/client/confirm";
import { useBrowserValue } from "@/lib/client/hooks";
import { getEditToken, load, remove } from "@/lib/client/storage";
import { getTrips, rememberTrip, saveTrip, startTripBill } from "@/lib/client/trips";
import { billDate, billDay } from "@/lib/draft";
import { originalCalc, rateLine, rateSource } from "@/lib/fx";
import { langOf } from "@/lib/lang";
import { currencyExponent, wholeUnitName } from "@/lib/money";
import type { Transfer } from "@/lib/settle";
import { settleTrip, unpaidLines, type Trip, type TripBill, type TripResult } from "@/lib/trip";
import type { Fx, Person } from "@/lib/types";
import { FxRow } from "./FxRows";
import { PaidMark } from "./Payments";
import { organiserQr, payerQr, PayQr, usePrefetchQr, type PayQrSource } from "./PayQr";
import { BillHeader } from "./Poster";
import { ShareButtons } from "./ShareButtons";
import { TransferRow } from "./Transfers";
import { BillPicker } from "./Trips";
import { Avatar, Callout, ICON, Money, Section, Sheet } from "./ui";

const day = (d: Date) => d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });

/** How to pay someone, from the newest bill that says so. */
function payTo(id: string, bills: TripBill[], who: TripResult["who"]): { qr: PayQrSource | null; note: string } {
  const newest = [...bills].sort((a, b) => billDate(b.doc).getTime() - billDate(a.doc).getTime());
  let note = "";
  for (const b of newest) {
    const there = [...(who.get(b.id) ?? [])].find(([, known]) => known === id)?.[0];
    if (!there) continue;
    const made = there === ORGANISER_ID; // they made this bill: its payment details are theirs
    const qr = made ? organiserQr(b.doc.payment, "THB") : payerQr(b.doc, there);
    if (made) note ||= b.doc.payment.note;
    if (qr) return { qr, note };
  }
  return { qr: null, note };
}

export function TripView({ id, trip: saved, bills }: { id: string; trip: Trip; bills: TripBill[] }) {
  const router = useRouter();
  const [trip, setTrip] = useState(saved);
  const [seen, setSeen] = useState(saved);
  if (seen !== saved) {
    // The server's newer copy (after a refresh).
    setSeen(saved);
    setTrip(saved);
  }
  const canEdit = useBrowserValue(() => getTrips().some((t) => t.id === id && t.mine), false);
  const url = `${useBrowserValue(() => window.location.origin, "")}/t/${id}`;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [paying, setPaying] = useState<Transfer | null>(null);
  const [adding, setAdding] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [asking, setAsking] = useState(false);

  const result = useMemo(() => settleTrip(trip, bills), [trip, bills]);
  const person = (pid: string): Person => result.people.find((p) => p.id === pid) ?? { id: pid, name: "?" };
  const openBills = bills.filter((b) => !trip.settled.includes(b.id));
  const left = result.transfers.reduce((s, t) => s + t.amount, 0);
  const ready = result.missing.length === 0;
  const allSquare = ready && result.transfers.length === 0;
  const unmarked = openBills.filter((b) => unpaidLines(b).length > 0);
  const expired = trip.bills.length - bills.length;
  const currencies = Object.keys(result.rates).filter((c) => c !== "THB" && result.nets.some((n) => n.currency === c));
  const only = result.nets.length === 1 && result.nets[0].currency !== "THB" ? result.rates[result.nets[0].currency] : undefined;
  // An average starts on the trip's own days.
  const days = bills.map((b) => billDay(b.doc)).sort();
  const span = days.length ? { from: days[0], to: days[days.length - 1] } : undefined;
  usePrefetchQr(result.transfers.length > 0);

  // Others may tick or add bills meanwhile: fresh data whenever the page is looked at again.
  useEffect(() => {
    const again = () => document.visibilityState === "visible" && router.refresh();
    document.addEventListener("visibilitychange", again);
    return () => document.removeEventListener("visibilitychange", again);
  }, [router]);

  /** Shows the change at once; puts it back if it can't be saved. */
  async function change(patch: Partial<Trip>): Promise<boolean> {
    setError(null);
    setBusy(true);
    setTrip((t) => ({ ...t, ...patch }));
    try {
      await saveTrip(id, patch);
      router.refresh();
      return true;
    } catch (e) {
      setTrip(saved);
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  // A typed rate is saved once the typing stops.
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  function setRate(fx: Fx, auto?: boolean) {
    if (auto && result.rates[fx.currency]) return;
    const rates = { ...trip.rates, [fx.currency]: fx };
    setTrip((t) => ({ ...t, rates }));
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void change({ rates }), 700);
  }

  const finish = () =>
    change({ paid: trip.paid.map((p) => ({ ...p, done: true })), settled: [...trip.settled, ...openBills.map((b) => b.id)] });

  // Bills in a finished round get ticked paid by the phone that made them, so History and
  // "What I owe" agree: now, or (a friend's bills) when that friend next opens the trip.
  const ticked = useRef(new Set<string>());
  useEffect(() => {
    rememberTrip({ id, title: saved.title });
    const due = bills.filter((b) => saved.settled.includes(b.id) && !ticked.current.has(b.id) && getEditToken(b.id));
    for (const b of due) {
      ticked.current.add(b.id);
      for (const l of unpaidLines(b)) {
        void fetch(`/api/splits/${b.id}/paid`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-edit-token": getEditToken(b.id)! },
          body: JSON.stringify({ personId: l.key, paid: true }),
        }).catch(() => {}); // offline: next time the trip is opened
      }
    }
  }, [id, saved, bills]);

  /** Opens a new bill with the trip's people, as `me`. */
  async function newBill(me: string) {
    setAsking(false);
    const draft = load<{ doc?: { title?: string; items?: unknown[] }; tripId?: string } | null>("bs:draft", null);
    if (draft?.doc?.items?.length && draft.tripId !== id) {
      const ok = await askConfirm({
        title: "Discard your unfinished bill?",
        message: `${draft.doc.title ? `"${draft.doc.title}"` : "A bill"} hasn't been shared yet. Start a new one for this trip instead?`,
        confirmLabel: "Discard",
        destructive: true,
      });
      if (!ok) return;
    }
    if (draft?.tripId !== id || !draft.doc?.items?.length) {
      remove("bs:draft");
      if (result.people.length > 1) startTripBill(result.people, me);
    }
    const cur = bills[bills.length - 1]?.doc.fx?.currency;
    router.push(`/?trip=${id}${cur ? `&cur=${cur}` : ""}`);
  }

  async function addBills() {
    setError(null);
    setBusy(true);
    try {
      await saveTrip(id, { add: picked });
      setAdding(false);
      router.refresh();
    } catch (e) {
      setAdding(false);
      setError((e as Error).message);
    }
    setBusy(false);
  }
  const target = paying && payTo(paying.to, bills, result.who);

  return (
    <main className="mx-auto max-w-2xl space-y-6 px-4 pb-6 md:pb-16">
      <BillHeader
        title={trip.title}
        details={`${bills.length} ${bills.length === 1 ? "bill" : "bills"} · ${result.people.length} ${result.people.length === 1 ? "person" : "people"}`}
      >
        {left > 0 && <Money value={left} currency="THB" className="scene-total mt-3" />}
      </BillHeader>

      {error && <Callout tone="error">{error}</Callout>}
      {expired > 0 && (
        <Callout tone="warn">
          {expired} {expired === 1 ? "bill has" : "bills have"} expired and {expired === 1 ? "isn't" : "aren't"} counted.
        </Callout>
      )}
      {!ready && (
        <Callout tone="warn">No exchange rate yet for {result.missing.join(", ")}, so those bills aren&apos;t counted.</Callout>
      )}

      {bills.length > 0 && (
        <Section title="Who's left to pay whom">
          {allSquare ? (
            <div className="card space-y-3 p-5 text-center">
              <p className="flex items-center justify-center gap-2 font-semibold">
                <PartyPopper size={22} {...ICON} className="text-accent" aria-hidden /> Nobody owes anything
              </p>
              {canEdit && unmarked.length > 0 && (
                <button type="button" className="btn-primary h-12 w-full" disabled={busy} onClick={finish}>
                  Mark {unmarked.length === 1 ? "the bill" : `all ${unmarked.length} bills`} paid
                </button>
              )}
            </div>
          ) : (
            <>
              <ul className="card rows overflow-hidden" aria-label="Who's left to pay whom">
                {result.transfers.map((t) => {
                  const [from, to] = [person(t.from), person(t.to)];
                  return (
                    <TransferRow
                      key={`${t.from}>${t.to}`}
                      from={from}
                      to={to}
                      amount={t.amount}
                      currency="THB"
                      leading={
                        canEdit ? (
                          <button
                            type="button"
                            className="press grid size-11 shrink-0 place-items-center rounded-full"
                            disabled={busy}
                            aria-label={`${from.name} has paid ${to.name}`}
                            onClick={() => void change({ paid: [...trip.paid, { ...t, at: new Date().toISOString() }] })}
                          >
                            <PaidMark status="none" />
                          </button>
                        ) : undefined
                      }
                      status={
                        only && (
                          <span className="block pl-0.5 text-[13px] text-ink-2">
                            <Money value={Math.round((t.amount / 100 / only.rate) * 10 ** currencyExponent(only.currency))} currency={only.currency} />
                          </span>
                        )
                      }
                      action={
                        <button type="button" className="chip-accent min-h-9 px-3" onClick={() => setPaying(t)}>
                          Pay
                        </button>
                      }
                    />
                  );
                })}
              </ul>
              <p className="px-5 text-[13px] text-ink-2">
                {result.before > result.transfers.length
                  ? `${result.before} payments across the bills cancel down to ${result.transfers.length}. `
                  : ""}
                {canEdit ? "Tick the circle when a payment is made." : "The organiser ticks payments off."}
              </p>
            </>
          )}
        </Section>
      )}

      {result.nets.map((n) => (
        <Section key={n.currency} title={`After cancelling, in ${wholeUnitName(n.currency)}`}>
          <ul className="card rows overflow-hidden">
            {n.people.map((p) => (
              <li key={p.id} className="flex min-h-[52px] items-center gap-3 px-5 py-2">
                <Avatar person={person(p.id)} size={28} />
                <span className="min-w-0 flex-1 truncate" {...langOf(person(p.id).name)}>{person(p.id).name}</span>
                <span className="text-[13px] text-ink-2">{p.net > 0 ? "gets" : "pays"}</span>
                <Money value={Math.abs(p.net)} currency={n.currency} className={p.net > 0 ? "font-semibold text-positive" : "font-semibold"} />
              </li>
            ))}
          </ul>
        </Section>
      ))}

      {(canEdit ? [...new Set([...currencies, ...result.missing])] : currencies).map((c) => (
        <Section key={c} title={`${c} to baht`}>
          <div className="card">
            {canEdit ? (
              <FxRow currency={c} fx={result.rates[c]} onChange={setRate} span={span} />
            ) : (
              <p className="px-5 py-4 text-[15px]">
                {rateLine(result.rates[c])} <span className="text-ink-2">· {rateSource(result.rates[c])}</span>
              </p>
            )}
          </div>
        </Section>
      ))}

      {trip.paid.length > 0 && (
        <Section title="Paid">
          <ul className="card rows overflow-hidden">
            {trip.paid.map((p, i) => (
              <TransferRow
                key={`${p.at}${i}`}
                from={person(p.from)}
                to={person(p.to)}
                amount={p.amount}
                currency="THB"
                status={<span className="block pl-0.5 text-[13px] font-semibold text-accent">Paid · {day(new Date(p.at))}</span>}
                action={
                  canEdit && !p.done ? (
                    <button type="button" className="icon-plain size-11" aria-label="Undo this payment" disabled={busy} onClick={() => void change({ paid: trip.paid.filter((x) => x !== p) })}>
                      <X size={20} {...ICON} />
                    </button>
                  ) : null
                }
              />
            ))}
          </ul>
        </Section>
      )}

      <Section title="Bills">
        <ul className="card rows overflow-hidden">
          {bills.map((b) => {
            const own = originalCalc(b.doc);
            return (
              <li key={b.id} className="flex items-center">
                <Link href={`/s/${b.id}`} className="flex min-h-[60px] min-w-0 flex-1 items-center gap-3 py-2 pr-3 pl-5">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold" {...langOf(b.doc.title)}>{b.doc.title}</span>
                    <span className="block text-[13px] text-ink-2">
                      {day(billDate(b.doc))}
                      {trip.settled.includes(b.id) && <span className="font-semibold text-accent"> · Settled</span>}
                    </span>
                  </span>
                  <Money value={own?.calc.total ?? calculate(b.doc).total} currency={own?.currency ?? b.doc.currency} className="font-semibold" />
                  {!canEdit && <ChevronRight size={20} {...ICON} className="shrink-0 text-ink-3" aria-hidden />}
                </Link>
                {canEdit && (
                  <button
                    type="button"
                    className="icon-plain mr-2 size-11"
                    aria-label={`Take ${b.doc.title} out of the trip`}
                    disabled={busy}
                    onClick={async () => {
                      if (await askConfirm({ title: "Take this bill out of the trip?", message: "The bill itself stays.", confirmLabel: "Take out" }))
                        void change({ bills: trip.bills.filter((x) => x !== b.id) });
                    }}
                  >
                    <X size={20} {...ICON} />
                  </button>
                )}
              </li>
            );
          })}
          <li>
            <button
              type="button"
              className="flex min-h-[56px] w-full items-center gap-3 px-5 text-left font-semibold text-accent"
              // Whose phone this is matters: "me" in the bill is who made it.
              onClick={() => (canEdit || result.people.length === 0 ? void newBill(ORGANISER_ID) : setAsking(true))}
            >
              <Plus size={22} {...ICON} aria-hidden /> New bill
            </button>
          </li>
          <li>
            <button
              type="button"
              className="flex min-h-[56px] w-full items-center gap-3 px-5 text-left font-semibold text-accent"
              onClick={() => {
                setPicked([]);
                setAdding(true);
              }}
            >
              <Plus size={22} {...ICON} aria-hidden /> Add from History
            </button>
          </li>
        </ul>
        <p className="px-5 text-[13px] text-ink-2">Anyone with this trip&apos;s link can add bills they paid. The same name in different bills counts as one person.</p>
      </Section>

      <ShareButtons url={url} title={trip.title} text={`${trip.title} — see who's left to pay whom`} />

      <Sheet
        open={adding}
        onClose={() => setAdding(false)}
        title="Add bills"
        confirmLabel="Add"
        confirmDisabled={busy || picked.length === 0}
        onConfirm={addBills}
      >
        {adding && <BillPicker picked={picked} onChange={setPicked} not={trip.bills} />}
      </Sheet>

      <Sheet open={asking} onClose={() => setAsking(false)} title="Who are you?">
        <ul className="card rows overflow-hidden">
          {result.people.map((p) => (
            <li key={p.id}>
              <button type="button" className="flex min-h-[56px] w-full items-center gap-3 px-5 text-left" onClick={() => void newBill(p.id)}>
                <Avatar person={p} size={36} />
                <span className="truncate font-semibold" {...langOf(p.name)}>{p.name}</span>
              </button>
            </li>
          ))}
        </ul>
      </Sheet>

      <Sheet open={!!paying} onClose={() => setPaying(null)} title={paying ? `${person(paying.from).name} pays ${person(paying.to).name}` : "Pay"}>
        {paying && target && (
          <div className="space-y-4">
            {target.qr ? (
              <PayQr source={target.qr} amount={paying.amount} name={`${person(paying.from).name} → ${person(paying.to).name}`} />
            ) : (
              <Callout tone="info">
                Send <Money value={paying.amount} currency="THB" /> to {person(paying.to).name}
                {target.note ? <> — {target.note}</> : <> — ask them for their PromptPay or bank details</>}.
              </Callout>
            )}
            <p className="px-1 text-[13px] text-ink-2">Paid? Tell the person who made this trip, and they&apos;ll tick it off here.</p>
          </div>
        )}
      </Sheet>
    </main>
  );
}
