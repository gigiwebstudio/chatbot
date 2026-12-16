import { NextRequest, NextResponse } from "next/server";
import { safeEqual } from "@/lib/booking/crypto";
import { getSupabaseClient } from "@/lib/supabase";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Daily Vercel cron (vercel.json) so the free-plan Supabase project never
// sits a week without a request and gets paused. One tiny read, nothing
// returned but ok/fail. When CRON_SECRET is set in Vercel, Vercel sends it as
// a Bearer token and anyone else is turned away; without it the endpoint is
// open, which is harmless (it reads one id and reveals nothing).
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (secret && !safeEqual(req.headers.get("authorization") ?? "", `Bearer ${secret}`)) {
    return NextResponse.json({ ok: false }, { status: 401 });
  }
  const { error } = await getSupabaseClient().from("clinics").select("id").limit(1);
  if (error) {
    console.error("Keep-alive query failed:", error.message);
    return NextResponse.json({ ok: false }, { status: 503 });
  }
  return NextResponse.json({ ok: true, at: new Date().toISOString() }, { headers: { "Cache-Control": "no-store" } });
}
