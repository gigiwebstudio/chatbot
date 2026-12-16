import { getSupabaseClient } from "@/lib/supabase";
import { decryptSecret, encryptSecret } from "./crypto";
import type { Busy } from "./slots";

// Plain fetch against Google's REST APIs (no googleapis SDK - it's a huge
// dependency for three endpoints). Scopes are deliberately narrow: events
// (create/read the clinic's events) + freebusy + the account's email (shown
// on the "connected" page, never used for anything else).
export const GOOGLE_SCOPES = [
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/calendar.freebusy",
  "https://www.googleapis.com/auth/userinfo.email",
];

export class GoogleAuthError extends Error {}

function creds() {
  const id = process.env.GOOGLE_CLIENT_ID;
  const secret = process.env.GOOGLE_CLIENT_SECRET;
  if (!id || !secret) throw new Error("Missing GOOGLE_CLIENT_ID or GOOGLE_CLIENT_SECRET");
  return { id, secret };
}

export function buildAuthUrl(state: string, redirectUri: string): string {
  const q = new URLSearchParams({
    client_id: creds().id,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: GOOGLE_SCOPES.join(" "),
    access_type: "offline", // we need a refresh token
    prompt: "consent", // always return one, even on reconnect
    include_granted_scopes: "true",
    state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
}

export async function exchangeCode(code: string, redirectUri: string) {
  const { id, secret } = creds();
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: id,
      client_secret: secret,
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
    }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`Google token exchange failed: ${data.error ?? res.status}`);
  return data as { access_token: string; refresh_token?: string; scope: string };
}

export async function getAccountEmail(accessToken: string): Promise<string | null> {
  const res = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) return null;
  return ((await res.json()) as { email?: string }).email ?? null;
}

export async function refreshAccessToken(refreshToken: string): Promise<string> {
  const { id, secret } = creds();
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      refresh_token: refreshToken,
      client_id: id,
      client_secret: secret,
      grant_type: "refresh_token",
    }),
  });
  const data = await res.json();
  if (!res.ok) {
    // invalid_grant = the clinic revoked access (or the token was invalidated).
    if (data.error === "invalid_grant") throw new GoogleAuthError("Google access was revoked");
    throw new Error(`Google token refresh failed: ${data.error ?? res.status}`);
  }
  return data.access_token as string;
}

// Access tokens last about an hour; reuse one per refresh token until 5
// minutes before it expires instead of asking Google on every request.
const tokenCache = new Map<string, { token: string; until: number }>();

export async function getAccessToken(refreshToken: string): Promise<string> {
  const hit = tokenCache.get(refreshToken);
  if (hit && hit.until > Date.now()) return hit.token;
  const token = await refreshAccessToken(refreshToken);
  tokenCache.set(refreshToken, { token, until: Date.now() + 50 * 60_000 });
  return token;
}

// Drop a cached token (e.g. Google answered 401 with it).
export function forgetAccessToken(refreshToken: string) {
  tokenCache.delete(refreshToken);
}

export async function revokeToken(token: string): Promise<void> {
  await fetch("https://oauth2.googleapis.com/revoke", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token }),
  }).catch(() => {});
}

export interface CalendarConnection {
  refreshToken: string;
  calendarId: string;
  accountEmail: string | null;
}

export async function getConnection(clinicId: string): Promise<CalendarConnection | null> {
  const { data } = await getSupabaseClient()
    .from("calendar_connections")
    .select("refresh_token_enc, calendar_id, account_email")
    .eq("clinic_id", clinicId)
    .maybeSingle();
  if (!data) return null;
  return {
    refreshToken: decryptSecret(data.refresh_token_enc),
    calendarId: data.calendar_id,
    accountEmail: data.account_email,
  };
}

export async function saveConnection(clinicId: string, refreshToken: string, email: string | null) {
  const { error } = await getSupabaseClient().from("calendar_connections").upsert({
    clinic_id: clinicId,
    provider: "google",
    account_email: email,
    refresh_token_enc: encryptSecret(refreshToken),
    calendar_id: "primary",
    connected_at: new Date().toISOString(),
  });
  if (error) throw new Error(`Failed to save calendar connection: ${error.message}`);
}

export async function deleteConnection(clinicId: string) {
  await getSupabaseClient().from("calendar_connections").delete().eq("clinic_id", clinicId);
}

export async function freeBusy(
  accessToken: string,
  calendarIds: string[],
  from: Date,
  to: Date,
  timeZone: string
): Promise<Busy[]> {
  const ids = [...new Set(calendarIds)];
  const res = await fetch("https://www.googleapis.com/calendar/v3/freeBusy", {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      timeMin: from.toISOString(),
      timeMax: to.toISOString(),
      timeZone,
      items: ids.map((id) => ({ id })),
    }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`Google freeBusy failed: ${data.error?.message ?? res.status}`);
  // Fail closed: if any calendar can't be read (deleted, unshared, typo in a
  // block calendar id), offer nothing rather than slots that may be blocked.
  const busy: Busy[] = [];
  for (const id of ids) {
    const cal = data.calendars?.[id];
    if (!cal) throw new Error(`Google freeBusy: no result for calendar ${id}`);
    if (cal.errors?.length) throw new Error(`Google freeBusy calendar error (${id}): ${cal.errors[0].reason}`);
    for (const b of (cal.busy ?? []) as { start: string; end: string }[]) {
      busy.push({ start: new Date(b.start), end: new Date(b.end) });
    }
  }
  return busy;
}

export interface NewEvent {
  id: string; // deterministic -> a retried request can't double-book
  summary: string;
  description: string;
  location?: string;
  start: Date;
  end: Date;
  timeZone: string;
  attendeeEmail: string;
  attendeeName: string;
  withMeet: boolean;
  // "none" when we send our own confirmation email instead of Google's invite.
  sendUpdates: "all" | "none";
  popupReminderMinutes?: number[];
}

export async function createEvent(
  accessToken: string,
  calendarId: string,
  ev: NewEvent
): Promise<{ htmlLink?: string; meetLink?: string; duplicate?: boolean }> {
  const body: Record<string, unknown> = {
    id: ev.id,
    summary: ev.summary,
    description: ev.description,
    start: { dateTime: ev.start.toISOString(), timeZone: ev.timeZone },
    end: { dateTime: ev.end.toISOString(), timeZone: ev.timeZone },
    attendees: [{ email: ev.attendeeEmail, displayName: ev.attendeeName }],
    guestsCanModify: false,
    guestsCanInviteOthers: false,
    extendedProperties: { private: { bookedVia: "chatbot" } },
  };
  if (ev.location) body.location = ev.location;
  if (ev.popupReminderMinutes?.length) {
    body.reminders = {
      useDefault: false,
      overrides: ev.popupReminderMinutes.slice(0, 5).map((minutes) => ({ method: "popup", minutes })),
    };
  }
  if (ev.withMeet) {
    body.conferenceData = {
      createRequest: { requestId: ev.id, conferenceSolutionKey: { type: "hangoutsMeet" } },
    };
  }
  const url =
    `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events` +
    `?sendUpdates=${ev.sendUpdates}&conferenceDataVersion=${ev.withMeet ? 1 : 0}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (res.status === 409) return { duplicate: true }; // same id already exists = same booking retried
  if (!res.ok) throw new Error(`Google event insert failed: ${data.error?.message ?? res.status}`);
  let meetLink: string | undefined = data.hangoutLink;
  // Meet creation can still be "pending" in the insert response - look once more.
  if (ev.withMeet && !meetLink) {
    await new Promise((r) => setTimeout(r, 1200));
    const again = await fetch(
      `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events/${ev.id}`,
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );
    if (again.ok) meetLink = (await again.json()).hangoutLink;
  }
  return { htmlLink: data.htmlLink, meetLink };
}

// Fallback when our own confirmation email couldn't be sent: touch the event
// with sendUpdates=all so Google emails the patient an (updated) invitation
// instead - the patient must never end up with no confirmation at all.
export async function resendGoogleInvite(
  accessToken: string,
  calendarId: string,
  eventId: string,
  description: string
): Promise<void> {
  await fetch(
    `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events/${eventId}?sendUpdates=all`,
    {
      method: "PATCH",
      headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ description: `${description}\n(Confirmation sent by Google Calendar.)` }),
    }
  ).catch(() => {});
}
