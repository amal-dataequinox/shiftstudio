import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { IngestPresignRequestSchema } from "@/lib/ai-queue/types";
import {
  createPresignedUploadTarget,
  detectActiveMediaBackend,
} from "@/lib/storage/media";
import { getResolvedStudioRuntime } from "@/lib/settings.server";
import { jsonError, requireApiKeyOnly } from "@/lib/supabase/auth";

export const dynamic = "force-dynamic";

function resolveRequestOrigin(request: Request): string {
  const proto =
    request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() ||
    (() => {
      try {
        return new URL(request.url).protocol.replace(":", "");
      } catch {
        return "http";
      }
    })();
  const host =
    request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ||
    request.headers.get("host")?.trim() ||
    (() => {
      try {
        return new URL(request.url).host;
      } catch {
        return "localhost:3000";
      }
    })();
  return `${proto}://${host}`;
}

/**
 * Step 1 (Mode A — Large / Direct Uploads, bypasses 4.5 MB serverless body limit):
 * POST /api/v1/ingest/presign
 * Returns 1–4 short-lived direct `PUT` URLs (S3/R2, Supabase Storage, or HMAC-signed local endpoint).
 * Required scope: `ingest:write` (or legacy `ai:process`).
 */
export async function POST(request: Request) {
  try {
    await requireApiKeyOnly(request, "ingest:write");
    const raw = await request.json();
    const input = IngestPresignRequestSchema.parse(raw);

    const runtime = await getResolvedStudioRuntime();
    const backend = detectActiveMediaBackend(runtime);
    const origin = resolveRequestOrigin(request);
    const sessionId =
      input.ticketId?.trim() || crypto.randomBytes(6).toString("hex");

    const uploads = await Promise.all(
      input.files.map((file, idx) =>
        createPresignedUploadTarget({
          sessionId,
          slot: idx + 1,
          contentType: file.contentType,
          fileName: file.fileName,
          origin,
          expiresInSeconds: input.expiresInSeconds,
          runtime,
        }),
      ),
    );

    return NextResponse.json({
      uploadSessionId: sessionId,
      backend,
      expiresInSeconds: input.expiresInSeconds,
      uploads,
      nextStep: {
        method: "POST",
        endpoint: "/api/v1/ingest/tickets",
        hint: "PUT each raw JPEG/PNG/WebP file to its `uploadUrl`, then POST ticket metadata with `storageKeys` (plus an `Idempotency-Key` header).",
      },
    });
  } catch (err) {
    return jsonError(err);
  }
}
