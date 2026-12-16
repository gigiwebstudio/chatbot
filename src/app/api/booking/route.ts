import { createHash, randomUUID } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { localize, type Lang } from "@/lib/booking/config";
import { clientIp, clientKey, UUID_RE, verifyTurnstile, withinRateLimit } from "@/lib/booking/guards";
import { createEvent, GoogleAuthError, resendGoogleInvite } from "@/lib/booking/google";
import { loadBookingContext, loadBusy, serviceCalendarId } from "@/lib/booking/service";
import { computeSlots } from "@/lib/booking/slots";
import { emailEnabled, sendClinicAlert, sendPatientConfirmation } from "@/lib/booking/notify";
import { getClinicContact, insertEvent } from "@/lib/supabase";

export const runtime = "nodejs";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_RE = /^[0-9+()\-.\s]{7,25}$/;

function bad(error: string, status = 400) {
  return NextResponse.json({ error }, { status });
}

// Creates the booking as an event on the clinic's own Google Calendar, with
// the patient as attendee (Google emails them the invite; online
// consultations get a Google Meet link). The patient's name/phone/email go
// ONLY into that calendar event - they are never written to our database or
// logs (PIPA-BC; see CLAUDE.md). The only thing we record is an anonymous
// "booking_created" event with the service id.
export async function POST(req: NextRequest) {
  let b: Record<string, unknown>;
  try {
    b = await req.json();
  } catch {
    return bad("Invalid JSON body");
  }
  const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

  // Honeypot: a real person never fills the hidden "website" field. Answer
  // like a success so the bot learns nothing.
  if (str(b.website, 200)) return NextResponse.json({ ok: true });

  const clinicId = str(b.clinicId, 36);
  const serviceId = str(b.serviceId, 80);
  const name = str(b.name, 100);
  const phone = str(b.phone, 25);
  const email = str(b.email, 200);
  const note = str(b.note, 500);
  const lang: Lang = b.lang === "zh" || b.lang === "ko" ? b.lang : "en";
  const start = new Date(str(b.start, 40));

  if (!UUID_RE.test(clinicId) || !serviceId || Number.isNaN(start.getTime())) return bad("Invalid request");
  if (!name) return bad("Please enter your name.");
  // The name is echoed in the confirmation email ("Hi <name>") sent to the
  // address the visitor typed - don't let the form become a way to send
  // clinic-branded email containing links/addresses to a stranger.
  if (/https?:|www\.|[@/<>\\]|\.[a-z]{2,}\b/i.test(name)) return bad("Please enter your name.");
  if (!PHONE_RE.test(phone)) return bad("Please enter a valid phone number.");
  if (!EMAIL_RE.test(email)) return bad("Please enter a valid email address.");

  const key = clientKey(req);
  if (!(await withinRateLimit("book", key, 5, 3600))) {
    return bad("Too many booking attempts. Please try again later or call the clinic.", 429);
  }
  if (!(await verifyTurnstile(b.turnstileToken, clientIp(req)))) {
    return bad("Verification failed. Please refresh and try again.", 403);
  }

  try {
    const ctx = await loadBookingContext(clinicId);
    if (!ctx) return bad("Booking is not available right now. Please call the clinic.", 503);
    const service = ctx.cfg.services.find((s) => s.id === serviceId);
    if (!service) return bad("Unknown service");

    // The service's own calendar (one per practitioner) or the connected one.
    const calendarId = serviceCalendarId(ctx.conn, service);
    // Re-check against FRESH busy data of that calendar, right before creating
    // the event: the slot must still be one we'd offer (inside opening hours,
    // past the lead time, not overlapping anything booked since the patient
    // loaded the list).
    const busy = await loadBusy(ctx, service);
    const offered = computeSlots(ctx.cfg, ctx.schedule, service, busy).some((d) => d.slots.includes(start.toISOString()));
    if (!offered) return bad("That time was just taken. Please pick another.", 409);

    const end = new Date(start.getTime() + service.minutes * 60_000);
    const label = localize(service.label, "en");
    // "... with Dr. Chunxuan Hua": tells the practitioners' events and emails
    // apart when they share one inbox.
    const practitioner = service.practitioner?.trim() || undefined;
    const withWho = practitioner ? ` with ${practitioner}` : "";
    // Our own confirmation email replaces Google's invitation when Resend is
    // configured; otherwise Google emails the patient as before.
    const ownEmail = emailEnabled();
    const eventId = createHash("sha256")
      .update(`${clinicId}|${start.toISOString()}|${email.toLowerCase()}`)
      .digest("hex")
      .slice(0, 40);
    const clinicName = ctx.cfg.clinicName ?? "Clinic";
    const description = [
        `Visit type: ${label} (${service.minutes} min)`,
        ...(practitioner ? [`Practitioner: ${practitioner}`] : []),
        `Patient: ${name}`,
        `Phone: ${phone}`,
        `Email: ${email}`,
        note ? `Note: ${note}` : "",
        "",
        `Booked through the ${clinicName} website chat assistant.`,
      ]
        .filter((l, i, a) => l !== "" || (i > 0 && a[i - 1] !== ""))
        .join("\n");
    const result = await createEvent(ctx.accessToken, calendarId, {
      // Deterministic id (hex is valid) -> a double-click/retry of the SAME
      // booking returns 409 from Google instead of creating a second event.
      id: eventId,
      summary: `${label}${withWho} - ${name}`,
      description,
      location: service.kind === "visit" ? ctx.cfg.location : undefined,
      start,
      end,
      timeZone: ctx.cfg.timezone,
      attendeeEmail: email,
      attendeeName: name,
      withMeet: service.kind === "online",
      sendUpdates: ownEmail ? "none" : "all",
      popupReminderMinutes: ctx.cfg.reminders?.popupMinutes,
    });

    if (ownEmail && !result.duplicate) {
      const clinic = await getClinicContact(clinicId);
      const n = ctx.cfg.notifications ?? {};
      const input = {
        lang,
        clinicName: clinic?.name ?? clinicName,
        clinicPhone: clinic?.phone,
        clinicEmail: clinic?.email,
        senderName: n.senderName,
        replyTo: n.replyTo,
        brandColor: n.brandColor,
        patientName: name,
        patientEmail: email,
        serviceLabel: localize(service.label, lang),
        serviceLabelEn: label,
        kind: service.kind,
        practitioner,
        minutes: service.minutes,
        start,
        end,
        timeZone: ctx.cfg.timezone,
        location: service.kind === "visit" ? ctx.cfg.location : undefined,
        meetLink: result.meetLink,
        eventId,
      };
      // Email failures never undo the booking - the event already exists.
      const [patient] = await Promise.allSettled([
        sendPatientConfirmation(input),
        sendClinicAlert(input, n.clinicNotifyTo ?? []),
      ]);
      if (patient.status === "rejected" || patient.value === false) {
        await resendGoogleInvite(ctx.accessToken, calendarId, eventId, description);
      }
    }

    void insertEvent(clinicId, UUID_RE.test(str(b.sessionId, 36)) ? str(b.sessionId, 36) : randomUUID(), "booking_created", {
      service: service.id,
    });

    return NextResponse.json({
      ok: true,
      duplicate: result.duplicate === true,
      start: start.toISOString(),
      service: { id: service.id, kind: service.kind, label: localize(service.label, lang), minutes: service.minutes },
    });
  } catch (err) {
    console.error("Booking failed:", err instanceof GoogleAuthError ? "google access revoked" : err);
    return bad("We couldn't complete the booking. Please call the clinic.", 503);
  }
}
