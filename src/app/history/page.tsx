import type { Metadata } from "next";
import { HistoryClient, OwedLinksClient, TripsClient } from "@/components/clientOnly";

export const metadata: Metadata = { title: "History" };

export default function HistoryPage() {
  return (
    <main className="mx-auto max-w-2xl space-y-5 px-4 pb-6 md:pb-16">
      <h1 className="large-title">History</h1>
      <OwedLinksClient />
      <TripsClient />
      <HistoryClient />
    </main>
  );
}
