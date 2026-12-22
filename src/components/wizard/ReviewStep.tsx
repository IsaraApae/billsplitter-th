"use client";

import { ChevronRight, QrCode } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import type { CalcResult } from "@/lib/calc";
import { friendPromptPay } from "@/lib/client/friendsStore";
import { compressImage } from "@/lib/client/image";
import { getProfile, paymentFromProfile, qrImageUrl, saveProfile } from "@/lib/client/profile";
import { totalMismatch } from "@/lib/draft";
import { originalCalc } from "@/lib/fx";
import { wholeUnitName } from "@/lib/money";
import { organiserFirstByName } from "@/lib/friends";
import { effectiveQrMode, formatPromptPayId, isValidPromptPayId, normalizePromptPayInput } from "@/lib/promptpay";
import { billPayer, settlesDirectly, transfers } from "@/lib/settle";
import type { SplitDoc } from "@/lib/types";
import { Breakdown } from "../Breakdown";
import { FxRow } from "../FxRows";
import { PersonCard, TapHint } from "../PersonCard";
import { asShare, TransferRow } from "../Transfers";
import { organiserQr, QrPreview } from "../PayQr";
import { Avatar, Callout, ICON, Money, Section, Segmented, cx } from "../ui";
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
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const billQr = !doc.payment.custom ? "mine" : doc.payment.qrMode === "upload" ? "picture" : "number";

  // A QR picture for this bill only: its own upload, so the one in Me stays.
  // ponytail: a replaced picture's old upload isn't deleted; clean up if storage ever matters.
  async function uploadBillQr(file: File | undefined, forPayer = false) {
    if (!file) return;
    setUploadError(null);
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append("image", await compressImage(file, 1024, 0.9), "qr.jpg");
      const res = await fetch("/api/qr", { method: "POST", body: fd });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.message ?? `Upload failed (${res.status}).`);
      setDoc((d) =>
        forPayer
          ? d.paidBy
            ? { ...d, paidBy: { ...d.paidBy, qrMode: "upload", ownerId: data.ownerId } }
            : d
          : { ...d, payment: { ...d.payment, qrMode: "upload", ownerId: data.ownerId, promptpay: "", custom: true } },
      );
    } catch (e) {
      setUploadError((e as Error).message || "Couldn't upload it.");
    } finally {
      setUploading(false);
    }
  }
  const numberOk = isValidPromptPayId(number);
  const printedTotal = doc.receipt.total;
  const direct = settlesDirectly(doc);
  const original = originalCalc(doc);
  const payer = billPayer(doc);
  const payerPerson = payer && doc.people.find((p) => p.id === payer.personId);
  const payerPp = payer?.promptpay ?? "";
  const myQr = organiserQr(paymentFromProfile(profile), doc.currency);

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

      {(doc.fx || doc.currency !== "THB") && (
        <Section title="Exchange rate">
          <div className="card">
            <FxRow
              key={doc.fx?.currency ?? doc.currency}
              currency={doc.fx?.currency ?? doc.currency}
              fx={doc.fx}
              total={original?.calc.total ?? calc.total}
              onChange={(fx, auto) => setDoc((d) => (d.currency !== fx.currency || (auto && d.fx) ? d : { ...d, fx }))}
            />
          </div>
        </Section>
      )}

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
              <PersonCard key={p.personId} person={direct ? asShare(p) : p} profile={profile} currency={doc.currency} mode={doc.mode} original={original ? { value: original.calc.people.find((x) => x.personId === p.personId)?.total ?? 0, currency: original.currency } : undefined} />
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

      {doc.people.length > 1 && doc.people.some((p) => p.id === "me") && (
        <Section title="Who paid the bill?">
          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Who paid the bill?">
            {organiserFirstByName(doc.people, (p) => p.id, (p) => p.name).map((p) => {
              const on = p.id === (payer?.personId ?? "me");
              return (
                <button
                  key={p.id}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  className={cx(on ? "chip-accent" : "chip", "max-w-44 pl-1.5")}
                  onClick={() =>
                    setDoc((d) => ({ ...d, paidBy: p.id === "me" ? undefined : { personId: p.id, promptpay: friendPromptPay(p.id) } }))
                  }
                >
                  <Avatar person={p} size={30} />
                  <span className="truncate">{p.id === "me" ? "Me" : p.name}</span>
                </button>
              );
            })}
          </div>
          {payer && payerPerson && doc.currency === "THB" && (
            <Segmented<"picture" | "number">
              label={`${payerPerson.name}'s QR`}
              value={payer.qrMode === "upload" ? "picture" : "number"}
              onChange={(v) => setDoc((d) => (d.paidBy ? { ...d, paidBy: { ...d.paidBy, qrMode: v === "picture" ? "upload" : "generate" } } : d))}
              options={[
                { value: "picture", label: "QR picture" },
                { value: "number", label: "Number" },
              ]}
            />
          )}
          {payer && payerPerson && payer.qrMode === "upload" && doc.currency === "THB" ? (
            <div className="card space-y-3 p-5">
              <div className="flex items-center gap-4">
                {payer.ownerId ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={qrImageUrl(payer.ownerId, 1)}
                    alt={`${payerPerson.name}'s QR picture`}
                    className="size-24 shrink-0 rounded-[8px] bg-white object-contain p-1"
                  />
                ) : (
                  <span className="grid size-24 shrink-0 place-items-center rounded-[8px] bg-[var(--field)] text-ink-3">
                    <QrCode size={32} {...ICON} aria-hidden />
                  </span>
                )}
                <label className={cx("btn-secondary min-w-0 flex-1", uploading && "opacity-60")}>
                  {uploading ? "Uploading…" : payer.ownerId ? "Change picture" : "Upload QR picture"}
                  <input
                    type="file"
                    accept="image/*"
                    className="hidden"
                    disabled={uploading}
                    onChange={(e) => {
                      void uploadBillQr(e.target.files?.[0], true);
                      e.target.value = "";
                    }}
                  />
                </label>
              </div>
              {uploadError && <Callout tone="error">{uploadError}</Callout>}
              <p className="px-1 text-[13px] text-ink-2">
                {payer.ownerId
                  ? `Everyone, you too, pays ${payerPerson.name} their share with this QR.`
                  : `A screenshot of ${payerPerson.name}'s QR from their bank app.`}
              </p>
            </div>
          ) : payer && payerPerson && (
            <div className="card space-y-2 p-5">
              <label className="block px-1 text-[13px] font-semibold text-ink-2" htmlFor="payer-pp">
                {payerPerson.name}&apos;s PromptPay, for everyone&apos;s QR
              </label>
              <input
                id="payer-pp"
                className="input tnum"
                inputMode="numeric"
                autoComplete="off"
                placeholder="08x-xxx-xxxx or 13-digit ID"
                value={payerPp}
                aria-invalid={payerPp !== "" && !isValidPromptPayId(payerPp)}
                onChange={(e) => {
                  const promptpay = normalizePromptPayInput(e.target.value) || undefined;
                  setDoc((d) => (d.paidBy ? { ...d, paidBy: { ...d.paidBy, promptpay } } : d));
                }}
              />
              <p className="px-1 text-[13px] text-ink-2">
                {payerPp !== "" && !isValidPromptPayId(payerPp)
                  ? "Use a mobile number, 13-digit ID or e-wallet ID."
                  : payerPp
                    ? `Everyone, you too, pays ${payerPerson.name} their share with this QR.`
                    : `Without it, everyone still sees what they owe ${payerPerson.name}, but no QR.`}
              </p>
            </div>
          )}
        </Section>
      )}

      {!payer && (
        <Section title="How you get paid">
          {doc.currency === "THB" && (
            <Segmented<"mine" | "picture" | "number">
              label="QR for this bill"
              value={billQr}
              onChange={(v) =>
                setDoc((d) => ({
                  ...d,
                  payment:
                    v === "mine"
                      ? paymentFromProfile(getProfile())
                      : { promptpay: "", note: profile.note ?? "", qrMode: v === "picture" ? "upload" : "generate", custom: true },
                }))
              }
              options={[
                { value: "mine", label: "My QR" },
                { value: "picture", label: "QR picture" },
                { value: "number", label: "Number" },
              ]}
            />
          )}
          {billQr === "picture" && doc.currency === "THB" ? (
            <div className="card space-y-3 p-5">
              <div className="flex items-center gap-4">
                {doc.payment.ownerId ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={qrImageUrl(doc.payment.ownerId, 1)}
                    alt="QR picture for this bill"
                    className="size-24 shrink-0 rounded-[8px] bg-white object-contain p-1"
                  />
                ) : (
                  <span className="grid size-24 shrink-0 place-items-center rounded-[8px] bg-[var(--field)] text-ink-3">
                    <QrCode size={32} {...ICON} aria-hidden />
                  </span>
                )}
                <label className={cx("btn-secondary min-w-0 flex-1", uploading && "opacity-60")}>
                  {uploading ? "Uploading…" : doc.payment.ownerId ? "Change picture" : "Upload QR picture"}
                  <input
                    type="file"
                    accept="image/*"
                    className="hidden"
                    disabled={uploading}
                    onChange={(e) => {
                      void uploadBillQr(e.target.files?.[0]);
                      e.target.value = "";
                    }}
                  />
                </label>
              </div>
              {uploadError && <Callout tone="error">{uploadError}</Callout>}
              <p className="px-1 text-[13px] text-ink-2">
                A screenshot of the QR from your bank app. Only for this bill; your QR in Me stays the same.
              </p>
            </div>
          ) : billQr === "number" && doc.currency === "THB" ? (
            <div className="card space-y-3 p-5">
              <div className="flex items-center gap-4">
                {isValidPromptPayId(doc.payment.promptpay) ? (
                  <QrPreview
                    source={{ mode: "generate", promptpay: doc.payment.promptpay }}
                    className="size-24 shrink-0 rounded-[8px] bg-white p-1"
                  />
                ) : (
                  <span className="grid size-24 shrink-0 place-items-center rounded-[8px] bg-[var(--field)] text-ink-3">
                    <QrCode size={32} {...ICON} aria-hidden />
                  </span>
                )}
                <input
                  className="input tnum min-w-0"
                  inputMode="numeric"
                  autoComplete="off"
                  placeholder="08x-xxx-xxxx or 13-digit ID"
                  aria-label="PromptPay number for this bill"
                  value={doc.payment.promptpay}
                  aria-invalid={doc.payment.promptpay !== "" && !isValidPromptPayId(doc.payment.promptpay)}
                  onChange={(e) => {
                    const promptpay = normalizePromptPayInput(e.target.value);
                    setDoc((d) => ({ ...d, payment: { ...d.payment, promptpay } }));
                  }}
                />
              </div>
              <p className="px-1 text-[13px] text-ink-2">
                {doc.payment.promptpay !== "" && !isValidPromptPayId(doc.payment.promptpay)
                  ? "Use the mobile number or ID registered with PromptPay, not a bank account number."
                  : "Only for this bill. Your QR in Me stays the same."}
              </p>
            </div>
          ) : (
          <>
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
              <img src={qrImageUrl(profile.ownerId, profile.qrVersion)} alt="Your PromptPay QR" className="size-24 shrink-0 rounded-[8px] bg-white object-contain p-1" />
            ) : myQr?.mode === "generate" ? (
              <QrPreview source={myQr} className="size-24 shrink-0 rounded-[8px] bg-white p-1" />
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
                    : "Friends get a QR once there's an exchange rate"
                  : profile.note || "Add your QR or bank details in Me"}
              </span>
            </span>
            <ChevronRight size={20} {...ICON} className="text-ink-3" aria-hidden />
          </Link>
          </>
          )}
        </Section>
      )}
    </div>
  );
}
