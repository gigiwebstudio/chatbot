# YING MA Acupuncture & TCM Clinic — tenant notes

Tenant slug `yingma`, vertical `tcm_clinic`, clinic id `2d506dc4-58ad-4c17-bd7c-0ffc1120e926`.
Website: `../yingma-website` (EN + 简体中文), which owns the launcher button.

## Start here (state at 2026-12-16)
**2026-12-16, live (deployed `636541a`, re-ingested 66 docs):** two practitioners booked separately (one Google calendar each), in-person consultation ($50, free if a treatment/herbs follow), online consultation = herbal medicine only, only Dr. Hua prescribes herbs, `intent=consultation`. See "Status (2026-12-16)" for the manual calendar steps and deploy order.

Live on the clinic's own accounts: website `https://masclinic.ca` (iframe → `booking.agoraproduction.ca`), calendars on the Google account `info@masclinic.ca` (primary "Dr. Ying Ma", secondary "Dr. Chunxuan Hua", both shared with the owner; the old "Blocked Time" calendar is retired), opening hours / closures / blocked times on the order platform's "Hours & closures" tab, booking emails from `booking@masclinic.ca` (Resend), clinic mail `info@masclinic.ca` forwarded to the owner's Gmail. Secrets rotated; the knowledge base was re-ingested with 66 documents on 2026-12-16. Details in "Status (2026-12-15)" below.

Next:
1. Share the owner guide (https://claude.ai/artifact/4PHiwBUmz7Whviqt7GrSoY, private until shared) with Dr. Ma; Dr. Ma adds `info@masclinic.ca` to the Meet app and joins one test online consultation as info@.
2. Full phone test on masclinic.ca: in-clinic + online booking → confirmation email (inbox, not spam), clinic alert, reply lands in the owner's Gmail, a closure and a blocked time added on the order platform's "Hours & closures" tab hide those slots (within a minute). Delete test events/blocks after.
3. Launch day (website repo): `NEXT_PUBLIC_SITE_ENV=production` + redeploy to drop `noindex`; CHCPBC / Chinese copy checks. Cross-project order: `../yingma-website/docs/launch-plan.md`.

## Panel mode (host-provided launcher)

The website opens the chatbot itself in an iframe, so the widget renders only the open chat panel.

```
https://<chatbot-domain>/widget?clinicId=<uuid>&vertical=tcm_clinic&mode=panel&lang={locale}&intent={intent}&accent=2E5A4C
```

| Param | Values | Effect |
|---|---|---|
| `clinicId` | uuid | Required. Which tenant. |
| `vertical` | `tcm_clinic` | Selects the localized quick replies (client-side only; the safety pack and prompt come from the clinic's DB row). |
| `mode` | `panel` | No floating bubble, no resize messages, fills the iframe 100%. Default is the bubble used by `public/embed.js`, which is unchanged. |
| `lang` | `en` `zh` `ko` | Greeting, header, placeholder, button labels, quick replies. Chat replies follow the language the patient writes in. |
| `intent` | `visit` `consultation` `online-consultation` `question` | First step. Opens the booking form (`visit` → visit services, `consultation` → only the visit services whose id starts with `consultation`, i.e. treatment vs herbal, `online-consultation` → online); if in-chat booking is off, sends an opening message in `lang` instead. `question` (or an unknown value) just shows the greeting. |
| `accent` | 6-digit hex | Header, send button and patient bubbles. Validated server-side of the page; anything else is ignored. |

The panel's close button posts `window.parent.postMessage({ source: "clinic-chat-widget", type: "close" }, "*")`; the host must check the origin and hide the iframe.

Code: `src/app/widget/page.tsx` (params), `src/components/ChatWidget.tsx` (`mode`, `lang`, `intent`, `accent`).

## Booking: in-chat form + Google Calendar API

Patients book inside the chat (`src/components/BookingPanel.tsx`). The app talks to the clinic's Google Calendar through the API (`src/lib/booking/google.ts`); there is no Google appointment-schedule link and no JaneApp.

- **Connection:** the clinic owner authorizes once at `/api/google/connect?clinicId=…&secret=…` (OAuth, scopes: calendar events + freebusy). The refresh token is stored AES-256-GCM encrypted in `calendar_connections`. Connected to the clinic's Google account `info@masclinic.ca` (since 2026-12-15). Two calendars in that account, both shared (edit access) with the owner's personal Gmail: the primary calendar "Dr. Ying Ma" (was "Ying MA Clinic Appointment") and the secondary calendar "Dr. Chunxuan Hua" (`59aade9180e5c1950c5ee5d1beb7b18c90e2ed36a081b3efedb54820894546ee@group.calendar.google.com`). The existing scopes cover a secondary calendar of the same account (`calendar.events` = events on every calendar the account can edit, `calendar.freebusy` = every calendar it can see), so no reconnect was needed.
- **One schedule (since 2026-12-15):** opening hours, whole-day closures and part-day blocked times are edited by clinic staff on the order platform: `/admin/t/yingma/hours` ("Hours & closures", location "YING MA Clinic" `b2e8951f-5062-4df6-8f68-c562b224b841`). The same hours are the herb pickup hours. The chatbot reads them from `GET <ORDER_PLATFORM_URL>/api/schedule` (Bearer `ORDER_PLATFORM_SCHEDULE_TOKEN` = the platform's `SCHEDULE_API_TOKEN`; set both with `bash scripts/rotate-secrets.sh schedule`), cached 60 s per server instance. Config: `clinic.config.booking.schedule = { source: "order_platform", tenant: "yingma", locationId }` (`src/lib/booking/schedule.ts`). If the schedule can't be read, no slots are offered (fail closed) and the chat says to call for hours.
- **Per-practitioner calendars (2026-12-16):** each service has an optional `calendarId` (+ `practitioner` label). Its slots use only that calendar's busy time (+ `blockCalendarIds`), and the booking is created there, so Dr. Ma and Dr. Hua can each have a patient in the same slot. No `calendarId` = the connected calendar (other tenants unchanged). The schedule (hours, closures, blocked times) applies to both; there are no per-practitioner hours. Code: `serviceCalendarId` / `busyCalendarIds` in `src/lib/booking/service.ts`.
- **Slots** (`src/lib/booking/slots.ts`): every opening range of the day, minus closures, minus blocked times (exactly, no buffer), minus the service calendar's busy time (freeBusy, with `bufferMinutes` 10); `slotStepMinutes` 30, `leadHours` 24, `maxDaysAhead` 60. Any event the owner puts on a practitioner's calendar blocks that time for that practitioner only (a block on the order platform blocks both).
- **Hours in answers:** the KB documents say `{{OPENING_HOURS}}` / `{{UPCOMING_CLOSURES}}` instead of fixed hours; the chat fills them per question from the live schedule in the document's language (closures in the next 60 days). Nothing to re-ingest when hours change. The website (`../yingma-website` `src/content/clinic.ts`) still states hours statically.
- **Retired:** the Google "Blocked Time" calendar and `blockCalendarIds` (its two events, Dec 24 from 1 pm and Dec 25, moved to the dashboard). Tenants without `schedule` still use static `booking.hours` (+ optional `blockCalendarIds`).
- **Hours now:** Mon-Sat 09:30-17:30, Sun 10:00-17:00, America/Vancouver (on the dashboard).
- **Services** (`clinic.config.booking.services`):

  | id | kind | min | calendar | label (en) |
  |---|---|---|---|---|
  | `online-consultation` | online | 30 | Hua | Free online consultation (herbal medicine, video) |
  | `consultation-treatment` | visit | 30 | Ma (`primary`) | In-person consultation — acupuncture & treatments |
  | `consultation-herbal` | visit | 30 | Hua | In-person consultation — herbal medicine |
  | `visit-acupuncture-followup` | visit | 50 | Ma (`primary`) | Acupuncture — follow-up visit (returning patients) |
  | `visit-*` sports, ICBC, sciatica, pediatric, prenatal-postpartum, acne | visit | 70 | Ma (`primary`) | unchanged (= first acupuncture visit) |
  | `visit-weight`, `visit-beauty` | visit | 60 | Ma (`primary`) | unchanged |

  `visit-general` was removed on 2026-12-16 (the in-person consultation replaces it). Durations (client checklist #31): regular acupuncture 70 min first / 50 min follow-up, other treatments about 1 hour - the concern-based services are first visits (70), returning patients pick the follow-up (50).
- **Booking** (`/api/booking`): Turnstile + rate limit, re-checks the service calendar's busy time, then creates the event on that calendar (title `<service> with <practitioner> - <patient>`; the description, patient email, .ics/Google link title and clinic alert also name the practitioner, so the shared Gmail can tell them apart); online consultations get a Google Meet link on the event. The patient gets a confirmation email via Resend (Google Calendar link + .ics, Meet link for online), the clinic gets a detail-free alert (`notifications.clinicNotifyTo`). If our email fails, Google's own invitation is the fallback. 30-minute popup reminder.
- Patient details live only in the calendar event and the patient's own email; nothing is stored in Supabase or logs.
- **Organizer / emails from Google:** events are organized by `info@masclinic.ca`, so Google's own invitation and cancellation emails (sent from `calendar-notification@google.com`, display name "Ying Ma Acupuncture & TCM Clinic") show the clinic address, even when the owner edits from the shared view in their personal account. Gmail labels them "unknown sender" the first time; that can't be changed on our side.
- **Google Meet:** the meeting host is `info@masclinic.ca`. The owner should join signed in as info@ (added as a second account in the Meet/Gmail app or a separate Chrome profile); joining from the personal Gmail shows that account's name and may leave them waiting to be admitted.
- **Owner guide updated 2026-12-16** (artifact version 11): two calendars "Dr. Ying Ma" / "Dr. Chunxuan Hua", event titles and emails name the practitioner, reminders on both calendars, an event on a practitioner's calendar blocks only that practitioner (a dashboard block blocks both), don't delete/unshare either calendar. Share it only after the deploy (it describes the new behaviour). Events on Dr. Hua's calendar have that calendar as organizer: Google's change/cancel emails go out under the name of whoever acts. Tested 2026-12-16: cancelled from the owner's personal account → sent as "Cris MA <yma1584@…>"; cancelled as info@ → "Ying Ma Acupuncture & TCM Clinic (Google Calendar) <calendar-notification@google.com>" (correct). So Dr. Hua's events are changed/cancelled signed in as info@, or with "Don't send" + a Gmail reply as info@ (guide A4). Dr. Ma's events (primary, organizer info@) can be cancelled from the personal account.
- **Owner guide:** a one-page English guide for Dr. Ma (where bookings show up, emails, Meet, blocking time, cancelling, what not to change) is a claude.ai artifact: https://claude.ai/artifact/4PHiwBUmz7Whviqt7GrSoY (private until shared).
- **To disconnect:** `/api/google/disconnect` (same secret), or revoke the app in the Google account.

## Safety (tcm_clinic pack, `src/lib/safety/tcm_clinic.ts`)

1. Emergency gate (EN/KO/ZH, shared with the `clinic` pack) → 911 + clinic contact, before any LLM call.
2. Herb / formula / dose / diagnosis gate (EN/ZH/KO regexes) → canned reply pointing to the free online consultation or an in-person consultation (Dr. Hua), before any LLM call. Response has `outOfScope: true`. Booking offer (2026-12-16): after explaining or pricing one consultation/treatment/program the reply ends with a "book it here?" question and `[[BOOK:online|consultation|visit]]`, so the Book button opens that choice (`bookTarget`); a last line asking to book shows the button even without the token. Pure "who prescribes" questions ("Can Dr. Ma prescribe herbs?") pass through to the KB (`PRESCRIBER_QUESTION_RE`); anything with "for my…" is still gated.
3. Outcome-claim screen on the LLM reply (`cure`, `guarantee`, 治愈, 保证, …) → replaced with a safe reply.
4. Prompt rules (`VERTICAL_PROMPTS.tcm_clinic` in `src/app/api/chat/route.ts`): keep answers short (simple question → a sentence or two; anything clinical → offer a visit / in-person consultation, herbs only → the free online consultation; acupuncture → Dr. Ying Ma, herbs → Dr. Chunxuan Hua, only Dr. Hua prescribes; "not sure what I need" → in-person consultation, never the online one); no diagnosis or herb advice, no testimonials, ICBC is the only insurance, no online herb sales, practitioners are named only as in the KB ("Dr. Ying Ma", "Dr. Chunxuan Hua"; zh 马瑛医师).

The "Dr." title is pending a CHCPBC check. It appears only in the practitioner/herbal documents of `supabase/seed/yingma.json` (`Dr. Ying Ma`, `Dr. Chunxuan Hua`; zh uses 马瑛医师) — change it there and re-ingest.

## Knowledge base

`supabase/seed/yingma.json`: 35 English + 35 Chinese documents (2026-12-16: + in-person consultation; 2026-12-17: + Adolescent Growth & Development Support Program, 2 docs per language, and the clinic's eczema text) (`metadata.lang: "zh"`; their `service` slugs end in `-zh`, which keeps link correction language-aware). Only facts present on the website (content update of 2026-12-14: Sunday hours, published fees, Beauty / Acu-Herbal SLIM renames, treatment and condition descriptions); client answers of 2026-12-14, round 2: consultation fee, cancellation, treatment length, who does what, Beauty course, shipping times, ICBC direct billing, eczema; unknowns (ICBC claim steps / what to bring, moxibustion description) are explicit "not available, the clinic can follow up" documents.

The website base URL is the single `clinic.site_url` value (`{{SITE_URL}}` in documents), now `https://masclinic.ca`. Contact: phone 778-886-2380 and `clinic.email` = `info@masclinic.ca` (the email rule in the system prompt links it; patients' confirmation replies go there).

**Language editions:** for each question the chat keeps only the matching edition of the retrieved documents (Chinese message → `lang: "zh"` documents, anything else → English; Korean is answered from English). Before this, the zh twin sometimes ranked first and English questions got Chinese answers. `pickLanguageEdition` in `src/app/api/chat/route.ts`.

```
npm run ingest -- supabase/seed/yingma.json   # re-embeds this clinic only
```

## Tests

```
npm run test:schedule   # slot math + hours wording, no network
npm run dev
npm run test:chat -- --vertical=tcm_clinic --clinic-id=2d506dc4-58ad-4c17-bd7c-0ffc1120e926
```

`scripts/test-chat.ts` → `TCM_CLINIC_SCENARIOS`: emergencies, herb/dose/diagnosis refusal, outcome claims, no online herb sales, ICBC-only, hours, services, online consultation flow, shipping fee, booking, pricing (now answerable), Sunday hours, treatments, conditions — in English and 中文. Emergency and out-of-scope cases are asserted automatically; the rest need a human read. Last run 2026-12-15 (`scripts/test-chat-report.tcm_clinic.md`): all automated checks pass, 65/65 replies in the question's language.

## Status (2026-12-17)
Growth program + eczema (client PDF, published on the website `/growth-program` the same day): KB-only change, re-ingested into production (70 documents). New docs `growth-program`, `growth-program-schedule` (+ `-zh`): who may benefit, growth-hormone note, acupuncture optional, monthly program ($740 / 7 sessions), treatment April-October only, November-March parent consultations only, $5,180 for the season; getting started = in-person consultation (treatment) or phone. `pediatric-growth` docs link to the program; `other-conditions` docs carry the clinic's eczema text. No new booking service (program sessions are arranged with the clinic). Live check: EN/zh program questions, "is acupuncture required", eczema - all answered from the new docs. Same day: every chat question now carries today's date in Vancouver time plus the next 7 dates with weekdays (`todayLabel` in `src/app/api/chat/route.ts`), so "can we start now?" gets "not until April" and "this Sunday" gets the right date (without the 7-day list the model put Sunday on the wrong day). New scenarios `growth-program`, `zh-growth-program`.

Later the same day: website renamed "Other Conditions" to **Eczema** (`/conditions/eczema`; `/conditions/other` 308s there) and added the growth program to its services. KB: `other-conditions(-zh)` docs are now `eczema(-zh)` with the new URL; `services-overview(-zh)` lists ten services incl. the program. Re-ingested (70 documents); live check: eczema and "what services" answers link the new URLs.

## Status (2026-12-16)
Client answers 2026-12-16: two practitioners booked separately and at the same time; only Dr. Chunxuan Hua prescribes herbs; new in-person consultation (30 min, $50, free if a treatment or herbal medicine follows, paid at the clinic; treatment → Dr. Ma, herbal → Dr. Hua); online consultation always free, herbal medicine only (Dr. Hua); both work the clinic's hours, share one Gmail.

Deployed 2026-12-16 (`636541a`, production `chatbot-tegk`), then re-ingested (66 documents). Live check: `/api/booking/config` lists the new services, slots load for both calendars, `visit-general` → "Unknown service"; the chat answers "Can Dr. Ma prescribe herbs?", "How much is a consultation?" and 可以在线咨询针灸吗? correctly. Still to do: the user's own booking test (same slot for both practitioners, Meet, one-sided block), `npm run test:chat`, website deploy of the consultation buttons, then share the owner guide.

Changes:
- Code: per-service `calendarId` / `practitioner` (slots, race re-check, event, Google invite fallback, emails); `intent=consultation` (opens the form on the two consultation services; back → full visit list); tests in `npm run test:schedule` (16 pass, incl. same slot for Ma and Hua, Ma busy doesn't block Hua, fallback without `calendarId`).
- Seed: services table above; Dr. Hua's calendar `59aade9180e5c1950c5ee5d1beb7b18c90e2ed36a081b3efedb54820894546ee@group.calendar.google.com`; `visit-general` removed.
- KB (EN + zh): fees, practitioner roles, Dr. Ma / Dr. Hua bios, online consultation (herbs only), herbal medicine, no-online-herbs, treatments, Beauty and SLIM (start in person), eczema, booking (both bookable at once), new in-person consultation document. Herb-gate and outcome-claim replies, prompt rules, new `TCM_CLINIC_SCENARIOS` (consultation cost, acupuncture online, Dr. Ma + herbs, not sure — EN + 中文).

Manual calendar steps (done by the user 2026-12-16; verified read-only through the stored connection: both calendars readable, `accessRole: owner`, names "Dr. Ying Ma" / "Dr. Chunxuan Hua"):
1. Settings → "Ying MA Clinic Appointment" → rename to **Dr. Ying Ma** (the id stays `primary`; nothing to change in the seed).
2. Calendar **Dr. Chunxuan Hua** exists (id above): Settings → "Share with specific people" → owner's Gmail with **Make changes to events** (same as the first calendar). The owner then turns it on in their Gmail calendar list and adds a 30-minute notification on both calendars.
3. Don't share Dr. Hua's calendar publicly and don't move events between the calendars by hand without telling the patient.

Deploy order (code first, ingest right after, same sitting):
1. Push/deploy the code to `chatbot-tegk`. New code + old seed is safe: no `calendarId` = the primary calendar, as today, and `visit-general` still works. (Old code + new seed is the unsafe combination: it ignores `calendarId` and would book Dr. Hua's services on Dr. Ma's calendar.)
2. Right after the deploy is live: `npm run ingest -- supabase/seed/yingma.json` (config + 66 documents). From then on `visit-general` is gone from the form.
3. Website deploy with the `consultation` buttons can go any time after step 2.
4. Smoke test: book `consultation-herbal` and `consultation-treatment` at the same time → two events, one per calendar, titles "… with Dr. …"; `npm run test:chat -- --vertical=tcm_clinic --clinic-id=…`.

## Status (2026-12-15)
- Secrets rotated (`GOOGLE_CLIENT_SECRET`, `BOOKING_TOKEN_KEY`, `BOOKING_ADMIN_SECRET` twice, `TURNSTILE_SECRET_KEY`, `RESEND_API_KEY`) in `.env.local` and the `chatbot-tegk` production env; old Google secret and the old `clinic-chatbot` Resend key deleted.
- Google Calendar is now connected to a Google account whose sign-in is `info@masclinic.ca` (non-Gmail account, no mailbox; its mail goes through the info@ forwarding to the owner's Gmail). This makes `info@` the event organizer, so Google's own invitation/cancellation emails show the clinic address instead of the owner's personal Gmail. Replaces the Agora test connection and a brief connection to the owner's personal account (revoked).
- Domain `masclinic.ca` (Squarespace DNS) verified in Resend (us-east-1); `BOOKING_EMAIL_FROM="Bookings <booking@masclinic.ca>"`, sending-only key `clinic-chatbot-masclinic`. DMARC is Squarespace's default (`p=none`).
- `info@masclinic.ca` forwards to the owner's Gmail (Squarespace forwarding / Mailgun MX). Seed: `clinic.email` and `notifications.clinicNotifyTo` = `info@masclinic.ca`; contact and cancellation documents (EN/zh) now give the email too. Patient confirmations reply-to `info@`.
- Re-ingested into production (64 documents, includes the round-2 client answers).
- Chat fixes: no "Book now" button when the patient asks to cancel/reschedule (`CANCEL_INTENT_RE`, EN/zh/ko); replies follow the question's language (language editions above); the tcm_clinic input placeholder offers English / 中文 only (no Korean KB).
- Booking: optional `blockCalendarIds` (see Time off / blocks), verified with a test event.
- End-to-end test with the clinic account: booking → event in the clinic calendar with Meet link, confirmation email from `booking@masclinic.ca` in the inbox, cancellation email from Google shows `info@masclinic.ca` as organizer.
- Website now served on `https://masclinic.ca` (`www` → apex 308). `site_url = https://masclinic.ca`, re-ingested; all 44 KB link paths return 200 on the new domain. Squarespace web records were replaced with Vercel's; the mail records (Mailgun MX/SPF, `_dmarc`, Resend `send` / `rsend` / `resend._domainkey`) stay.

## Status (2026-12-14)
- Content update of 2026-12-14 ingested into production on 2026-12-14 (58 documents).
- Client answers (round 2, 2026-12-14) are in the seed: in-clinic consultation $50 (up to 30 min, no treatment) and online consultation free (30 min, Dr. Chunxuan Hua); 24-hour cancellation, late cancellations not refunded; regular acupuncture 70/50 min, other treatments about 1 hour; Dr. Ying Ma does all acupuncture and hands-on treatments, Dr. Hua all herbal medicine; Beauty course 5-10 sessions; shipping regular $30 / 5-6 business days, express $75 / 2-3 business days; ICBC billed directly; eczema. Ingested into production on 2026-12-15 (matches the website).
- Fixed: the zh practitioner documents were two copies of Dr. Ying Ma's; the second is now Chunxuan Hua 医师.

## Status (2026-12-04)
- Live at `booking.agoraproduction.ca` (Vercel project `chatbot-tegk`; `chatbot-tegk.vercel.app` also works). The website's `NEXT_PUBLIC_CHATBOT_IFRAME_URL` points at it.
- In-chat Google Calendar booking works end to end (slots, event, Meet link for online consultations, 30-minute popup reminder). The calendar is connected to Agora's **test** Google account.
- Booking emails: production currently uses Resend's **test sender** (`onboarding@resend.dev`), which only delivers to the Resend account owner; every other patient gets Google's invitation via the fallback (tested and working).
- The clinic's previous Gmail and the old Google appointment-schedule link were removed; the public contact is the phone number only.

## Remaining work

### Before launch
Done on 2026-12-15: secrets rotated, clinic calendar connected (`info@masclinic.ca`), clinic alerts, clinic domain + Resend sender, `site_url`, website contact email. Left:
1. **Owner walkthrough:** share the owner guide artifact with Dr. Ma; Dr. Ma adds `info@masclinic.ca` to the Meet app, adds a 30-minute notification to the shared clinic calendar, and does one test online consultation joining as info@.
2. **Website indexing** (website repo): the site on masclinic.ca is still `noindex` until `NEXT_PUBLIC_SITE_ENV=production` / `NEXT_PUBLIC_SITE_URL=https://masclinic.ca` are set and it's redeployed.
3. **CHCPBC / Chinese copy** checks (below).

### From the client
- "Express facial skin care" (20-30 min): not in the KB and the bot must not mention it until confirmed.
- ICBC claim steps and what to bring.
- Moxibustion description; other conditions besides eczema; other skin conditions; pediatric growth/height wording (regulatory).
- ~~Booking durations~~: done 2026-12-16 (70 first / 50 follow-up / 60 Beauty & SLIM).
- CHCPBC check on the "Dr." title and the practitioner "areas of focus" wording; Chinese name for Dr. Chunxuan Hua; proofreading of Chinese copy.

### Later / optional
- ~~**Supabase keep-alive**~~ done 2026-12-16: Vercel cron (`vercel.json`) calls `/api/keepalive` daily at 15:00 UTC, one read of `clinics`. Honors `CRON_SECRET` if set. Only the chatbot's Supabase project; order-platform uses a different one. (On 2026-12-14 the API briefly returned Cloudflare `526` from the hibernation pool and recovered by itself.)
- Korean KB documents (UI strings for `ko` already exist; the tcm_clinic placeholder would then need Korean again).
- **Gmail "Send as" for info@** uses Gmail's own servers, so those mails are DKIM-signed as gmail.com and fail DMARC alignment (delivered anyway, `p=none`). If they start landing in spam, switch the Send-as SMTP to Resend (`smtp.resend.com`, a masclinic.ca key).
- **Blocking time from the order-platform admin** instead of Google Calendar: possible (a blocks table the chatbot reads, or the admin writing to the Blocked Time calendar), not needed while the calendar works for the clinic.
- Keep the KB in sync with website content changes (re-run `npm run ingest -- supabase/seed/yingma.json`).

## Security notes (review 2026-12-04)
- **Secrets rotated 2026-12-15:** `GOOGLE_CLIENT_SECRET`, `BOOKING_ADMIN_SECRET` (again after the clinic connected), `BOOKING_TOKEN_KEY`, `TURNSTILE_SECRET_KEY`, `RESEND_API_KEY` (now a sending-only key for masclinic.ca). New values were entered through a local script with hidden input and never shown in the session. To rotate again: `bash scripts/rotate-secrets.sh [google|turnstile|resend|admin]` in your own terminal (updates `.env.local` and the `chatbot-tegk` production env without printing values; YING MA connect links go to `~/yingma-connect-links.txt`), then redeploy; rotating `BOOKING_TOKEN_KEY` means the clinic must reconnect the calendar.
- `BOOKING_ADMIN_SECRET` travels in the connect/disconnect URL (it ends up in Vercel request logs and browser history). Share the connect link only directly with the clinic owner, and rotate the secret after the clinic has connected.
- Public endpoints: `/api/chat` (60 msgs / 10 min per hashed IP, message ≤ 2000 chars, history capped), `/api/booking/slots` (60 / 10 min), `/api/booking` (5 / hour + Turnstile + honeypot; production fails closed without a Turnstile secret). The limiter fails open if the database is unreachable.
- The booking form can make the clinic send a confirmation email to whatever address is typed. Mitigations: Turnstile, rate limit, and the name field rejects URLs/addresses so the email can't carry a stranger's link.
- `/api/booking/slots` exposes the connected calendar's busy/free pattern within opening hours (times only, no event details). The connected calendar is the clinic's own (`info@masclinic.ca`), not a personal one.
- Patient details live only in the Google Calendar event (and the patient's own confirmation email); nothing is stored in Supabase or logs. Refresh token is AES-256-GCM encrypted; `calendar_connections` and `booking_rate_limits` have RLS on with no policies.
- LLM output: markdown only (no raw HTML), links to hosts not present in the clinic's own data are unlinked, practitioner/service URLs are forced to the KB values.
- `/widget` can be framed by any site (needed for `embed.js` tenants).
