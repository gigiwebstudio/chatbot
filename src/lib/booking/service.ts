import { getBookingConfig, type BookingConfig } from "./config";
import { loadSchedule, type ClinicSchedule } from "./schedule";
import { freeBusy, getConnection, refreshAccessToken, type CalendarConnection } from "./google";
import { windowFor, type Busy } from "./slots";

export interface BookingContext {
  cfg: BookingConfig;
  conn: CalendarConnection;
  accessToken: string;
  schedule: ClinicSchedule;
}

// Everything a booking endpoint needs, or null if this clinic isn't set up
// for Google Calendar booking (wrong provider / not connected yet).
// Throws GoogleAuthError if the clinic revoked access, ScheduleUnavailableError
// if the live opening schedule can't be read - callers fall back to "call the
// clinic".
export async function loadBookingContext(clinicId: string): Promise<BookingContext | null> {
  const cfg = await getBookingConfig(clinicId);
  if (!cfg || cfg.provider !== "google_calendar") return null;
  const conn = await getConnection(clinicId);
  if (!conn) return null;
  const [accessToken, schedule] = await Promise.all([refreshAccessToken(conn.refreshToken), loadSchedule(cfg)]);
  return { cfg, conn, accessToken, schedule };
}

export async function loadBusy(ctx: BookingContext): Promise<Busy[]> {
  const { from, to } = windowFor(ctx.cfg);
  // The booking calendar plus any "block" calendars (time off, holidays): busy
  // time on any of them is not offered.
  const ids = [ctx.conn.calendarId, ...(ctx.cfg.blockCalendarIds ?? [])];
  return freeBusy(ctx.accessToken, ids, from, to, ctx.cfg.timezone);
}
