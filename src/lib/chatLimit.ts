import { createHash, timingSafeEqual } from "crypto";
import type { NextRequest } from "next/server";
import { getSupabaseClient } from "@/lib/supabase";
import { clientKey, withinRateLimit } from "@/lib/booking/guards";

// /api/chat rate limits.
//
// Default (widget in an iframe, browser calls us directly): 60 messages per
// 10 minutes per hashed visitor IP - unchanged.
//
// Server-proxied tenants (Dale's: their site's server calls /api/chat for
// every visitor, so every visitor has the site's IP and would share one
// 60/10 min bucket). Such a tenant stores the SHA-256 of a shared secret in
// clinics.config.chatProxy.keySha256 (seed file -> ingest). Its server sends:
//   x-chatbot-key:     the secret (server-side env only, never the browser)
//   x-chatbot-visitor: an opaque per-visitor id, e.g. a hash of the
//                      visitor's IP - never a raw IP, name or email (PIPA)
// With a valid key we limit per visitor id and add a tenant-wide cap so a
// bot rotating ids still can't run up the bill. A missing or wrong key falls
// back to the IP limit. The proxying site should still apply its own
// per-visitor limit and Turnstile - it's the only side that sees the visitor.
const IP_LIMIT = { limit: 60, windowSeconds: 600 };
const VISITOR_LIMIT = { limit: 30, windowSeconds: 600 };
const TENANT_LIMIT = { limit: 600, windowSeconds: 600 };
const VISITOR_RE = /^[A-Za-z0-9_-]{8,128}$/;

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

const CACHE_MS = 60_000;
const keyHashCache = new Map<string, { at: number; hash: string | null }>();

async function proxyKeyHash(clinicId: string): Promise<string | null> {
  const hit = keyHashCache.get(clinicId);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.hash;
  const { data, error } = await getSupabaseClient().from("clinics").select("config").eq("id", clinicId).maybeSingle();
  if (error) throw new Error(`Failed to read chat proxy config: ${error.message}`);
  const raw = (data?.config as { chatProxy?: { keySha256?: unknown } } | null)?.chatProxy?.keySha256;
  const hash = typeof raw === "string" && /^[0-9a-f]{64}$/i.test(raw) ? raw.toLowerCase() : null;
  keyHashCache.set(clinicId, { at: Date.now(), hash });
  return hash;
}

async function isValidProxyKey(clinicId: string, key: string): Promise<boolean> {
  let expected: string | null;
  try {
    expected = await proxyKeyHash(clinicId);
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    return false;
  }
  if (!expected) return false;
  return timingSafeEqual(Buffer.from(sha256(key), "hex"), Buffer.from(expected, "hex"));
}

export async function withinChatRateLimit(req: NextRequest, clinicId: string): Promise<boolean> {
  const key = req.headers.get("x-chatbot-key");
  if (key && (await isValidProxyKey(clinicId, key))) {
    const visitor = req.headers.get("x-chatbot-visitor") ?? "";
    // No usable id = all such requests share one bucket (still capped).
    const visitorKey = sha256(`${clinicId}|${VISITOR_RE.test(visitor) ? visitor : "unknown"}`).slice(0, 32);
    const [perVisitor, perTenant] = await Promise.all([
      withinRateLimit("chat-visitor", visitorKey, VISITOR_LIMIT.limit, VISITOR_LIMIT.windowSeconds),
      withinRateLimit("chat-tenant", clinicId, TENANT_LIMIT.limit, TENANT_LIMIT.windowSeconds),
    ]);
    return perVisitor && perTenant;
  }
  return withinRateLimit("chat", clientKey(req), IP_LIMIT.limit, IP_LIMIT.windowSeconds);
}
