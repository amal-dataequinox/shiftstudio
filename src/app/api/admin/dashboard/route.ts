import { NextResponse } from "next/server";
import {
  computeNextScheduledRuns,
  isBatchCurrentlyRunning,
  listBatchRuns,
} from "@/lib/ai-queue/batch.server";
import { inspectDeqxTokenExpiryWarning, getDeqxConfigFromRuntime } from "@/lib/ai-queue/deqx.server";
import {
  computeQueueCounts,
  getAllPendingProductsForMetrics,
  listPublishedProducts,
} from "@/lib/ai-queue/store.server";
import { getResolvedStudioRuntime } from "@/lib/settings.server";
import { detectActiveMediaBackend } from "@/lib/storage/media";
import { jsonError, requireStaff } from "@/lib/supabase/auth";
import { detectDbBackend } from "@/lib/supabase/server";
import { listWebhookDeliveries } from "@/lib/webhooks.server";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    await requireStaff(request);
    const [runtime, allTickets, products, batchRuns, deliveries] = await Promise.all([
      getResolvedStudioRuntime(),
      getAllPendingProductsForMetrics(),
      listPublishedProducts(),
      listBatchRuns(8),
      listWebhookDeliveries(8),
    ]);

    const counts = computeQueueCounts(allTickets);

    // Average QA score across generated tickets
    const qaScores = allTickets
      .map((t) => t.aiValidationSummary?.averageScore)
      .filter((s): s is number => typeof s === "number");
    const avgQaScore =
      qaScores.length > 0
        ? Math.round(qaScores.reduce((a, b) => a + b, 0) / qaScores.length)
        : null;

    // Source breakdown
    const bySource = { deqx: 0, manual: 0, webhook: 0, batch_cron: 0 };
    for (const t of allTickets) {
      if (t.sourceType in bySource) {
        bySource[t.sourceType] += 1;
      }
    }

    // 14-day daily activity chart series
    const days = 14;
    const dailyMap = new Map<
      string,
      { date: string; label: string; processed: number; published: number; errors: number }
    >();
    for (let i = days - 1; i >= 0; i -= 1) {
      const d = new Date(Date.now() - i * 86_400_000);
      const iso = d.toISOString().slice(0, 10);
      const label = d.toLocaleDateString("en-IN", { day: "2-digit", month: "short" });
      dailyMap.set(iso, { date: iso, label, processed: 0, published: 0, errors: 0 });
    }
    for (const t of allTickets) {
      const cDay = t.createdAt.slice(0, 10);
      const bucket = dailyMap.get(cDay);
      if (bucket) {
        bucket.processed += 1;
        if (t.status === "ERROR_AI_GENERATION") bucket.errors += 1;
      }
      if (t.publishedAt) {
        const pBucket = dailyMap.get(t.publishedAt.slice(0, 10));
        if (pBucket) pBucket.published += 1;
      }
    }

    const deqxCfg = getDeqxConfigFromRuntime(runtime);

    return NextResponse.json({
      storeName: runtime.config.storeName,
      brandName: runtime.config.brandName,
      aiProvider: runtime.config.aiProvider,
      dbBackend: detectDbBackend(),
      mediaBackend: detectActiveMediaBackend(runtime),
      cdnBaseUrl: runtime.config.cdnBaseUrl,
      counts,
      avgQaScore,
      qaSampleSize: qaScores.length,
      publishedTotal: products.length,
      publishedLive: products.filter((p) => p.is_active).length,
      publishedDraft: products.filter((p) => !p.is_active).length,
      bySource,
      series: Array.from(dailyMap.values()),
      recentTickets: allTickets.slice(0, 8),
      recentBatchRuns: batchRuns.slice(0, 5),
      recentWebhooks: deliveries.slice(0, 5),
      scheduler: {
        enabled: runtime.config.batchEnabled,
        running: isBatchCurrentlyRunning(),
        timezone: runtime.config.batchTimezone,
        times: runtime.config.batchTimes,
        maxTicketsPerRun: runtime.config.batchMaxTicketsPerRun,
        nextRuns: computeNextScheduledRuns(
          runtime.config.batchTimes,
          runtime.config.batchTimezone,
        ),
        lastRun: batchRuns[0] ?? null,
      },
      warnings: {
        missingGemini:
          runtime.config.aiProvider === "gemini" && !runtime.secrets.geminiApiKey,
        missingOpenAi:
          runtime.config.aiProvider === "openai" && !runtime.secrets.openaiApiKey,
        missingDeqx: !deqxCfg,
        tokenExpiry: inspectDeqxTokenExpiryWarning(deqxCfg),
      },
    });
  } catch (err) {
    return jsonError(err);
  }
}
