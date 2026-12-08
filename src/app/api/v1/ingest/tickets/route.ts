import crypto from "node:crypto";
import { after, NextResponse } from "next/server";
import {
  inferCategoryFromTicketText,
  isNewTicketStatus,
} from "@/lib/ai-queue/deqx.server";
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
  normalizeIngestTicketBody,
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

function validateOptionalAudioUrl(rawUrl: string | null | undefined): string | null {
  const clean = rawUrl?.trim();
  if (!clean) return null;
  try {
    const parsed = new URL(clean);
    if (parsed.protocol !== "https:") {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function parseBoolField(val: FormDataEntryValue | null): boolean | undefined {
  if (typeof val !== "string") return undefined;
  const clean = val.trim().toLowerCase();
  if (clean === "true" || clean === "1" || clean === "yes") return true;
  if (clean === "false" || clean === "0" || clean === "no") return false;
  return undefined;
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
 *  - Mode C (`application/json` with `rawImageUrls` or `cover_image`/`image_2`..`image_4`, auto-mirrored by default)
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
      const namedSlotFiles = [
        form.get("cover_image"),
        form.get("coverImage"),
        form.get("image_2"),
        form.get("image2"),
        form.get("image_3"),
        form.get("image3"),
        form.get("image_4"),
        form.get("image4"),
      ].filter((f): f is File => f instanceof File && f.size > 0);
      multipartFiles = [
        ...rawFiles,
        ...(singleFile ? [singleFile] : []),
        ...namedSlotFiles,
      ].filter((f): f is File => f instanceof File);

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

      const normalizedMultipart = normalizeIngestTicketBody(
        {
          ...baseObj,
          ticketId: str("ticketId") ?? str("ticket_id") ?? str("ticket_number") ?? baseObj.ticketId,
          deqxTicketUuid:
            str("deqxTicketUuid") ?? str("deqx_ticket_uuid") ?? baseObj.deqxTicketUuid,
          deqxTicketStatus:
            str("deqxTicketStatus") ?? str("deqx_ticket_status") ?? str("status") ?? baseObj.deqxTicketStatus,
          idempotencyKey: str("idempotencyKey") ?? str("idempotency_key") ?? baseObj.idempotencyKey,
          title:
            str("title") ??
            str("productName") ??
            str("product_name") ??
            str("subject") ??
            baseObj.title,
          productCategory:
            str("productCategory") ??
            str("product_category") ??
            str("category") ??
            baseObj.productCategory,
          description:
            str("description") ??
            str("textDescription") ??
            str("text_description") ??
            baseObj.description,
          audioUrl:
            str("audioUrl") ??
            str("audio_url") ??
            str("audioDescriptionUrl") ??
            str("audio_description_url") ??
            str("audio_description") ??
            baseObj.audioUrl,
          garmentAttributes:
            parseStringArrayField(form.get("garmentAttributes")) ??
            baseObj.garmentAttributes,
          price: str("price") ?? baseObj.price,
          quantity: str("quantity") ?? baseObj.quantity,
          sceneStyle: str("sceneStyle") ?? baseObj.sceneStyle,
          backdropPreset: str("backdropPreset") ?? baseObj.backdropPreset,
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
        },
        headerIdemKey,
      );
      metadata = IngestTicketMetadataSchema.parse(normalizedMultipart);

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
      const rawText = await request.text();
      let body: unknown;
      try {
        body = JSON.parse(rawText);
      } catch {
        try {
          body = JSON.parse(rawText.replace(/\u00a0/g, " "));
        } catch {
          return NextResponse.json(
            { error: "Invalid JSON request body." },
            { status: 400 },
          );
        }
      }
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return NextResponse.json(
          { error: "Request body must be a JSON object." },
          { status: 400 },
        );
      }
      const parsed = IngestTicketJsonSchema.parse(
        normalizeIngestTicketBody(body as Record<string, unknown>, headerIdemKey),
      );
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
              "Provide 1–4 `storageKeys` (from POST /api/v1/ingest/presign), `rawImageUrls` (or `cover_image`/`image_2`..`image_4` https:// URLs), or upload via multipart/form-data.",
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
    const validatedAudioUrl = validateOptionalAudioUrl(metadata.audioUrl);
    const idempotencyKey = metadata.idempotencyKey?.trim() || null;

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
      const mirroredList = await Promise.all(
        rawImageUrls.map((url, i) =>
          mirrorRemoteImageToStorage({
            url,
            groupId,
            slotLabel: `raw${i + 1}`,
            runtime,
          }),
        ),
      );
      for (const mirrored of mirroredList) {
        resolvedRefs.push(mirrored.storedRef);
      }
    } else {
      for (const u of rawImageUrls) {
        assertSafeImageUrl(u);
        resolvedRefs.push(u);
      }
    }

    const resolvedCategory =
      metadata.productCategory.trim() ||
      inferCategoryFromTicketText(metadata.title, metadata.description, null);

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
      productCategory: resolvedCategory,
      description: metadata.description,
      audioUrl: validatedAudioUrl,
      rawImageUrls: resolvedRefs,
      garmentAttributes: metadata.garmentAttributes,
      price: metadata.price,
      quantity: metadata.quantity,
      sceneStyle: metadata.sceneStyle,
      backdropPreset: metadata.backdropPreset,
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

    // STEP 2 AUTOMATIC ASYNC AI INITIATION (confirms fast ~150ms `202` worker handoff before returning)
    let dispatchResult: {
      dispatched: boolean;
      mode: string;
      runNonce: string | null;
      handoff?: string;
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
        stepHandoff: dispatchResult.handoff ?? null,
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
