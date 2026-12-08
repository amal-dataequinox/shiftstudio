import { after, NextResponse } from "next/server";
import {
  computeIngestProgress,
  dispatchIngestTicket,
} from "@/lib/ai-queue/dispatcher.server";
import {
  initManualJobStep,
  runFullTicketPipeline,
} from "@/lib/ai-queue/steps.server";
import { getPendingProductByTicketId } from "@/lib/ai-queue/store.server";
import { WebhookProcessInputSchema } from "@/lib/ai-queue/types";
import { jsonError, requireApiKeyOnly } from "@/lib/supabase/auth";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * External webhook API (requires Bearer API key from API Keys & Settings or AI_INGESTION_API_KEY).
 * GET /api/ai-images/process?ticketId=WHK-... -> Poll ticket status & comparison pairs.
 */
export async function GET(request: Request) {
  try {
    await requireApiKeyOnly(request, "ai:process");
    const { searchParams } = new URL(request.url);
    const ticketId = searchParams.get("ticketId")?.trim();
    if (!ticketId) {
      return NextResponse.json(
        { error: "Missing required query param ?ticketId=..." },
        { status: 400 },
      );
    }
    const record = await getPendingProductByTicketId(ticketId);
    if (!record) {
      return NextResponse.json({ error: `Ticket "${ticketId}" not found.` }, { status: 404 });
    }
    return NextResponse.json({
      ticketId: record.ticketId,
      status: record.status,
      needsManualAttention: record.needsManualAttention,
      progress: computeIngestProgress(record),
      aiValidationSummary: record.aiValidationSummary,
      comparisonPairs: record.comparisonPairs,
      productDraft: record.productDraft,
      publishedProductId: record.publishedProductId,
      publishedSlug: record.publishedSlug,
      updatedAt: record.updatedAt,
    });
  } catch (err) {
    return jsonError(err);
  }
}

/**
 * POST /api/ai-images/process -> Create & run the 5-step AI generation pipeline for a single item.
 * Pass `async: true` to return `202 Accepted` immediately via the real-time ingest dispatcher.
 * (For new DEQX integrations, prefer `POST /api/v1/ingest/tickets`.)
 */
export async function POST(request: Request) {
  try {
    await requireApiKeyOnly(request, "ai:process");
    const body = await request.json();
    const input = WebhookProcessInputSchema.parse(body);
    const nowIso = new Date().toISOString();

    const init = await initManualJobStep({
      ticketId: input.ticketId,
      title: input.title,
      productCategory: input.productCategory,
      description: input.description,
      rawImageUrls: input.rawImageUrls,
      garmentAttributes: input.garmentAttributes,
      price: input.price,
      quantity: input.quantity,
      sceneStyle: input.sceneStyle,
      backdropPreset: input.backdropPreset,
      secondShotMode: input.secondShotMode,
      customInstructions: input.customInstructions,
      sourceType: "webhook",
      initialStatus: input.async ? "QUEUED" : "PROCESSING_AI",
      ingestMeta: input.async
        ? {
            channel: "legacy_webhook",
            uploadMode: "url_direct",
            idempotencyKey: null,
            callbackUrl: null,
            autoPublish: "none",
            autoPublishReason: null,
            providerOverride: input.providerOverride ?? null,
            currentStep: "queued",
            runNonce: null,
            queuedAt: nowIso,
            startedAt: null,
            heartbeatAt: null,
            completedAt: null,
            autoRetryCount: 0,
            externalMetadata: null,
          }
        : undefined,
      forceReimport: input.forceRegenerate,
    });

    if (init.skippedDuplicate && !input.forceRegenerate) {
      return NextResponse.json({
        skippedDuplicate: true,
        record: init.record,
      });
    }

    if (input.async) {
      const origin = (() => {
        try {
          return new URL(request.url).origin;
        } catch {
          return undefined;
        }
      })();
      const dispatch = await dispatchIngestTicket({
        ticketId: init.record.ticketId,
        requestOrigin: origin,
        scheduleAfter: (fn) => after(fn),
      });
      const encoded = encodeURIComponent(init.record.ticketId);
      return NextResponse.json(
        {
          accepted: true,
          skippedDuplicate: false,
          dispatched: dispatch.dispatched,
          dispatchMode: dispatch.mode,
          statusUrl: `/api/v1/ingest/tickets/${encoded}`,
          progress: computeIngestProgress(init.record),
          record: init.record,
        },
        { status: 202 },
      );
    }

    const finalized = await runFullTicketPipeline({
      ticketId: init.record.ticketId,
      sceneStyle: input.sceneStyle,
      secondShotMode: input.secondShotMode,
      customInstructions: input.customInstructions,
      forceRegenerate: input.forceRegenerate,
      providerOverride: input.providerOverride,
    });

    return NextResponse.json({
      skippedDuplicate: false,
      record: finalized,
    });
  } catch (err) {
    return jsonError(err);
  }
}
