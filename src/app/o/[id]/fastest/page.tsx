import type { Metadata } from "next";
import { CheckCircle2, ChevronDown, ChevronLeft, Timer, Trophy } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { FastestHide } from "@/components/FastestHide";
import { FastestPaidEdit } from "@/components/FastestPaidEdit";
import { FastestChart } from "@/components/FastestChart";
import { FastestNextPass } from "@/components/FastestNextPass";
import { FastestPassCountdown } from "@/components/FastestPassCountdown";
import { FastestShare } from "@/components/FastestShare";
import { FastestSlipTimes } from "@/components/FastestSlipTimes";
import { BillHeader } from "@/components/Poster";
import { Avatar, ICON, Money } from "@/components/ui";
import { PLACE_COLORS, PODIUM_ORDER } from "@/lib/colors";
import { langOf } from "@/lib/lang";
import { DAY, duration, passTimes, payChart, type PayerTimes } from "@/lib/owed";
import { askedYear, fastestRanking, thaiYear } from "@/lib/server/board";
import { isValidId, storageReady } from "@/lib/server/redis";

export const dynamic = "force-dynamic";

const load = cache(async (id: string, year?: number) => {
  if (!isValidId(id) || !storageReady) return null;
  const now = Date.now();
  const r = await fastestRanking(id, now, year); // a storage failure shows the error page
  // Slips kept before their transfer time was read: the organiser's phone has them read.
  const untimed = r ? r.bills.some((b) => Object.values(b.slips ?? {}).some((list) => list.some((s) => s.paidAt === undefined))) : false;
  return r && { ...r, past: r.year !== thaiYear(now), untimed, now, passes: passTimes(r.times, now) };
});

export async function generateMetadata({ params, searchParams }: PageProps<"/o/[id]/fastest">): Promise<Metadata> {
  const { id } = await params;
  const b = await load(id, askedYear((await searchParams).year));
  if (!b) return { title: "List not found", robots: { index: false } };
  const title = `Who pays ${b.organiser} fastest, ${b.year}`;
  const first = b.times[0];
  const description = first
    ? `${first.look.name} pays fastest: ${duration(first.avgMs)} on average. Everyone ranked, bill by bill.`
    : "Everyone ranked by how fast they pay, once they've paid.";
  // Changes with the ranking, so a chat app's cached preview refreshes.
  const v = shortHash(b.times.map((p) => `${p.key}:${Math.round(p.avgMs / 3_600_000)}`).join());
  const image = { url: `/api/og/f/${id}?year=${b.year}&v=${v}`, width: 1200, height: 630, alt: title };
  return {
    title,
    description,
    robots: { index: false, follow: false },
    openGraph: { title, description, type: "website", siteName: "Bill Splitter", images: [image] },
    twitter: { card: "summary_large_image", title, description, images: [image.url] },
  };
}

/** Class names, skipping false ones (ui.tsx's cx is client-only; this page renders on the server). */
const cx = (...c: (string | false | undefined)[]) => c.filter(Boolean).join(" ");

function shortHash(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 33) ^ s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

const shortDate = (day: string) => new Date(`${day}T12:00:00+07:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Asia/Bangkok" });
const paidOn = (ms: number) =>
  new Date(ms).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Bangkok" });

/** "Who pays fastest": everyone ranked by how long they take to pay the organiser, with every bill's time. */
export default async function FastestPage({ params, searchParams }: PageProps<"/o/[id]/fastest">) {
  const { id } = await params;
  const b = await load(id, askedYear((await searchParams).year));
  if (!b) notFound();
  const n = b.times.length;
  const chart = payChart(b.times);
  // The soonest place change: someone unpaid about to be passed by a friend below.
  const next = b.passes.reduce<{ i: number; at: number } | null>((best, p, i) => (p && (!best || p.at < best.at) ? { i, at: p.at } : best), null);
  return (
    <main className="mx-auto max-w-2xl space-y-6 px-4 pb-6 md:pb-16">
      <BillHeader title="Who pays fastest" details={n === 0 ? `${b.year} · No payments yet` : `${b.year} · Paying ${b.organiser} · ${n} ${n === 1 ? "person" : "people"} · ${b.billCount} ${b.billCount === 1 ? "bill" : "bills"}`} />

      <div className="flex items-center justify-between gap-2">
        <Link href={`/o/${id}`} className="inline-flex min-h-10 items-center gap-1 px-1 font-semibold text-accent">
          <ChevronLeft size={20} {...ICON} aria-hidden /> Owed to {b.organiser}
        </Link>
        <FastestHide id={id} />
      </div>
      {b.years.length > 1 && (
        <nav className="flex gap-2 overflow-x-auto" aria-label="Year">
          {b.years.map((y) => (
            <Link
              key={y}
              href={`/o/${id}/fastest${y === thaiYear(b.now) ? "" : `?year=${y}`}`}
              aria-current={y === b.year ? "page" : undefined}
              className={cx("grid min-h-11 min-w-20 place-items-center rounded-[10px] px-4 font-semibold tabular-nums", y === b.year ? "bg-accent-fill text-accent-ink" : "bg-[var(--field)] text-ink-2")}
            >
              {y}
            </Link>
          ))}
        </nav>
      )}
      {b.untimed && <FastestSlipTimes id={id} />}
      {next && (
        <FastestNextPass at={next.at} by={b.passes[next.i]!.by} who={b.times[next.i].look} place={next.i + 1} serverNow={b.now} />
      )}

      {n === 0 ? (
        <p className="card p-8 text-center text-ink-2">Once friends are ticked paid on a {b.year} bill, they&apos;re ranked here. The ranking starts again every year.</p>
      ) : (
        <>
          <Podium top={b.times.slice(0, 5)} />
          <FastestShare id={id} organiser={b.organiser} year={b.past ? b.year : undefined} />
          {chart.days.length > 1 && (
            <section className="card px-3 pt-3 pb-2" aria-label="Place through time">
              <h2 className="section-label px-1">Place through time</h2>
              <p className="mb-1 px-1 text-[13px] text-ink-2">Where each friend ranked at the end of each day with a bill. Tap a day for its bills, or a name to pick them out.</p>
              <FastestChart days={chart.days} lines={chart.lines} />
            </section>
          )}
        </>
      )}

      {n > 0 && (
        <ol className="space-y-3">
          {b.times.map((p, i) => (
            <PayerCard key={p.key} id={id} p={p} rank={i + 1} pass={b.passes[i]} now={b.now} />
          ))}
        </ol>
      )}
    </main>
  );
}

function PayerCard({
  id,
  p,
  rank,
  pass,
  now,
}: {
  id: string;
  p: PayerTimes;
  rank: number;
  /** when a friend below passes them (still unpaid), and who */
  pass: { at: number; by: { name: string } } | null;
  now: number;
}) {
  const bills = p.paid + p.unpaid;
  const late = p.waitingMs >= 7 * DAY;
  return (
    <li className="card overflow-hidden">
      <details className="group">
        <summary className="flex min-h-[76px] cursor-pointer list-none items-center gap-3 py-3 pr-4 pl-4 [&::-webkit-details-marker]:hidden">
          {rank <= 5 ? (
            <span
              className="grid size-7 shrink-0 place-items-center rounded-full text-[15px] font-bold tabular-nums"
              style={{ background: PLACE_COLORS[rank - 1].fill, color: PLACE_COLORS[rank - 1].ink }}
            >
              <span className="sr-only">Place </span>
              {rank}
            </span>
          ) : (
            <span className="flex w-7 shrink-0 justify-center text-[17px] font-bold text-ink-2 tabular-nums">{rank}</span>
          )}
          <Avatar person={p.look} size={40} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[17px] font-semibold" {...langOf(p.look.name)}>
              {p.look.name}
            </span>
            <span className="block text-[13px] text-ink-2">
              {p.unpaid > 0 ? "So far " : "Pays in "}
              <b className="font-semibold text-ink">{duration(p.avgMs)}</b> on average · {bills} {bills === 1 ? "bill" : "bills"}
            </span>
            {p.paid > 1 && (
              <span className="block text-[13px] text-ink-2">
                Fastest {duration(p.fastestMs!)} · slowest {duration(p.slowestMs!)}
              </span>
            )}
            {p.unpaid > 0 && (
              <span className={cx("flex items-center gap-1 text-[13px]", late ? "font-semibold text-warn" : "text-ink-2")}>
                <Timer size={14} {...ICON} aria-hidden className="shrink-0" />
                {p.unpaid} unpaid · waiting {duration(p.waitingMs)}
              </span>
            )}
            {pass && <FastestPassCountdown at={pass.at} by={pass.by.name} serverNow={now} />}
          </span>
          <ChevronDown size={20} {...ICON} aria-hidden className="shrink-0 text-ink-3 transition-transform group-open:rotate-180" />
        </summary>
        <ul className="rows border-t border-[var(--line)]">
          {p.bills.map((x) => {
            const paid = x.paidAt !== undefined;
            return (
              <li key={x.id} className="flex items-center gap-3 py-2.5 pr-4 pl-5">
                {paid ? (
                  <CheckCircle2 size={18} {...ICON} className="shrink-0 text-accent" aria-label="Paid" />
                ) : (
                  <Timer size={18} {...ICON} className={cx("shrink-0", x.ms >= 7 * DAY ? "text-warn" : "text-ink-3")} aria-label="Unpaid" />
                )}
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium" {...langOf(x.title)}>
                    {x.title}
                  </span>
                  <span className="block text-[13px] text-ink-2">
                    {shortDate(x.day)} ·{" "}
                    {paid ? (
                      <>
                        paid after <b className="font-semibold text-ink">{duration(x.ms)}</b> ({paidOn(x.paidAt!)})
                      </>
                    ) : (
                      <span className={cx(x.ms >= 7 * DAY && "font-semibold text-warn")}>unpaid for {duration(x.ms)}</span>
                    )}
                  </span>
                </span>
                {/* The organiser's Change button sits under the amount, so the row keeps its width. */}
                <span className="flex shrink-0 flex-col items-end">
                  <Money value={x.amount} currency={x.currency} className="text-[15px] font-semibold" />
                  {paid && !x.seen && (
                    <FastestPaidEdit
                      id={id}
                      bill={x.id}
                      person={x.ref}
                      name={p.look.name}
                      title={x.title}
                      day={x.day}
                      paidAt={x.paidAt!}
                      from={x.from}
                      source={x.source ?? "tick"}
                      auto={x.auto}
                    />
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      </details>
    </li>
  );
}

/** Step heights by place. */
const STEP = ["h-32", "h-24", "h-[4.5rem]", "h-14", "h-11"];

/**
 * The top five on a podium: initial, name and average time to pay, on their step. Listed
 * 1st to 5th (how a screen reader reads them) and stood 4th, 2nd, 1st, 3rd, 5th, as on the
 * link preview.
 */
function Podium({ top }: { top: PayerTimes[] }) {
  return (
    <div className="card px-3 pt-5 pb-0">
      <ol className="flex items-end justify-center gap-1.5" aria-label="Top five">
        {STEP.map((_, i) => {
          const p = top[i];
          const first = i === 0;
          const stand = { order: PODIUM_ORDER.indexOf(i) };
          // Five places always; one nobody has reached yet is an empty step.
          if (!p)
            return (
              <li key={`empty${i}`} className="flex w-1/5 max-w-24 min-w-0 flex-col items-center" style={stand}>
                <span className={cx("flex w-full justify-center rounded-t-[8px] pt-1.5 text-[20px] font-bold text-ink-3 tabular-nums opacity-60", STEP[i], "bg-[var(--field)]")}>
                  <span className="sr-only">Place </span>
                  {i + 1}
                </span>
              </li>
            );
          return (
            <li key={p.key} className="flex w-1/5 max-w-24 min-w-0 flex-col items-center" style={stand}>
              {first && <Trophy size={20} {...ICON} className="mb-1" style={{ color: "#B8860B" }} fill={PLACE_COLORS[0].fill} aria-hidden />}
              <Avatar person={p.look} size={first ? 48 : 38} />
              <span className="mt-1 w-full truncate text-center text-[13px] font-semibold" {...langOf(p.look.name)}>
                {p.look.name}
              </span>
              <span className={cx("mb-1.5 w-full truncate text-center text-[11px]", first ? "font-semibold text-ink" : "text-ink-2")}>{duration(p.avgMs)}</span>
              <span
                className={cx("flex w-full justify-center rounded-t-[8px] pt-1.5 text-[20px] font-bold tabular-nums", STEP[i])}
                style={{ background: PLACE_COLORS[i].fill, color: PLACE_COLORS[i].ink }}
              >
                <span className="sr-only">Place </span>
                {i + 1}
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
