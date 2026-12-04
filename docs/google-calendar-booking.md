# In-chat Google Calendar booking

Tenant opt-in: `clinics.config.booking.provider = "google_calendar"` (seeded from `clinic.config` in the tenant's seed file; shape in `src/lib/booking/config.ts`). Tenants on `janeapp`/`link` are unaffected.

## How it works
1. **Connect (once per clinic).** The clinic owner opens `/api/google/connect?clinicId=<uuid>&secret=<BOOKING_ADMIN_SECRET>`, signs in with the Google account that owns the calendar and clicks Allow. The refresh token is stored AES-256-GCM-encrypted in `calendar_connections` (key: `BOOKING_TOKEN_KEY`). Scopes: `calendar.events`, `calendar.freebusy`, `userinfo.email`.
2. **Availability.** `/api/booking/slots` = the service's opening hours (per weekday, clinic timezone, DST-safe) minus Google free/busy, honouring lead time, buffer, max days ahead and the service's own duration. Only free/busy is read - no event details.
3. **Booking.** The widget collects service -> day -> time -> name/phone/email/note in a form (not chat). `/api/booking` re-checks availability against fresh busy data, then creates the event in the clinic's calendar with the patient as attendee (Google emails the invite). `kind: "online"` services get a Google Meet link automatically. The event id is a hash of clinic+time+email, so a retried request can't double-book.
4. **Chat hand-off.** When in-chat booking is enabled for the clinic, the system prompt tells the model to end booking answers with `[[BOOK]]` (also detected from the patient's wording); `/api/chat` strips it and returns `action: "book"`, which the widget renders as a "Book now" button. With `intent=visit|online-consultation` the panel opens the form directly. If booking isn't enabled/connected, everything falls back to the normal knowledge-base answer (phone/email/link).

## Emails and reminders
- When `RESEND_API_KEY` + `BOOKING_EMAIL_FROM` are set, the event is created with `sendUpdates=none` and **we** email the patient (their language; service, time, place or Meet button, "Add to Google Calendar" link, `.ics` attachment, clinic contact). The clinic gets a bilingual "new booking" alert with service + time only (`config.booking.notifications.clinicNotifyTo`).
- If our patient email fails, the event is patched with `sendUpdates=all` so Google's invitation goes out instead. Without Resend env vars, Google's invitation is used from the start.
- `BOOKING_EMAIL_FROM` must be on a Resend-verified domain to reach patients. With `onboarding@resend.dev` (no domain) Resend only delivers to the Resend account owner - testing only, **don't set it in production**.
- `config.booking.reminders.popupMinutes`: Google Calendar push (popup) reminders on the clinic's event.

## Privacy (PIPA-BC)
Name, phone, email and note go only into the calendar event. They are not stored in our database, chat history or logs. The only record is an anonymous `booking_created` event with the service id. Rate-limit keys are hashed IPs.

## Abuse protection
Cloudflare Turnstile + hidden honeypot field + per-IP limits (`check_booking_rate_limit`: 5 bookings/hour, 60 slot lookups/10 min). Production fails closed if `TURNSTILE_SECRET_KEY` is missing.

## Revoking
- Clinic: remove the app at <https://myaccount.google.com/permissions>.
- Agora: `/api/google/disconnect?clinicId=<uuid>&secret=<BOOKING_ADMIN_SECRET>` (revokes at Google and deletes the stored token).
When access is revoked, booking endpoints return 503 and the widget falls back to "call the clinic".

## Setup checklist
1. Run `supabase/migrations/2026-12-01-google-calendar-booking.sql` in the Supabase SQL editor.
2. Google Cloud: project -> enable Google Calendar API -> OAuth consent screen (External, scopes above, **publish to production** so refresh tokens don't expire after 7 days) -> OAuth client (Web) with redirect URIs `https://<chatbot-domain>/api/google/callback` and `http://localhost:3000/api/google/callback`.
3. Cloudflare Turnstile widget for `<chatbot-domain>` (+ `localhost`).
4. Set the env vars from `.env.local.example` (Vercel + local).
5. Add `clinic.config.booking` to the tenant seed and `npm run ingest`.
6. Open the connect URL as the clinic owner.
