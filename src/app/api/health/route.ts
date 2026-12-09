import { NextResponse } from "next/server";
import { computeNextScheduledRuns, isBatchCurrentlyRunning } from "@/lib/ai-queue/batch.server";
import { getResolvedStudioRuntime } from "@/lib/settings.server";
import { detectActiveMediaBackend } from "@/lib/storage/media";
import { detectDbBackend } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export async function GET() {
  const runtime = await getResolvedStudioRuntime();
  return NextResponse.json({
    ok: true,
    app: runtime.config.appName,
    store: runtime.config.storeName,
    dbBackend: detectDbBackend(),
    mediaBackend: detectActiveMediaBackend(runtime),
    aiProvider: runtime.config.aiProvider,
    geminiConfigured: Boolean(runtime.secrets.geminiApiKey),
    openaiConfigured: Boolean(runtime.secrets.openaiApiKey),
    aiVisionProvider: runtime.config.aiVisionProvider,
    deqxConfigured: Boolean(
      runtime.secrets.deqxUserToken || runtime.secrets.deqxApiToken,
    ),
    batchEnabled: runtime.config.batchEnabled,
    batchRunning: isBatchCurrentlyRunning(),
    nextScheduledRuns: computeNextScheduledRuns(
      runtime.config.batchTimes,
      runtime.config.batchTimezone,
    ),
    timestamp: new Date().toISOString(),
  });
}
