import { NextResponse } from "next/server";
import { listPublishedProducts } from "@/lib/ai-queue/store.server";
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
    const [items, runtime] = await Promise.all([
      listPublishedProducts({ q, active }),
      getResolvedStudioRuntime(),
    ]);
    return NextResponse.json({
      items,
      cdnBaseUrl: runtime.config.cdnBaseUrl,
      storefrontUrl: runtime.config.storefrontUrl,
    });
  } catch (err) {
    return jsonError(err);
  }
}
