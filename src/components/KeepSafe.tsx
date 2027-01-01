"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";
import { keepSafe } from "@/lib/client/keep";
import { HISTORY_EVENT } from "@/lib/client/storage";

/** Keeps the safety copy of History up to date, and brings it back if the browser erased it (lib/client/keep). */
export function KeepSafe() {
  const path = usePathname();
  useEffect(() => {
    void keepSafe();
    const now = () => void keepSafe();
    const timer = setInterval(now, 15_000);
    addEventListener(HISTORY_EVENT, now);
    document.addEventListener("visibilitychange", now);
    return () => {
      clearInterval(timer);
      removeEventListener(HISTORY_EVENT, now);
      document.removeEventListener("visibilitychange", now);
    };
  }, [path]);
  return null;
}
