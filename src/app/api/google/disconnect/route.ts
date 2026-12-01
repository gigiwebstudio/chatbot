import { NextRequest, NextResponse } from "next/server";
import { checkAdminSecret } from "@/lib/booking/crypto";
import { deleteConnection, getConnection, revokeToken } from "@/lib/booking/google";
import { UUID_RE } from "@/lib/booking/guards";

export const runtime = "nodejs";

// Admin-only: revoke Google's access and delete the stored token.
//   /api/google/disconnect?clinicId=<uuid>&secret=<BOOKING_ADMIN_SECRET>
// (The clinic can also revoke at myaccount.google.com/permissions at any time.)
export async function GET(req: NextRequest) {
  const clinicId = req.nextUrl.searchParams.get("clinicId") ?? "";
  if (!checkAdminSecret(req.nextUrl.searchParams.get("secret"))) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  if (!UUID_RE.test(clinicId)) {
    return NextResponse.json({ error: "`clinicId` must be a valid UUID" }, { status: 400 });
  }
  const conn = await getConnection(clinicId).catch(() => null);
  if (conn) await revokeToken(conn.refreshToken);
  await deleteConnection(clinicId);
  return NextResponse.json({ disconnected: true });
}
