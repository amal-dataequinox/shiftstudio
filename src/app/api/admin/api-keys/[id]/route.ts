import { NextResponse } from "next/server";
import {
  deleteInboundApiKey,
  revokeInboundApiKey,
} from "@/lib/settings.server";
import { jsonError, requireAdmin } from "@/lib/supabase/auth";

export const dynamic = "force-dynamic";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    await requireAdmin(request);
    const { id } = await context.params;
    const ok = await revokeInboundApiKey(id);
    return NextResponse.json({ ok });
  } catch (err) {
    return jsonError(err);
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    await requireAdmin(request);
    const { id } = await context.params;
    const ok = await deleteInboundApiKey(id);
    return NextResponse.json({ ok });
  } catch (err) {
    return jsonError(err);
  }
}
