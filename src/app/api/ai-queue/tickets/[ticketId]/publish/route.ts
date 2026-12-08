import { NextResponse } from "next/server";
import { publishPendingProduct } from "@/lib/ai-queue/publisher.server";
import { getPendingProductByTicketId } from "@/lib/ai-queue/store.server";
import { PublishProductInputSchema } from "@/lib/ai-queue/types";
import { jsonError, requireStaff } from "@/lib/supabase/auth";

export const dynamic = "force-dynamic";

export async function POST(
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
    const input = PublishProductInputSchema.parse(body);

    const selectionMap = new Map(
      (input.pairSelections ?? []).map((s) => [s.index, s.selectedForCatalog]),
    );
    const withSelections = {
      ...existing,
      comparisonPairs: existing.comparisonPairs.map((p) => {
        const sel = selectionMap.get(p.index);
        return sel ? { ...p, selectedForCatalog: sel } : p;
      }),
    };

    const result = await publishPendingProduct({
      record: withSelections,
      reviewerUserId: auth.userId,
      mode: input.mode,
      draftOverride: input.productDraft,
      internalNoteOverride: input.internalNote,
      postDeqxNoteFlag: input.postDeqxInternalNote,
      allowRepublish: input.allowRepublish,
    });

    return NextResponse.json(result);
  } catch (err) {
    return jsonError(err);
  }
}
