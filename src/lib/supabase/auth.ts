import { NextResponse } from "next/server";
import { verifyInboundApiKey } from "@/lib/settings.server";
import {
  detectDbBackend,
  getSupabaseAdminClient,
  getSupabaseSessionClient,
} from "./server";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export interface AuthContext {
  userId: string;
  email: string | null;
  role: "admin" | "staff" | "dev preview";
  isAdmin: boolean;
  isStaff: boolean;
  isDevPreview: boolean;
}

export class HttpAuthError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "HttpAuthError";
    this.status = status;
  }
}

export function isLocalDevAdminPreviewAllowed(request?: Request | null): boolean {
  if (process.env.NODE_ENV === "production") return false;
  // In local-JSON fallback mode (no Supabase configured yet) allow localhost automatically
  // unless explicitly disabled with LOCAL_DEV_ADMIN_PREVIEW=false
  const flag = process.env.LOCAL_DEV_ADMIN_PREVIEW?.trim().toLowerCase();
  const dbIsLocal = detectDbBackend() === "local";
  const enabled = dbIsLocal ? flag !== "false" : flag === "true";
  if (!enabled) return false;
  if (!request) return false;

  const forwardedHost = request.headers.get("x-forwarded-host")?.trim().toLowerCase();
  if (forwardedHost) {
    const first = forwardedHost.split(",")[0].trim().split(":")[0];
    if (!LOCAL_HOSTS.has(first)) return false;
  }

  const hostHeader = (
    request.headers.get("host") ||
    (() => {
      try {
        return new URL(request.url).hostname;
      } catch {
        return "";
      }
    })()
  )
    .trim()
    .toLowerCase();

  const hostname = hostHeader.startsWith("[")
    ? hostHeader.slice(0, hostHeader.indexOf("]") + 1)
    : hostHeader.split(":")[0];

  return LOCAL_HOSTS.has(hostname);
}

export function extractBearerToken(request: Request): string | null {
  const auth = request.headers.get("authorization");
  if (auth && /^bearer\s+/i.test(auth)) {
    const token = auth.replace(/^bearer\s+/i, "").trim();
    if (token) return token;
  }
  const apiKeyHeader = request.headers.get("x-api-key")?.trim();
  if (apiKeyHeader) return apiKeyHeader;
  return null;
}

export async function resolveOptionalSession(
  request: Request,
): Promise<AuthContext | null> {
  const sessionClient = await getSupabaseSessionClient();
  const adminClient = getSupabaseAdminClient();

  if (sessionClient) {
    const bearer = request.headers.get("authorization");
    let user: { id: string; email?: string | null } | null = null;
    if (bearer && /^bearer\s+/i.test(bearer)) {
      const jwt = bearer.replace(/^bearer\s+/i, "").trim();
      const { data } = await sessionClient.auth.getUser(jwt);
      user = data.user;
    } else {
      const { data } = await sessionClient.auth.getUser();
      user = data.user;
    }

    if (user?.id) {
      const roleDb = adminClient ?? sessionClient;
      const { data: roleRows } = await roleDb
        .from("user_roles")
        .select("role")
        .eq("user_id", user.id);
      const roles = new Set((roleRows ?? []).map((r: any) => String(r.role)));
      const isAdmin = roles.has("admin");
      const isStaff = isAdmin || roles.has("staff");
      if (isStaff) {
        return {
          userId: user.id,
          email: user.email ?? null,
          role: isAdmin ? "admin" : "staff",
          isAdmin,
          isStaff: true,
          isDevPreview: false,
        };
      }
      return {
        userId: user.id,
        email: user.email ?? null,
        role: "staff",
        isAdmin: false,
        isStaff: false,
        isDevPreview: false,
      };
    }
  }

  if (isLocalDevAdminPreviewAllowed(request)) {
    return {
      userId: "00000000-0000-0000-0000-000000000000",
      email: "local@shiftstudio.dev",
      role: "dev preview",
      isAdmin: true,
      isStaff: true,
      isDevPreview: true,
    };
  }

  return null;
}

export async function requireStaff(request: Request): Promise<AuthContext> {
  const ctx = await resolveOptionalSession(request);
  if (!ctx) {
    throw new HttpAuthError(
      "Unauthorized: Please sign in with a ShiftStudio admin or staff account.",
      401,
    );
  }
  if (!ctx.isStaff) {
    throw new HttpAuthError(
      "Forbidden: Admin or staff privileges are required.",
      403,
    );
  }
  return ctx;
}

export async function requireAdmin(request: Request): Promise<AuthContext> {
  const ctx = await requireStaff(request);
  if (!ctx.isAdmin) {
    throw new HttpAuthError("Forbidden: Admin role is required.", 403);
  }
  return ctx;
}

export async function requireApiKeyOrStaff(
  request: Request,
  requiredScope: string,
): Promise<{ via: "api_key" | "session"; userId: string }> {
  const token = extractBearerToken(request);
  if (token) {
    const verified = await verifyInboundApiKey(token, requiredScope);
    if (verified.valid) {
      return { via: "api_key", userId: `key:${verified.keyId ?? verified.source}` };
    }
  }
  const session = await resolveOptionalSession(request);
  if (session?.isStaff) {
    return { via: "session", userId: session.userId };
  }
  throw new HttpAuthError(
    `Unauthorized: Provide a valid Bearer API key (scope "${requiredScope}") or sign in as staff.`,
    401,
  );
}

export async function requireApiKeyOnly(
  request: Request,
  requiredScope: string,
): Promise<{ source: "env" | "db" | "cron"; keyId?: string; scopes?: string[] }> {
  const token = extractBearerToken(request);
  const verified = await verifyInboundApiKey(token, requiredScope);
  if (!verified.valid || !verified.source) {
    if (verified.authenticated && !verified.valid) {
      throw new HttpAuthError(
        `Forbidden: API key lacks required scope "${requiredScope}".`,
        403,
      );
    }
    throw new HttpAuthError(
      `Unauthorized: Missing or invalid API key for scope "${requiredScope}".`,
      401,
    );
  }
  return { source: verified.source, keyId: verified.keyId, scopes: verified.scopes };
}

export async function requireApiKeyScopes(
  request: Request,
  requiredScopes: string[],
): Promise<{ source: "env" | "db" | "cron"; keyId?: string; scopes?: string[] }> {
  const primary = requiredScopes[0] ?? "ingest:write";
  const res = await requireApiKeyOnly(request, primary);
  if (requiredScopes.length <= 1) return res;
  const token = extractBearerToken(request);
  for (const extraScope of requiredScopes.slice(1)) {
    const check = await verifyInboundApiKey(token, extraScope);
    if (!check.valid) {
      throw new HttpAuthError(
        `Forbidden: API key lacks required scope "${extraScope}".`,
        403,
      );
    }
  }
  return res;
}

export function jsonError(err: unknown, fallbackStatus = 500): NextResponse {
  if (err instanceof HttpAuthError) {
    return NextResponse.json({ error: err.message }, { status: err.status });
  }
  const anyErr = err as { statusCode?: number; status?: number; name?: string; issues?: unknown };
  if (anyErr?.name === "ZodError") {
    return NextResponse.json(
      { error: "Validation failed", details: anyErr.issues },
      { status: 400 },
    );
  }
  const status =
    typeof anyErr?.statusCode === "number"
      ? anyErr.statusCode
      : typeof anyErr?.status === "number"
        ? anyErr.status
        : fallbackStatus;
  const message = err instanceof Error ? err.message : String(err);
  return NextResponse.json({ error: message }, { status });
}
