import { NextResponse } from "next/server";
import {
  deletePendingProductByTicketId,
  getPendingProductByTicketId,
  loadCatalogRefs,
  upsertPendingProduct,
} from "@/lib/ai-queue/store.server";
import { UpdateTicketInputSchema } from "@/lib/ai-queue/types";
import { jsonError, requireAdmin, requireStaff } from "@/lib/supabase/auth";
import { dispatchOutboundWebhook } from "@/lib/webhooks.server";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ ticketId: string }> },
) {
  try {
    await requireStaff(request);
    const { ticketId } = await context.params;
    const [record, refs] = await Promise.all([
      getPendingProductByTicketId(decodeURIComponent(ticketId)),
      loadCatalogRefs(),
    ]);
    if (!record) {
      return NextResponse.json(
        { error: `Ticket "${ticketId}" not found.` },
        { status: 404 },
      );
    }
    return NextResponse.json({
      record,
      categories: refs.categories,
      collections: refs.collections,
    });
  } catch (err) {
    return jsonError(err);
  }
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ ticketId: string }> },
) {
  try {
    const auth = await requireStaff(request);
    const { ticketId } = await context.params;
    const cleanId = decodeURIComponent(ticketId);
    const existing = await getPendingProductByTicketId(cleanId);
    if (!existing) {
      return NextResponse.json(
        { error: `Ticket "${cleanId}" not found.` },
        { status: 404 },
      );
    }

    const body = await request.json();
    const data = UpdateTicketInputSchema.parse(body);

    const selectionMap = new Map(
      (data.pairSelections ?? []).map((s) => [s.index, s.selectedForCatalog]),
    );
    const updatedPairs = existing.comparisonPairs.map((p) => {
      const sel = selectionMap.get(p.index);
      return sel ? { ...p, selectedForCatalog: sel } : p;
    });

    const nowIso = new Date().toISOString();
    const updatedDraft = data.productDraft ?? existing.productDraft;
    const saved = await upsertPendingProduct({
      ...existing,
      title: updatedDraft?.title ?? existing.title,
      status: data.status ?? existing.status,
      internalNote:
        data.internalNote !== undefined ? data.internalNote : existing.internalNote,
      reviewNotes:
        data.reviewNotes !== undefined ? data.reviewNotes : existing.reviewNotes,
      comparisonPairs: updatedPairs,
      productDraft: updatedDraft,
      reviewedBy: data.status ? auth.userId : existing.reviewedBy,
      reviewedAt: data.status ? nowIso : existing.reviewedAt,
      updatedAt: nowIso,
    });

    if (data.status === "REJECTED") {
      await dispatchOutboundWebhook({
        event: "ticket.rejected",
        payload: {
          ticketId: saved.ticketId,
          deqxTicketUuid: saved.deqxTicketUuid,
          reviewNotes: saved.reviewNotes,
        },
      });
    }

    return NextResponse.json({ record: saved });
  } catch (err) {
    return jsonError(err);
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ ticketId: string }> },
) {
  try {
    await requireAdmin(request);
    const { ticketId } = await context.params;
    const deleted = await deletePendingProductByTicketId(decodeURIComponent(ticketId));
    return NextResponse.json({ ok: deleted });
  } catch (err) {
    return jsonError(err);
  }
}
