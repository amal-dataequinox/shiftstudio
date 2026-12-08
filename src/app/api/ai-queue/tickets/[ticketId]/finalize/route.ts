import { NextResponse } from "next/server";
import { finalizeTicketStep } from "@/lib/ai-queue/steps.server";
import { jsonError, requireStaff } from "@/lib/supabase/auth";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ ticketId: string }> },
) {
  try {
    await requireStaff(request);
    const { ticketId } = await context.params;
    const record = await finalizeTicketStep({
      ticketId: decodeURIComponent(ticketId),
    });
    return NextResponse.json({ record });
  } catch (err) {
    return jsonError(err);
  }
}
