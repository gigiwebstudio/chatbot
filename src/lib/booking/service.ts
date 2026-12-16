import { getBookingConfig, type BookingConfig, type BookingService } from "./config";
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

// The calendar a service is booked on: its own `calendarId` (one per
// practitioner), else the connected calendar.
export function serviceCalendarId(conn: Pick<CalendarConnection, "calendarId">, service: BookingService): string {
  return service.calendarId?.trim() || conn.calendarId;
}

// Google calendars whose busy time blocks this service: its own booking
// calendar plus any "block" calendars (time off, holidays). Another
// practitioner's calendar is NOT included, so both can be booked at once.
export function busyCalendarIds(cfg: BookingConfig, conn: Pick<CalendarConnection, "calendarId">, service: BookingService): string[] {
  return [...new Set([serviceCalendarId(conn, service), ...(cfg.blockCalendarIds ?? [])])];
}

export async function loadBusy(ctx: BookingContext, service: BookingService): Promise<Busy[]> {
  const { from, to } = windowFor(ctx.cfg);
  return freeBusy(ctx.accessToken, busyCalendarIds(ctx.cfg, ctx.conn, service), from, to, ctx.cfg.timezone);
}
