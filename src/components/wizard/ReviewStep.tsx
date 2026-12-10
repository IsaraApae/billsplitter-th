"use client";

import { ChevronRight, QrCode } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import type { CalcResult } from "@/lib/calc";
import { getProfile, paymentFromProfile, qrImageUrl, saveProfile } from "@/lib/client/profile";
import { totalMismatch } from "@/lib/draft";
import { wholeUnitName } from "@/lib/money";
import { organiserFirstByName } from "@/lib/friends";
import { effectiveQrMode, formatPromptPayId, isValidPromptPayId, normalizePromptPayInput } from "@/lib/promptpay";
import { settlesDirectly, transfers } from "@/lib/settle";
import type { SplitDoc } from "@/lib/types";
import { Breakdown } from "../Breakdown";
import { PersonCard, TapHint } from "../PersonCard";
import { asShare, TransferRow } from "../Transfers";
import { Callout, ICON, Money, Section } from "../ui";
import type { SetDoc } from "./Wizard";

export function ReviewStep({
  doc,
  setDoc,
  calc,
  goTo,
}: {
  doc: SplitDoc;
  setDoc: SetDoc;
  calc: CalcResult;
  goTo: (step: number) => void;
}) {
  const [profile, setProfile] = useState(getProfile);
  // No QR set up yet: friends would have nothing to scan, so ask for the number right here.
  const [noQr] = useState(() => effectiveQrMode(paymentFromProfile(profile), "THB") === "none");
  const [number, setNumber] = useState("");
  const numberOk = isValidPromptPayId(number);
  const printedTotal = doc.receipt.total;
  const direct = settlesDirectly(doc);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="large-title">Review</h1>
        <input
          className="input mt-3.5 font-semibold"
          placeholder="Title, e.g. Friday dinner"
          aria-label="Split title"
          maxLength={80}
          value={doc.title}
          onChange={(e) => setDoc((d) => ({ ...d, title: e.target.value }))}
        />
      </div>

      {doc.people.length === 0 ? (
        <Callout tone="warn">
          Add at least one person.{" "}
          <button type="button" className="font-bold underline" onClick={() => goTo(1)}>
            Add people
          </button>
        </Callout>
      ) : calc.unassignedItemIds.length > 0 ? (
        <Callout tone="warn">
          <b>{calc.unassignedItemIds.length} item(s) aren&apos;t assigned</b>, so the split can&apos;t be finished yet.{" "}
          <button type="button" className="font-bold underline" onClick={() => goTo(1)}>
            Assign items
          </button>
        </Callout>
      ) : null}

      <Section title="Breakdown">
        <Breakdown doc={doc} calc={calc} />
        {totalMismatch(calc.total, printedTotal, doc.currency) !== null && printedTotal !== null && (
          <Callout tone="warn">
            The receipt&apos;s printed total is <Money value={printedTotal} currency={doc.currency} /> but this split comes
            to <Money value={calc.total} currency={doc.currency} />. Check the items and the service charge / VAT settings.
          </Callout>
        )}
      </Section>

      {doc.people.length > 0 && (
        <Section title={`Per person · ${doc.people.length}`}>
          <ul className="card rows overflow-hidden">
            {organiserFirstByName(
              calc.people.map((p, i) => ({ p, profile: doc.people[i] })),
              (x) => x.p.personId,
              (x) => x.p.name,
            ).map(({ p, profile }) => (
              <PersonCard key={p.personId} person={direct ? asShare(p) : p} profile={profile} currency={doc.currency} mode={doc.mode} />
            ))}
          </ul>
          <TapHint mode={doc.mode} />
          <p className="px-5 text-[13px] text-ink-2">
            {direct ? (
              <>
                Each person&apos;s share of the bill. Who pays whom is below
                {doc.roundUp && <>, rounded up to whole {wholeUnitName(doc.currency)}</>}.
              </>
            ) : doc.roundUp ? (
              <>
                Everyone&apos;s share is in whole {wholeUnitName(doc.currency)}, yours too. Friends
                together never pay less than their exact shares, so you never lose money
                {calc.roundingExtra > 0 && (
                  <>
                    {" "}— you save <Money value={calc.roundingExtra} currency={doc.currency} className="text-positive" />
                  </>
                )}
                .
              </>
            ) : (
              <>
                Totals add up exactly to <Money value={calc.total} currency={doc.currency} />; leftover satang/cents
                from rounding are spread one at a time. Turn on Rounding in Extras for whole amounts.
              </>
            )}
          </p>
        </Section>
      )}

      {direct && calc.complete && (
        <Section title="Who pays whom">
          <ul className="card rows overflow-hidden">
            {transfers(doc, calc).map((t) => {
              const from = doc.people.find((p) => p.id === t.from);
              const to = doc.people.find((p) => p.id === t.to);
              return from && to ? (
                <TransferRow key={`${t.from}>${t.to}`} from={from} to={to} amount={t.amount} currency={doc.currency} you />
              ) : null;
            })}
          </ul>
        </Section>
      )}

      <Section title="How you get paid">
        {noQr && doc.currency === "THB" && (
          <div className="card space-y-3 p-5">
            {numberOk ? (
              <Callout tone="success">Friends get a QR with their amount.</Callout>
            ) : (
              <Callout tone="warn">Friends won&apos;t get a QR to pay you. Add your PromptPay number:</Callout>
            )}
            <input
              className="input tnum"
              inputMode="numeric"
              autoComplete="off"
              placeholder="08x-xxx-xxxx or 13-digit ID"
              aria-label="Your PromptPay number"
              value={number}
              aria-invalid={number !== "" && !numberOk}
              onChange={(e) => {
                const promptpay = normalizePromptPayInput(e.target.value);
                setNumber(promptpay);
                if (!isValidPromptPayId(promptpay)) return;
                const next = { ...getProfile(), qrMode: "generate" as const, promptpay };
                saveProfile(next);
                setProfile(next);
              }}
            />
            <p className="px-1 text-[13px] text-ink-2">
              {number && !numberOk
                ? "Use the mobile number or ID registered with PromptPay, not a bank account number."
                : "Saved in Me for your next bills. Or upload your bank app's QR in Me."}
            </p>
          </div>
        )}
        <Link href="/me" className="card flex min-h-[68px] items-center gap-3 py-3 pr-4 pl-5">
          {profile.qrMode === "upload" && profile.ownerId ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={qrImageUrl(profile.ownerId, profile.qrVersion)} alt="" className="size-12 rounded-[8px] bg-white object-contain p-1" />
          ) : (
            <span className="grid size-12 place-items-center rounded-full bg-accent-soft text-accent-strong">
              <QrCode size={22} {...ICON} aria-hidden />
            </span>
          )}
          <span className="min-w-0 flex-1">
            <span className="block font-semibold">
              {profile.qrMode === "upload" && profile.ownerId
                ? "Your PromptPay QR"
                : profile.qrMode === "generate" && isValidPromptPayId(profile.promptpay)
                  ? `PromptPay ${formatPromptPayId(profile.promptpay)}`
                  : "No QR set up"}
            </span>
            <span className="block truncate text-[13px] text-ink-2">
              {profile.qrMode === "generate" && isValidPromptPayId(profile.promptpay)
                ? doc.currency === "THB"
                  ? "Each person's QR includes their amount"
                  : "QR only works for THB splits"
                : profile.note || "Add your QR or bank details in Me"}
            </span>
          </span>
          <ChevronRight size={20} {...ICON} className="text-ink-3" aria-hidden />
        </Link>
      </Section>
    </div>
  );
}
