import crypto from "node:crypto";
import { after, NextResponse } from "next/server";
import { isNewTicketStatus } from "@/lib/ai-queue/deqx.server";
import {
  computeIngestProgress,
  dispatchIngestTicket,
  resolveIngestDispatchMode,
} from "@/lib/ai-queue/dispatcher.server";
import {
  MAX_IMAGE_BYTES,
  detectImageMimeFromBytes,
  formatUnsupportedImageMessage,
} from "@/lib/ai-queue/image-inspect.server";
import { initManualJobStep } from "@/lib/ai-queue/steps.server";
import {
  getPendingProductByDeqxUuid,
  getPendingProductByIdempotencyKey,
  getPendingProductByTicketId,
} from "@/lib/ai-queue/store.server";
import {
  IngestTicketJsonSchema,
  IngestTicketMetadataSchema,
  type IngestMeta,
  type IngestUploadMode,
} from "@/lib/ai-queue/types";
import { assertSafeImageUrl } from "@/lib/ai-queue/url-safety.server";
import { getResolvedStudioRuntime } from "@/lib/settings.server";
import {
  mirrorRemoteImageToStorage,
  saveMediaBytes,
  verifyStoredUploadRef,
} from "@/lib/storage/media";
import {
  HttpAuthError,
  jsonError,
  requireApiKeyOnly,
  requireApiKeyScopes,
} from "@/lib/supabase/auth";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function getRequestOrigin(request: Request): string {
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

function validateOptionalCallbackUrl(rawUrl: string | null | undefined): string | null {
  const clean = rawUrl?.trim();
  if (!clean) return null;
  const allowLocalHttp =
    process.env.NODE_ENV !== "production" &&
    /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//i.test(clean);
  if (!allowLocalHttp) {
    assertSafeImageUrl(clean, "");
  }
  return clean;
}

function parseBoolField(val: FormDataEntryValue | null): boolean | undefined {
  if (typeof val !== "string") return undefined;
  const clean = val.trim().toLowerCase();
  if (clean === "true" || clean === "1" || clean === "yes") return true;
  if (clean === "false" || clean === "0" || clean === "no") return false;
  return undefined;
}

function parseNumField(val: FormDataEntryValue | null): number | null | undefined {
  if (typeof val !== "string" || !val.trim()) return undefined;
  const n = Number(val.trim());
  return Number.isFinite(n) ? n : undefined;
}

function parseStringArrayField(val: FormDataEntryValue | null): string[] | undefined {
  if (typeof val !== "string" || !val.trim()) return undefined;
  const trimmed = val.trim();
  if (trimmed.startsWith("[")) {
    const parsed = JSON.parse(trimmed);
    if (Array.isArray(parsed)) {
      return parsed.map((x) => String(x).trim()).filter(Boolean);
    }
  }
  return trimmed
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function buildTicketResponseUrls(ticketId: string) {
  const encoded = encodeURIComponent(ticketId);
  return {
    statusUrl: `/api/v1/ingest/tickets/${encoded}`,
    retryUrl: `/api/v1/ingest/tickets/${encoded}/retry`,
    productUrl: `/api/v1/ingest/products/${encoded}`,
    reviewUrl: `/admin/ai-queue?ticket=${encoded}`,
  };
}

/**
 * Step 1 + automatic Step 2 initiation:
 * POST /api/v1/ingest/tickets
 *
 * Supports all 3 upload modes:
 *  - Mode A (`application/json` with `storageKeys` / `uploadedRefs` from `POST /api/v1/ingest/presign`)
 *  - Mode B (`multipart/form-data` with 1–4 `files` + JSON `payload` or flat form fields)
 *  - Mode C (`application/json` with `rawImageUrls`, automatically mirrored into ShiftStudio storage by default)
 *
 * Always commits a durable `QUEUED` record BEFORE dispatching async AI processing and returns `202 Accepted`.
 * Duplicate submissions (`Idempotency-Key` header, `ticketId`, or `deqxTicketUuid`) return `200 OK` (`duplicate: true`).
 */
export async function POST(request: Request) {
  try {
    // Preliminary auth check for ingest:write (we additionally verify `catalog:publish` if `autoPublish !== "none"`)
    await requireApiKeyOnly(request, "ingest:write");

    const headerIdemKey =
      request.headers.get("idempotency-key")?.trim() ||
      request.headers.get("x-idempotency-key")?.trim() ||
      undefined;

    const runtime = await getResolvedStudioRuntime();
    const contentType = (request.headers.get("content-type") ?? "").toLowerCase();
    const isMultipart = contentType.includes("multipart/form-data");

    let metadata: ReturnType<typeof IngestTicketMetadataSchema.parse>;
    let uploadMode: IngestUploadMode;
    let multipartFiles: File[] = [];
    let storageKeys: string[] = [];
    let rawImageUrls: string[] = [];

    if (isMultipart) {
      const form = await request.formData();
      const rawFiles = form.getAll("files");
      const singleFile = form.get("file");
      multipartFiles = [...rawFiles, ...(singleFile ? [singleFile] : [])].filter(
        (f): f is File => f instanceof File,
      );

      const payloadEntry = form.get("payload");
      let baseObj: Record<string, unknown> = {};
      if (typeof payloadEntry === "string" && payloadEntry.trim()) {
        try {
          baseObj = JSON.parse(payloadEntry) as Record<string, unknown>;
        } catch {
          return NextResponse.json(
            { error: 'Invalid JSON in multipart "payload" field.' },
            { status: 400 },
          );
        }
      }

      const str = (k: string) => {
        const v = form.get(k);
        return typeof v === "string" && v.trim() ? v.trim() : undefined;
      };

      let externalMetadata = baseObj.externalMetadata;
      const extEntry = form.get("externalMetadata");
      if (typeof extEntry === "string" && extEntry.trim()) {
        try {
          externalMetadata = JSON.parse(extEntry);
        } catch {
          return NextResponse.json(
            { error: 'Invalid JSON in multipart "externalMetadata" field.' },
            { status: 400 },
          );
        }
      }

      metadata = IngestTicketMetadataSchema.parse({
        ...baseObj,
        ticketId: str("ticketId") ?? str("ticket_number") ?? baseObj.ticketId,
        deqxTicketUuid:
          str("deqxTicketUuid") ?? str("deqx_ticket_uuid") ?? baseObj.deqxTicketUuid,
        deqxTicketStatus: str("deqxTicketStatus") ?? str("status") ?? baseObj.deqxTicketStatus,
        idempotencyKey: str("idempotencyKey") ?? baseObj.idempotencyKey ?? headerIdemKey,
        title: str("title") ?? str("subject") ?? baseObj.title,
        productCategory:
          str("productCategory") ?? str("category") ?? baseObj.productCategory,
        description: str("description") ?? baseObj.description,
        garmentAttributes:
          parseStringArrayField(form.get("garmentAttributes")) ??
          baseObj.garmentAttributes,
        price: parseNumField(form.get("price")) ?? baseObj.price,
        quantity: parseNumField(form.get("quantity")) ?? baseObj.quantity,
        sceneStyle: str("sceneStyle") ?? baseObj.sceneStyle,
        secondShotMode: str("secondShotMode") ?? baseObj.secondShotMode,
        customInstructions: str("customInstructions") ?? baseObj.customInstructions,
        postDeqxInternalNote:
          parseBoolField(form.get("postDeqxInternalNote")) ??
          baseObj.postDeqxInternalNote,
        autoProcess: parseBoolField(form.get("autoProcess")) ?? baseObj.autoProcess,
        autoPublish: str("autoPublish") ?? baseObj.autoPublish,
        callbackUrl: str("callbackUrl") ?? baseObj.callbackUrl,
        mirrorUrls: parseBoolField(form.get("mirrorUrls")) ?? baseObj.mirrorUrls,
        forceReimport:
          parseBoolField(form.get("forceReimport")) ?? baseObj.forceReimport,
        providerOverride: str("providerOverride") ?? baseObj.providerOverride,
        externalMetadata,
      });

      if (multipartFiles.length === 0) {
        return NextResponse.json(
          { error: 'Multipart upload requires 1 to 4 image files in "files" (or "file").' },
          { status: 400 },
        );
      }
      if (multipartFiles.length > 4) {
        return NextResponse.json(
          { error: "Maximum 4 product images per ticket." },
          { status: 400 },
        );
      }
      uploadMode = "multipart";
    } else {
      const body = await request.json();
      const parsed = IngestTicketJsonSchema.parse({
        ...body,
        idempotencyKey: body?.idempotencyKey ?? headerIdemKey,
      });
      metadata = parsed;
      storageKeys = Array.from(
        new Set([...parsed.storageKeys, ...parsed.uploadedRefs].map((s) => s.trim()).filter(Boolean)),
      ).slice(0, 4);
      rawImageUrls = Array.from(
        new Set(parsed.rawImageUrls.map((s) => s.trim()).filter(Boolean)),
      ).slice(0, 4);

      if (storageKeys.length === 0 && rawImageUrls.length === 0) {
        return NextResponse.json(
          {
            error:
              "Provide 1–4 `storageKeys` (from POST /api/v1/ingest/presign), `rawImageUrls` (https://), or upload via multipart/form-data.",
          },
          { status: 400 },
        );
      }
      const shouldMirror = metadata.mirrorUrls ?? runtime.config.ingestAutoMirrorUrls;
      uploadMode =
        storageKeys.length > 0
          ? "presigned"
          : shouldMirror
            ? "url_mirrored"
            : "url_direct";
    }

    // Least-privilege gate: autoPublish requires explicit `catalog:publish` scope (returns 403 if missing)
    if (metadata.autoPublish !== "none") {
      await requireApiKeyScopes(request, ["ingest:write", "catalog:publish"]);
    }

    // Respect strict status="new" filter when DEQX sends an explicit status
    if (metadata.deqxTicketStatus && !isNewTicketStatus(metadata.deqxTicketStatus)) {
      return NextResponse.json({
        accepted: false,
        ignored: true,
        reason: `Status "${metadata.deqxTicketStatus}" ignored (only status="new" tickets are ingested).`,
      });
    }

    const validatedCallbackUrl = validateOptionalCallbackUrl(metadata.callbackUrl);
    const idempotencyKey = (metadata.idempotencyKey ?? headerIdemKey)?.trim() || null;

    // Early duplicate check BEFORE saving multipart bytes or mirroring remote URLs
    if (!metadata.forceReimport) {
      const dupByIdem = idempotencyKey
        ? await getPendingProductByIdempotencyKey(idempotencyKey)
        : null;
      const dupByTicket =
        !dupByIdem && metadata.ticketId?.trim()
          ? await getPendingProductByTicketId(
              metadata.ticketId.trim().replace(/[^A-Za-z0-9._-]/g, "-").slice(0, 80),
            )
          : null;
      const dupByUuid =
        !dupByIdem && !dupByTicket && metadata.deqxTicketUuid?.trim()
          ? await getPendingProductByDeqxUuid(metadata.deqxTicketUuid.trim())
          : null;

      const existing = dupByIdem ?? dupByTicket ?? dupByUuid;
      if (existing) {
        const duplicateReason = dupByIdem
          ? "idempotency_key"
          : dupByTicket
            ? "ticket_id"
            : "deqx_ticket_uuid";
        return NextResponse.json(
          {
            accepted: true,
            duplicate: true,
            duplicateReason,
            ticketId: existing.ticketId,
            status: existing.status,
            dispatchMode: resolveIngestDispatchMode(),
            progress: computeIngestProgress(existing),
            ...buildTicketResponseUrls(existing.ticketId),
            record: existing,
          },
          { status: 200 },
        );
      }
    }

    const groupId =
      metadata.ticketId?.trim() || `push-${crypto.randomBytes(4).toString("hex")}`;
    const resolvedRefs: string[] = [];

    // Materialize / verify input media according to upload mode
    if (uploadMode === "multipart") {
      for (let i = 0; i < multipartFiles.length; i += 1) {
        const file = multipartFiles[i];
        if (file.size === 0) {
          return NextResponse.json(
            { error: `File "${file.name}" is empty.` },
            { status: 400 },
          );
        }
        if (file.size > MAX_IMAGE_BYTES) {
          return NextResponse.json(
            { error: `File "${file.name}" exceeds 20 MB limit.` },
            { status: 413 },
          );
        }
        const bytes = new Uint8Array(await file.arrayBuffer());
        const detected = detectImageMimeFromBytes(bytes);
        if (!detected) {
          return NextResponse.json(
            { error: formatUnsupportedImageMessage(bytes, file.name, file.type) },
            { status: 415 },
          );
        }
        const saved = await saveMediaBytes({
          folder: "uploads",
          groupId,
          slotLabel: `raw${i + 1}`,
          bytes,
          mimeType: detected,
          runtime,
        });
        resolvedRefs.push(saved.storedRef);
      }
    } else if (uploadMode === "presigned") {
      for (const keyRef of storageKeys) {
        const verified = await verifyStoredUploadRef(keyRef, runtime);
        resolvedRefs.push(verified.storedRef);
      }
    } else if (uploadMode === "url_mirrored") {
      for (let i = 0; i < rawImageUrls.length; i += 1) {
        const mirrored = await mirrorRemoteImageToStorage({
          url: rawImageUrls[i],
          groupId,
          slotLabel: `raw${i + 1}`,
          runtime,
        });
        resolvedRefs.push(mirrored.storedRef);
      }
    } else {
      for (const u of rawImageUrls) {
        assertSafeImageUrl(u);
        resolvedRefs.push(u);
      }
    }

    const nowIso = new Date().toISOString();
    const ingestMeta: IngestMeta = {
      channel: "deqx_push_api",
      uploadMode,
      idempotencyKey,
      callbackUrl: validatedCallbackUrl,
      autoPublish: metadata.autoPublish,
      autoPublishReason: null,
      providerOverride: metadata.providerOverride ?? null,
      currentStep: "queued",
      runNonce: null,
      queuedAt: nowIso,
      startedAt: null,
      heartbeatAt: null,
      completedAt: null,
      autoRetryCount: 0,
      externalMetadata: metadata.externalMetadata ?? null,
    };

    // STEP 1 DURABLE COMMIT (`status = "QUEUED"`) BEFORE triggering async AI!
    const init = await initManualJobStep({
      ticketId: metadata.ticketId,
      deqxTicketUuid: metadata.deqxTicketUuid ?? null,
      deqxTicketStatus: metadata.deqxTicketStatus || "new",
      title: metadata.title,
      productCategory: metadata.productCategory,
      description: metadata.description,
      rawImageUrls: resolvedRefs,
      garmentAttributes: metadata.garmentAttributes,
      price: metadata.price,
      quantity: metadata.quantity,
      sceneStyle: metadata.sceneStyle,
      secondShotMode: metadata.secondShotMode,
      customInstructions: metadata.customInstructions,
      postDeqxInternalNote: metadata.postDeqxInternalNote,
      sourceType: "webhook",
      initialStatus: "QUEUED",
      ingestMeta,
      forceReimport: metadata.forceReimport,
    });

    if (init.skippedDuplicate) {
      return NextResponse.json(
        {
          accepted: true,
          duplicate: true,
          duplicateReason: init.duplicateReason ?? "ticket_id",
          ticketId: init.record.ticketId,
          status: init.record.status,
          dispatchMode: resolveIngestDispatchMode(),
          progress: computeIngestProgress(init.record),
          ...buildTicketResponseUrls(init.record.ticketId),
          record: init.record,
        },
        { status: 200 },
      );
    }

    // STEP 2 AUTOMATIC ASYNC AI INITIATION (non-blocking — returns 202 Accepted immediately)
    let dispatchResult: {
      dispatched: boolean;
      mode: string;
      runNonce: string | null;
      reason?: string;
    } = {
      dispatched: false,
      mode: resolveIngestDispatchMode(),
      runNonce: null,
      reason: "auto_process_disabled",
    };

    if (metadata.autoProcess !== false) {
      const origin = getRequestOrigin(request);
      dispatchResult = await dispatchIngestTicket({
        ticketId: init.record.ticketId,
        requestOrigin: origin,
        scheduleAfter: (fn) => after(fn),
      });
    }

    return NextResponse.json(
      {
        accepted: true,
        duplicate: false,
        ticketId: init.record.ticketId,
        uploadMode,
        status: init.record.status,
        autoProcess: metadata.autoProcess !== false,
        dispatched: dispatchResult.dispatched,
        dispatchMode: dispatchResult.mode,
        autoPublish: metadata.autoPublish,
        progress: computeIngestProgress(init.record),
        ...buildTicketResponseUrls(init.record.ticketId),
        record: init.record,
      },
      { status: 202 },
    );
  } catch (err) {
    if (err instanceof HttpAuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return jsonError(err);
  }
}
