"use client";

import { Check, ChevronDown } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toDay } from "@/lib/draft";
import { rateLine, ratePer, rateSource, rateText } from "@/lib/fx";
import { CURRENCIES, currencyExponent, currencySymbol, parseMoney } from "@/lib/money";
import type { Fx } from "@/lib/types";
import { DateField } from "./DateField";
import { ICON, Money, Segmented, Sheet } from "./ui";

const nameOf = (code: string) => new Intl.DisplayNames("en", { type: "currency" }).of(code) ?? code;

/** The bill's currency, as a row that opens a list. */
export function CurrencyRow({ value, onChange }: { value: string; onChange: (currency: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex min-h-[56px] items-center justify-between gap-3 py-2 pr-3 pl-5">
      <span>Currency</span>
      <button
        type="button"
        className="press raised-flat inline-flex min-h-11 items-center gap-2 rounded-[var(--r)] px-4 text-ink"
        aria-label={`Currency: ${nameOf(value)}`}
        onClick={() => setOpen(true)}
      >
        <span className="font-semibold text-accent">{currencySymbol(value)}</span> {value}
        <ChevronDown size={18} {...ICON} aria-hidden className="text-ink-3" />
      </button>
      <Sheet open={open} onClose={() => setOpen(false)} title="Currency">
        <ul className="card rows overflow-hidden">
          {CURRENCIES.map((c) => (
            <li key={c}>
              <button
                type="button"
                aria-pressed={c === value}
                className="flex min-h-[52px] w-full items-center gap-3 px-5 text-left"
                onClick={() => {
                  onChange(c);
                  setOpen(false);
                }}
              >
                <span className="w-12 font-semibold">{c}</span>
                <span className="min-w-0 flex-1 truncate text-ink-2">{nameOf(c)}</span>
                {c === value && <Check size={20} {...ICON} className="text-accent" aria-hidden />}
              </button>
            </li>
          ))}
        </ul>
      </Sheet>
    </div>
  );
}

const DAY = 86_400_000;

/**
 * How a currency becomes baht: the newest rate, the average over days you
 * pick (`span` to start with, else the last 30) or a typed one. Starts on the
 * newest rate by itself (`auto`). Give it `key={currency}`.
 */
export function FxRow({
  currency,
  fx,
  onChange,
  span,
  total = 0,
}: {
  currency: string;
  fx?: Fx;
  onChange: (fx: Fx, auto?: boolean) => void;
  span?: { from: string; to: string };
  /** the bill's total in its currency: what a card was charged for it gives the exact rate */
  total?: number;
}) {
  const [mode, setMode] = useState<Fx["mode"]>(fx?.mode ?? "now");
  const [days, setDays] = useState(() =>
    fx?.mode === "average" && fx.from ? { from: fx.from, to: fx.date } : (span ?? { from: toDay(new Date(Date.now() - 30 * DAY)), to: toDay(new Date()) }),
  );
  const [state, setState] = useState<"loading" | "failed" | null>(fx ? null : "loading");
  const [text, setText] = useState(fx?.mode === "own" ? rateText(currency, fx.rate) : "");
  const [charged, setCharged] = useState("");
  // Only the latest request counts: tapping on moves on.
  const latest = useRef(0);

  function load(over: { from: string; to: string } | null, auto = false) {
    const mine = ++latest.current;
    fetch(`/api/rate?c=${currency}${over ? `&from=${over.from}&to=${over.to}` : ""}`)
      .then((r) => (r.ok ? (r.json() as Promise<{ now: number; average: number; date: string }>) : Promise.reject()))
      .then((d) => {
        if (mine !== latest.current) return;
        setState(null);
        onChange(over ? { currency, rate: d.average, mode: "average", from: over.from, date: over.to } : { currency, rate: d.now, mode: "now", date: d.date }, auto);
      })
      .catch(() => mine === latest.current && setState("failed"));
  }
  useEffect(() => {
    if (!fx) load(null, true);
    const requests = latest;
    return () => void requests.current++;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function pick(m: Fx["mode"], over = days) {
    setMode(m);
    if (m !== "own") {
      setState("loading");
      return load(m === "average" ? over : null);
    }
    latest.current++;
    setState(null);
    if (!fx) return;
    setText(rateText(currency, fx.rate));
    onChange({ currency, rate: fx.rate, mode: "own", date: toDay(new Date()) });
  }
  function setDay(which: "from" | "to", day: string) {
    // The other end follows when the days would be the wrong way round.
    const next = { ...days, [which]: day };
    if (next.from > next.to) next[which === "from" ? "to" : "from"] = day;
    setDays(next);
    pick("average", next);
  }
  const typed = Number(text.replace(",", "."));
  const bad = text.trim() !== "" && !(typed > 0 && typed <= 100_000);

  return (
    <div className="space-y-3 px-5 py-4">
      <Segmented<Fx["mode"]>
        flat
        label="Exchange rate"
        value={mode}
        onChange={(m) => pick(m)}
        options={[
          { value: "now", label: "Today" },
          { value: "average", label: "Average" },
          { value: "own", label: "My rate" },
        ]}
      />
      {mode === "average" && (
        <div className="space-y-2">
          {(["from", "to"] as const).map((k) => (
            <div key={k} className="flex items-center justify-between gap-3">
              <span>{k === "from" ? "From" : "To"}</span>
              <DateField label={k === "from" ? "Average from" : "Average to"} value={days[k]} onChange={(day) => setDay(k, day)} />
            </div>
          ))}
        </div>
      )}
      {mode === "own" && (
        <label className="flex items-center gap-3">
          <span className="shrink-0 tnum">{rateLine({ currency, rate: 1 }).split(" = ")[0]} =</span>
          <span className="relative min-w-0 flex-1">
            <span className="pointer-events-none absolute top-1/2 left-5 -translate-y-1/2 text-ink-2">฿</span>
            <input
              className="input tnum pl-10 text-right"
              inputMode="decimal"
              autoComplete="off"
              aria-label={`Baht for ${ratePer(currency)} ${currency}`}
              placeholder="0.00"
              value={text}
              aria-invalid={bad}
              onChange={(e) => {
                setText(e.target.value);
                setCharged("");
                const v = Number(e.target.value.replace(",", "."));
                if (v > 0 && v <= 100_000) onChange({ currency, rate: v / ratePer(currency), mode: "own", date: toDay(new Date()) });
              }}
            />
          </span>
        </label>
      )}
      {mode === "own" && total > 0 && (
        <label className="block space-y-1.5">
          <span className="block text-[13px] text-ink-2">
            Paid by card? What your bank charged for <Money value={total} currency={currency} className="text-ink" />
          </span>
          <span className="relative block">
            <span className="pointer-events-none absolute top-1/2 left-5 -translate-y-1/2 text-ink-2">฿</span>
            <input
              className="input tnum pl-10 text-right"
              inputMode="decimal"
              autoComplete="off"
              aria-label="Baht charged on your card"
              placeholder="0.00"
              value={charged}
              onChange={(e) => {
                setCharged(e.target.value);
                const baht = parseMoney(e.target.value, "THB");
                const rate = baht ? baht / 100 / (total / 10 ** currencyExponent(currency)) : 0;
                if (!(rate > 0 && rate <= 100_000)) return;
                setText(rateText(currency, rate));
                onChange({ currency, rate, mode: "own", date: toDay(new Date()) });
              }}
            />
          </span>
        </label>
      )}
      <p className="text-[13px] text-ink-2" aria-live="polite">
        {mode === "own" ? (
          bad ? (
            "Type how many baht."
          ) : charged ? (
            "Your card's real rate, with any bank fee in it. Friends pay in baht."
          ) : (
            "Friends pay in baht at this rate."
          )
        ) : state === "failed" ? (
          mode === "average" ? "Couldn't get the rates for those days. Try other days, or type your own rate." : "Couldn't get the rate. Type your own under My rate."
        ) : state === "loading" || !fx ? (
          "Getting the rate…"
        ) : (
          `${rateLine(fx)} · ${rateSource(fx)}. Friends pay in baht.`
        )}
      </p>
    </div>
  );
}
