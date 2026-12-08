import { NextResponse } from "next/server";
import { MAX_IMAGE_BYTES } from "@/lib/ai-queue/image-inspect.server";
import { verifyInternalToken } from "@/lib/crypto.server";
import {
  saveLocalUploadAtExactKey,
  type LocalUploadTokenPayload,
} from "@/lib/storage/media";
import { jsonError } from "@/lib/supabase/auth";

export const dynamic = "force-dynamic";

/**
 * Local-disk Mode A signed PUT target created by `POST /api/v1/ingest/presign`.
 * Protected by a short-lived HMAC-SHA256 query token so the 3-call Mode A workflow
 * (`presign` -> `PUT uploadUrl` -> `POST /api/v1/ingest/tickets`) works identically on localhost/VPS and S3/R2.
 */
export async function PUT(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const token = searchParams.get("token");
    const claims = verifyInternalToken<LocalUploadTokenPayload & Record<string, unknown>>(token);

    if (
      !claims ||
      claims.kind !== "local_upload" ||
      typeof claims.storageKey !== "string"
    ) {
      return NextResponse.json(
        { error: "Invalid or expired upload token. Request a fresh presign URL." },
        { status: 401 },
      );
    }

    const declaredLen = Number(request.headers.get("content-length") ?? "0");
    const limit = typeof claims.maxBytes === "number" ? Math.min(claims.maxBytes, MAX_IMAGE_BYTES) : MAX_IMAGE_BYTES;
    if (Number.isFinite(declaredLen) && declaredLen > limit) {
      return NextResponse.json(
        { error: `Uploaded image exceeds ${Math.round(limit / (1024 * 1024))} MB limit.` },
        { status: 413 },
      );
    }

    const buf = await request.arrayBuffer();
    const bytes = new Uint8Array(buf);
    if (bytes.byteLength > limit) {
      return NextResponse.json(
        { error: `Uploaded image exceeds ${Math.round(limit / (1024 * 1024))} MB limit.` },
        { status: 413 },
      );
    }

    const saved = await saveLocalUploadAtExactKey(claims.storageKey, bytes);
    return NextResponse.json({
      uploaded: true,
      backend: saved.backend,
      storageKey: saved.storageKey,
      storedRef: saved.storedRef,
      bytes: bytes.byteLength,
    });
  } catch (err) {
    return jsonError(err);
  }
}
