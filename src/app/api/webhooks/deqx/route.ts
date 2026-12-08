import { after, NextResponse } from "next/server";
import { z } from "zod";
import { isNewTicketStatus } from "@/lib/ai-queue/deqx.server";
import {
  computeIngestProgress,
  dispatchIngestTicket,
} from "@/lib/ai-queue/dispatcher.server";
import {
  initDeqxTicketStep,
  runFullTicketPipeline,
} from "@/lib/ai-queue/steps.server";
import { patchPendingProductFields } from "@/lib/ai-queue/store.server";
import {
  BACKDROP_PRESET_IDS,
  SCENE_STYLES,
  SECOND_SHOT_MODES,
} from "@/lib/ai-queue/types";
import { getResolvedStudioRuntime } from "@/lib/settings.server";
import { jsonError, requireApiKeyOnly } from "@/lib/supabase/auth";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const DeqxWebhookSchema = z.object({
  ticketRef: z.string().trim().optional(),
  ticket_number: z.string().trim().optional(),
  ticket_id: z.string().trim().optional(),
  id: z.string().trim().optional(),
  status: z.string().trim().optional(),
  data: z
    .object({
      id: z.string().trim().optional(),
      ticket_number: z.string().trim().optional(),
      status: z.string().trim().optional(),
    })
    .optional(),
  sceneStyle: z.enum(SCENE_STYLES).optional(),
  backdropPreset: z.enum(BACKDROP_PRESET_IDS).optional(),
  secondShotMode: z.enum(SECOND_SHOT_MODES).optional(),
  customInstructions: z.string().trim().max(1000).optional(),
  postDeqxInternalNote: z.boolean().optional(),
  forceReimport: z.boolean().optional().default(false),
  runPipeline: z.boolean().optional().default(true),
  async: z.boolean().optional().default(false),
});

/**
 * Inbound webhook for DEQX ticket-created events (or n8n/Zapier triggers).
 * Strictly ignores non-"new" statuses and locks duplicates automatically.
 * Pass `async: true` to return `202 Accepted` immediately via the ingest dispatcher.
 */
export async function POST(request: Request) {
  try {
    await requireApiKeyOnly(request, "webhook:deqx");
    const raw = await request.json();
    const input = DeqxWebhookSchema.parse(raw);

    const declaredStatus = input.status ?? input.data?.status;
    if (declaredStatus && !isNewTicketStatus(declaredStatus)) {
      return NextResponse.json({
        ignored: true,
        reason: `Status "${declaredStatus}" ignored (only status="new" tickets are processed).`,
      });
    }

    const ticketRef =
      input.ticketRef ||
      input.ticket_number ||
      input.ticket_id ||
      input.data?.ticket_number ||
      input.data?.id ||
      input.id;

    if (!ticketRef) {
      return NextResponse.json(
        { error: "Provide ticketRef, ticket_number, or id in the webhook JSON body." },
        { status: 400 },
      );
    }

    const runtime = await getResolvedStudioRuntime();
    const sceneStyle = input.sceneStyle ?? runtime.config.batchSceneStyle;
    const backdropPreset = input.backdropPreset ?? runtime.config.defaultBackdropPreset;
    const secondShotMode = input.secondShotMode ?? runtime.config.batchSecondShotMode;
    const postNote = input.postDeqxInternalNote ?? runtime.config.autoPostDeqxNote;

    const init = await initDeqxTicketStep({
      ticketRef,
      sceneStyle,
      backdropPreset,
      secondShotMode,
      customInstructions: input.customInstructions,
      postDeqxInternalNote: postNote,
      forceReimport: input.forceReimport,
      sourceType: "webhook",
    });

    if (init.skippedDuplicate || !input.runPipeline) {
      return NextResponse.json({
        skippedDuplicate: init.skippedDuplicate,
        queuedOnly: !input.runPipeline,
        record: init.record,
      });
    }

    if (input.async) {
      const nowIso = new Date().toISOString();
      const queued = await patchPendingProductFields(init.record.ticketId, (cur) => ({
        status: "QUEUED",
        sourcePayload: {
          ...cur.sourcePayload,
          ingest: {
            channel: "deqx_webhook",
            uploadMode: "url_direct",
            idempotencyKey: null,
            callbackUrl: null,
            autoPublish: "none",
            autoPublishReason: null,
            providerOverride: null,
            currentStep: "queued",
            runNonce: null,
            queuedAt: nowIso,
            startedAt: null,
            heartbeatAt: null,
            completedAt: null,
            autoRetryCount: 0,
            externalMetadata: null,
          },
        },
      }));
      const origin = (() => {
        const proto =
          request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() ||
          (() => {
            try {
              return new URL(request.url).protocol.replace(":", "");
            } catch {
              return "https";
            }
          })();
        const host =
          request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ||
          request.headers.get("host")?.trim() ||
          (() => {
            try {
              return new URL(request.url).host;
            } catch {
              return "";
            }
          })();
        return host ? `${proto}://${host}` : undefined;
      })();
      const dispatch = await dispatchIngestTicket({
        ticketId: queued.ticketId,
        requestOrigin: origin,
        scheduleAfter: (fn) => after(fn),
      });
      const encoded = encodeURIComponent(queued.ticketId);
      return NextResponse.json(
        {
          accepted: true,
          skippedDuplicate: false,
          dispatched: dispatch.dispatched,
          dispatchMode: dispatch.mode,
          statusUrl: `/api/v1/ingest/tickets/${encoded}`,
          progress: computeIngestProgress(queued),
          record: queued,
        },
        { status: 202 },
      );
    }

    const finalized = await runFullTicketPipeline({
      ticketId: init.record.ticketId,
      sceneStyle,
      backdropPreset,
      secondShotMode,
      customInstructions: input.customInstructions,
    });

    return NextResponse.json({
      skippedDuplicate: false,
      record: finalized,
    });
  } catch (err) {
    return jsonError(err);
  }
}
