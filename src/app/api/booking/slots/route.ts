import { NextRequest, NextResponse } from "next/server";
import { clientKey, UUID_RE, withinRateLimit } from "@/lib/booking/guards";
import { GoogleAuthError } from "@/lib/booking/google";
import { loadBookingContext, loadBusy } from "@/lib/booking/service";
import { computeSlots } from "@/lib/booking/slots";

export const runtime = "nodejs";

// Available start times for one service: opening hours minus the busy time
// of that service's Google calendar (one per practitioner, if configured). Reads only free/busy - no event details.
export async function GET(req: NextRequest) {
  const clinicId = req.nextUrl.searchParams.get("clinicId") ?? "";
  const serviceId = req.nextUrl.searchParams.get("service") ?? "";
  if (!UUID_RE.test(clinicId) || !serviceId) {
    return NextResponse.json({ error: "`clinicId` and `service` are required" }, { status: 400 });
  }
  try {
    // The limiter check and the (mostly cached) setup run side by side; Google
    // freeBusy only runs once the limiter said yes.
    const [allowed, ctx] = await Promise.all([
      withinRateLimit("slots", clientKey(req), 60, 600),
      loadBookingContext(clinicId),
    ]);
    if (!allowed) {
      return NextResponse.json({ error: "Too many requests. Please try again shortly." }, { status: 429 });
    }
    if (!ctx) return NextResponse.json({ error: "Booking is not available" }, { status: 503 });
    const service = ctx.cfg.services.find((s) => s.id === serviceId);
    if (!service) return NextResponse.json({ error: "Unknown service" }, { status: 400 });
    const busy = await loadBusy(ctx, service);
    return NextResponse.json(
      { timezone: ctx.cfg.timezone, days: computeSlots(ctx.cfg, ctx.schedule, service, busy) },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    console.error("Slots failed:", err instanceof GoogleAuthError ? "google access revoked" : err);
    return NextResponse.json({ error: "Booking is not available" }, { status: 503 });
  }
}
