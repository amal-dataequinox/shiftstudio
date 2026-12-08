import { NextResponse } from "next/server";
import { z } from "zod";
import {
  deletePublishedProduct,
  getPendingProductByPublishedProductId,
  patchPendingProductFields,
  togglePublishedProductActive,
} from "@/lib/ai-queue/store.server";
import { syncProductStatusToShiftNStyle } from "@/lib/ai-queue/storefront-sync.server";
import type { StorefrontSyncMeta } from "@/lib/ai-queue/types";
import { jsonError, requireAdmin, requireStaff } from "@/lib/supabase/auth";

export const dynamic = "force-dynamic";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    await requireStaff(request);
    const { id } = await context.params;
    const body = z.object({ is_active: z.boolean() }).parse(await request.json());
    const ok = await togglePublishedProductActive(id, body.is_active);

    let storefrontSync: StorefrontSyncMeta | null = null;
    if (ok) {
      const linked = await getPendingProductByPublishedProductId(id).catch(() => null);
      if (linked?.sourcePayload?.storefrontSync?.remoteProductId) {
        storefrontSync = await syncProductStatusToShiftNStyle({
          ticketRecord: linked,
          isActive: body.is_active,
        });
        if (storefrontSync) {
          await patchPendingProductFields(linked.ticketId, (cur) => ({
            publishMode: body.is_active ? "live" : "draft",
            sourcePayload: {
              ...cur.sourcePayload,
              storefrontSync,
            },
          })).catch(() => undefined);
        }
      }
    }

    return NextResponse.json({ ok, storefrontSync });
  } catch (err) {
    return jsonError(err);
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    await requireAdmin(request);
    const { id } = await context.params;
    const { searchParams } = new URL(request.url);
    const syncDeactivate = searchParams.get("syncDeactivate") !== "false";

    const linked = await getPendingProductByPublishedProductId(id).catch(() => null);
    let storefrontSync: StorefrontSyncMeta | null = null;
    if (syncDeactivate && linked?.sourcePayload?.storefrontSync?.remoteProductId) {
      storefrontSync = await syncProductStatusToShiftNStyle({
        ticketRecord: linked,
        isActive: false,
        deactivateOnly: true,
      });
      if (storefrontSync) {
        await patchPendingProductFields(linked.ticketId, (cur) => ({
          sourcePayload: {
            ...cur.sourcePayload,
            storefrontSync,
          },
        })).catch(() => undefined);
      }
    }

    const ok = await deletePublishedProduct(id);
    return NextResponse.json({ ok, storefrontSync });
  } catch (err) {
    return jsonError(err);
  }
}
