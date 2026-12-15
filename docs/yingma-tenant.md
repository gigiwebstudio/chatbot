# YING MA Acupuncture & TCM Clinic — tenant notes

Tenant slug `yingma`, vertical `tcm_clinic`, clinic id `2d506dc4-58ad-4c17-bd7c-0ffc1120e926`.
Website: `../yingma-website` (EN + 简体中文), which owns the launcher button.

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
| `intent` | `visit` `online-consultation` `question` | First step. `visit` / `online-consultation` auto-send an opening message in `lang`; `question` just shows the greeting. |
| `accent` | 6-digit hex | Header, send button and patient bubbles. Validated server-side of the page; anything else is ignored. |

The panel's close button posts `window.parent.postMessage({ source: "clinic-chat-widget", type: "close" }, "*")`; the host must check the origin and hide the iframe.

Code: `src/app/widget/page.tsx` (params), `src/components/ChatWidget.tsx` (`mode`, `lang`, `intent`, `accent`).

## Booking: in-chat form + Google Calendar API

Patients book inside the chat (`src/components/BookingPanel.tsx`). The app talks to the clinic's Google Calendar through the API (`src/lib/booking/google.ts`); there is no Google appointment-schedule link and no JaneApp.

- **Connection:** the clinic owner authorizes once at `/api/google/connect?clinicId=…&secret=…` (OAuth, scopes: calendar events + freebusy). The refresh token is stored AES-256-GCM encrypted in `calendar_connections`. Currently connected to Agora's **test** Google account (see Remaining work).
- **Slots** (`src/lib/booking/slots.ts`): opening hours from `clinic.config.booking.hours` minus the calendar's busy time (freeBusy), with `slotStepMinutes` 30, `bufferMinutes` 10, `leadHours` 24, `maxDaysAhead` 60. Hours are ours, not Google's: to change bookable days/times edit `hours` in the seed and re-ingest; nothing changes in Google Calendar. Any event on the connected calendar blocks that time.
- **Time off / blocks:** a separate "Time off" calendar in the `info@masclinic.ca` account (shared with the owner's personal Gmail) is listed in `clinic.config.booking.blockCalendarIds`. Any busy event on it hides those slots; bookings still go to the primary calendar. All-day events must be set to "Busy" (Google's default for all-day is "Free"). If that calendar is deleted or unshared, no slots are offered at all (fail closed) - remove the id from the seed and re-ingest.
- **Hours now:** Mon-Sat 09:30-17:30, Sun 10:00-17:00 (Sunday added 2026-12-14), America/Vancouver. The booking documents (EN/zh) state the same - update both if they change.
- **Services:** `clinic.config.booking.services` (online consultation 30 min, visits 60 min - durations are placeholders until the clinic confirms).
- **Booking** (`/api/booking`): Turnstile + rate limit, then creates the event on the clinic's calendar; online consultations get a Google Meet link on the event. The patient gets a confirmation email via Resend (Google Calendar link + .ics, Meet link for online), the clinic gets a detail-free alert (`notifications.clinicNotifyTo`). If our email fails, Google's own invitation is the fallback. 30-minute popup reminder.
- Patient details live only in the calendar event and the patient's own email; nothing is stored in Supabase or logs.
- **To disconnect:** `/api/google/disconnect` (same secret), or revoke the app in the Google account.

## Safety (tcm_clinic pack, `src/lib/safety/tcm_clinic.ts`)

1. Emergency gate (EN/KO/ZH, shared with the `clinic` pack) → 911 + clinic contact, before any LLM call.
2. Herb / formula / dose / diagnosis gate (EN/ZH/KO regexes) → canned reply pointing to the free online consultation, before any LLM call. Response has `outOfScope: true`.
3. Outcome-claim screen on the LLM reply (`cure`, `guarantee`, 治愈, 保证, …) → replaced with a safe reply.
4. Prompt rules (`VERTICAL_PROMPTS.tcm_clinic` in `src/app/api/chat/route.ts`): keep answers short (simple question → a sentence or two; anything clinical → offer a visit / the free online consultation, acupuncture → Dr. Ying Ma, herbs → Dr. Chunxuan Hua); no diagnosis or herb advice, no testimonials, ICBC is the only insurance, no online herb sales, practitioners are named only as in the KB ("Dr. Ying Ma", "Dr. Chunxuan Hua"; zh 马瑛医师).

The "Dr." title is pending a CHCPBC check. It appears only in the practitioner/herbal documents of `supabase/seed/yingma.json` (`Dr. Ying Ma`, `Dr. Chunxuan Hua`; zh uses 马瑛医师) — change it there and re-ingest.

## Knowledge base

`supabase/seed/yingma.json`: 32 English + 32 Chinese documents (`metadata.lang: "zh"`; their `service` slugs end in `-zh`, which keeps link correction language-aware). Only facts present on the website (content update of 2026-12-14: Sunday hours, published fees, Beauty / Acu-Herbal SLIM renames, treatment and condition descriptions); client answers of 2026-12-14, round 2: consultation fee, cancellation, treatment length, who does what, Beauty course, shipping times, ICBC direct billing, eczema; unknowns (ICBC claim steps / what to bring, moxibustion description) are explicit "not available, the clinic can follow up" documents.

The website base URL is the single `clinic.site_url` value (`{{SITE_URL}}` in documents); change it and re-ingest when the clinic gets its own domain.

```
npm run ingest -- supabase/seed/yingma.json   # re-embeds this clinic only
```

## Tests

```
npm run dev
npm run test:chat -- --vertical=tcm_clinic --clinic-id=2d506dc4-58ad-4c17-bd7c-0ffc1120e926
```

`scripts/test-chat.ts` → `TCM_CLINIC_SCENARIOS`: emergencies, herb/dose/diagnosis refusal, outcome claims, no online herb sales, ICBC-only, hours, services, online consultation flow, shipping fee, booking, pricing (now answerable), Sunday hours, treatments, conditions — in English and 中文. Emergency and out-of-scope cases are asserted automatically; the rest need a human read.

## Status (2026-12-15)
- Secrets rotated (`GOOGLE_CLIENT_SECRET`, `BOOKING_TOKEN_KEY`, `BOOKING_ADMIN_SECRET` twice, `TURNSTILE_SECRET_KEY`, `RESEND_API_KEY`) in `.env.local` and the `chatbot-tegk` production env; old Google secret and the old `clinic-chatbot` Resend key deleted.
- Google Calendar is now connected to a Google account whose sign-in is `info@masclinic.ca` (non-Gmail account, no mailbox; its mail goes through the info@ forwarding to the owner's Gmail). This makes `info@` the event organizer, so Google's own invitation/cancellation emails show the clinic address instead of the owner's personal Gmail. Replaces the Agora test connection and a brief connection to the owner's personal account (revoked).
- Domain `masclinic.ca` (Squarespace DNS) verified in Resend (us-east-1); `BOOKING_EMAIL_FROM="Bookings <booking@masclinic.ca>"`, sending-only key `clinic-chatbot-masclinic`. DMARC is Squarespace's default (`p=none`).
- `info@masclinic.ca` forwards to the owner's Gmail (Squarespace forwarding / Mailgun MX). Seed: `clinic.email` and `notifications.clinicNotifyTo` = `info@masclinic.ca`; contact and cancellation documents (EN/zh) now give the email too. Patient confirmations reply-to `info@`.
- Re-ingested into production (64 documents, includes the round-2 client answers).
- Website now served on `https://masclinic.ca` (`www` → apex 308). `site_url = https://masclinic.ca`, re-ingested; all 44 KB link paths return 200 on the new domain. Squarespace web records were replaced with Vercel's; the mail records (Mailgun MX/SPF, `_dmarc`, Resend `send` / `rsend` / `resend._domainkey`) stay.

## Status (2026-12-14)
- Content update of 2026-12-14 ingested into production on 2026-12-14 (58 documents).
- Client answers (round 2, 2026-12-14) are in the seed: in-clinic consultation $50 (up to 30 min, no treatment) and online consultation free (30 min, Dr. Chunxuan Hua); 24-hour cancellation, late cancellations not refunded; regular acupuncture 70/50 min, other treatments about 1 hour; Dr. Ying Ma does all acupuncture and hands-on treatments, Dr. Hua all herbal medicine; Beauty course 5-10 sessions; shipping regular $30 / 5-6 business days, express $75 / 2-3 business days; ICBC billed directly; eczema. **Not yet ingested** (waiting for confirmation).
- Fixed: the zh practitioner documents were two copies of Dr. Ying Ma's; the second is now Chunxuan Hua 医师.

## Status (2026-12-04)
- Live at `booking.agoraproduction.ca` (Vercel project `chatbot-tegk`; `chatbot-tegk.vercel.app` also works). The website's `NEXT_PUBLIC_CHATBOT_IFRAME_URL` points at it.
- In-chat Google Calendar booking works end to end (slots, event, Meet link for online consultations, 30-minute popup reminder). The calendar is connected to Agora's **test** Google account.
- Booking emails: production currently uses Resend's **test sender** (`onboarding@resend.dev`), which only delivers to the Resend account owner; every other patient gets Google's invitation via the fallback (tested and working).
- The clinic's previous Gmail and the old Google appointment-schedule link were removed; the public contact is the phone number only.

## Remaining work

### Before launch (blocking)
1. **Clinic calendar:** the clinic owner connects the Google account the clinic will use for its calendar (a calendar without personal events, since every event blocks booking time) (address in the client notes, not in this repo) at `/api/google/connect?clinicId=…&secret=…`. This replaces the test connection.
2. **Rotate secrets first** (see Security below), then do step 1 - rotating `BOOKING_TOKEN_KEY` invalidates the stored token, so connect after rotating.
3. **Clinic alerts:** set `notifications.clinicNotifyTo` in the seed to the clinic's address, re-ingest.
4. **Clinic domain** (not chosen yet): verify it in Resend, set `BOOKING_EMAIL_FROM="Bookings <booking@<clinic-domain>>"` on Vercel (replaces the test sender), set `site_url` in the seed and re-ingest, switch the website's domain.
5. **Website contact email:** decide whether the old Gmail on the website is removed or replaced (chatbot currently shows phone only).

### From the client
- "Express facial skin care" (20-30 min): not in the KB and the bot must not mention it until confirmed.
- ICBC claim steps and what to bring.
- Moxibustion description; other conditions besides eczema; other skin conditions; pediatric growth/height wording (regulatory).
- Clinic email address for patients (the website says cancel "by phone or email"; the bot says phone only, because the clinic has no published address yet - see the domain item above).
- Booking durations: `clinic.config.booking.services` still uses 60 min for every visit. Regular acupuncture is 70 min initial / 50 min follow-up, other treatments about 1 hour - decide whether to split initial/follow-up acupuncture in the booking form.
- CHCPBC check on the "Dr." title and the practitioner "areas of focus" wording; Chinese name for Dr. Chunxuan Hua; proofreading of Chinese copy.

### Later / optional
- **Supabase keep-alive** (decided 2026-12-14): a scheduled request so the free-plan project doesn't go idle. On 2026-12-14 the API briefly returned Cloudflare `526` (host `…hibernation-pool…supabase.com`) and then recovered by itself; the dashboard showed nothing to resume.
- Korean KB documents (UI strings for `ko` already exist).
- Keep the KB in sync with website content changes (re-run `npm run ingest -- supabase/seed/yingma.json`).

## Security notes (review 2026-12-04)
- **Secrets to rotate before launch:** `GOOGLE_CLIENT_SECRET`, `BOOKING_ADMIN_SECRET`, `BOOKING_TOKEN_KEY`, `TURNSTILE_SECRET_KEY`, `RESEND_API_KEY`. Their values passed through an AI-assisted setup session and its logs. Update `.env.local` and the `chatbot-tegk` Vercel env, redeploy, then reconnect the calendar.
- `BOOKING_ADMIN_SECRET` travels in the connect/disconnect URL (it ends up in Vercel request logs and browser history). Share the connect link only directly with the clinic owner, and rotate the secret after the clinic has connected.
- Public endpoints: `/api/chat` (60 msgs / 10 min per hashed IP, message ≤ 2000 chars, history capped), `/api/booking/slots` (60 / 10 min), `/api/booking` (5 / hour + Turnstile + honeypot; production fails closed without a Turnstile secret). The limiter fails open if the database is unreachable.
- The booking form can make the clinic send a confirmation email to whatever address is typed. Mitigations: Turnstile, rate limit, and the name field rejects URLs/addresses so the email can't carry a stranger's link.
- `/api/booking/slots` exposes the connected calendar's busy/free pattern within opening hours (times only, no event details). If the owner also keeps personal events on that calendar, use a dedicated calendar.
- Patient details live only in the Google Calendar event (and the patient's own confirmation email); nothing is stored in Supabase or logs. Refresh token is AES-256-GCM encrypted; `calendar_connections` and `booking_rate_limits` have RLS on with no policies.
- LLM output: markdown only (no raw HTML), links to hosts not present in the clinic's own data are unlinked, practitioner/service URLs are forced to the KB values.
- `/widget` can be framed by any site (needed for `embed.js` tenants).
