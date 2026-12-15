import { getSupabaseClient } from "@/lib/supabase";
import type { OrderPlatformScheduleRef } from "./schedule";

// Per-tenant booking configuration, stored in clinics.config.booking (jsonb)
// and seeded from supabase/seed/<clinic>.json -> clinic.config. A tenant picks
// its provider; only "google_calendar" is handled by the in-widget booking
// flow (src/app/api/booking/*) - "janeapp" / "link" tenants keep sending
// patients to an external page via the knowledge base.
export type Weekday = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";
export type Lang = "en" | "zh" | "ko";

export interface BookingService {
  id: string;
  // "online" = video consultation (gets a Google Meet link), "visit" = at the clinic.
  kind: "online" | "visit";
  label: { en: string; zh?: string; ko?: string };
  minutes: number;
}

export interface BookingConfig {
  provider: "google_calendar" | "link" | "janeapp";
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
  // the connected account must be able to see them. Bookings still go to the
  // connected calendar only.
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
