import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export type DbBackendKind = "supabase" | "local";

export function getSupabaseUrl(): string | undefined {
  return (
    process.env.SUPABASE_URL?.trim() ||
    process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() ||
    undefined
  );
}

export function getSupabaseAnonKey(): string | undefined {
  return (
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() ||
    process.env.SUPABASE_ANON_KEY?.trim() ||
    undefined
  );
}

export function getSupabaseServiceKey(): string | undefined {
  return process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() || undefined;
}

export function isGenuineServiceRoleKey(key?: string | null): boolean {
  const clean = key?.trim();
  if (!clean) return false;
  if (clean.startsWith("sb_secret_")) return true;
  const parts = clean.split(".");
  if (parts.length !== 3) return false;
  try {
    const payload = JSON.parse(
      Buffer.from(parts[1], "base64url").toString("utf8"),
    ) as { role?: string };
    return payload.role === "service_role";
  } catch {
    return false;
  }
}

export function detectDbBackend(): DbBackendKind {
  const mode = process.env.STORAGE_MODE?.trim().toLowerCase() || "auto";
  const url = getSupabaseUrl();
  const serviceKey = getSupabaseServiceKey();

  if (mode === "local") return "local";
  if (mode === "supabase") {
    if (!url || !serviceKey) {
      throw new Error(
        "STORAGE_MODE=supabase requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.",
      );
    }
    return "supabase";
  }

  if (url && serviceKey && isGenuineServiceRoleKey(serviceKey)) {
    return "supabase";
  }
  return "local";
}

let cachedAdmin: SupabaseClient | null = null;

export function getSupabaseAdminClient(): SupabaseClient | null {
  if (detectDbBackend() !== "supabase") return null;
  const url = getSupabaseUrl();
  const serviceKey = getSupabaseServiceKey();
  if (!url || !serviceKey) return null;
  if (!cachedAdmin) {
    cachedAdmin = createClient(url, serviceKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    });
  }
  return cachedAdmin;
}

export async function getSupabaseSessionClient(): Promise<SupabaseClient | null> {
  const url = getSupabaseUrl();
  const anonKey = getSupabaseAnonKey();
  if (!url || !anonKey) return null;

  const { cookies } = await import("next/headers");
  const cookieStore = await cookies();
  return createServerClient(url, anonKey, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(
        cookiesToSet: Array<{ name: string; value: string; options: CookieOptions }>,
      ) {
        try {
          for (const { name, value, options } of cookiesToSet) {
            cookieStore.set(name, value, options);
          }
        } catch {
          // Server component read-only context
        }
      },
    },
  });
}

export function isSupabaseTableMissing(
  err: { code?: string; message?: string } | null | undefined,
  tableName: string,
): boolean {
  if (!err) return false;
  return (
    err.code === "42P01" ||
    err.code === "PGRST205" ||
    new RegExp(
      `relation ["']?(?:public\\.)?${tableName}["']? does not exist|could not find the table`,
      "i",
    ).test(err.message ?? "")
  );
}
