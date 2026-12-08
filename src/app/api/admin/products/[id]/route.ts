import { NextResponse } from "next/server";
import { z } from "zod";
import {
  deletePublishedProduct,
  togglePublishedProductActive,
} from "@/lib/ai-queue/store.server";
import { jsonError, requireAdmin, requireStaff } from "@/lib/supabase/auth";

export const dynamic = "force-dynamic";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    await requireStaff(request);
    const { id } = await context.params;
    const body = z.object({ is_active: z.boolean() }).parse(await request.json());
    const ok = await togglePublishedProductActive(id, body.is_active);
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
    const ok = await deletePublishedProduct(id);
    return NextResponse.json({ ok });
  } catch (err) {
    return jsonError(err);
  }
}
