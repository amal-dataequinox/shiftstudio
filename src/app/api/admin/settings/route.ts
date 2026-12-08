import { NextResponse } from "next/server";
import {
  getDeqxConfigFromRuntime,
  inspectDeqxTokenExpiryWarning,
} from "@/lib/ai-queue/deqx.server";
import {
  getPublicStudioSettings,
  getResolvedStudioRuntime,
  saveStudioSettings,
  UpdateStudioSettingsSchema,
} from "@/lib/settings.server";
import { detectActiveMediaBackend } from "@/lib/storage/media";
import { jsonError, requireAdmin } from "@/lib/supabase/auth";
import { detectDbBackend } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    await requireAdmin(request);
    const [settings, runtime] = await Promise.all([
      getPublicStudioSettings(),
      getResolvedStudioRuntime(),
    ]);
    return NextResponse.json({
      ...settings,
      dbBackend: detectDbBackend(),
      mediaBackend: detectActiveMediaBackend(runtime),
      tokenExpiryWarning: inspectDeqxTokenExpiryWarning(
        getDeqxConfigFromRuntime(runtime),
      ),
    });
  } catch (err) {
    return jsonError(err);
  }
}

export async function PATCH(request: Request) {
  try {
    const auth = await requireAdmin(request);
    const body = await request.json();
    const parsed = UpdateStudioSettingsSchema.parse(body);
    const updated = await saveStudioSettings(parsed, auth.userId);
    const runtime = await getResolvedStudioRuntime();
    return NextResponse.json({
      ...updated,
      dbBackend: detectDbBackend(),
      mediaBackend: detectActiveMediaBackend(runtime),
      tokenExpiryWarning: inspectDeqxTokenExpiryWarning(
        getDeqxConfigFromRuntime(runtime),
      ),
    });
  } catch (err) {
    return jsonError(err);
  }
}
