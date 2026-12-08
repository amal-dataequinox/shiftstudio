import { NextResponse } from "next/server";
import { postDeqxInternalNote } from "@/lib/ai-queue/deqx.server";
import {
  getPendingProductByTicketId,
  upsertPendingProduct,
} from "@/lib/ai-queue/store.server";
import { jsonError, requireStaff } from "@/lib/supabase/auth";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ ticketId: string }> },
) {
  try {
    await requireStaff(request);
    const { ticketId } = await context.params;
    const existing = await getPendingProductByTicketId(decodeURIComponent(ticketId));
    if (!existing) {
      return NextResponse.json({ error: "Ticket not found." }, { status: 404 });
    }
    if (!existing.deqxTicketUuid) {
      return NextResponse.json(
        { error: "This ticket was not imported from DEQX." },
        { status: 400 },
      );
    }

    const res = await postDeqxInternalNote({
      deqxTicketUuid: existing.deqxTicketUuid,
      note: existing.internalNote,
    });
    const saved = await upsertPendingProduct({
      ...existing,
      deqxNoteStatus: res.status,
      deqxNoteError: res.error,
      deqxNotedAt: res.notedAt ?? existing.deqxNotedAt,
      updatedAt: new Date().toISOString(),
    });
    return NextResponse.json({ result: res, record: saved });
  } catch (err) {
    return jsonError(err);
  }
}
