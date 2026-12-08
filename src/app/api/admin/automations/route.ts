import { NextResponse } from "next/server";
import {
  computeNextScheduledRuns,
  isBatchCurrentlyRunning,
  listBatchRuns,
} from "@/lib/ai-queue/batch.server";
import { getIngestWorkerStats } from "@/lib/ai-queue/dispatcher.server";
import { getResolvedStudioRuntime } from "@/lib/settings.server";
import { jsonError, requireStaff } from "@/lib/supabase/auth";
import { listWebhookDeliveries } from "@/lib/webhooks.server";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    await requireStaff(request);
    const [runtime, batchRuns, deliveries, ingestWorker] = await Promise.all([
      getResolvedStudioRuntime(),
      listBatchRuns(30),
      listWebhookDeliveries(40),
      getIngestWorkerStats(),
    ]);

    return NextResponse.json({
      ingestWorker,
      scheduler: {
        enabled: runtime.config.batchEnabled,
        running: isBatchCurrentlyRunning(),
        timezone: runtime.config.batchTimezone,
        times: runtime.config.batchTimes,
        maxTicketsPerRun: runtime.config.batchMaxTicketsPerRun,
        sceneStyle: runtime.config.batchSceneStyle,
        backdropPreset: runtime.config.defaultBackdropPreset,
        secondShotMode: runtime.config.batchSecondShotMode,
        postDeqxNote: runtime.config.batchPostDeqxNote,
        customInstructions: runtime.config.batchCustomInstructions,
        deqxConfigured: Boolean(
          runtime.secrets.deqxUserToken || runtime.secrets.deqxApiToken,
        ),
        cronSecretConfigured: Boolean(runtime.secrets.cronSecret),
        nextRuns: computeNextScheduledRuns(
          runtime.config.batchTimes,
          runtime.config.batchTimezone,
        ),
      },
      outboundWebhook: {
        enabled: runtime.config.outboundWebhookEnabled,
        url: runtime.config.outboundWebhookUrl,
        events: runtime.config.outboundWebhookEvents,
        secretConfigured: Boolean(runtime.secrets.outboundWebhookSecret),
      },
      batchRuns,
      deliveries,
    });
  } catch (err) {
    return jsonError(err);
  }
}
