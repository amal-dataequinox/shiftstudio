import { NextResponse } from "next/server";
import { getResolvedStudioRuntime } from "@/lib/settings.server";
import { jsonError, resolveOptionalSession } from "@/lib/supabase/auth";
import {
  detectDbBackend,
  getSupabaseAdminClient,
  getSupabaseSessionClient,
} from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const [ctx, runtime] = await Promise.all([
      resolveOptionalSession(request),
      getResolvedStudioRuntime(),
    ]);
    return NextResponse.json({
      authenticated: Boolean(ctx),
      userId: ctx?.userId ?? null,
      email: ctx?.email ?? null,
      role: ctx?.role ?? null,
      isAdmin: ctx?.isAdmin ?? false,
      isStaff: ctx?.isStaff ?? false,
      isDevPreview: ctx?.isDevPreview ?? false,
      dbBackend: detectDbBackend(),
      supabaseAuthConfigured: Boolean(
        process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() &&
          process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim(),
      ),
      appName: runtime.config.appName,
      storeName: runtime.config.storeName,
      storefrontUrl: runtime.config.storefrontUrl,
    });
  } catch (err) {
    return jsonError(err);
  }
}

/**
 * Bootstrap endpoint: allows the very first signed-in Supabase user to claim `admin` role
 * if and only if zero rows with role='admin' exist yet.
 */
export async function POST() {
  try {
    const admin = getSupabaseAdminClient();
    const sessionClient = await getSupabaseSessionClient();
    if (!admin || !sessionClient) {
      return NextResponse.json(
        { error: "Supabase Auth is not configured (running in local mode)." },
        { status: 400 },
      );
    }
    const { data: userRes } = await sessionClient.auth.getUser();
    const user = userRes.user;
    if (!user?.id) {
      return NextResponse.json({ error: "Please sign in first." }, { status: 401 });
    }
    const { count, error: countErr } = await admin
      .from("user_roles")
      .select("id", { count: "exact", head: true })
      .eq("role", "admin");
    if (countErr) {
      throw new Error(countErr.message);
    }
    if ((count ?? 0) > 0) {
      return NextResponse.json(
        { error: "An admin already exists. Ask an existing admin to grant you access." },
        { status: 403 },
      );
    }
    const { error: insErr } = await admin
      .from("user_roles")
      .upsert(
        { user_id: user.id, role: "admin" },
        { onConflict: "user_id,role", ignoreDuplicates: true },
      );
    if (insErr) throw new Error(insErr.message);
    return NextResponse.json({ ok: true, role: "admin" });
  } catch (err) {
    return jsonError(err);
  }
}
