"use client";

import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toDay } from "@/lib/draft";
import { fromField, when } from "@/lib/thaiTime";
import { ICON, Sheet, cx } from "./ui";

const WEEKDAYS = ["S", "M", "T", "W", "T", "F", "S"];

function parseDay(day: string): Date {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d);
}

function shift(day: string, days: number): string {
  const d = parseDay(day);
  d.setDate(d.getDate() + days);
  return toDay(d);
}

/** A month of days to pick from, up to `max` (and from `min`). Days are YYYY-MM-DD. */
function Calendar({ picked, onPick, min, max }: { picked: string; onPick: (day: string) => void; min?: string; max: string }) {
  const today = toDay(new Date());
  // The month being shown, YYYY-MM: the picked day's, until the arrows move it.
  const [month, setMonth] = useState(picked.slice(0, 7));
  const [seen, setSeen] = useState(picked);
  if (seen !== picked) {
    setSeen(picked);
    setMonth(picked.slice(0, 7));
  }
  const first = parseDay(`${month}-01`);
  const step = (n: number) => setMonth(toDay(new Date(first.getFullYear(), first.getMonth() + n, 1)).slice(0, 7));
  const daysInMonth = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  const cells: (string | null)[] = [
    ...Array.from({ length: first.getDay() }, () => null),
    ...Array.from({ length: daysInMonth }, (_, i) => `${month}-${String(i + 1).padStart(2, "0")}`),
  ];

  return (
    <div className="card p-4">
      <div className="mb-3 flex items-center justify-between">
        <button type="button" className="icon-btn disabled:opacity-30" aria-label="Previous month" disabled={min !== undefined && month <= min.slice(0, 7)} onClick={() => step(-1)}>
          <ChevronLeft size={22} {...ICON} />
        </button>
        <p className="font-semibold" aria-live="polite">
          {first.toLocaleDateString("en-GB", { month: "long", year: "numeric" })}
        </p>
        <button type="button" className="icon-btn disabled:opacity-30" aria-label="Next month" disabled={month >= max.slice(0, 7)} onClick={() => step(1)}>
          <ChevronRight size={22} {...ICON} />
        </button>
      </div>
      <div className="grid grid-cols-7 text-center text-[13px] text-ink-2" aria-hidden>
        {WEEKDAYS.map((w, i) => (
          <span key={i} className="py-1">
            {w}
          </span>
        ))}
      </div>
      <div className="grid grid-cols-7 place-items-center gap-y-1" role="group" aria-label="Days">
        {cells.map((day, i) =>
          day ? (
            <button
              key={day}
              type="button"
              disabled={day > max || (min !== undefined && day < min)}
              aria-pressed={day === picked}
              aria-label={parseDay(day).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })}
              onClick={() => onPick(day)}
              className={cx(
                "press grid size-11 place-items-center rounded-full text-[17px] tnum disabled:opacity-30",
                day === picked
                  ? "bg-accent-fill font-semibold text-accent-ink"
                  : day === today
                    ? "font-semibold text-accent"
                    : "text-ink hover:bg-[var(--hover)]",
              )}
            >
              {Number(day.slice(8))}
            </button>
          ) : (
            <span key={`blank-${i}`} className="size-11" />
          ),
        )}
      </div>
    </div>
  );
}

/**
 * A date row value that opens the app's own calendar sheet (not the phone's
 * native picker). `value` and `onChange` use YYYY-MM-DD.
 */
export function DateField({ value, onChange, label }: { value: string; onChange: (day: string) => void; label: string }) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState(value);
  const today = toDay(new Date());

  function show() {
    setPicked(value);
    setOpen(true);
  }

  return (
    <>
      <button
        type="button"
        className="press raised-flat inline-flex min-h-11 items-center gap-2 rounded-[var(--r)] px-4 text-ink tnum"
        aria-label={`${label}: ${parseDay(value).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" })}`}
        onClick={show}
      >
        <CalendarDays size={20} {...ICON} aria-hidden className="text-accent" />
        {parseDay(value).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric" })}
      </button>

      <Sheet
        open={open}
        onClose={() => setOpen(false)}
        title={label}
        subtitle={parseDay(picked).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" })}
        confirmLabel="Use this date"
        onConfirm={() => {
          onChange(picked);
          setOpen(false);
        }}
      >
        <div className="space-y-4">
          <div className="flex gap-2">
            {[
              { day: today, text: "Today" },
              { day: shift(today, -1), text: "Yesterday" },
            ].map((c) => (
              <button key={c.text} type="button" className={picked === c.day ? "chip-on" : "chip"} onClick={() => setPicked(c.day)}>
                {c.text}
              </button>
            ))}
          </div>

          <Calendar picked={picked} onPick={setPicked} max={today} />
        </div>
      </Sheet>
    </>
  );
}

const ROW = 44;

/** One rolling column of numbers, 00 to count - 1; the one in the middle band is the value. */
function Wheel({ count, value, onChange, label }: { count: number; value: number; onChange: (n: number) => void; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const start = useRef(value);

  // It can only scroll once the sheet around it is open, which is after this mounts.
  useEffect(() => {
    const frame = requestAnimationFrame(() => ref.current?.scrollTo({ top: start.current * ROW }));
    return () => cancelAnimationFrame(frame);
  }, []);

  return (
    <div
      ref={ref}
      role="spinbutton"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={count - 1}
      aria-valuenow={value}
      className="relative h-full w-20 snap-y snap-mandatory overflow-y-scroll overscroll-contain rounded-[var(--r)] py-11 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      onScroll={(e) => {
        const n = Math.max(0, Math.min(count - 1, Math.round(e.currentTarget.scrollTop / ROW)));
        if (n !== value) onChange(n);
      }}
      onKeyDown={(e) => {
        const by = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
        if (!by) return;
        e.preventDefault();
        e.currentTarget.scrollTo({ top: (value + by) * ROW });
      }}
    >
      {Array.from({ length: count }, (_, n) => (
        <div
          key={n}
          aria-hidden
          className={cx("tnum h-11 cursor-pointer snap-center text-center text-[22px] leading-[44px]", n === value ? "font-semibold text-ink" : "text-ink-3")}
          onClick={() => ref.current?.scrollTo({ top: n * ROW, behavior: "smooth" })}
        >
          {String(n).padStart(2, "0")}
        </div>
      ))}
    </div>
  );
}

/** A day and a time in Thailand, opening the app's own calendar and time wheel. Values are YYYY-MM-DDTHH:MM (lib/thaiTime). */
export function DateTimeField({
  value,
  onChange,
  label,
  min,
  max,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  min?: string;
  max: string;
}) {
  const [open, setOpen] = useState(false);
  const [day, setDay] = useState(value.slice(0, 10));
  const [hour, setHour] = useState(0);
  const [minute, setMinute] = useState(0);
  const two = (n: number) => String(n).padStart(2, "0");
  const picked = `${day}T${two(hour)}:${two(minute)}`;
  const text = (v: string) => when(fromField(v));

  return (
    <>
      <button
        type="button"
        className="press raised-flat inline-flex min-h-11 items-center gap-2 rounded-[var(--r)] px-4 text-[15px] text-ink tnum"
        aria-label={`${label}: ${text(value)}`}
        onClick={() => {
          setDay(value.slice(0, 10));
          setHour(Number(value.slice(11, 13)));
          setMinute(Number(value.slice(14, 16)));
          setOpen(true);
        }}
      >
        <CalendarDays size={20} {...ICON} aria-hidden className="text-accent" />
        {text(value)}
      </button>

      <Sheet
        open={open}
        onClose={() => setOpen(false)}
        title={label}
        subtitle={text(picked)}
        confirmLabel="Use this time"
        confirmDisabled={picked > max || (min !== undefined && picked < min)}
        onConfirm={() => {
          onChange(picked);
          setOpen(false);
        }}
      >
        <div className="space-y-3">
          <Calendar picked={day} onPick={setDay} min={min?.slice(0, 10)} max={max.slice(0, 10)} />
          <div className="card relative flex h-[132px] items-center justify-center gap-1 overflow-hidden">
            <span aria-hidden className="absolute inset-x-4 top-11 h-11 rounded-[var(--r)] bg-[var(--field)]" />
            <Wheel count={24} value={hour} onChange={setHour} label="Hour" />
            <b aria-hidden className="relative text-[22px] font-semibold text-ink">
              :
            </b>
            <Wheel count={60} value={minute} onChange={setMinute} label="Minute" />
          </div>
          {picked > max && (
            <p role="status" className="px-1 text-center text-[13px] text-ink-2">
              That time hasn&apos;t come yet.
            </p>
          )}
          {min !== undefined && picked < min && (
            <p role="status" className="px-1 text-center text-[13px] text-ink-2">
              Pick a time from {text(min)} on.
            </p>
          )}
        </div>
      </Sheet>
    </>
  );
}
