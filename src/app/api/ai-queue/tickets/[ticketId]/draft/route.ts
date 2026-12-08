import { NextResponse } from "next/server";
import { z } from "zod";
import { generateProductDraftStep } from "@/lib/ai-queue/steps.server";
import { jsonError, requireStaff } from "@/lib/supabase/auth";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ ticketId: string }> },
) {
  try {
    await requireStaff(request);
    const { ticketId } = await context.params;
    const raw = await request.json().catch(() => ({}));
    const body = z
      .object({ providerOverride: z.enum(["gemini", "mock"]).optional() })
      .parse(raw ?? {});

    const record = await generateProductDraftStep({
      ticketId: decodeURIComponent(ticketId),
      providerOverride: body.providerOverride,
    });
    return NextResponse.json({ record });
  } catch (err) {
    return jsonError(err);
  }
}
