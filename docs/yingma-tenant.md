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

## Booking: one Google Calendar appointment schedule

There is no JaneApp and no Calendar API integration. Booking is a Google Calendar **appointment schedule** owned by the clinic's own Google account; the chatbot only hands over its link. Google shows live availability (working hours, buffers, lead time and existing events are configured by the clinic in Google Calendar), collects the patient's details, creates the event on the clinic's calendar and sends the confirmation. Patient details never pass through this app or its logs.

- The link lives in `supabase/seed/yingma.json` (`clinic.booking_url` and the `booking` documents, EN and zh).
- A personal Google account can only have **one** appointment schedule, so visits and online consultations share it. The booking form has required phone and "visit type" fields; the visit-type field is **free text** (the form editor has no multiple choice), so the bot tells patients to type "In-clinic visit" or "Free online consultation". There is no fixed Meet link: for online consultations the clinic sends the patient the video link separately after booking (the clinic must agree to this).
- Current schedule settings (set by the clinic in Google Calendar, copied into the booking documents - update both if they change): Mon-Sat 9:30-17:30 America/Vancouver, 30-minute slots, 10-minute buffer, at least 24 hours' notice, up to 60 days ahead.
- To revoke or change: delete or edit the schedule in Google Calendar (the clinic owns it). Replace the URL in the seed and re-ingest.
- If the clinic later moves to Google Workspace (multiple schedules, custom domain), add a second URL and split the booking documents per visit type.

## Safety (tcm_clinic pack, `src/lib/safety/tcm_clinic.ts`)

1. Emergency gate (EN/KO/ZH, shared with the `clinic` pack) → 911 + clinic contact, before any LLM call.
2. Herb / formula / dose / diagnosis gate (EN/ZH/KO regexes) → canned reply pointing to the free online consultation, before any LLM call. Response has `outOfScope: true`.
3. Outcome-claim screen on the LLM reply (`cure`, `guarantee`, 治愈, 保证, …) → replaced with a safe reply.
4. Prompt rules (`VERTICAL_PROMPTS.tcm_clinic` in `src/app/api/chat/route.ts`): no diagnosis or herb advice, no testimonials, ICBC is the only insurance, no online herb sales, practitioners are named only as in the KB ("Dr. Ying Ma", "Dr. Chunxuan Hua"; zh 马瑛医师).

The "Dr." title is pending a CHCPBC check. It appears only in the practitioner/herbal documents of `supabase/seed/yingma.json` (`Dr. Ying Ma`, `Dr. Chunxuan Hua`; zh uses 马瑛医师) — change it there and re-ingest.

## Knowledge base

`supabase/seed/yingma.json`: 22 English + 22 Chinese documents (`metadata.lang: "zh"`; their `service` slugs end in `-zh`, which keeps link correction language-aware). Only facts present on the website; unknowns (prices, consultation length, delivery time, who holds online consultations) are explicit "not available, the clinic can follow up" documents.

The website base URL is the single `clinic.site_url` value (`{{SITE_URL}}` in documents); change it and re-ingest when the clinic gets its own domain.

```
npm run ingest -- supabase/seed/yingma.json   # re-embeds this clinic only
```

## Tests

```
npm run dev
npm run test:chat -- --vertical=tcm_clinic --clinic-id=2d506dc4-58ad-4c17-bd7c-0ffc1120e926
```

`scripts/test-chat.ts` → `TCM_CLINIC_SCENARIOS`: emergencies, herb/dose/diagnosis refusal, outcome claims, no online herb sales, ICBC-only, hours, services, online consultation flow, shipping fee, booking, pricing — in English and 中文. Emergency and out-of-scope cases are asserted automatically; the rest need a human read.

## Status (2026-12-04)
- Live at `booking.agoraproduction.ca` (Vercel project `chatbot-tegk`; `chatbot-tegk.vercel.app` also works). The website's `NEXT_PUBLIC_CHATBOT_IFRAME_URL` points at it.
- In-chat Google Calendar booking works end to end (slots, event, Meet link for online consultations, 30-minute popup reminder). The calendar is connected to Agora's **test** Google account.
- Booking emails: production currently uses Resend's **test sender** (`onboarding@resend.dev`), which only delivers to the Resend account owner; every other patient gets Google's invitation via the fallback (tested and working).
- The clinic's previous Gmail and the old Google appointment-schedule link were removed; the public contact is the phone number only.

## Remaining work

### Before launch (blocking)
1. **Clinic calendar:** the clinic owner connects the Google account the clinic will use for its calendar (address in the client notes, not in this repo) at `/api/google/connect?clinicId=…&secret=…`. This replaces the test connection.
2. **Rotate secrets first** (see Security below), then do step 1 - rotating `BOOKING_TOKEN_KEY` invalidates the stored token, so connect after rotating.
3. **Clinic alerts:** set `notifications.clinicNotifyTo` in the seed to the clinic's address, re-ingest.
4. **Clinic domain** (not chosen yet): verify it in Resend, set `BOOKING_EMAIL_FROM="Bookings <booking@<clinic-domain>>"` on Vercel (replaces the test sender), set `site_url` in the seed and re-ingest, switch the website's domain.
5. **Website contact email:** decide whether the old Gmail on the website is removed or replaced (chatbot currently shows phone only).

### From the client
- Service durations (now: online consultation 30 min, everything else 60 min - placeholders in `clinic.config.booking.services`).
- Which practitioner holds online consultations; prices; herbal delivery time; service descriptions still marked TODO on the website.
- CHCPBC check on the "Dr." title and the practitioner "areas of focus" wording; proofreading of Chinese copy.

### Later / optional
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
