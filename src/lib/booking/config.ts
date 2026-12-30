import { getSupabaseClient } from "@/lib/supabase";
import type { OrderPlatformScheduleRef } from "./schedule";

// Per-tenant booking configuration, stored in clinics.config.booking (jsonb)
// and seeded from supabase/seed/<clinic>.json -> clinic.config. A tenant picks
// its provider; only "google_calendar" is handled by the in-widget booking
// flow (src/app/api/booking/*) - "janeapp" / "link" tenants keep sending
// patients to an external page via the knowledge base. "site_form" tenants
// (Dale's catering) run their own booking form, dates and payment on their
// own website: the chat only answers with action "book" so their site opens
// that form. Nothing else is read from such a config (no services, hours or
// calendar), so getBookingConfig() below returns null for them and every
// /api/booking/* endpoint treats them as "not set up".
export type Weekday = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";
export type Lang = "en" | "zh" | "ko";

export interface BookingService {
  id: string;
  // "online" = video consultation (gets a Google Meet link), "visit" = at the clinic.
  kind: "online" | "visit";
  label: { en: string; zh?: string; ko?: string };
  minutes: number;
  // Google calendar this service is booked on (its busy time is the only
  // Google busy time that blocks it). Unset = the connected calendar, so
  // tenants with one calendar are unchanged. Lets two practitioners be booked
  // at the same time: one calendar each, same account. "primary" works too.
  calendarId?: string;
  // Shown in the event title, the description and the booking emails
  // ("... with Dr. Chunxuan Hua"), e.g. when practitioners share one inbox.
  practitioner?: string;
}

export interface BookingConfig {
  provider: "google_calendar" | "link" | "janeapp" | "site_form";
  timezone: string; // IANA, e.g. "America/Vancouver"
  // Where opening hours, closures and blocked times come from. Set = read live
  // from the order platform's "Hours & closures" tab (one place for clinic
  // staff); unset = the static `hours` below.
  schedule?: OrderPlatformScheduleRef;
  // "HH:mm" open/close per weekday; a missing day = closed. Ignored when
  // `schedule` is set.
  hours?: Partial<Record<Weekday, [string, string]>>;
  slotStepMinutes: number; // spacing of offered start times
  bufferMinutes: number; // keep this much free before/after another event
  leadHours: number; // earliest bookable time = now + leadHours
  maxDaysAhead: number;
  location?: string; // street address, put on in-clinic events
  clinicName?: string; // used in event titles
  services: BookingService[];
  // Extra Google calendars whose busy time also blocks booking (e.g. a
  // "time off" calendar). Not needed with `schedule` (blocked times live there). Ids from Calendar settings -> "Integrate calendar";
  // the connected account must be able to see them. They block every service;
  // bookings go to the service's own calendar (or the connected one).
  blockCalendarIds?: string[];
  // Booking emails via Resend (only when RESEND_API_KEY + BOOKING_EMAIL_FROM
  // are set; otherwise Google's own invitation is sent instead).
  notifications?: {
    senderName?: string; // display name on our verified sending address
    replyTo?: string; // patient replies go here (the clinic's inbox)
    clinicNotifyTo?: string[]; // "new booking" alerts (no patient details)
    brandColor?: string; // hex, for the email header/button
  };
  // Google Calendar reminders on the clinic's event. "popup" = push
  // notification in the Google Calendar app (phone/desktop).
  reminders?: { popupMinutes: number[] };
}

export const WEEKDAYS: Weekday[] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

export function localize(label: BookingService["label"], lang: Lang): string {
  return label[lang] ?? label.en;
}

export async function getBookingConfig(clinicId: string): Promise<BookingConfig | null> {
  const { data, error } = await getSupabaseClient()
    .from("clinics")
    .select("config")
    .eq("id", clinicId)
    .maybeSingle();
  if (error || !data) return null;
  const booking = (data.config as { booking?: BookingConfig } | null)?.booking;
  if (!booking || !Array.isArray(booking.services) || booking.services.length === 0) return null;
  const defaults: Partial<BookingConfig> = {
    slotStepMinutes: 30,
    bufferMinutes: 0,
    leadHours: 24,
    maxDaysAhead: 60,
  };
  return { ...defaults, ...booking };
}

// Just the provider name, for the chat route's "is in-chat booking on?"
// check. Cached 60 s per server instance like loadBookingSetup() (it's read on
// every chat message); a database error is not cached.
const PROVIDER_MS = 60_000;
const providerCache = new Map<string, { at: number; provider: string | null }>();

export async function getBookingProvider(clinicId: string): Promise<string | null> {
  const hit = providerCache.get(clinicId);
  if (hit && Date.now() - hit.at < PROVIDER_MS) return hit.provider;
  const { data, error } = await getSupabaseClient()
    .from("clinics")
    .select("config")
    .eq("id", clinicId)
    .maybeSingle();
  if (error) throw new Error(`Failed to read booking provider: ${error.message}`);
  const provider = (data?.config as { booking?: { provider?: unknown } } | null)?.booking?.provider;
  const value = typeof provider === "string" ? provider : null;
  providerCache.set(clinicId, { at: Date.now(), provider: value });
  return value;
}
