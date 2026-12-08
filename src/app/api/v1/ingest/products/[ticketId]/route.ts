import { NextResponse } from "next/server";
import { buildPublishedPayloadForTicketRecord } from "@/lib/ai-queue/publisher.server";
import { getPendingProductByTicketId } from "@/lib/ai-queue/store.server";
import { getResolvedStudioRuntime } from "@/lib/settings.server";
import { jsonError, requireApiKeyOrStaff } from "@/lib/supabase/auth";

export const dynamic = "force-dynamic";

/**
 * Step 3 replayable pull endpoint:
 * GET /api/v1/ingest/products/[ticketId]
 * Returns the full `schemaVersion: "2.0"` ShiftNStyle-compatible catalog payload for an approved ticket.
 * Useful when ShiftNStyle wants to pull/re-sync a product or recover from a missed outbound webhook.
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ ticketId: string }> },
) {
  try {
    await requireApiKeyOrStaff(request, "ingest:read");
    const { ticketId } = await context.params;
    const clean = decodeURIComponent(ticketId).trim();

    const [record, runtime] = await Promise.all([
      getPendingProductByTicketId(clean),
      getResolvedStudioRuntime(),
    ]);
    if (!record) {
      return NextResponse.json(
        { error: `Ticket "${clean}" not found.` },
        { status: 404 },
      );
    }
    if (record.status !== "APPROVED" || !record.publishedProductId || !record.productDraft) {
      return NextResponse.json(
        {
          error: `Ticket "${record.ticketId}" has not been published yet (current status: ${record.status}).`,
          status: record.status,
          reviewUrl: `/admin/ai-queue?ticket=${encodeURIComponent(record.ticketId)}`,
        },
        { status: 409 },
      );
    }

    const { payload } = await buildPublishedPayloadForTicketRecord(record, runtime);
    return NextResponse.json(payload);
  } catch (err) {
    return jsonError(err);
  }
}
