"use client";

import { Check, ChevronDown, ChevronRight, Copy, Luggage, PartyPopper, Pencil, QrCode, BanknoteArrowUp, Trophy, ZoomIn } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { calculate, wholeUnit } from "@/lib/calc";
import { useBrowserValue } from "@/lib/client/hooks";
import { photoSrc } from "@/lib/client/photo";
import { linkJustCopied } from "@/lib/client/clipboard";
import { getEditToken, getHistory, historyFromDoc, madeHere, patchHistory, rememberMe, rememberSeen } from "@/lib/client/storage";
import { billDate } from "@/lib/draft";
import { ME_ID, organiserFirstByName } from "@/lib/friends";
import { originalCalc, rateLine, rateSource } from "@/lib/fx";
import { formatStep, wholeUnitName } from "@/lib/money";
import { splitVersion } from "@/lib/shareVersion";
import { accountNumber, formatPromptPayId } from "@/lib/promptpay";
import {
  keyStatus,
  paidAtRestaurant,
  parseTransferKey,
  paymentSummary,
  billPayer,
  settlesDirectly,
  transferKey,
  transfers,
} from "@/lib/settle";
import { splitLabel, type SplitDoc } from "@/lib/types";
import { Breakdown } from "./Breakdown";
import { PayQr, payerQr, usePrefetchQr, type PayQrSource } from "./PayQr";
import { PersonCard } from "./PersonCard";
import { PaidMark, PaymentSheet, type PaidStatus, type PaymentInput, type SlipInfo } from "./Payments";
import { ShareButtons } from "./ShareButtons";
import { BillHeader } from "./Poster";
import { slipRows, SlipsUploaded, SlipTag } from "./SlipsUploaded";
import { SlipCard, type SlipChoice } from "./SlipCard";
import { TapHint } from "./PersonCard";
import { asShare, TransferRow } from "./Transfers";
import { SlipUpload, type SlipResult } from "./SlipUpload";
import { ZoomableImage } from "./ZoomableImage";
import { Callout, ICON, Money, Section, Sheet, cx } from "./ui";
import { langOf } from "@/lib/lang";

const POLL_MS = 10_000;

const sameIds = (a: Set<string>, b: string[]) => a.size === b.length && b.every((x) => a.has(x));
const sameAmounts = (a: Record<string, number>, b: Record<string, number>) =>
  Object.keys(a).length === Object.keys(b).length && Object.entries(b).every(([k, v]) => a[k] === v);

export function SharedView({
  id,
  doc,
  updatedAt,
  initialPaid,
  initialPartial = {},
  initialSlipped = [],
  qr,
  fastestHref = null,
  trip = null,
}: {
  id: string;
  doc: SplitDoc;
  updatedAt: string;
  initialPaid: string[];
  /** part-payments so far: personId → amount */
  initialPartial?: Record<string, number>;
  /** who has a slip on this bill (person ids or transfer keys) */
  initialSlipped?: string[];
  qr: PayQrSource | null;
  /** the trip this bill is settled with, if it's in one */
  trip?: { id: string; title: string } | null;
  /** the organiser's Who pays fastest page, if they've made a list */
  fastestHref?: string | null;
}) {
  const router = useRouter();
  const calc = useMemo(() => calculate(doc), [doc]);
  // Another currency: the amounts as on the bill, next to the baht.
  const original = useMemo(() => originalCalc(doc), [doc]);
  const [paid, setPaid] = useState<Set<string>>(() => new Set(initialPaid));
  const [partial, setPartial] = useState<Record<string, number>>(initialPartial);
  const [slipped, setSlipped] = useState<Set<string>>(() => new Set(initialSlipped));
  // Person whose payment the organiser is recording.
  const [askFor, setAskFor] = useState<string | null>(null);
  // Slips friends uploaded (organiser only: they show bank names).
  const [slips, setSlips] = useState<Record<string, SlipInfo[]>>({});
  const [pending, setPending] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const editToken = useBrowserValue(() => getEditToken(id), null);
  const canEdit = !!editToken;
  // ?v= changes when the bill does, so chat apps show a fresh preview.
  const url = `${useBrowserValue(() => window.location.origin, "")}/s/${id}?v=${splitVersion(doc)}`;
  // Just saved with Finish & share, which copied the link.
  const justCopied = useBrowserValue(() => linkJustCopied(id), false);
  const [payFor, setPayFor] = useState<string | null>(null);
  const [photoOpen, setPhotoOpen] = useState(false);
  const [photoBroken, setPhotoBroken] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const version = useRef(updatedAt);
  const pendingRef = useRef(pending);
  useEffect(() => {
    pendingRef.current = pending;
  }, [pending]);
  /** Counts ticks saved here, so a poll that started before one can't put the old state back. */
  const writes = useRef(0);

  // Several people paid at the restaurant and friends pay each of them directly.
  const direct = settlesDirectly(doc);
  const moves = useMemo(
    () =>
      direct
        ? transfers(doc, calc).map((t) => ({
            ...t,
            key: transferKey(t.from, t.to),
            fromP: doc.people.find((p) => p.id === t.from)!,
            toP: doc.people.find((p) => p.id === t.to)!,
          }))
        : [],
    [direct, doc, calc],
  );
  const paidThere = useMemo(() => paidAtRestaurant(doc, calc), [doc, calc]);
  // Progress counts friends only (the organiser paid the bill and never owes
  // themselves) — or the transfers, when friends pay each payer directly.
  const friendIds = doc.people.map((p) => p.id).filter((pid) => pid !== ME_ID);
  const { paid: paidCount, people: total } = paymentSummary(doc, { paid: [...paid], partial }, calc);
  const allPaid = paidCount === total;
  // Only money still coming in (less any part-payments); someone who paid
  // upfront may be owed money back instead.
  const outstanding = direct
    ? moves.filter((t) => !paid.has(t.key)).reduce((s, t) => s + Math.max(0, t.amount - (partial[t.key] ?? 0)), 0)
    : calc.people
        .filter((p) => friendIds.includes(p.personId) && !paid.has(p.personId))
        .reduce((s, p) => s + Math.max(0, p.payable - (partial[p.personId] ?? 0)), 0);
  const partCount = direct
    ? moves.filter((t) => !paid.has(t.key) && partial[t.key]).length
    : friendIds.filter((pid) => !paid.has(pid) && partial[pid]).length;
  const statusOf = (key: string): PaidStatus => (paid.has(key) ? "full" : partial[key] ? "part" : "none");
  // Not the organiser, and not people the organiser owes money back to (they paid upfront).
  const waitingOn = direct
    ? [...new Set(moves.filter((t) => !paid.has(t.key)).map((t) => t.fromP.name))]
    : doc.people
        .filter(
          (p) =>
            friendIds.includes(p.id) &&
            !paid.has(p.id) &&
            (calc.people.find((r) => r.personId === p.id)?.payable ?? 0) >= 0,
        )
        .map((p) => p.name);
  const pp = doc.payment.promptpay;
  const payPerson = direct ? undefined : calc.people.find((p) => p.personId === payFor);
  const askPerson = direct ? undefined : calc.people.find((p) => p.personId === askFor);
  const payMove = moves.find((t) => t.key === payFor);
  const askMove = moves.find((t) => t.key === askFor);
  // "I've paid — upload slip" on the page: whoever still owes something, then whoever was ticked
  // paid without a slip (theirs shows when they paid, in Who pays fastest).
  const slipChoices: SlipChoice[] = direct
    ? moves
        .filter((t) => (paid.has(t.key) ? !slipped.has(t.key) : t.amount > (partial[t.key] ?? 0)))
        .map((t) => ({
          ref: t.key,
          person: t.fromP,
          label: `${t.fromP.name} → ${t.toP.name}`,
          paid: paid.has(t.key),
          detail: paid.has(t.key) ? "Paid" : <Money value={t.amount - (partial[t.key] ?? 0)} currency={doc.currency} />,
        }))
        .sort((a, b) => Number(a.paid) - Number(b.paid))
    : calc.people
        .filter((r) => r.personId !== ME_ID && r.payable > 0 && (paid.has(r.personId) ? !slipped.has(r.personId) : r.payable > (partial[r.personId] ?? 0)))
        .map((r) => ({
          ref: r.personId,
          person: doc.people.find((p) => p.id === r.personId) ?? { name: r.name },
          label: r.name,
          paid: paid.has(r.personId),
          detail: paid.has(r.personId) ? "Paid" : <Money value={r.payable - (partial[r.personId] ?? 0)} currency={doc.currency} />,
        }))
        .sort((a, b) => Number(a.paid) - Number(b.paid));
  // Paying someone who isn't the organiser: their own PromptPay, if they gave one.
  const moveQr = (t: { to: string }): PayQrSource | null => {
    if (t.to === ME_ID) return qr;
    return payerQr(doc, t.to);
  };

  useEffect(() => {
    version.current = updatedAt;
  }, [updatedAt]);

  // A friend opening this bill: remember it for "What I owe" on this phone.
  useEffect(() => {
    if (!madeHere(id)) rememberSeen(id, "split");
  }, [id]);
  usePrefetchQr(qr?.mode === "generate" || direct);
  /** A friend picked themselves (to pay or upload a slip): a person id or a transfer key. */
  const pickMe = (ref: string) => {
    if (getEditToken(id)) return;
    const personId = parseTransferKey(ref)?.from ?? ref;
    rememberMe(id, personId, doc.people.find((p) => p.id === personId)?.name);
  };

  // Keep the history entry's progress fresh if this split is in our history.
  useEffect(() => {
    if (getHistory().some((h) => h.id === id))
      patchHistory(id, {
        ...historyFromDoc(doc),
        ...paymentSummary(doc, { paid: [...paid], partial }, calc),
        total: calc.total,
      });
  }, [id, doc, paid, partial, calc]);

  // Bumped to re-load slips (after a poll or an upload).
  const [slipsVersion, setSlipsVersion] = useState(0);
  const loadSlips = useCallback(() => setSlipsVersion((v) => v + 1), []);
  useEffect(() => {
    if (!editToken) return;
    let cancelled = false;
    fetch(`/api/splits/${id}/slips`, { cache: "no-store", headers: { "x-edit-token": editToken } })
      .then((r) => (r.ok ? (r.json() as Promise<{ slips: Record<string, SlipInfo[]> }>) : null))
      .then((d) => !cancelled && d && setSlips(d.slips))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [id, editToken, slipsVersion]);

  const slipsSeen = useRef({ payments: "", at: 0 });
  const refresh = useCallback(async () => {
    if (document.visibilityState !== "visible" || pendingRef.current.size > 0) return;
    const writesBefore = writes.current;
    try {
      const r = await fetch(`/api/splits/${id}/paid`, { cache: "no-store" });
      if (r.status === 404) {
        router.refresh();
        return;
      }
      if (!r.ok) return;
      const data: { paid: string[]; partial?: Record<string, number>; slipped?: string[]; updatedAt: string } = await r.json();
      // A tick is in flight, or was saved while this was on its way: its answer is newer.
      if (pendingRef.current.size > 0 || writes.current !== writesBefore) return;
      // Only when something changed, so a quiet poll doesn't re-save History every 10 s.
      setPaid((cur) => (sameIds(cur, data.paid) ? cur : new Set(data.paid)));
      setPartial((cur) => (sameAmounts(cur, data.partial ?? {}) ? cur : (data.partial ?? {})));
      if (data.slipped) setSlipped((cur) => (sameIds(cur, data.slipped!) ? cur : new Set(data.slipped)));
      // A new slip changes the payments; a slip on a bill already ticked shows within a minute.
      const payments = JSON.stringify([data.paid, data.partial]);
      if (payments !== slipsSeen.current.payments || Date.now() - slipsSeen.current.at > 60_000) {
        slipsSeen.current = { payments, at: Date.now() };
        loadSlips();
      }
      if (data.updatedAt !== version.current) {
        version.current = data.updatedAt;
        router.refresh(); // the creator edited the split — reload the server data
      }
    } catch {
      /* offline: try again next tick */
    }
  }, [id, router, loadSlips]);

  useEffect(() => {
    const t = setInterval(refresh, POLL_MS);
    const onVis = () => document.visibilityState === "visible" && refresh();
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      clearInterval(t);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [refresh]);

  /** Paid in full (big tick), part of it (small tick), or not yet — organiser only. */
  async function savePayment(personId: string, input: PaymentInput) {
    if (!canEdit) return;
    setError(null);
    const before = { paid, partial };
    setPaid((s) => {
      const n = new Set(s);
      if ("paid" in input && input.paid) n.add(personId);
      else n.delete(personId);
      return n;
    });
    setPartial((m) => {
      const n = { ...m };
      if ("amount" in input) n[personId] = input.amount;
      else delete n[personId];
      return n;
    });
    setPending((s) => new Set(s).add(personId));
    writes.current++;
    try {
      const r = await fetch(`/api/splits/${id}/paid`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(editToken ? { "x-edit-token": editToken } : {}) },
        body: JSON.stringify({ personId, ...input }),
      });
      const data = await r.json().catch(() => null);
      if (!r.ok) throw new Error(data?.message ?? "Couldn't save.");
      setPaid(new Set(data.paid as string[]));
      setPartial((data.partial as Record<string, number>) ?? {});
    } catch (e) {
      setPaid(before.paid);
      setPartial(before.partial);
      setError(navigator.onLine ? (e as Error).message : "You're offline — the payment wasn't saved.");
    } finally {
      setPending((s) => {
        const n = new Set(s);
        n.delete(personId);
        return n;
      });
    }
  }

  async function copy(text: string, key: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      setTimeout(() => setCopied(null), 1500);
    } catch {
      /* ignore */
    }
  }

  const date = billDate(doc).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

  return (
    <main className="mx-auto max-w-2xl space-y-6 px-4 pb-6 md:pb-16">
      <BillHeader
        details={`${date} · ${doc.people.length} ${doc.people.length === 1 ? "person" : "people"} · ${splitLabel(doc.mode)}`}
        title={doc.title}
      >
        <Money value={calc.total} currency={doc.currency} className="scene-total mt-3" />
        {original && doc.fx && (
          <p className="mt-1 text-[15px]">
            <Money value={original.calc.total} currency={original.currency} className="font-semibold" /> · {rateLine(doc.fx)} · {rateSource(doc.fx)}
          </p>
        )}
      </BillHeader>

      {justCopied && <Callout tone="success">Link copied. Paste it in your group chat.</Callout>}

      {trip && (
        <Link href={`/t/${trip.id}`} className="card flex min-h-[68px] items-center gap-3 py-3 pr-4 pl-5">
          <Luggage size={22} {...ICON} className="shrink-0 text-accent" aria-hidden />
          <span className="min-w-0 flex-1">
            <span className="block truncate font-semibold">Part of {trip.title}</span>
            <span className="block text-[13px] text-ink-2">Pay there instead: what you owe each other cancels out first</span>
          </span>
          <ChevronRight size={20} {...ICON} className="shrink-0 text-ink-3" aria-hidden />
        </Link>
      )}

      <section className="card px-5 py-4">
        <div role="group" aria-label="Payment progress">
          <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-2">
            <span className="flex items-center gap-1.5 font-semibold whitespace-nowrap">
              {allPaid && <PartyPopper size={20} {...ICON} className="text-accent" aria-hidden />}
              {allPaid
                ? "Everyone has paid"
                : `${paidCount} of ${total} ${direct ? "payments done" : "paid"}${partCount ? ` · ${partCount} part paid` : ""}`}
            </span>
            {!allPaid && (
              <span className="text-[15px] whitespace-nowrap text-ink-2">
                <Money value={outstanding} currency={doc.currency} className="font-semibold text-ink" /> to go
              </span>
            )}
          </div>
          <div className="h-2 overflow-hidden rounded-[2px] bg-[var(--field)]">
            <div className="h-full rounded-[2px] bg-accent-fill" style={{ width: `${total ? (paidCount / total) * 100 : 0}%` }} />
          </div>
          {!allPaid && waitingOn.length > 0 && (
            <p className="mt-2 text-[15px] text-ink-2">
              Waiting on: <b className="text-ink">{waitingOn.join(", ")}</b>
            </p>
          )}
        </div>
      </section>

      {error && <Callout tone="error">{error}</Callout>}

      {(qr || pp || doc.payment.note) && (
        <Section title={direct ? `Paying ${doc.people.find((p) => p.id === ME_ID)?.name ?? "the organiser"}` : "How to pay"}>
          <div className="card rows" role="group" aria-label="How to pay">
            {qr && (
              <div className="flex items-start gap-3 px-5 py-4 text-[15px] text-ink-2">
                <QrCode size={22} {...ICON} className="mt-px shrink-0 text-accent" aria-hidden />
                <p>
                  Tap <b className="text-ink">Pay</b> next to {direct ? "your payment" : "your name"} for a PromptPay QR
                  {qr.mode === "generate" && " with your exact amount"}.
                </p>
              </div>
            )}
            {pp && (
              <div className="flex min-h-[60px] items-center justify-between gap-2 py-2 pr-5 pl-5">
                <span className="min-w-0">
                  <span className="text-ink-2">PromptPay </span>
                  <span className="tnum font-semibold whitespace-nowrap">{formatPromptPayId(pp)}</span>
                </span>
                <button type="button" className="btn-secondary min-h-10 shrink-0 px-4 text-[15px]" onClick={() => copy(pp, "pp")}>
                  {copied === "pp" ? <Check size={18} {...ICON} /> : <Copy size={18} {...ICON} />} {copied === "pp" ? "Copied" : "Copy"}
                </button>
              </div>
            )}
            {doc.payment.note && (
              <div className="flex items-start justify-between gap-2 py-3 pr-5 pl-5">
                <p className="pt-2 break-words whitespace-pre-wrap">{doc.payment.note}</p>
                <button type="button" className="btn-secondary min-h-10 shrink-0 px-4 text-[15px]" onClick={() => copy(accountNumber(doc.payment.note) ?? doc.payment.note, "note")}>
                  {copied === "note" ? <Check size={18} {...ICON} /> : <Copy size={18} {...ICON} />} {copied === "note" ? "Copied" : "Copy"}
                </button>
              </div>
            )}
          </div>
        </Section>
      )}

      <SlipCard<SlipResult & { paid: string[]; partial: Record<string, number>; slipped?: string[] }>
        choices={slipChoices}
        endpoint={`/api/splits/${id}/slip`}
        field="personId"
        currency={doc.currency}
        onPick={pickMe}
        onAccepted={(r) => {
          setPaid(new Set(r.paid));
          setPartial(r.partial ?? {});
          if (r.slipped) setSlipped(new Set(r.slipped));
          loadSlips();
        }}
      />
      {!canEdit && (
        // Stands out: friends often owe on more than this one bill. Who pays fastest sits with it, in the same card.
        <nav aria-label="Your bills" className="overflow-hidden rounded-[8px] border border-[var(--accent)] bg-accent-soft">
          <Link href="/owe" className="flex min-h-[68px] items-center gap-3 py-3 pr-4 pl-5 transition-colors active:bg-accent-soft">
            <span className="grid size-11 shrink-0 place-items-center rounded-full bg-accent-fill text-accent-ink">
              <BanknoteArrowUp size={22} {...ICON} aria-hidden />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block font-semibold text-ink">What I owe</span>
              <span className="block text-[13px] text-ink-2">Everything you owe, across all your bills</span>
            </span>
            <ChevronRight size={22} {...ICON} className="shrink-0 text-accent" aria-hidden />
          </Link>
          {fastestHref && (
            <Link href={fastestHref} className="relative flex min-h-[68px] items-center gap-3 py-3 pr-4 pl-5 transition-colors active:bg-accent-soft before:absolute before:top-0 before:right-4 before:left-[76px] before:h-px before:bg-[var(--accent)] before:opacity-30">
              <span className="grid size-11 shrink-0 place-items-center rounded-full bg-accent-fill text-accent-ink">
                <Trophy size={22} {...ICON} aria-hidden />
              </span>
              <span className="min-w-0 flex-1 font-semibold text-ink">Who pays fastest</span>
              <ChevronRight size={22} {...ICON} className="shrink-0 text-accent" aria-hidden />
            </Link>
          )}
        </nav>
      )}

      {direct ? (
        <>
          <Section title="Who pays whom">
            <ul className="card rows overflow-hidden" aria-label="Who pays whom">
              {moves.map((t) => {
                const { status, paidSoFar } = keyStatus(t.key, t.amount, { paid: [...paid], partial });
                const busy = pending.has(t.key);
                const label = `${t.fromP.name} pays ${t.toP.name}`;
                return (
                  <TransferRow
                    key={t.key}
                    from={t.fromP}
                    to={t.toP}
                    amount={status === "part" ? Math.max(0, t.amount - paidSoFar) : t.amount}
                    currency={doc.currency}
                    leading={
                      canEdit ? (
                        <button
                          type="button"
                          className="press grid size-11 shrink-0 place-items-center rounded-full"
                          disabled={busy}
                          aria-label={`${label}: ${status === "full" ? "paid" : status === "part" ? "paid part" : "not paid"}. Change`}
                          onClick={() => setAskFor(t.key)}
                        >
                          <PaidMark status={status} busy={busy} />
                        </button>
                      ) : (
                        <span className="grid size-11 shrink-0 place-items-center" aria-hidden>
                          <PaidMark status={status} />
                        </span>
                      )
                    }
                    status={
                      <span className={cx("flex flex-wrap items-center pl-0.5 text-[13px] font-semibold whitespace-nowrap", status === "none" ? "text-warn" : "text-accent")}>
                        {status === "full" ? "Paid" : status === "part" ? "Part paid · left to pay" : "Unpaid"}
                        {canEdit && slips[t.key]?.length ? <SlipTag /> : null}
                      </span>
                    }
                    action={
                      status !== "full" ? (
                        <button type="button" className="chip-accent min-h-9 px-3" onClick={() => {
                            pickMe(t.key);
                            setPayFor(t.key);
                          }}
                        >
                          Pay
                        </button>
                      ) : null
                    }
                  />
                );
              })}
            </ul>
            <p className="px-5 text-[13px] text-ink-2">
              {new Set(moves.map((t) => t.to)).size === 1 && billPayer(doc)
                ? `${doc.people.find((p) => p.id === billPayer(doc)!.personId)?.name ?? "A friend"} paid the bill, so everyone pays them their share`
                : moves.length > 1 || moves.some((t) => t.to !== ME_ID)
                ? "Several people paid the bill, so everyone pays each of them directly — the fewest transfers possible"
                : "Pay the person who paid the bill"}
              {doc.roundUp && <>, rounded up to whole {wholeUnitName(doc.currency)}</>}.{" "}
              {canEdit ? "Tick the circle when a payment is made. Everyone with the link sees it." : "The organiser ticks payments off."}
            </p>
          </Section>

          <Section title="Shares">
            <ul className="card rows overflow-hidden" aria-label="People">
              {organiserFirstByName(
                calc.people.map((p, i) => ({ p, profile: doc.people[i] })),
                (x) => x.p.personId,
                (x) => x.p.name,
              ).map(({ p, profile }) => {
                const there = paidThere.get(p.personId) ?? 0;
                return (
                  <PersonCard
                    key={p.personId}
                    person={asShare(p)}
                    original={original ? { value: original.calc.people.find((x) => x.personId === p.personId)?.total ?? 0, currency: original.currency } : undefined}
                    profile={profile}
                    currency={doc.currency}
                    mode={doc.mode}
                    badge={
                      <span className="text-[13px] font-semibold text-ink-2">
                        {there > 0 ? (
                          <>
                            Paid <Money value={there} currency={doc.currency} /> at the bill
                          </>
                        ) : (
                          "Share of the bill"
                        )}
                      </span>
                    }
                  />
                );
              })}
            </ul>
            <TapHint mode={doc.mode} />
          </Section>
        </>
      ) : (
        <Section title="Who owes what">
          <ul className="card rows overflow-hidden" aria-label="People">
            {organiserFirstByName(
              calc.people.map((p, i) => ({ p, profile: doc.people[i] })),
              (x) => x.p.personId,
              (x) => x.p.name,
            ).map(({ p, profile }) => {
              const isPaid = p.personId !== ME_ID && paid.has(p.personId);
              const status = statusOf(p.personId);
              const paidPart = partial[p.personId] ?? 0;
              const busy = pending.has(p.personId);
              return (
                <PersonCard
                  key={p.personId}
                  person={p}
                  original={original ? { value: original.calc.people.find((x) => x.personId === p.personId)?.total ?? 0, currency: original.currency } : undefined}
                  profile={profile}
                  currency={doc.currency}
                  mode={doc.mode}
                  leftToPay={status === "part" ? Math.max(0, p.payable - paidPart) : undefined}
                  leading={
                    p.personId === ME_ID ? (
                      // The organiser paid the bill: nothing to tick.
                      <span className="size-11 shrink-0" aria-hidden />
                    ) : canEdit ? (
                      <button
                        type="button"
                        className="press grid size-11 shrink-0 place-items-center rounded-full"
                        disabled={busy}
                        aria-label={`${p.name}: ${status === "full" ? "paid" : status === "part" ? "paid part" : "not paid"}. Change`}
                        onClick={() => setAskFor(p.personId)}
                      >
                        <PaidMark status={status} busy={busy} />
                      </button>
                    ) : (
                      // Read-only for everyone but the organiser: a status icon, not a control.
                      <span className="grid size-11 shrink-0 place-items-center" aria-hidden>
                        <PaidMark status={status} />
                      </span>
                    )
                  }
                  badge={
                    <span
                      className={cx(
                        "flex flex-wrap items-center text-[13px] font-semibold whitespace-nowrap",
                        p.personId === ME_ID
                          ? "text-ink-2"
                          : isPaid || status === "part"
                            ? "text-accent"
                            : p.payable < 0
                              ? "text-positive"
                              : "text-warn",
                      )}
                    >
                      {p.personId === ME_ID ? (
                        "Organiser"
                      ) : p.payable < 0 ? (
                        isPaid ? (
                          "Paid back"
                        ) : (
                          "Gets back"
                        )
                      ) : isPaid ? (
                        "Paid"
                      ) : status === "part" ? (
                        "Part paid"
                      ) : (
                        "Unpaid"
                      )}
                      {canEdit && slips[p.personId]?.length ? <SlipTag /> : null}
                    </span>
                  }
                  action={
                    !isPaid && p.payable > 0 && p.personId !== ME_ID ? (
                      <button type="button" className="chip-accent min-h-9 px-3" onClick={() => {
                          pickMe(p.personId);
                          setPayFor(p.personId);
                        }}
                      >
                        Pay
                      </button>
                    ) : null
                  }
                />
              );
            })}
          </ul>
          <TapHint mode={doc.mode} />
          {calc.people.some((p) => p.payable !== p.total - p.prepaid - p.forEveryone) && (
            <p className="px-5 text-[13px] text-ink-2">
              Amounts are rounded to whole {wholeUnitName(doc.currency)}:{" "}
              {doc.mode === "equal" ? (
                "everyone's share is the same, rounded up"
              ) : (
                <>
                  friends within {formatStep(wholeUnit(doc.currency), doc.currency)} of their exact shares (some up, some
                  down), the organiser&apos;s to the nearest {formatStep(wholeUnit(doc.currency), doc.currency)}
                </>
              )}
              {calc.roundingExtra > 0 && (
                <>
                  ; together that&apos;s <Money value={calc.roundingExtra} currency={doc.currency} /> more for{" "}
                  {doc.people.find((p) => p.id === ME_ID)?.name ?? "whoever paid the bill"}
                </>
              )}
              .
            </p>
          )}
          <p className="px-5 text-[13px] text-ink-2">
            {canEdit
              ? "Tick the circle when someone has paid you. Everyone with the link sees it."
              : "The organiser ticks people off as they receive payments."}
          </p>
        </Section>
      )}

      {canEdit && <SlipsUploaded rows={slipRows(slips, doc)} currency={doc.currency} />}

      <Section title="Bill">
        {doc.photo && !photoBroken && (
          <button
            type="button"
            onClick={() => setPhotoOpen(true)}
            className="card relative block w-full overflow-hidden p-0 text-left"
            aria-label="Open the receipt photo"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={photoSrc(doc.photo)}
              alt="Receipt"
              loading="lazy"
              className="h-44 w-full object-cover object-top"
              onError={() => setPhotoBroken(true)}
            />
            <span className="absolute inset-x-0 bottom-0 flex items-center justify-between bg-gradient-to-t from-black/65 to-transparent px-5 pt-10 pb-4 text-[15px] font-semibold text-white">
              Receipt photo
              <ZoomIn size={22} {...ICON} aria-hidden />
            </span>
          </button>
        )}
        <details className="card group">
          <summary className="flex min-h-[52px] cursor-pointer list-none items-center justify-between px-5 font-semibold">
            All items ({doc.items.length})
            <ChevronDown size={20} {...ICON} aria-hidden className="text-ink-3 group-open:rotate-180" />
          </summary>
          <ul className="space-y-1.5 px-5 pb-4 text-[15px]">
            {calc.lines.map((l, i) => (
              <li key={l.itemId} className="flex justify-between gap-3">
                <span className="min-w-0 truncate" {...langOf(l.name)}>
                  {doc.items[i].qty > 1 && <span className="text-ink-2">{doc.items[i].qty}× </span>}
                  {l.name}
                </span>
                <span className="shrink-0">
                  {original && (
                    <Money value={original.calc.lines[i]?.lineTotal ?? 0} currency={original.currency} className="mr-2 text-[13px] text-ink-2" />
                  )}
                  <Money value={l.lineTotal} currency={doc.currency} tone={l.lineTotal < 0 ? "negative" : undefined} />
                </span>
              </li>
            ))}
          </ul>
        </details>
        <Breakdown doc={doc} calc={calc} />
      </Section>

      <section className="space-y-2.5">
        <ShareButtons url={url} title={doc.title} text={`${doc.title} — see what you owe`} />
        {canEdit && (
          <Link href={`/?edit=${id}`} className="btn-secondary h-12 w-full">
            <Pencil size={20} {...ICON} aria-hidden /> Edit this split
          </Link>
        )}
        <Link href="/" className="btn-ghost w-full">
          Make your own split
        </Link>
      </section>

      {doc.photo && (
        <Sheet open={photoOpen} onClose={() => setPhotoOpen(false)} title="Receipt">
          <ZoomableImage src={photoSrc(doc.photo)} />
        </Sheet>
      )}

      {canEdit && direct && (
        <PaymentSheet
          open={!!askMove}
          onClose={() => setAskFor(null)}
          name={askMove?.fromP.name ?? ""}
          title={askMove ? `Has ${askMove.fromP.name} paid ${askMove.toP.name}?` : undefined}
          owed={askMove?.amount ?? 0}
          currency={doc.currency}
          status={askMove ? statusOf(askMove.key) : "none"}
          paidSoFar={askMove ? (partial[askMove.key] ?? 0) : 0}
          slips={askMove ? slips[askMove.key] : undefined}
          onSave={(input) => askMove && savePayment(askMove.key, input)}
        />
      )}

      {direct && (
        <Sheet
          open={!!payMove}
          onClose={() => setPayFor(null)}
          title={payMove ? `${payMove.fromP.name} pays ${payMove.toP.name}` : "Pay"}
        >
          {payMove && (
            <div className="space-y-4">
              {(() => {
                const source = moveQr(payMove);
                const left = Math.max(0, payMove.amount - (partial[payMove.key] ?? 0));
                return source && doc.currency === "THB" ? (
                  <PayQr source={source} amount={left} name={`${payMove.fromP.name} → ${payMove.toP.name}`} />
                ) : (
                  <Callout tone="info">
                    Send <Money value={left} currency={doc.currency} /> to {payMove.toP.name} — ask them for their PromptPay or
                    bank details.
                  </Callout>
                );
              })()}
              <SlipUpload<SlipResult & { paid: string[]; partial: Record<string, number>; slipped?: string[] }>
                endpoint={`/api/splits/${id}/slip`}
                field="personId"
                personRef={payMove.key}
                currency={doc.currency}
                onAccepted={(r) => {
                  setPaid(new Set(r.paid));
                  setPartial(r.partial ?? {});
                  if (r.slipped) setSlipped(new Set(r.slipped));
                  loadSlips();
                }}
              />
            </div>
          )}
        </Sheet>
      )}

      {canEdit && !direct && (
        <PaymentSheet
          open={!!askPerson}
          onClose={() => setAskFor(null)}
          name={askPerson?.name ?? ""}
          owed={askPerson?.payable ?? 0}
          currency={doc.currency}
          status={askPerson ? statusOf(askPerson.personId) : "none"}
          paidSoFar={askPerson ? (partial[askPerson.personId] ?? 0) : 0}
          slips={askPerson ? slips[askPerson.personId] : undefined}
          onSave={(input) => askPerson && savePayment(askPerson.personId, input)}
        />
      )}

      <Sheet open={!!payPerson} onClose={() => setPayFor(null)} title={payPerson ? `Pay ${payPerson.name}'s share` : "Pay"}>
        {payPerson && (
          <div className="space-y-4">
            {qr && doc.currency === "THB" && (
              // What's still left after any part-payment.
              <PayQr
                source={qr}
                amount={Math.max(0, payPerson.payable - (partial[payPerson.personId] ?? 0))}
                name={payPerson.name}
              />
            )}
            <SlipUpload<SlipResult & { paid: string[]; partial: Record<string, number>; slipped?: string[] }>
              endpoint={`/api/splits/${id}/slip`}
              field="personId"
              personRef={payPerson.personId}
              currency={doc.currency}
              onAccepted={(r) => {
                setPaid(new Set(r.paid));
                setPartial(r.partial ?? {});
                if (r.slipped) setSlipped(new Set(r.slipped));
                loadSlips();
              }}
            />
          </div>
        )}
      </Sheet>
    </main>
  );
}
