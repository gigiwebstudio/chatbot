import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from "crypto";

// AES-256-GCM for the Google refresh token at rest. BOOKING_TOKEN_KEY is a
// base64-encoded 32-byte key (`openssl rand -base64 32`).
function getKey(): Buffer {
  const raw = process.env.BOOKING_TOKEN_KEY;
  if (!raw) throw new Error("Missing BOOKING_TOKEN_KEY environment variable");
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32) throw new Error("BOOKING_TOKEN_KEY must be 32 bytes, base64-encoded");
  return key;
}

export function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", getKey(), iv);
  const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ["v1", iv.toString("base64"), tag.toString("base64"), enc.toString("base64")].join(".");
}

export function decryptSecret(payload: string): string {
  const [v, iv, tag, enc] = payload.split(".");
  if (v !== "v1" || !iv || !tag || !enc) throw new Error("Unrecognized encrypted payload");
  const decipher = createDecipheriv("aes-256-gcm", getKey(), Buffer.from(iv, "base64"));
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(enc, "base64")), decipher.final()]).toString("utf8");
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

function adminSecret(): string {
  const s = process.env.BOOKING_ADMIN_SECRET;
  if (!s) throw new Error("Missing BOOKING_ADMIN_SECRET environment variable");
  return s;
}

export function checkAdminSecret(provided: string | null): boolean {
  if (!provided || !process.env.BOOKING_ADMIN_SECRET) return false;
  return safeEqual(provided, adminSecret());
}

// Signed, short-lived OAuth `state` (binds the callback to the clinic that
// started the flow; stops a forged callback from attaching someone's token).
export function signState(clinicId: string, ttlMs = 10 * 60 * 1000): string {
  const body = `${clinicId}.${Date.now() + ttlMs}`;
  const sig = createHmac("sha256", adminSecret()).update(body).digest("base64url");
  return `${Buffer.from(body).toString("base64url")}.${sig}`;
}

export function verifyState(state: string): string | null {
  const [b64, sig] = state.split(".");
  if (!b64 || !sig) return null;
  const body = Buffer.from(b64, "base64url").toString();
  const expected = createHmac("sha256", adminSecret()).update(body).digest("base64url");
  if (!safeEqual(sig, expected)) return null;
  const [clinicId, exp] = body.split(".");
  if (!clinicId || Number(exp) < Date.now()) return null;
  return clinicId;
}
