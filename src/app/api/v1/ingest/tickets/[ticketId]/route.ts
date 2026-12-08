import { after, NextResponse } from "next/server";
import {
  computeIngestProgress,
  extractRequestOriginFromHeaders,
  hasRecoverableIngestRecord,
  maybeScheduleThrottledIngestSweep,
} from "@/lib/ai-queue/dispatcher.server";
import { getPendingProductByTicketId } from "@/lib/ai-queue/store.server";
import { getResolvedStudioRuntime } from "@/lib/settings.server";
import { resolveFetchableMediaRef } from "@/lib/storage/media";
import { jsonError, requireApiKeyOrStaff } from "@/lib/supabase/auth";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/ingest/tickets/[ticketId]
 * Poll live Step 2 AI processing progress, comparison pairs, Vision QA summary, and publish links.
 * Accepts Bearer API key (`ingest:read` or legacy `ai:process`) or authenticated staff session.
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ ticketId: string }> },
) {
  try {
    await requireApiKeyOrStaff(request, "ingest:read");
    const { ticketId } = await context.params;
    const clean = decodeURIComponent(ticketId).trim();
    if (!clean) {
      return NextResponse.json({ error: "Missing ticketId." }, { status: 400 });
    }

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

    const staleAfterMs = (runtime.config.ingestStaleTimeoutMinutes || 5) * 60_000;
    if (hasRecoverableIngestRecord([record], staleAfterMs)) {
      maybeScheduleThrottledIngestSweep({
        requestOrigin: extractRequestOriginFromHeaders(request),
        scheduleAfter: (fn) => after(fn),
      });
    }

    const encoded = encodeURIComponent(record.ticketId);
    const comparisonPairs = record.comparisonPairs.map((pair) => ({
      index: pair.index,
      slotLabel: pair.slotLabel,
      angle: pair.angle,
      status: pair.status,
      rawUrl: pair.rawUrl,
      rawPublicUrl: resolveFetchableMediaRef(pair.rawUrl, runtime),
      aiUrl: pair.aiUrl,
      aiPublicUrl: pair.aiUrl ? resolveFetchableMediaRef(pair.aiUrl, runtime) : null,
      selectedForCatalog: pair.selectedForCatalog,
      modelId: pair.modelId,
      usedShot1Anchor: pair.usedShot1Anchor,
      durationMs: pair.durationMs,
      validation: pair.validation,
      errorMessage: pair.errorMessage,
    }));

    return NextResponse.json({
      ticketId: record.ticketId,
      deqxTicketUuid: record.deqxTicketUuid,
      sourceType: record.sourceType,
      title: record.title,
      productCategory: record.productCategory,
      status: record.status,
      needsManualAttention: record.needsManualAttention,
      progress: computeIngestProgress(record),
      ingest: record.sourcePayload?.ingest ?? null,
      aiValidationSummary: record.aiValidationSummary,
      comparisonPairs,
      productDraft: record.productDraft,
      lastError: record.lastError,
      publishedProductId: record.publishedProductId,
      publishedSlug: record.publishedSlug,
      publishMode: record.publishMode,
      reviewUrl: `/admin/ai-queue?ticket=${encoded}`,
      retryUrl: `/api/v1/ingest/tickets/${encoded}/retry`,
      productUrl:
        record.status === "APPROVED"
          ? `/api/v1/ingest/products/${encoded}`
          : null,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      publishedAt: record.publishedAt,
    });
  } catch (err) {
    return jsonError(err);
  }
}
