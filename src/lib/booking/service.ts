import { getBookingConfig, type BookingConfig, type BookingService } from "./config";
import { loadSchedule, type ClinicSchedule } from "./schedule";
import { forgetAccessToken, freeBusy, getAccessToken, getConnection, type CalendarConnection } from "./google";
import { windowFor, type Busy } from "./slots";

export interface BookingContext {
  cfg: BookingConfig;
  conn: CalendarConnection;
  accessToken: string;
  schedule: ClinicSchedule;
}

// Booking config + calendar connection, read together (two DB queries in
// parallel) and kept for 60 s per server instance: they change rarely
// (re-ingest, reconnect), and every chat message and slot lookup needs them.
// Only positive results are cached, so a fresh connection works at once.
const SETUP_MS = 60_000;
const setupCache = new Map<string, { at: number; cfg: BookingConfig; conn: CalendarConnection }>();

export async function loadBookingSetup(clinicId: string): Promise<{ cfg: BookingConfig; conn: CalendarConnection } | null> {
  const hit = setupCache.get(clinicId);
  if (hit && Date.now() - hit.at < SETUP_MS) return { cfg: hit.cfg, conn: hit.conn };
  const [cfg, conn] = await Promise.all([getBookingConfig(clinicId), getConnection(clinicId)]);
  if (!cfg || cfg.provider !== "google_calendar" || !conn) return null;
  setupCache.set(clinicId, { at: Date.now(), cfg, conn });
  return { cfg, conn };
}

// Everything a booking endpoint needs, or null if this clinic isn't set up
// for Google Calendar booking (wrong provider / not connected yet).
// Throws GoogleAuthError if the clinic revoked access, ScheduleUnavailableError
// if the live opening schedule can't be read - callers fall back to "call the
// clinic".
export async function loadBookingContext(clinicId: string): Promise<BookingContext | null> {
  const setup = await loadBookingSetup(clinicId);
  if (!setup) return null;
  const { cfg, conn } = setup;
  const [accessToken, schedule] = await Promise.all([getAccessToken(conn.refreshToken), loadSchedule(cfg)]);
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
  try {
    return await freeBusy(ctx.accessToken, busyCalendarIds(ctx.cfg, ctx.conn, service), from, to, ctx.cfg.timezone);
  } catch (err) {
    // A cached token Google no longer accepts: next request gets a new one.
    forgetAccessToken(ctx.conn.refreshToken);
    throw err;
  }
}
