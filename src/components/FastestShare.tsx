"use client";

import { useBrowserValue } from "@/lib/client/hooks";
import { ShareButtons } from "./ShareButtons";

/** Share / Copy link for "Who pays fastest", or a past `year` of it (its link preview shows the podium). */
export function FastestShare({ id, organiser, year }: { id: string; organiser: string; year?: number }) {
  const url = `${useBrowserValue(() => window.location.origin, "")}/o/${id}/fastest${year ? `?year=${year}` : ""}`;
  const title = `Who pays ${organiser} fastest${year ? `, ${year}` : ""}`;
  return <ShareButtons url={url} title={title} text={`${title}: the top five, and how fast everyone pays`} />;
}
