import { NextResponse } from "next/server";
import { initDeqxTicketStep } from "@/lib/ai-queue/steps.server";
import { InitDeqxTicketInputSchema } from "@/lib/ai-queue/types";
import { jsonError, requireStaff } from "@/lib/supabase/auth";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    await requireStaff(request);
    const body = await request.json();
    const input = InitDeqxTicketInputSchema.parse(body);

    const res = await initDeqxTicketStep({
      ticketRef: input.ticketRef,
      sceneStyle: input.sceneStyle,
      backdropPreset: input.backdropPreset,
      secondShotMode: input.secondShotMode,
      customInstructions: input.customInstructions,
      postDeqxInternalNote: input.postDeqxInternalNote,
      forceReimport: input.forceReimport,
      sourceType: "deqx",
    });
    return NextResponse.json(res);
  } catch (err) {
    return jsonError(err);
  }
}
