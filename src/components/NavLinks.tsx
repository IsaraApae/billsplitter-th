"use client";

import { Camera, Clock3, House, UserRound, UsersRound } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { setPendingScan, wakeScanner } from "@/lib/client/pendingScan";
import { catchUpPay } from "@/lib/client/rename";
import { load } from "@/lib/client/storage";
import { ICON, cx } from "./ui";

const LINKS = [
  { href: "/", label: "Home", Icon: House },
  { href: "/history", label: "History", Icon: Clock3 },
  { href: "/friends", label: "Friends", Icon: UsersRound },
  { href: "/me", label: "Me", Icon: UserRound },
];

/** A split under way on this phone (past the first step, items added, or an edit): Home shows it as it is. */
function splitUnderWay(): boolean {
  const s = load<{ step?: number; editingId?: string | null; doc?: { items?: unknown[] } } | null>("bs:draft", null);
  return !!s && ((s.step ?? 0) > 0 || (s.doc?.items?.length ?? 0) > 0 || !!s.editingId);
}

/**
 * The bar across the screen (bottom on phones, top on desktop) with "Scan receipt" as a separate
 * filled green square beside it. On a phone, Home also opens the camera for a new split's
 * receipt. Routes are fetched on first touch or hover rather than all at once on every page load.
 */
export function NavLinks() {
  const path = usePathname();
  const router = useRouter();
  const cameraRef = useRef<HTMLInputElement>(null);

  // Bills shared before you set up your QR get it (they kept "no QR" otherwise).
  useEffect(() => void catchUpPay().catch(() => {}), []);

  // Home on a phone: the camera, straight from the tap (phones only open it then), for a new
  // split's receipt. Not on a computer (a file dialog would be in the way), and not over a split
  // that's under way. Cancelling the camera leaves Home as it is.
  function homeCamera() {
    if (!matchMedia("(pointer: coarse)").matches || splitUnderWay()) return;
    cameraRef.current?.click();
  }

  // Once the page has settled, fetch the other tabs so the first tap is instant.
  // Not for friends opening a shared link, or on Data Saver.
  useEffect(() => {
    const saveData = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData;
    if (saveData || /^\/[seo]\//.test(window.location.pathname)) return;
    const t = setTimeout(() => {
      LINKS.forEach(({ href }) => router.prefetch(href));
      void Promise.all([import("./wizard/Wizard"), import("./HistoryList"), import("./FriendsManager"), import("./MeSettings")]).catch(() => {});
    }, 3000);
    return () => clearTimeout(t);
    // Once per visit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="dock fixed inset-x-0 bottom-0 z-50 md:top-0 md:bottom-auto">
      <div className="mx-auto flex max-w-2xl items-center gap-2.5 px-3 py-1.5">
        <nav aria-label="Main" className="flex h-[62px] flex-1 items-center justify-around">
          {LINKS.map(({ href, label, Icon }) => {
            const active = href === "/" ? path === "/" : path.startsWith(href);
            return (
              <Link
                key={href}
                href={href}
                prefetch={false}
                onPointerEnter={() => router.prefetch(href)}
                onClick={href === "/" ? homeCamera : undefined}
                aria-current={active ? "page" : undefined}
                className={cx(
                  "press flex h-[52px] min-w-[64px] flex-1 flex-col items-center justify-center gap-0.5 rounded-[var(--r)] text-[11px] font-semibold md:flex-row md:gap-2 md:text-[15px]",
                  active ? "bg-accent-soft text-accent-strong" : "text-ink-2",
                )}
              >
                <Icon size={22} {...ICON} aria-hidden />
                <span className="leading-none">{label}</span>
              </Link>
            );
          })}
        </nav>
        <button
          type="button"
          aria-label="Scan receipt"
          className="press grid size-[62px] shrink-0 place-items-center rounded-[8px] bg-accent-fill text-accent-ink shadow-[var(--raised-shadow)]"
          onClick={() => {
            wakeScanner();
            cameraRef.current?.click();
          }}
        >
          <Camera size={24} {...ICON} aria-hidden />
        </button>
        <input
          ref={cameraRef}
          type="file"
          accept="image/*"
          capture="environment"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (!file) return;
            setPendingScan(file);
            if (path !== "/") router.push("/");
          }}
        />
      </div>
    </div>
  );
}
