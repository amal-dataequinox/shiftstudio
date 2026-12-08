import { NextResponse } from "next/server";
import { generateSingleShotStep } from "@/lib/ai-queue/steps.server";
import { GenerateShotInputSchema } from "@/lib/ai-queue/types";
import { jsonError, requireStaff } from "@/lib/supabase/auth";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(
  request: Request,
  context: { params: Promise<{ ticketId: string }> },
) {
  try {
    await requireStaff(request);
    const { ticketId } = await context.params;
    const body = await request.json();
    const input = GenerateShotInputSchema.parse(body);

    const res = await generateSingleShotStep({
      ticketId: decodeURIComponent(ticketId),
      shotIndex: input.shotIndex,
      sceneStyleOverride: input.sceneStyle,
      backdropPresetOverride: input.backdropPreset,
      secondShotModeOverride: input.secondShotMode,
      customInstructionsOverride: input.customInstructions,
      forceRegenerate: input.forceRegenerate,
      providerOverride: input.providerOverride,
    });
    return NextResponse.json(res);
  } catch (err) {
    return jsonError(err);
  }
}
