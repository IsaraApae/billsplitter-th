import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { TripView } from "@/components/TripView";
import { getPaidState, getSplit, getTrip, storageReady } from "@/lib/server/redis";
import type { TripBill } from "@/lib/trip";

const loadTrip = cache(async (id: string) => (storageReady ? getTrip(id) : null));

export async function generateMetadata({ params }: PageProps<"/t/[id]">): Promise<Metadata> {
  const trip = await loadTrip((await params).id);
  if (!trip) return { title: "Trip not found", robots: { index: false } };
  const description = "What everyone owes across the trip, cancelled out. Tap to see who's left to pay whom.";
  return {
    title: trip.title,
    description,
    robots: { index: false, follow: false },
    openGraph: { title: trip.title, description, type: "website", siteName: "Bill Splitter" },
  };
}

export default async function TripPage({ params }: PageProps<"/t/[id]">) {
  const { id } = await params;
  const trip = await loadTrip(id);
  if (!trip) notFound();
  const bills = await Promise.all(
    trip.bills.map(async (bill): Promise<TripBill | null> => {
      const s = await getSplit(bill);
      if (!s) return null;
      const { paid, partial } = await getPaidState(bill, s.doc);
      return { id: bill, doc: s.doc, paid, partial, host: trip.hosts[bill] };
    }),
  );
  return <TripView id={id} trip={trip} bills={bills.filter((b): b is TripBill => b !== null)} />;
}
