import { NextResponse } from "next/server";
import { z } from "zod";
import {
  isBatchCurrentlyRunning,
  runDeqxNewBatch,
} from "@/lib/ai-queue/batch.server";
import {
  BACKDROP_PRESET_IDS,
  SCENE_STYLES,
  SECOND_SHOT_MODES,
} from "@/lib/ai-queue/types";
import { getResolvedStudioRuntime } from "@/lib/settings.server";
import { jsonError, requireApiKeyOrStaff } from "@/lib/supabase/auth";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const RunBatchBodySchema = z.object({
  dryRun: z.boolean().optional().default(false),
  maxTickets: z.number().int().min(1).max(50).optional(),
  sceneStyle: z.enum(SCENE_STYLES).optional(),
  backdropPreset: z.enum(BACKDROP_PRESET_IDS).optional(),
  secondShotMode: z.enum(SECOND_SHOT_MODES).optional(),
  postDeqxInternalNote: z.boolean().optional(),
  customInstructions: z.string().max(1000).optional(),
});

/**
 * Optional fallback cron: `GET /api/cron/deqx-batch` skips automatically when `batchEnabled` is false
 * (default in real-time DEQX Push API mode), unless `?force=true` is passed.
 */
export async function GET(request: Request) {
  try {
    const auth = await requireApiKeyOrStaff(request, "cron:batch");
    const { searchParams } = new URL(request.url);
    const dryRun = searchParams.get("dryRun") === "true";
    const force = searchParams.get("force") === "true";
    if (auth.via === "api_key" && !force && !dryRun) {
      const runtime = await getResolvedStudioRuntime();
      if (!runtime.config.batchEnabled) {
        return NextResponse.json({
          skipped: true,
          reason:
            "Twice-daily DEQX batch scheduler is paused (using real-time Push API). Pass ?force=true or enable fallback batch in /admin/automations.",
        });
      }
    }
    if (isBatchCurrentlyRunning()) {
      return NextResponse.json(
        { error: "A DEQX batch run is already executing." },
        { status: 409 },
      );
    }
    const run = await runDeqxNewBatch({
      triggerType: auth.via === "api_key" ? "cron" : "manual",
      dryRun,
    });
    return NextResponse.json({ run });
  } catch (err) {
    return jsonError(err);
  }
}

/**
 * Supports manual admin "Run Batch Now", dry-run preview, or external cron POST calls.
 */
export async function POST(request: Request) {
  try {
    const auth = await requireApiKeyOrStaff(request, "cron:batch");
    if (isBatchCurrentlyRunning()) {
      return NextResponse.json(
        { error: "A DEQX batch run is already executing." },
        { status: 409 },
      );
    }
    const raw = await request.json().catch(() => ({}));
    const body = RunBatchBodySchema.parse(raw ?? {});
    const run = await runDeqxNewBatch({
      triggerType: auth.via === "api_key" ? "cron" : "manual",
      dryRun: body.dryRun,
      maxTickets: body.maxTickets,
      sceneStyle: body.sceneStyle,
      backdropPreset: body.backdropPreset,
      secondShotMode: body.secondShotMode,
      postDeqxInternalNote: body.postDeqxInternalNote,
      customInstructions: body.customInstructions,
    });
    return NextResponse.json({ run });
  } catch (err) {
    return jsonError(err);
  }
}
