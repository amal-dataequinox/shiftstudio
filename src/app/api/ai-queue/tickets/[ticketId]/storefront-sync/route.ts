import { NextResponse } from "next/server";
import { z } from "zod";
import { buildPublishedPayloadForTicketRecord } from "@/lib/ai-queue/publisher.server";
import {
  getPendingProductByTicketId,
  patchPendingProductFields,
} from "@/lib/ai-queue/store.server";
import { syncProductToShiftNStyle } from "@/lib/ai-queue/storefront-sync.server";
import { getResolvedStudioRuntime } from "@/lib/settings.server";
import { jsonError, requireApiKeyOrStaff } from "@/lib/supabase/auth";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const BodySchema = z
  .object({
    forceOverwriteStock: z.boolean().optional().default(false),
  })
  .optional();

/**
 * POST /api/ai-queue/tickets/[ticketId]/storefront-sync
 * Manually pushes, retries, or re-syncs an already APPROVED ticket directly to ShiftNStyle.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ ticketId: string }> },
) {
  try {
    await requireApiKeyOrStaff(request, "catalog:publish");
    const { ticketId } = await context.params;
    const clean = decodeURIComponent(ticketId).trim();
    if (!clean) {
      return NextResponse.json({ error: "Missing ticketId." }, { status: 400 });
    }

    const rawBody = await request.json().catch(() => ({}));
    const input = BodySchema.parse(rawBody ?? {}) ?? { forceOverwriteStock: false };

    const [record, runtime] = await Promise.all([
      getPendingProductByTicketId(clean),
      getResolvedStudioRuntime(),
    ]);
    if (!record) {
      return NextResponse.json(
        { error: `Ticket "${clean}" not found.` },
        { status: 404 },
      );
    }
    if (record.status !== "APPROVED" || !record.publishedProductId || !record.productDraft) {
      return NextResponse.json(
        {
          error: `Ticket "${record.ticketId}" must be approved & published in ShiftStudio first (status: ${record.status}).`,
        },
        { status: 409 },
      );
    }
    if (runtime.config.storefrontSyncMode === "disabled") {
      return NextResponse.json(
        {
          error:
            "ShiftNStyle Storefront Sync is disabled. Configure it under API Keys & Settings → Webhooks & API Keys first.",
        },
        { status: 400 },
      );
    }

    const { payload, mode } = await buildPublishedPayloadForTicketRecord(record, runtime);
    const syncMeta = await syncProductToShiftNStyle({
      record,
      webhookPayload: payload,
      mode,
      runtime,
      forceOverwriteStock: input.forceOverwriteStock,
      isManualTrigger: true,
    });

    const updatedRecord = syncMeta
      ? await patchPendingProductFields(record.ticketId, (cur) => ({
          sourcePayload: {
            ...cur.sourcePayload,
            storefrontSync: syncMeta,
          },
        }))
      : record;

    return NextResponse.json({
      ok: syncMeta?.status === "synced",
      ticketId: record.ticketId,
      storefrontSync: syncMeta,
      record: updatedRecord,
    });
  } catch (err) {
    return jsonError(err);
  }
}
