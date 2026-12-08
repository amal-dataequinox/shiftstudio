import { NextResponse } from "next/server";
import {
  listPublishedProducts,
  listStorefrontSyncByProductId,
} from "@/lib/ai-queue/store.server";
import { getResolvedStudioRuntime } from "@/lib/settings.server";
import { jsonError, requireStaff } from "@/lib/supabase/auth";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    await requireStaff(request);
    const { searchParams } = new URL(request.url);
    const q = searchParams.get("q") || undefined;
    const rawActive = searchParams.get("active");
    const active =
      rawActive === "live" || rawActive === "draft" ? rawActive : "all";
    const [rawItems, syncMap, runtime] = await Promise.all([
      listPublishedProducts({ q, active }),
      listStorefrontSyncByProductId().catch(() => new Map()),
      getResolvedStudioRuntime(),
    ]);
    const items = rawItems.map((item) => {
      const link = syncMap.get(item.id);
      return {
        ...item,
        source_ticket_id: link?.ticketId ?? item.source_ticket_id ?? null,
        storefront_sync: link?.storefrontSync ?? item.storefront_sync ?? null,
      };
    });
    return NextResponse.json({
      items,
      cdnBaseUrl: runtime.config.cdnBaseUrl,
      storefrontUrl: runtime.config.storefrontUrl,
      storefrontSyncMode: runtime.config.storefrontSyncMode,
    });
  } catch (err) {
    return jsonError(err);
  }
}
