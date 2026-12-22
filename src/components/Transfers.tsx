"use client";

import { ArrowRight } from "lucide-react";
import type { ReactNode } from "react";
import { ORGANISER_ID, type PersonResult } from "@/lib/calc";
import type { Person } from "@/lib/types";
import { Avatar, ICON, Money, cx } from "./ui";

/**
 * When friends pay each payer directly, a person's row shows their share of
 * the bill (what they pay or are paid back is in "Who pays whom").
 */
export const asShare = (p: PersonResult): PersonResult => ({ ...p, prepaid: 0, payable: p.total - p.forEveryone });

/** One "A → B ฿X" row inside a list card (wrap rows in `<ul className="card rows">`). */
export function TransferRow({
  from,
  to,
  amount,
  currency,
  you = false,
  leading,
  action,
  status,
}: {
  from: Pick<Person, "id" | "name" | "emoji" | "color">;
  to: Pick<Person, "id" | "name" | "emoji" | "color">;
  amount: number;
  currency: string;
  /** say "You" for the organiser (in the wizard) */
  you?: boolean;
  leading?: ReactNode;
  action?: ReactNode;
  /** small line under the names, e.g. "Paid" / "Left to pay ฿50" */
  status?: ReactNode;
}) {
  const name = (p: Pick<Person, "id" | "name">) => (you && p.id === ORGANISER_ID ? "You" : p.name);
  const money = <Money value={amount} currency={currency} className="text-[17px] font-bold tracking-tight" />;
  // With a tick and a button too, the amount goes under the names, so both can be read on a phone.
  const under = !!leading && !!action;
  return (
    <li className={cx("flex min-h-[60px] items-center gap-2 py-2 pr-3", leading ? "pl-4" : "pl-5")}>
      {leading && <span className="-mx-2 flex shrink-0">{leading}</span>}
      <span className="min-w-0 flex-1 overflow-hidden">
        <span className="flex min-w-0 items-center gap-1.5">
          <Avatar person={from} size={28} />
          <span className="min-w-0 truncate font-semibold">{name(from)}</span>
          <ArrowRight size={16} {...ICON} className="shrink-0 text-ink-3" aria-label="pays" />
          <Avatar person={to} size={28} />
          <span className="min-w-0 truncate font-semibold">{name(to)}</span>
        </span>
        {under && (
          <span className="mt-0.5 flex flex-wrap items-baseline gap-x-2 pl-0.5">
            {money}
            {status}
          </span>
        )}
        {!under && status}
      </span>
      {/* The amount, then Pay, on one line (Pay under the amount on the narrowest phones). */}
      <span className="flex shrink-0 items-center gap-1.5 max-[359px]:flex-col max-[359px]:items-end">
        {!under && money}
        {action}
      </span>
    </li>
  );
}
