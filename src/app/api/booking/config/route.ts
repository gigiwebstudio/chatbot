import { NextRequest, NextResponse } from "next/server";
import { getBookingConfig } from "@/lib/booking/config";
import { getConnection } from "@/lib/booking/google";
import { UUID_RE } from "@/lib/booking/guards";

export const runtime = "nodejs";

// Tells the widget whether in-chat booking is available for this clinic and
// what to offer. `enabled` is false (so the widget falls back to the normal
// chat/KB answer) unless the tenant uses provider "google_calendar" AND the
// clinic has connected its calendar. Nothing here is sensitive.
export async function GET(req: NextRequest) {
  const clinicId = req.nextUrl.searchParams.get("clinicId") ?? "";
  if (!UUID_RE.test(clinicId)) {
    return NextResponse.json({ error: "`clinicId` must be a valid UUID" }, { status: 400 });
  }
  const off = NextResponse.json({ enabled: false });
  try {
    const cfg = await getBookingConfig(clinicId);
    if (!cfg || cfg.provider !== "google_calendar") return off;
    if (!(await getConnection(clinicId))) return off;
    return NextResponse.json(
      {
        enabled: true,
        timezone: cfg.timezone,
        turnstileSiteKey: process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? null,
        services: cfg.services.map((s) => ({ id: s.id, kind: s.kind, label: s.label, minutes: s.minutes })),
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    console.error("Booking config failed:", err);
    return off;
  }
}
