<img src="docs/logo.png" alt="" width="72" align="right">

# Bill Splitter

[![CI](https://github.com/IsaraApae/billsplitter-th/actions/workflows/ci.yml/badge.svg)](https://github.com/IsaraApae/billsplitter-th/actions/workflows/ci.yml)

Split a restaurant bill with friends in Thailand: scan the receipt, split it equally, by item or by person, share one link, and see who has paid. PromptPay QR codes, transfer-slip checking, and a surreal Y2K poster look (checkerboards, chess pieces, flowers) in day and night versions.

**Live:** https://billsplitter-th.vercel.app

<p>
  <img src="docs/screenshots/home.jpg" alt="Home, light and dark" width="380">
  <img src="docs/screenshots/shared.jpg" alt="Shared bill, light and dark" width="380">
</p>

The link preview friends see in chat:

<img src="docs/screenshots/share-preview.png" alt="Link preview card" width="600">

## Features

**Making a split**
- **Home opens the camera** on a phone: tap Home and take the photo of the receipt; it's scanned into a new split (not while a split is under way, and not on a computer). The camera button beside the bar does the same from any page.
- **Scan a receipt** (Thai or English) with Gemini: items, quantities, per-item discounts, receipt-wide discount, service charge, VAT, and the shop's brand as the title. If one AI model misreads the photo, the next one tries before the scan gives up. Service charge, VAT and any "rounding / ปัดเศษ" line are used exactly as printed, so the total matches the receipt, and checked against the printed total: VAT that's already in the prices ("Vatable … VAT …") isn't added twice, and a missed service charge or VAT line is filled in from its printed rate (or the usual 10% and 7%) when that makes the total match. A discount that's exactly a percentage (฿59.90 off ฿599) is kept as that percentage. Warns when the items don't add up to the printed total.
- **Split equally, by item, or by people.** By people goes person by person: tick the dishes each one had (shared dishes split between everyone who ticked them), with what they pay so far; **Split a dish** below splits a shared dish unevenly ("Ann had 2 of the beers") or into separate lines, as in By item. Items can be shared unevenly ("Mint had 2 of the 3 beers") or split into separate lines ("2× Water" → two bottles shared by different people).
- **Which items had the discount?** When a promotion covers only some items ("Drinks 20%"), the scan reads the receipt's own marks and puts the discount on those items, if they add up to it exactly. Not sure? Enter the printed amount and **Find the items for me** works out which items it is exactly 5–50% of: the drinks before a coincidental mix, your own items before a friend's, and it ticks them only when one set fits.
- **Discount, service charge, VAT** (off by default), and **round to whole baht**: friends pay whole amounts and together never less than their exact shares, so the organiser never loses money. With "split equally", everyone's share is the same whole amount.
- **Leftover satang go to friends:** when an amount doesn't divide evenly (฿50 / 3), the organiser gets the smaller part (฿16.66, friends ฿16.67). New splits only; older bills keep their amounts.
- **Paid for everyone:** a deposit, voucher or gift card paid before. Like Paid upfront, the bill stays whole (service charge and VAT on all of it) and it comes off what each person pays, you included: equally when splitting equally, else in proportion to each share, or **Same for everyone** (฿80 for 4 people: ฿20 off each).
- **Several payers:** a friend who paid part of the bill (e.g. the drinks) either settles with you (pays that much less, or gets money back), or everyone pays each payer directly: the app works out the fewest transfers ("Ploy → Mint ฿150"), each with the payer's own PromptPay QR, its own tick and slip check.
- **Bill date** with the app's own calendar: the day you make the split (scanning a receipt doesn't change it).
- **Bills in another currency:** scanning a receipt sets the currency by itself (¥ is yen in Japan, yuan in China), or pick one of 20; the bill is entered as printed and friends pay in baht. The rate is **Today**'s (the newest daily rate), an **Average** over the days you choose, or **My rate**: type one, or type what your bank charged your card for the bill and the exact rate is worked out, any card fee included. The rate is kept on the bill, so amounts don't move after sharing; the bill page shows both amounts, and editing opens it in its own currency.
- **Friends and groups** saved on the phone; "Who's eating with you?" and "Same as last time" pick them quickly.

<p>
  <img src="docs/screenshots/items.jpg" alt="Items on a new split, light and dark" width="380">
  <img src="docs/screenshots/split-by-people-dishes.jpg" alt="By people: Ann on 2/3 of the beers, and Split a dish with Split unevenly and Split into 2 items, light and dark" width="380">
  <img src="docs/screenshots/split-by-people.jpg" alt="How to split: By people, each person with the dishes they had ticked and what they pay, light and dark" width="380">
  <img src="docs/screenshots/discount.jpg" alt="Find the items for me: the discount's items picked from the printed amount, light and dark" width="380">
  <img src="docs/screenshots/for-everyone.jpg" alt="Paid for everyone: ฿90 for 3 people, Same for everyone, ฿30 off each, you included; the bill stays whole, light and dark" width="380">
  <img src="docs/screenshots/currency.jpg" alt="A bill in yen: Currency JPY, with Today, Average and My rate, ¥100 = ฿21.108, friends pay in baht, light and dark" width="380">
</p>

**Sharing and getting paid**
- **Finish & share** on Review saves the split, copies its link for you and opens its page straight away ("Link copied. Paste it in your group chat."), with Share and Copy link there too; **Edit this split** reopens it (Save & share keeps the same link and copies it again).
- **One link per bill**, with a link preview (date, title, the total on a paper receipt, the people) that refreshes when the bill is edited. Titles and names in Thai, English or with accents (é, ü, ğ) keep their letters in the poster type, on the pages and the previews. Tap a person to see what they had.
- **PromptPay:** upload your bank's QR, or generate one from your PromptPay number with each person's exact amount. Bank details copy as just the account number. Review shows your QR (**My QR**), or sets one for just that bill: a **QR picture** (a screenshot from your bank app) or a PromptPay **Number** (Me and your other bills stay the same). No QR set up yet? Review warns and takes your PromptPay number right there, and setting up or changing your QR in Me later adds it to the bills you already shared, so their links show it too. Bills shared without a QR also pick up your QR from Me the next time you open the app.
- **A friend paid the bill?** On Review, **Who paid the bill?** picks them (Me by default) and takes their QR, a **QR picture** or their PromptPay **Number**: everyone, you too, pays them their share with a QR in their name, and the bill page says "Ann paid the bill". You still manage the bill, and History shows what you owe them.
- **Trips:** History → **New trip** puts several bills together. What people owe each other cancels out in the bill's own currency first, then what's left becomes baht at one rate for the whole trip ("9 payments across the bills cancel down to 3"), each with **Pay** and the right person's QR. Anyone with the trip's link can add bills they paid, from their own phone: they pick who they are and the trip's people are filled in. The person who made the trip sets the rate and ticks payments; once nobody owes anything, one tap marks all its bills paid. Each bill's page links to its trip. Bills in a trip don't count in Who pays fastest (they're settled together, not one by one).
- **Big tick / small tick:** the organiser marks people paid in full, paid part (with the amount; "left to pay" shows what's still owed), or not paid; friends see the same ticks. The organiser is never counted as unpaid.
- **Transfer slips:** "I've paid — upload slip" on the bill page (pick your name), in the Pay sheet or in "What I owe" (several slips at once, with a preview of each); the slip is read with Gemini and checked (a transfer slip, dated on or after the bill, never used before; the receiver is matched by PromptPay number when the slip shows it) and they're ticked automatically, with a progress bar. Ticked paid by the organiser before sending a slip? **Add my slip** on the bill page still takes it (if it's for what they owed on that bill), so Who pays fastest counts from the time printed on it. The organiser sees a "Slip" tag on everyone who sent one, and a "Slips uploaded" list with who sent each slip, the amount, date and the name printed on it.
- **Receipt photo** on the shared page (zoomable).

<p>
  <img src="docs/screenshots/saved.jpg" alt="Right after Finish & share: the bill's page with Link copied, light and dark" width="380">
  <img src="docs/screenshots/rows.jpg" alt="Who owes what, with ticks and Pay buttons, light and dark" width="380">
  <img src="docs/screenshots/pay.jpg" alt="Pay sheet with a PromptPay QR for the exact amount, light and dark" width="380">
  <img src="docs/screenshots/paid-by-friend.jpg" alt="Who paid the bill: Ann picked, with her QR picture; Bee and you each pay Ann ฿300, light and dark" width="380">
  <img src="docs/screenshots/trip.jpg" alt="A trip: who's left to pay whom in baht, what each person gets or pays in yen after cancelling, and the rate, light and dark" width="380">
  <img src="docs/screenshots/review-my-qr.jpg" alt="Review: My QR showing your PromptPay QR, and a QR picture uploaded for this bill only, light and dark" width="380">
  <img src="docs/screenshots/review-no-qr.jpg" alt="Review warns when no QR is set up and takes a PromptPay number there, light and dark" width="380">
</p>

**History and the phone**
- **History**, newest bill date first; tap a person (or a friend on the Friends page) to see your splits with them, what they owe you (or you owe them), and how fast they pay you: their average and their place in **Who pays fastest** ("So far 1 day 8 hr on average · 2nd of 4"). Tap yourself to see what you spent.
- **Owed to you:** every friend who still owes you, with their total, the names of their unpaid bills and how long they've waited ("for 16 days", amber after a week). Tick a bill paid (in full or part) right there, or **Mark all paid** for a friend.
- **Who pays fastest:** its own page (History → Who pays fastest, or from "Owed to you", the shared list, and every bill a friend opens, next to What I owe), with the top five on a podium (gold, silver, bronze, mint and sky, with matching badges in the ranking), on the page and on its link preview. Friends are ranked by how long they take to pay, in days, hours and minutes from when the bill was shared to when they paid: the time printed on their transfer slip when there is one (even a slip sent in after you ticked them; older slips are read again for their time when you open the page), otherwise when you ticked them. A bill they haven't paid counts the time so far, so not paying moves them down. **The ranking starts again every year** (by the bills' dates), and past years stay: pick a year on top for its podium, everyone's times and its Place through time, or share it. Someone still unpaid has a countdown to when a friend below them passes them ("Bank passes them in 3 days 19 hr"): their average keeps rising while a bill waits, and the page reorders when it runs out. On top, **Next place change** shows the soonest one as a race (Bank chasing Ploy along a track, Ploy wearing their place badge) with a clock ticking down each second in the poster type, like its heading ("3D 19:48:35"). **Place through time** is a positions chart like a season's: the days with bills along the bottom (a day's bills count as one step), 1st at the top, and a line per friend showing where they ranked at the end of each day, ending at today's place. The top five are in their podium colours and everyone after has a colour of their own (purple, pink, teal, red…), so 6th, 10th and 12th are easy to tell apart. Tap a day for its bills and everyone's place and average then (tap it again to close the box), or tap a friend's name to pick out their line (the others fade; tap again for everyone). Tap a friend for their average, fastest and slowest payment and every bill: when it was paid and how long it took, or how long it has waited. Ties go A–Z, and it's the same page for you and for anyone with the list. **Share** or **Copy link** sends the page (its preview shows the podium). On your phone, the pencil under a paid bill's amount changes **when someone paid** (say, from your bank statement), on the app's own calendar and time wheel: it shows how long that makes it, and the slip or tick time it replaces, with **Reset** to go back. **Hide** (only on your phone) leaves chosen friends out, or stops chosen bills counting (say, one you ticked long after it was paid), or sets when a bill really started (for bills shared before 10 Nov 2026, whose share time wasn't kept: **Use receipt times** fills it from the time printed on their receipt photo), in the ranking, the podium and the preview, for everyone. **Show on my bills**, in the same sheet, decides whether friends who open one of your bills get the link to this page (on until you switch it off). A changed start keeps the bill's own time in view under it ("Original: 9 Nov 2026, 13:25"), so you can compare without pressing **Reset**.
- **What I owe:** on a friend's phone, everything they still owe, grouped by who they pay (to the organiser, or to each payer): the bills they've opened, plus the same organisers' other bills they still owe on, also ones whose link they never got. **Pay** lets them tick which bills to pay (or all), with one QR for that total, and one slip pays the ticked bills, oldest first ("Already paid?" at the top uploads a slip straight away). The page opens on the bills themselves, each opening in a tap, also once everything is paid. Everyone with a bill's link sees the slips uploaded for it. They pick their name once from everyone who still owes in those friends' bills; picking themselves to pay or upload a slip also tells the app. **Share** / **Copy link** (on Who are you? and under the total) gives **one link for everyone** in those bills: whoever opens it, on any phone or browser (say Safari instead of LINE's browser, which keeps its own list), picks their name and sees what they owe.
- **Who still owes (shareable list):** one link (`/o/…`, with its own preview card: the total, the people and the names of the unpaid bills) showing everyone who still owes you, A–Z, with all their unpaid bills, how long each has gone unpaid ("Unpaid for 16 days", "9 days ago") and a link to **Who pays fastest**; each person can **Pay** (one QR for their total) or upload a slip there. Copy or share it from "Owed to you".
- **Friends** page: tap a friend to see their splits. Renaming a friend (or yourself) updates every bill you've shared, old ones too (friends typed into older bills are found by name).
- **Backup and restore** (Me page) to move splits, friends and edit rights to a new phone.
- **History comes back by itself:** Safari erases what a site saved after about a week without a visit. An encrypted safety copy of your history, friends and edit rights is kept on the server, and the same browser gets it back the next time you open the app. If only the edit rights are missing (a history restored some other way), the app gets them back for the bills this phone made, and with them ticking, editing and the slips friends uploaded. (Clearing the browser's website data yourself removes its key too: that's what the backup file is for.)
- **ป้าคีน (LINE):** [ป้าคีน](https://github.com/IsaraApae/paakeen) records spending from your bank's LINE alerts. Me → **Copy link for ป้าคีน** gives it a private, read-only link; paste it into ป้าคีน → ตั้งค่า → Bill Splitter. When an alert has an unclear shop name, no name, or is a big payment that may have covered friends, ป้าคีน looks here for a bill with the same amount paid at the shop (made in the last 3 hours, waiting up to 20 minutes for one) and records the bill's name and your own share instead of asking. The link can only read your bills from the last few hours (name, total, what you paid, your share, how many people and the item names), never who your friends are. **New link** copies a new one and stops the old one; **Disconnect** ends it.
- **Screen readers:** Thai names, titles and items are read with a Thai voice, progress is announced once per step, and Delete or Discard questions start on Cancel.

<p>
  <img src="docs/screenshots/history.jpg" alt="History, with Owed to you (and its bills), What I owe and Who pays fastest at the top, light and dark" width="380">
  <img src="docs/screenshots/friend.jpg" alt="Splits with Ploy: what they owe you, their average time to pay and their place in Who pays fastest, light and dark" width="380">
  <img src="docs/screenshots/owed.jpg" alt="Owed to you: each friend with their unpaid bills by name and how long they've waited, light and dark" width="380">
  <img src="docs/screenshots/pays-fastest.jpg" alt="Who pays fastest: the top five on a podium with Share and Copy link, Hide, and each friend's bills with how long they took to pay and a pencil to change it, light and dark" width="380">
  <img src="docs/screenshots/fastest-year.jpg" alt="Who pays fastest in 2025, picked from the years on top: that year's podium and its Place through time, light and dark" width="380">
  <img src="docs/screenshots/fastest-paid.jpg" alt="When did Mint pay?: the paid time changed from the tick's 20:00 to 13:05, paid after 17 hr, with the original time and Reset, light and dark" width="380">
  <img src="docs/screenshots/fastest-when.jpg" alt="Picking when Mint paid on the app's own calendar and time wheel, light and dark" width="380">
  <img src="docs/screenshots/fastest-chart.jpg" alt="Who pays fastest: Place through time with twelve friends, each in their own colour, and a day tapped: 1st to 12th with their averages, light and dark" width="380">
  <img src="docs/screenshots/fastest-chart-pick.jpg" alt="Place through time with Dan's name tapped: his line stands out and the others fade, light and dark" width="380">
  <img src="docs/screenshots/fastest-next.jpg" alt="Who pays fastest: Next place change on top as a race, Bank chasing Ploy for 2nd with a ticking clock, above the podium, light and dark" width="380">
  <img src="docs/screenshots/fastest-pass.jpg" alt="Who pays fastest: an unpaid friend's countdown to when the friend below passes them, light and dark" width="380">
  <img src="docs/screenshots/fastest-hide.jpg" alt="What counts in Who pays fastest: bills to leave out, when each bill counts from, with the original time under a changed one, and the Show on my bills switch, light and dark" width="380">
  <img src="docs/screenshots/owe-who.jpg" alt="What I owe: the bill a friend shared, then Who are you in these bills?, with one Share / Copy link for everyone, light and dark" width="380">
  <img src="docs/screenshots/owe.jpg" alt="What I owe on a friend's phone: the bills first, then what's left to pay with Share and Copy link, light and dark" width="380">
  <img src="docs/screenshots/list.jpg" alt="The shareable who still owes list, with how long each person hasn't paid, light and dark" width="380">
  <img src="docs/screenshots/me-paakeen.jpg" alt="Me page: the ป้าคีน (LINE) card, connected, with New link and Disconnect, and Backup below it, light and dark" width="380">
</p>

The shareable list's link preview, with the people and every unpaid bill by name:

<img src="docs/screenshots/list-preview.jpg" alt="Owed to Isara link preview: still to pay, the people, and the unpaid bills by name" width="600">

The Who pays fastest link preview, with the top five on a podium:

<img src="docs/screenshots/fastest-preview.jpg" alt="Who pays fastest link preview: the top five on a podium" width="600">

## Tech

Next.js 16 (App Router) · React 19 · TypeScript · Tailwind CSS v4 · Redis (Redis Cloud over TCP, or Upstash REST) · Vercel Blob · Google Gemini (REST) · Vitest. Hosted on Vercel.

## Running it

```bash
npm install
cp .env.example .env.local   # optional: fill in only what you need (see below)
npm run dev              # http://localhost:3000  (add `-- -H 0.0.0.0` to open it from a phone on the same Wi-Fi)
npm test                 # Vitest: money maths, rounding, scan clean-up, slips, PromptPay, backup, the list routes…
npm run lint
npm run typecheck        # generates Next's route types, then tsc
npm run build
```

Without Redis/Blob settings, `npm run dev` uses in-memory stores, so sharing and uploads work locally (lost on restart). Without `GEMINI_API_KEY`, scanning says it isn't set up and items are added by hand. GitHub Actions runs lint, typecheck, tests and the build on every push to `main` and every pull request; CodeQL scans the code; Dependabot opens update PRs weekly.

Scripts:

```bash
node scripts/scan-reliability.mts [--url …] [--image receipt.jpg] [--n 10] [--gap 5]   # success rate + timing of /api/scan
node scripts/smoke-prod.mts https://billsplitter-th.vercel.app [receipt.jpg]          # live end-to-end check
python3 scripts/make-art.py                                                           # redraws the scene, meadow, preview art and icons (needs numpy and Pillow; cwebp optional)
```

## Environment variables

All of them are listed in [`.env.example`](.env.example).

| Name | What it's for | Required |
| --- | --- | --- |
| `REDIS_URL` | Redis over TCP (e.g. Redis Cloud from the Vercel Marketplace) | one Redis option in production |
| `KV_REST_API_URL`, `KV_REST_API_TOKEN` | Upstash Redis over REST instead (`UPSTASH_REDIS_REST_*` also accepted) | one Redis option in production |
| `BLOB_STORE_ID` or `BLOB_READ_WRITE_TOKEN` | Vercel Blob for QR images, receipt photos and slips (`BLOB_STORE_ID` uses Vercel's automatic OIDC token) | for uploads |
| `GEMINI_API_KEY` | Receipt scanning and slip reading — https://aistudio.google.com/apikey (server only) | for scanning |
| `GEMINI_MODELS` | Comma-separated model list to use instead of the built-in chain | no |
| `NEXT_PUBLIC_SITE_URL` | Absolute site URL for link previews on a custom domain | no |
| `CRON_SECRET` | Lets only Vercel Cron run the daily photo clean-up (without it, anyone can trigger it, at most once every 6 hours) | recommended |

## How it works

- **Several payers** — `src/lib/settle.ts`: what each person paid at the table minus their share, then the fewest transfers (largest debts to largest credits). Transfer payments are recorded under `t:{from}:{to}` keys; History uses each friend's money with the organiser.
- **Maths** — `src/lib/calc.ts`, pure and integer-only (satang). Items → discount → service charge on the discounted subtotal → VAT on (subtotal + service); what was paid for everyone comes off each person's share like a payment, the bill stays whole. Shares use largest-remainder allocation, so everyone's amounts always add up exactly (in new splits the leftover units go to the friends, never the organiser); uneven shares are weights on the same allocation. Rounding, paid-upfront and the organiser's share are applied on top, never letting the organiser lose money.
- **Other currencies** — `src/lib/fx.ts`: a draft stays in its own currency; sharing converts every amount to satang (so QRs, slips and lists treat it like any bill) and keeps the entered amounts under `fx.original` for editing and showing. `GET /api/rate?c=JPY&from=&to=` gives the newest daily rate and the average over those days from [Frankfurter](https://frankfurter.dev) (central bank rates, free, no key), cached for an hour.
- **Trips** — `src/lib/trip.ts`: each bill's unpaid amounts, netted per person within each currency, turned into baht, then the fewest transfers. The same person is matched by id, or by name across phones. `POST /api/trips` makes one, `PUT /api/trips/{id}` changes it: anything for the phone that made it, only `add` (bills proven to be made on that phone) for anyone else.
- **Scanning** — the phone fixes the photo's rotation and sends a ~2048 px JPEG to `POST /api/scan`. `src/lib/server/gemini.ts` races a chain of Gemini models (best first: Gemini Helium, Gemini 4 Hydrogen, 3.8 Flash, 3.6 Flash, 3.5 Flash-Lite, 3.1 Flash-Lite; all on the free tier): the best one and both Flash-Lites start together, others join when one fails or is slow (2.5 s). A Flash-Lite answer is only taken straight away if its numbers add up. Opening the camera calls `GET /api/scan`, so the server is awake when the photo arrives. A garbled answer or a refused photo counts as that model failing; if a model finds no items, a second one is asked, and two agreeing settles it. Busy, out-of-quota or timed-out models cool down (shared via Redis). Strict JSON schema, temperature 0, lowest thinking level. Results go through `src/lib/scanFilter.ts` and `applyScan`, which checks service charge and VAT against the printed total (`src/lib/charges.ts`). See [`docs/scan-reliability.md`](docs/scan-reliability.md).
- **Discount items** — `src/lib/discountMatch.ts`: a percentage leaves a fingerprint (10% of ฿599 is exactly ฿59.90), so it searches for the sets of items whose total gives exactly the printed discount, folds sets that only swap same-priced items, and ranks one kind of thing (all drinks or all food) and the organiser's items first.
- **Pay speed** — each paid tick stores its time in Redis, and `payTimes` in `src/lib/owed.ts` measures each bill from `payFrom` (when it was shared: the server keeps that time; bills shared before 10 Nov 2026 use when their draft was started, or the start of their day in Thailand if later) to when they paid (`whenPaid`: the time printed on the slip that covered the bill, else the tick), on the server from the organiser's bills (`/o/{id}/fastest`, preview `/api/og/f/{id}`); `/fastest` opens this phone's list there. Slips kept before their time was read are read once for it, in the background, when the organiser opens the page (`POST /api/boards/{id}/slip-times`). **Use receipt times** (`POST /api/boards/{id}/receipt-times`) reads each receipt photo once, keeps its time with the bill, and carries on where the last press stopped. The organiser's own paid times (`PUT /api/boards/{id}/paid-times`, for people ticked paid; `at: null` resets one) are kept with the list and count over the slip and the tick, which stay as they were. Bills expire after 90 days without activity, so each bill's pay times (names, amounts, when they paid) are saved with the list whenever the ranking is read or a new bill is shared, for every bill that still exists; once a bill has expired the ranking uses what was saved (an unpaid one stops counting there). They're kept as long as the list: 400 days after it was last opened on the organiser's phone.
- **Sharing** — `POST /api/splits` → `{ id, token }`; only a SHA-256 of the edit token is stored. Splits live 90 days after the last activity. `/api/splits/{id}/paid` records payments (full, part or none; organiser only). Shared links carry `?v=` so chat apps refresh their preview after an edit; preview images come from `/api/og/s|e/{id}`.
- **Slips** — `POST /api/splits/{id}/slip`: read with Gemini (amount, date and time sent, reference; a Flash-Lite answer is used straight away when it shows exactly the amount owed, or when both Flash-Lites read the same), checked by `src/lib/slip.ts`, each slip reference can be used once. For someone already ticked paid, a slip for what they owed is kept for its time only (`result: "recorded"`).
- **What I owe** — the organiser's phone tells the server which splits it made (`POST /api/organiser/claim`, each proven with its edit token, under a random phone id); `GET /api/splits/{id}/others` returns that organiser's other splits where the same person still owes (only for someone in split `{id}`, matched by id or by the name that split gives them).
- **ป้าคีน link** — `POST /api/organiser/paakeen` (the phone's key in the body: `make` gives a new link and stops the old one, `drop` ends it; only a SHA-256 of the link's secret is kept). `GET /api/feed/{secret}?since=` gives that organiser's bills saved since then (a day back at most) with `total`, `paid` (less what friends paid at the shop themselves and what was paid for everyone) and `mine` (the organiser's own share), in satang.
- **Storage** — the phone keeps History, friends, groups, edit tokens and the draft in `localStorage` (backup/restore on the Me page). `/api/keep` holds a copy of it, encrypted (AES-256-GCM) with a key that is only in an `HttpOnly` cookie in that browser, for 400 days from the last save (`src/lib/client/keep.ts`). The server keeps splits, payments, slip records and model cool-downs in Redis, and pictures in Vercel Blob. A daily Vercel Cron job deletes receipt photos no split uses and old slip pictures.
- All API routes are validated (zod; the small list routes by hand) and rate limited per IP. The routes only a list's organiser may use (`/api/boards/{id}/…`) check the phone's own key, sent in the request body. Uploads must really be JPEG, PNG or WebP (checked by their bytes), and pictures are only ever served from this deployment's own Blob store, as images.

## Deploying

The repo is connected to Vercel: pushing to `main` deploys production (https://billsplitter-th.vercel.app); other branches get preview deployments. Pushes that only change `README.md`, `docs/`, `.github/`, `LICENSE` or `.env.example` since the last deployment skip the build (`scripts/vercel-ignore.sh`, run by `ignoreCommand` in `vercel.json`, compares with `VERCEL_GIT_PREVIOUS_SHA` and builds whenever it can't tell). Check a deploy with `node scripts/smoke-prod.mts https://billsplitter-th.vercel.app`.

## Security

Found a way to read or change someone else's bill? Please report it privately: see [`SECURITY.md`](SECURITY.md).

## License

[MIT](LICENSE). The fonts in `assets/fonts` are under the SIL Open Font License ([`OFL-LICENSE.txt`](assets/fonts/OFL-LICENSE.txt)).
