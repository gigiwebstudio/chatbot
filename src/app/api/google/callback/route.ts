import { NextRequest, NextResponse } from "next/server";
import { verifyState } from "@/lib/booking/crypto";
import { exchangeCode, getAccountEmail, saveConnection } from "@/lib/booking/google";

export const runtime = "nodejs";

function page(title: string, body: string, status = 200) {
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  return new NextResponse(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<body style="font-family:system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1rem;line-height:1.5">
<h1 style="font-size:1.25rem">${esc(title)}</h1><p>${esc(body)}</p>`,
    { status, headers: { "Content-Type": "text/html; charset=utf-8" } }
  );
}

export async function GET(req: NextRequest) {
  const p = req.nextUrl.searchParams;
  if (p.get("error")) {
    return page("Calendar not connected", "Access was not granted, so nothing was connected. You can close this tab.", 400);
  }
  const clinicId = verifyState(p.get("state") ?? "");
  const code = p.get("code");
  if (!clinicId || !code) {
    return page("Link expired", "This connection link is invalid or has expired. Please start again.", 400);
  }
  try {
    const tokens = await exchangeCode(code, `${req.nextUrl.origin}/api/google/callback`);
    if (!tokens.refresh_token) {
      return page(
        "Almost there",
        "Google did not return long-term access. Remove this app at myaccount.google.com/permissions, then connect again.",
        400
      );
    }
    if (!tokens.scope.includes("calendar.events") || !tokens.scope.includes("calendar.freebusy")) {
      return page("Permissions missing", "Please allow all requested calendar permissions and try again.", 400);
    }
    const email = await getAccountEmail(tokens.access_token);
    await saveConnection(clinicId, tokens.refresh_token, email);
    return page(
      "Calendar connected",
      `Bookings will now be added to the Google Calendar of ${email ?? "the connected account"}. You can close this tab. To disconnect later, remove access at myaccount.google.com/permissions.`
    );
  } catch (err) {
    console.error("Google callback failed:", err);
    return page("Something went wrong", "The calendar could not be connected. Please try again.", 500);
  }
}
