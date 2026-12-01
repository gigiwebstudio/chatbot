import { NextRequest, NextResponse } from "next/server";
import { checkAdminSecret, signState } from "@/lib/booking/crypto";
import { buildAuthUrl } from "@/lib/booking/google";
import { UUID_RE } from "@/lib/booking/guards";

export const runtime = "nodejs";

// Admin-only: start the "connect the clinic's Google Calendar" flow. The
// person who opens this URL (the clinic owner) signs in with the Google
// account that owns the calendar and clicks Allow. Protected by
// BOOKING_ADMIN_SECRET so strangers can't attach their own calendar to a clinic.
//   /api/google/connect?clinicId=<uuid>&secret=<BOOKING_ADMIN_SECRET>
export async function GET(req: NextRequest) {
  const clinicId = req.nextUrl.searchParams.get("clinicId") ?? "";
  if (!checkAdminSecret(req.nextUrl.searchParams.get("secret"))) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  if (!UUID_RE.test(clinicId)) {
    return NextResponse.json({ error: "`clinicId` must be a valid UUID" }, { status: 400 });
  }
  const redirectUri = `${req.nextUrl.origin}/api/google/callback`;
  return NextResponse.redirect(buildAuthUrl(signState(clinicId), redirectUri));
}
