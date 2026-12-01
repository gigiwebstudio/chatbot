import { getBookingConfig, type BookingConfig } from "./config";
import { freeBusy, getConnection, refreshAccessToken, type CalendarConnection } from "./google";
import { windowFor, type Busy } from "./slots";

export interface BookingContext {
  cfg: BookingConfig;
  conn: CalendarConnection;
  accessToken: string;
}

// Everything a booking endpoint needs, or null if this clinic isn't set up
// for Google Calendar booking (wrong provider / not connected yet).
// Throws GoogleAuthError if the clinic revoked access - callers fall back to
// "call the clinic".
export async function loadBookingContext(clinicId: string): Promise<BookingContext | null> {
  const cfg = await getBookingConfig(clinicId);
  if (!cfg || cfg.provider !== "google_calendar") return null;
  const conn = await getConnection(clinicId);
  if (!conn) return null;
  const accessToken = await refreshAccessToken(conn.refreshToken);
  return { cfg, conn, accessToken };
}

export async function loadBusy(ctx: BookingContext): Promise<Busy[]> {
  const { from, to } = windowFor(ctx.cfg);
  return freeBusy(ctx.accessToken, ctx.conn.calendarId, from, to, ctx.cfg.timezone);
}
