import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { SharedView } from "@/components/SharedView";
import { calculate } from "@/lib/calc";
import { formatMoney } from "@/lib/money";
import { splitVersion } from "@/lib/shareVersion";
import { resolveQr } from "@/lib/server/payQr";
import { fastestBoardOfSplit, getPayments, isValidId, paidStateOf, slipRefs, storageReady, tripOfBill } from "@/lib/server/redis";
import { loadSplit } from "@/lib/server/splits";

export async function generateMetadata({ params }: PageProps<"/s/[id]">): Promise<Metadata> {
  const { id } = await params;
  const s = await loadSplit(id);
  if (!s) return { title: "Split not found", robots: { index: false } };
  const c = calculate(s.doc);
  // Versioned so a chat app's cached preview refreshes after the bill is edited.
  const image = { url: `/api/og/s/${id}?v=${splitVersion(s.doc)}`, width: 1200, height: 630, alt: "Bill split summary" };
  const n = s.doc.people.length;
  const description = `${formatMoney(c.total, s.doc.currency)} split between ${n} ${n === 1 ? "person" : "people"}. Tap to see what you owe and mark it paid.`;
  return {
    title: s.doc.title,
    description,
    robots: { index: false, follow: false },
    openGraph: { title: s.doc.title, description, type: "website", siteName: "Bill Splitter", images: [image] },
    twitter: { card: "summary_large_image", title: s.doc.title, description, images: [image.url] },
  };
}

export default async function SharedPage({ params }: PageProps<"/s/[id]">) {
  const { id } = await params;
  if (!isValidId(id)) notFound();
  if (!storageReady) {
    return (
      <main className="mx-auto max-w-2xl px-4 pb-6 md:pb-16">
        <div className="card p-8 text-center">
          <h1 className="text-[24px] font-bold tracking-tight">Sharing isn&apos;t set up yet</h1>
          <p className="mt-2 text-ink-2">The Redis database isn&apos;t connected to this deployment.</p>
          <Link href="/" className="btn-primary mt-5 h-12 px-6">
            Go home
          </Link>
        </div>
      </main>
    );
  }
  // The payments (and the organiser's list, for Who pays fastest) are read alongside the bill, not after it.
  const [s, payments, board, slipped, trip] = await Promise.all([
    loadSplit(id),
    getPayments(id).catch(() => ({ paid: [], partial: {} })),
    fastestBoardOfSplit(id).catch(() => null),
    slipRefs(id).catch(() => []),
    tripOfBill(id).catch(() => null),
  ]);
  if (!s) notFound();
  const state = paidStateOf(s.doc, payments);
  const qr = await resolveQr(s.doc);
  return (
    <SharedView
      id={id}
      doc={s.doc}
      updatedAt={s.updatedAt}
      initialPaid={state.paid}
      initialPartial={state.partial}
      initialSlipped={slipped}
      qr={qr}
      trip={trip}
      fastestHref={board ? `/o/${board}/fastest` : null}
    />
  );
}
