"use client";

import { ChevronDown } from "lucide-react";
import { useState, type ReactNode } from "react";
import { ORGANISER_ID, type PersonResult } from "@/lib/calc";
import { wholeUnitName } from "@/lib/money";
import type { Person, SplitMode } from "@/lib/types";
import { Avatar, ICON, Money, cx } from "./ui";
import { langOf } from "@/lib/lang";

/** One person as a row inside a list card (wrap rows in `<ul className="card rows">`). */
export function PersonCard({
  person,
  profile,
  currency,
  mode,
  leading,
  badge,
  action,
  leftToPay,
  original,
  defaultOpen = false,
}: {
  person: PersonResult;
  profile?: Pick<Person, "name" | "emoji" | "color">;
  currency: string;
  mode: SplitMode;
  leading?: ReactNode;
  badge?: ReactNode;
  action?: ReactNode;
  /** after a part payment: what's still to pay, shown instead of the full amount */
  leftToPay?: number;
  /** a bill in another currency: their share as on the bill */
  original?: { value: number; currency: string };
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const toggle = () => setOpen((v) => !v);
  // What they owe before rounding: their share less what was paid for everyone and anything they paid upfront.
  const exact = person.total - person.prepaid - person.forEveryone;
  return (
    // Paid people stay fully visible: the tick and "Paid" say they've paid.
    <li>
      <div className="flex min-h-[60px] items-center gap-2 py-2 pr-3 pl-4">
        {leading && <span className="-mx-2 flex shrink-0">{leading}</span>}
        <button
          type="button"
          className="flex min-h-12 min-w-0 flex-1 items-center gap-2 text-left"
          aria-expanded={open}
          onClick={toggle}
        >
          <Avatar person={profile ?? { name: person.name }} size={32} />
          <span className="min-w-0 flex-1 overflow-hidden">
            <span className="line-clamp-2 font-semibold" {...langOf(person.name)}>
              {person.name}
            </span>
            {badge}
          </span>
        </button>
        {/* The amount, then Pay, then the arrow, on one line (Pay under the amount on the narrowest phones). */}
        <span className="flex shrink-0 items-center gap-1.5 max-[359px]:flex-col max-[359px]:items-end">
          <button type="button" tabIndex={-1} className="text-right" onClick={toggle}>
          {person.payable < 0 ? (
            // Paid more than their share upfront: the organiser pays them back.
            <span className="shrink-0 text-right leading-tight whitespace-nowrap">
              <span className="block text-[11px] text-ink-2">gets back</span>
              <Money value={-person.payable} currency={currency} className="text-[17px] font-bold tracking-tight text-positive" />
            </span>
          ) : leftToPay !== undefined ? (
            <span className="shrink-0 text-right leading-tight whitespace-nowrap">
              <span className="block text-[11px] text-ink-2">left to pay</span>
              <Money value={leftToPay} currency={currency} className="text-[17px] font-bold tracking-tight" />
            </span>
          ) : (
            <Money value={person.payable} currency={currency} className="text-[17px] font-bold tracking-tight" />
          )}
          </button>
          {action}
        </span>
        {/* Every row opens, so every row shows the arrow (also after a Pay button). */}
        <button
          type="button"
          className="grid min-h-12 shrink-0 place-items-center text-ink-3"
          aria-expanded={open}
          aria-label={`${open ? "Hide" : "Show"} what ${person.name} had`}
          onClick={toggle}
        >
          <ChevronDown size={20} {...ICON} aria-hidden className={cx(open && "rotate-180")} />
        </button>
      </div>
      {open && (
        <div className="px-5 pb-4 text-[15px]">
          {mode !== "equal" ? (
            <ul className="space-y-1.5">
              {person.items.map((it) => (
                <li key={it.itemId} className="flex justify-between gap-3">
                  <span className="min-w-0 truncate" {...langOf(it.name)}>
                    {it.name}
                    {it.totalShares !== it.sharedBy ? (
                      <span className="text-ink-2">
                        {" "}
                        {it.shares}/{it.totalShares}
                      </span>
                    ) : (
                      it.sharedBy > 1 && <span className="text-ink-2"> ÷{it.sharedBy}</span>
                    )}
                  </span>
                  <Money value={it.amount} currency={currency} tone={it.amount < 0 ? "negative" : undefined} />
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-ink-2">Equal share of the whole bill ({person.items.length} items).</p>
          )}
          <dl className="mt-3 space-y-1 border-t border-dashed border-[var(--line)] pt-3 text-ink-2">
            <Row k="Items" v={<Money value={person.subtotal} currency={currency} />} />
            {person.discount > 0 && <Row k="Discount" v={<Money value={person.discount} currency={currency} tone="negative" />} />}
            {person.service > 0 && <Row k="Service charge" v={<Money value={person.service} currency={currency} />} />}
            {person.vat > 0 && <Row k="VAT" v={<Money value={person.vat} currency={currency} />} />}
            {person.rounding !== 0 && (
              <Row
                k="Receipt rounding"
                v={<Money value={person.rounding} currency={currency} tone={person.rounding < 0 ? "negative" : undefined} />}
              />
            )}
            {(person.prepaid > 0 || person.forEveryone > 0) && (
              <Row k="Share" v={<Money value={person.total} currency={currency} />} />
            )}
            {person.forEveryone > 0 && (
              <Row k="Paid for everyone" v={<Money value={person.forEveryone} currency={currency} tone="negative" />} />
            )}
            {person.prepaid > 0 && <Row k="Paid upfront" v={<Money value={person.prepaid} currency={currency} tone="negative" />} />}
            {person.payable !== exact ? (
              <>
                <Row k="Exact amount" v={<Money value={exact} currency={currency} />} />
                <Row
                  k={person.payable > exact ? "Rounded up" : "Rounded down"}
                  v={
                    person.payable > exact ? (
                      <>
                        +<Money value={person.payable - exact} currency={currency} />
                      </>
                    ) : (
                      <Money value={exact - person.payable} currency={currency} tone="negative" />
                    )
                  }
                />
                <FinalRow person={person} currency={currency} />
              </>
            ) : person.prepaid > 0 || person.forEveryone > 0 ? (
              <FinalRow person={person} currency={currency} />
            ) : (
              <Row k="Total" v={<Money value={person.total} currency={currency} />} strong />
            )}
            {original && <Row k={`In ${wholeUnitName(original.currency)}`} v={<Money value={original.value} currency={original.currency} />} />}
          </dl>
        </div>
      )}
    </li>
  );
}

/** Under a list of people: every row opens. */
export function TapHint({ mode }: { mode: SplitMode }) {
  return (
    <p className="px-5 text-[13px] text-ink-2">
      {mode !== "equal" ? "Tap a name to see what they had." : "Tap a name to see the breakdown."}
    </p>
  );
}

/** The last line: what they pay (or get back), or the organiser's own share. */
function FinalRow({ person, currency }: { person: PersonResult; currency: string }) {
  const k = person.personId === ORGANISER_ID ? "Your share" : person.payable < 0 ? "Gets back" : "To pay";
  return <Row k={k} v={<Money value={Math.abs(person.payable)} currency={currency} />} strong />;
}

function Row({ k, v, strong }: { k: string; v: ReactNode; strong?: boolean }) {
  return (
    <div className={cx("flex justify-between", strong && "font-semibold text-ink")}>
      <dt>{k}</dt>
      <dd>{v}</dd>
    </div>
  );
}
