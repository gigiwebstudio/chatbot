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

## Still open

- Chatbot deployment domain (needed for the final iframe URL).
- Korean documents and quick replies (UI strings for `ko` exist).
- Prices, consultation length, delivery time, which practitioner holds online consultations, the practitioner bios, and service descriptions marked TODO on the website.
- Clinic's own domain (`site_url`).

## Status (2026-12-04)
- In-chat Google Calendar booking is live (`booking.agoraproduction.ca`). The calendar is connected to Agora's **test** Google account. Before launch the clinic connects the Google account it will use for its calendar (address in the client notes, not in this repo) via `/api/google/connect`, and `notifications.clinicNotifyTo` is set to it.
- The clinic's previous Gmail was removed from the KB and the clinic row; there is no public clinic email for now (phone only). The old Google appointment-schedule link was removed too.
- Booking emails: tested with Resend's test sender (delivers only to the Resend account owner). Production needs the clinic's own domain verified in Resend, then `RESEND_API_KEY` + `BOOKING_EMAIL_FROM` on Vercel. Until then patients get Google's invitation.
- Clinic events get a 30-minute popup reminder.
