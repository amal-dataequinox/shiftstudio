import { NextResponse } from "next/server";
import { pullShiftNStyleTaxonomy } from "@/lib/ai-queue/storefront-sync.server";
import { getResolvedStudioRuntime } from "@/lib/settings.server";
import { jsonError, requireAdmin } from "@/lib/supabase/auth";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/shiftnstyle/taxonomy-sync
 * Pulls live active categories & collections from ShiftNStyle and mirrors them by slug into ShiftStudio.
 */
export async function POST(request: Request) {
  try {
    await requireAdmin(request);
    const runtime = await getResolvedStudioRuntime();
    const res = await pullShiftNStyleTaxonomy(runtime);
    return NextResponse.json({
      ...res,
      message: `Synced ${res.categoriesSynced} categories and ${res.collectionsSynced} collections from ShiftNStyle.`,
    });
  } catch (err) {
    return jsonError(err);
  }
}
