import { createHash } from "crypto";
import type { NextRequest } from "next/server";
import { getSupabaseClient } from "@/lib/supabase";

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Vercel sets x-vercel-forwarded-for / x-real-ip itself; the left-most
// x-forwarded-for entry can be supplied by the client, so it's last resort.
export function clientIp(req: NextRequest): string | null {
  return (
    req.headers.get("x-vercel-forwarded-for")?.split(",")[0]?.trim() ||
    req.headers.get("x-real-ip")?.trim() ||
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    null
  );
}

// Hash of the caller's IP - the limiter never stores a raw address.
export function clientKey(req: NextRequest): string {
  const ip = clientIp(req) ?? "unknown";
  return createHash("sha256")
    .update(`${process.env.BOOKING_ADMIN_SECRET ?? ""}|${ip}`)
    .digest("hex")
    .slice(0, 32);
}

// Fixed-window limit via the check_booking_rate_limit() SQL function.
// Fails OPEN on a database error (a limiter outage shouldn't take booking
// down) but logs it; Turnstile still protects the write endpoint.
export async function withinRateLimit(
  scope: string,
  key: string,
  limit: number,
  windowSeconds: number
): Promise<boolean> {
  const { data, error } = await getSupabaseClient().rpc("check_booking_rate_limit", {
    p_key: `${scope}:${key}`,
    p_limit: limit,
    p_window_seconds: windowSeconds,
  });
  if (error) {
    console.error("Rate limit check failed:", error.message);
    return true;
  }
  return data === true;
}

// Cloudflare Turnstile. In production a missing secret fails CLOSED (no bot
// check = no bookings); in dev it's skipped so the flow can be tried locally.
export async function verifyTurnstile(token: unknown, ip: string | null): Promise<boolean> {
  const secret = process.env.TURNSTILE_SECRET_KEY;
  if (!secret) {
    if (process.env.NODE_ENV === "production") {
      console.error("TURNSTILE_SECRET_KEY is not set - rejecting booking");
      return false;
    }
    return true;
  }
  if (typeof token !== "string" || token.length === 0) return false;
  const body = new URLSearchParams({ secret, response: token });
  if (ip) body.set("remoteip", ip);
  try {
    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      body,
    });
    return ((await res.json()) as { success?: boolean }).success === true;
  } catch (err) {
    console.error("Turnstile verification failed:", err);
    return false;
  }
}
