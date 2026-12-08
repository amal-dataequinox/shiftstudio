import { after, NextResponse } from "next/server";
import {
  computeIngestProgress,
  dispatchIngestTicket,
} from "@/lib/ai-queue/dispatcher.server";
import {
  getPendingProductByTicketId,
  patchPendingProductFields,
} from "@/lib/ai-queue/store.server";
import { IngestRetryBodySchema } from "@/lib/ai-queue/types";
import {
  jsonError,
  requireApiKeyOrStaff,
  requireApiKeyScopes,
} from "@/lib/supabase/auth";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function getRequestOrigin(request: Request): string {
  const proto =
    request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() ||
    (() => {
      try {
        return new URL(request.url).protocol.replace(":", "");
      } catch {
        return "http";
      }
    })();
  const host =
    request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ||
    request.headers.get("host")?.trim() ||
    (() => {
      try {
        return new URL(request.url).host;
      } catch {
        return "localhost:3000";
      }
    })();
  return `${proto}://${host}`;
}

/**
 * POST /api/v1/ingest/tickets/[ticketId]/retry
 * Re-queues a queued, failed, or stuck ticket for asynchronous Step 2 AI processing
 * without requiring DEQX to re-upload the raw images.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ ticketId: string }> },
) {
  try {
    const auth = await requireApiKeyOrStaff(request, "ingest:write");
    const { ticketId } = await context.params;
    const clean = decodeURIComponent(ticketId).trim();
    const rawBody = await request.json().catch(() => ({}));
    const input = IngestRetryBodySchema.parse(rawBody ?? {});

    if (
      auth.via === "api_key" &&
      input.autoPublish &&
      input.autoPublish !== "none"
    ) {
      await requireApiKeyScopes(request, ["ingest:write", "catalog:publish"]);
    }

    const existing = await getPendingProductByTicketId(clean);
    if (!existing) {
      return NextResponse.json(
        { error: `Ticket "${clean}" not found.` },
        { status: 404 },
      );
    }
    if (existing.status === "APPROVED") {
      return NextResponse.json(
        { error: `Ticket "${existing.ticketId}" is already published (APPROVED).` },
        { status: 409 },
      );
    }

    const nowIso = new Date().toISOString();
    const reset = await patchPendingProductFields(existing.ticketId, (cur) => {
      const prevIngest = cur.sourcePayload.ingest;
      const nextPairs = input.forceRegenerate
        ? cur.comparisonPairs.map((p) =>
            p.index === 0 || p.index === 1
              ? {
                  ...p,
                  aiUrl: null,
                  status: "pending" as const,
                  validation: null,
                  errorMessage: null,
                  generatedAt: null,
                }
              : p,
          )
        : cur.comparisonPairs;

      return {
        status: "QUEUED",
        lastError: null,
        errorDetails: input.forceRegenerate ? null : cur.errorDetails,
        comparisonPairs: nextPairs,
        aiGeneratedUrls: input.forceRegenerate ? [null, null] : cur.aiGeneratedUrls,
        retryCount: cur.retryCount + 1,
        sourcePayload: {
          ...cur.sourcePayload,
          ingest: {
            channel: prevIngest?.channel ?? "deqx_push_api",
            uploadMode: prevIngest?.uploadMode ?? "url_direct",
            idempotencyKey: prevIngest?.idempotencyKey ?? null,
            callbackUrl: prevIngest?.callbackUrl ?? null,
            autoPublish: input.autoPublish ?? prevIngest?.autoPublish ?? "none",
            autoPublishReason: null,
            providerOverride:
              input.providerOverride ?? prevIngest?.providerOverride ?? null,
            currentStep: "queued",
            runNonce: null,
            queuedAt: nowIso,
            startedAt: null,
            heartbeatAt: null,
            completedAt: null,
            autoRetryCount: 0,
            externalMetadata: prevIngest?.externalMetadata ?? null,
          },
        },
      };
    });

    const dispatched = await dispatchIngestTicket({
      ticketId: reset.ticketId,
      requestOrigin: getRequestOrigin(request),
      scheduleAfter: (fn) => after(fn),
    });

    const encoded = encodeURIComponent(reset.ticketId);
    return NextResponse.json(
      {
        accepted: true,
        ticketId: reset.ticketId,
        status: reset.status,
        dispatched: dispatched.dispatched,
        dispatchMode: dispatched.mode,
        progress: computeIngestProgress(reset),
        statusUrl: `/api/v1/ingest/tickets/${encoded}`,
        reviewUrl: `/admin/ai-queue?ticket=${encoded}`,
        record: reset,
      },
      { status: 202 },
    );
  } catch (err) {
    return jsonError(err);
  }
}
