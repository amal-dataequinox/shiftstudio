import { NextResponse } from "next/server";
import { computeNextScheduledRuns } from "@/lib/ai-queue/batch.server";
import { checkDeqxWorkspace } from "@/lib/ai-queue/deqx.server";
import { checkPendingProductsMigration } from "@/lib/ai-queue/store.server";
import type { AiQueueDiagnostics } from "@/lib/ai-queue/types";
import { getResolvedStudioRuntime } from "@/lib/settings.server";
import { detectActiveMediaBackend } from "@/lib/storage/media";
import { jsonError, requireStaff } from "@/lib/supabase/auth";
import { detectDbBackend } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const auth = await requireStaff(request);
    const runtime = await getResolvedStudioRuntime();
    const [migration, deqx] = await Promise.all([
      checkPendingProductsMigration(),
      checkDeqxWorkspace(runtime),
    ]);

    const payload: AiQueueDiagnostics = {
      storeName: runtime.config.storeName,
      brandName: runtime.config.brandName,
      storefrontUrl: runtime.config.storefrontUrl,
      cdnBaseUrl: runtime.config.cdnBaseUrl,
      dbBackend: detectDbBackend(),
      mediaBackend: detectActiveMediaBackend(runtime),
      migrationReady: migration.ready,
      migrationError: migration.error,
      aiProvider: runtime.config.aiProvider,
      geminiConfigured: Boolean(runtime.secrets.geminiApiKey),
      geminiImageModel: runtime.config.geminiImageModel,
      geminiImageModelPro: runtime.config.geminiImageModelPro,
      geminiValidatorModel: runtime.config.geminiValidatorModel,
      openaiConfigured: Boolean(runtime.secrets.openaiApiKey),
      openaiImageModel: runtime.config.openaiImageModel,
      openaiImageModelPro: runtime.config.openaiImageModelPro,
      openaiImageQuality: runtime.config.openaiImageQuality,
      openaiVisionModel: runtime.config.openaiVisionModel,
      aiVisionProvider: runtime.config.aiVisionProvider,
      deqxConfigured: deqx.configured,
      deqxTokenSource: deqx.tokenSource,
      deqxWorkspaceId: deqx.workspaceId,
      deqxWorkspaceName: deqx.workspaceName,
      deqxError: deqx.error,
      tokenExpiryWarning: deqx.tokenExpiryWarning,
      batchEnabled: runtime.config.batchEnabled,
      batchTimezone: runtime.config.batchTimezone,
      batchTimes: runtime.config.batchTimes,
      nextScheduledRuns: computeNextScheduledRuns(
        runtime.config.batchTimes,
        runtime.config.batchTimezone,
      ),
      outboundWebhookEnabled: runtime.config.outboundWebhookEnabled,
      devPreviewMode: auth.isDevPreview,
    };

    return NextResponse.json(payload);
  } catch (err) {
    return jsonError(err);
  }
}
