import crypto from "node:crypto";
import { signInternalToken, verifyInternalToken } from "@/lib/crypto.server";
import { getResolvedStudioRuntime } from "@/lib/settings.server";
import { dispatchLifecycleWebhook } from "@/lib/webhooks.server";
import { publishPendingProduct } from "./publisher.server";
import {
  finalizeTicketStep,
  generateProductDraftStep,
  generateSingleShotStep,
} from "./steps.server";
import {
  claimTicketForProcessing,
  getPendingProductByTicketId,
  listRecoverableIngestTickets,
  patchPendingProductFields,
} from "./store.server";
import type {
  IngestMeta,
  IngestPipelineStep,
  PendingProductRecord,
} from "./types";

export type IngestDispatchMode = "node_worker" | "vercel_after";
export type ExecutableIngestStep = "shot0_and_draft" | "shot1" | "finalize";

export const MAX_AUTO_RETRIES = 2;
export const INTERNAL_STEP_HEADER = "x-shiftstudio-internal-token";

interface InternalStepTokenPayload extends Record<string, unknown> {
  kind: "ingest_step";
  ticketId: string;
  step: ExecutableIngestStep;
  runNonce: string;
}

interface IngestWorkerGlobals {
  __shiftStudioIngestQueue?: Array<{ ticketId: string; runNonce: string }>;
  __shiftStudioIngestActive?: Set<string>;
  __shiftStudioIngestSweeperStarted?: boolean;
  __shiftStudioIngestLastSweepAt?: string | null;
}

const g = globalThis as unknown as IngestWorkerGlobals;

function getMemQueue(): Array<{ ticketId: string; runNonce: string }> {
  if (!g.__shiftStudioIngestQueue) g.__shiftStudioIngestQueue = [];
  return g.__shiftStudioIngestQueue;
}

function getActiveSet(): Set<string> {
  if (!g.__shiftStudioIngestActive) g.__shiftStudioIngestActive = new Set<string>();
  return g.__shiftStudioIngestActive;
}

export function resolveIngestDispatchMode(): IngestDispatchMode {
  const override = process.env.INGEST_DISPATCH_MODE?.trim().toLowerCase();
  if (override === "after" || override === "vercel_after") return "vercel_after";
  if (override === "worker" || override === "node_worker") return "node_worker";
  if (process.env.VERCEL === "1") return "vercel_after";
  return "node_worker";
}

export function signIngestStepToken(payload: {
  ticketId: string;
  step: ExecutableIngestStep;
  runNonce: string;
}): string {
  return signInternalToken<InternalStepTokenPayload>(
    {
      kind: "ingest_step",
      ticketId: payload.ticketId,
      step: payload.step,
      runNonce: payload.runNonce,
    },
    900,
  );
}

export function verifyIngestStepToken(
  token: string | null | undefined,
): (InternalStepTokenPayload & { exp: number }) | null {
  const parsed = verifyInternalToken<InternalStepTokenPayload>(token);
  if (!parsed || parsed.kind !== "ingest_step") return null;
  if (
    typeof parsed.ticketId !== "string" ||
    typeof parsed.runNonce !== "string" ||
    (parsed.step !== "shot0_and_draft" &&
      parsed.step !== "shot1" &&
      parsed.step !== "finalize")
  ) {
    return null;
  }
  return parsed;
}

function normalizeCallbackOrigin(
  raw: string | null | undefined,
  defaultHttps = false,
): string | null {
  const clean = raw?.trim();
  if (!clean) return null;
  if (/^https?:\/\//i.test(clean)) return clean.replace(/\/+$/, "");
  if (defaultHttps && !/\s/.test(clean)) {
    return `https://${clean.replace(/^\/+|\/+$/g, "")}`;
  }
  return null;
}

/**
 * Returns deduplicated candidate origins for internal `/api/v1/ingest/step` callbacks.
 * IMPORTANT: `VERCEL_URL` (the deployment-hash URL) is frequently gated behind Vercel SSO
 * Deployment Protection (`302 -> https://vercel.com/sso-api`), so we ALWAYS prefer explicit
 * `SHIFTSTUDIO_INTERNAL_URL` / `APP_URL`, the proven-reachable incoming `requestOrigin`,
 * and `VERCEL_PROJECT_PRODUCTION_URL` BEFORE falling back to `VERCEL_URL`.
 */
export function resolveInternalCallbackCandidates(requestOrigin?: string | null): string[] {
  const out: string[] = [];
  const push = (val: string | null) => {
    if (val && !out.includes(val)) out.push(val);
  };

  push(normalizeCallbackOrigin(process.env.SHIFTSTUDIO_INTERNAL_URL));
  push(normalizeCallbackOrigin(process.env.APP_URL));

  const reqOrigin = normalizeCallbackOrigin(requestOrigin);
  const prodOrigin = normalizeCallbackOrigin(process.env.VERCEL_PROJECT_PRODUCTION_URL, true);
  const deployOrigin = normalizeCallbackOrigin(process.env.VERCEL_URL, true);
  const hasBypass = Boolean(process.env.VERCEL_AUTOMATION_BYPASS_SECRET?.trim());

  const isUnbypassedHashReq =
    Boolean(reqOrigin) &&
    Boolean(deployOrigin) &&
    reqOrigin === deployOrigin &&
    Boolean(prodOrigin) &&
    prodOrigin !== deployOrigin &&
    !hasBypass;

  if (isUnbypassedHashReq) {
    push(prodOrigin);
    push(reqOrigin);
  } else {
    push(reqOrigin);
    push(prodOrigin);
  }

  push(deployOrigin);

  if (out.length === 0) {
    const port = process.env.PORT?.trim() || "3000";
    push(`http://127.0.0.1:${port}`);
  }

  return out;
}

export function resolveInternalCallbackOrigin(requestOrigin?: string | null): string {
  return resolveInternalCallbackCandidates(requestOrigin)[0];
}

export interface IngestProgressSnapshot {
  step: IngestPipelineStep;
  percent: number;
  label: string;
  shotsGenerated: number;
  shotsTargeted: number;
  draftReady: boolean;
  heartbeatAt: string | null;
  autoPublish: string;
  autoPublishReason: string | null;
}

export function computeIngestProgress(
  record: PendingProductRecord,
): IngestProgressSnapshot {
  const ingest = record.sourcePayload?.ingest;
  const targeted = record.comparisonPairs.filter((p) => p.index === 0 || p.index === 1);
  const shotsGenerated = targeted.filter((p) => p.status === "generated").length;
  const draftReady = Boolean(record.productDraft);
  const autoPublish = ingest?.autoPublish ?? "none";
  const autoPublishReason = ingest?.autoPublishReason ?? null;
  const heartbeatAt = ingest?.heartbeatAt ?? null;

  if (record.status === "APPROVED") {
    return {
      step: "approved",
      percent: 100,
      label: record.publishMode === "live" ? "Published live" : "Published as draft",
      shotsGenerated,
      shotsTargeted: Math.max(2, targeted.length),
      draftReady,
      heartbeatAt,
      autoPublish,
      autoPublishReason,
    };
  }
  if (record.status === "REJECTED") {
    return {
      step: "rejected",
      percent: 100,
      label: "Rejected",
      shotsGenerated,
      shotsTargeted: Math.max(2, targeted.length),
      draftReady,
      heartbeatAt,
      autoPublish,
      autoPublishReason,
    };
  }
  if (record.status === "READY_FOR_REVIEW") {
    return {
      step: "ready_for_review",
      percent: 100,
      label: "Ready for review",
      shotsGenerated,
      shotsTargeted: Math.max(2, targeted.length),
      draftReady,
      heartbeatAt,
      autoPublish,
      autoPublishReason,
    };
  }
  if (record.status === "ERROR_AI_GENERATION") {
    return {
      step: "error",
      percent: 100,
      label: "AI generation error",
      shotsGenerated,
      shotsTargeted: Math.max(2, targeted.length),
      draftReady,
      heartbeatAt,
      autoPublish,
      autoPublishReason,
    };
  }
  if (record.status === "QUEUED") {
    return {
      step: "queued",
      percent: 5,
      label: "Queued for AI processing",
      shotsGenerated,
      shotsTargeted: Math.max(2, targeted.length),
      draftReady,
      heartbeatAt,
      autoPublish,
      autoPublishReason,
    };
  }

  // PROCESSING_AI
  const currentStep = ingest?.currentStep ?? "shot0_and_draft";
  if (currentStep === "finalize") {
    return {
      step: "finalize",
      percent: 88,
      label: "Finalizing Vision QA & catalog draft",
      shotsGenerated,
      shotsTargeted: Math.max(2, targeted.length),
      draftReady,
      heartbeatAt,
      autoPublish,
      autoPublishReason,
    };
  }
  if (currentStep === "shot1" || (shotsGenerated >= 1 && draftReady)) {
    return {
      step: "shot1",
      percent: 60,
      label: "Generating Shot 2 (with Shot 1 anchor)",
      shotsGenerated,
      shotsTargeted: Math.max(2, targeted.length),
      draftReady,
      heartbeatAt,
      autoPublish,
      autoPublishReason,
    };
  }
  const pct = 15 + (shotsGenerated >= 1 ? 20 : 0) + (draftReady ? 15 : 0);
  return {
    step: "shot0_and_draft",
    percent: pct,
    label: "Generating Shot 1 (Hero) & product copy",
    shotsGenerated,
    shotsTargeted: Math.max(2, targeted.length),
    draftReady,
    heartbeatAt,
    autoPublish,
    autoPublishReason,
  };
}

function mergeIngestPatch(
  current: PendingProductRecord,
  patch: Partial<IngestMeta>,
): PendingProductRecord["sourcePayload"] {
  const prev = current.sourcePayload.ingest;
  const nowIso = new Date().toISOString();
  const nextIngest: IngestMeta = {
    channel: prev?.channel ?? "deqx_push_api",
    uploadMode: prev?.uploadMode ?? "url_direct",
    idempotencyKey: prev?.idempotencyKey ?? null,
    callbackUrl: prev?.callbackUrl ?? null,
    autoPublish: prev?.autoPublish ?? "none",
    autoPublishReason: prev?.autoPublishReason ?? null,
    providerOverride: prev?.providerOverride ?? null,
    currentStep: prev?.currentStep ?? "queued",
    runNonce: prev?.runNonce ?? null,
    queuedAt: prev?.queuedAt ?? current.createdAt,
    startedAt: prev?.startedAt ?? nowIso,
    heartbeatAt: nowIso,
    completedAt: prev?.completedAt ?? null,
    autoRetryCount: prev?.autoRetryCount ?? 0,
    externalMetadata: prev?.externalMetadata ?? null,
    ...patch,
  };
  return {
    ...current.sourcePayload,
    ingest: nextIngest,
  };
}

async function touchHeartbeat(
  ticketId: string,
  step: IngestPipelineStep,
  runNonce?: string | null,
): Promise<PendingProductRecord> {
  return patchPendingProductFields(ticketId, (current) => ({
    sourcePayload: mergeIngestPatch(current, {
      currentStep: step,
      heartbeatAt: new Date().toISOString(),
      ...(runNonce ? { runNonce } : {}),
    }),
  }));
}

async function evaluateAndRunAutoPublish(
  record: PendingProductRecord,
): Promise<PendingProductRecord> {
  const ingest = record.sourcePayload?.ingest;
  const autoMode = ingest?.autoPublish ?? "none";
  if (autoMode === "none" || record.status !== "READY_FOR_REVIEW") {
    return record;
  }

  const runtime = await getResolvedStudioRuntime();

  if (autoMode === "live_if_qa_passed") {
    const reasons: string[] = [];
    const summary = record.aiValidationSummary;
    const basePrice = record.productDraft?.base_price ?? 0;
    const minScore = runtime.config.ingestAutoPublishMinQaScore;

    if (!record.productDraft) {
      reasons.push("product draft missing");
    } else if (basePrice <= 0) {
      reasons.push("base_price is missing or 0");
    }

    if (!summary) {
      reasons.push("Vision QA summary missing");
    } else {
      if (summary.generatedCount < 2) {
        reasons.push(`only ${summary.generatedCount}/2 shots generated`);
      }
      if (summary.failedCount > 0) {
        reasons.push(`${summary.failedCount} shot(s) failed`);
      }
      if (summary.validationFlaggedCount > 0 || summary.validationFailedCount > 0) {
        reasons.push(
          `${summary.validationFlaggedCount + summary.validationFailedCount} shot(s) flagged by Vision QA`,
        );
      }
      if (
        !runtime.config.aiSkipValidation &&
        typeof summary.averageScore === "number" &&
        summary.averageScore < minScore
      ) {
        reasons.push(`QA score ${summary.averageScore} < minimum ${minScore}`);
      }
    }

    if (reasons.length > 0) {
      const reasonText = `Held for review: ${reasons.join("; ")}`;
      return patchPendingProductFields(record.ticketId, (cur) => ({
        needsManualAttention: true,
        sourcePayload: mergeIngestPatch(cur, {
          currentStep: "ready_for_review",
          autoPublishReason: reasonText,
        }),
      }));
    }
  }

  const targetMode: "live" | "draft" = autoMode === "live_if_qa_passed" ? "live" : "draft";
  try {
    const published = await publishPendingProduct({
      record,
      mode: targetMode,
      reviewerUserId: "api:auto-publish",
      postDeqxNoteFlag: record.sourcePayload.postDeqxInternalNote,
    });
    return patchPendingProductFields(published.record.ticketId, (cur) => ({
      sourcePayload: mergeIngestPatch(cur, {
        currentStep: "approved",
        autoPublishReason: `Auto-published (${targetMode}) as /products/${published.slug}`,
        completedAt: new Date().toISOString(),
      }),
    }));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return patchPendingProductFields(record.ticketId, (cur) => ({
      needsManualAttention: true,
      sourcePayload: mergeIngestPatch(cur, {
        currentStep: "ready_for_review",
        autoPublishReason: `Auto-publish (${targetMode}) failed — held for review: ${msg.slice(0, 220)}`,
      }),
    }));
  }
}

/**
 * Executes a single bounded pipeline stage (`shot0_and_draft` | `shot1` | `finalize`).
 * Verifies the active `runNonce` so stale/duplicate workers never stomp a newer claim.
 */
export async function executeIngestStep(params: {
  ticketId: string;
  step: ExecutableIngestStep;
  runNonce: string;
}): Promise<{
  status: "executed" | "skipped";
  reason?: string;
  nextStep: ExecutableIngestStep | null;
  record: PendingProductRecord | null;
}> {
  const existing = await getPendingProductByTicketId(params.ticketId);
  if (!existing) {
    return { status: "skipped", reason: "not_found", nextStep: null, record: null };
  }
  if (
    existing.status === "APPROVED" ||
    existing.status === "REJECTED" ||
    existing.status === "READY_FOR_REVIEW"
  ) {
    return {
      status: "skipped",
      reason: `already_${existing.status.toLowerCase()}`,
      nextStep: null,
      record: existing,
    };
  }

  const activeNonce = existing.sourcePayload?.ingest?.runNonce;
  if (activeNonce && activeNonce !== params.runNonce) {
    return {
      status: "skipped",
      reason: "superseded_run_nonce",
      nextStep: null,
      record: existing,
    };
  }

  const providerOverride = existing.sourcePayload?.ingest?.providerOverride ?? undefined;
  const customInstructions = existing.sourcePayload?.customInstructions ?? undefined;
  const explicitSceneStyle =
    existing.sceneStyle && existing.sceneStyle !== "auto"
      ? existing.sceneStyle
      : undefined;
  const configuredPreset = existing.sourcePayload?.backdropPreset;

  try {
    if (params.step === "shot0_and_draft") {
      await touchHeartbeat(existing.ticketId, "shot0_and_draft", params.runNonce);
      await Promise.allSettled([
        generateSingleShotStep({
          ticketId: existing.ticketId,
          shotIndex: 0,
          sceneStyleOverride: explicitSceneStyle,
          backdropPresetOverride: configuredPreset,
          secondShotModeOverride: existing.secondShotMode,
          customInstructionsOverride: customInstructions,
          providerOverride,
        }),
        generateProductDraftStep({
          ticketId: existing.ticketId,
          providerOverride,
        }),
      ]);
      const updated = await touchHeartbeat(existing.ticketId, "shot1", params.runNonce);
      return { status: "executed", nextStep: "shot1", record: updated };
    }

    if (params.step === "shot1") {
      await touchHeartbeat(existing.ticketId, "shot1", params.runNonce);
      await generateSingleShotStep({
        ticketId: existing.ticketId,
        shotIndex: 1,
        sceneStyleOverride: explicitSceneStyle,
        backdropPresetOverride:
          configuredPreset && configuredPreset !== "auto" ? configuredPreset : undefined,
        secondShotModeOverride: existing.secondShotMode,
        customInstructionsOverride: customInstructions,
        providerOverride,
      });
      const updated = await touchHeartbeat(existing.ticketId, "finalize", params.runNonce);
      return { status: "executed", nextStep: "finalize", record: updated };
    }

    // step === "finalize"
    await touchHeartbeat(existing.ticketId, "finalize", params.runNonce);
    const finalized = await finalizeTicketStep({ ticketId: existing.ticketId });
    const afterAutoPublish = await evaluateAndRunAutoPublish(finalized);
    return { status: "executed", nextStep: null, record: afterAutoPublish };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const failed = await patchPendingProductFields(existing.ticketId, (cur) => ({
      status: "ERROR_AI_GENERATION",
      needsManualAttention: true,
      lastError: `[${params.step}] ${message}`,
      sourcePayload: mergeIngestPatch(cur, {
        currentStep: "error",
        completedAt: new Date().toISOString(),
      }),
    }));
    await dispatchLifecycleWebhook({
      event: "ticket.error",
      callbackUrl: failed.sourcePayload?.ingest?.callbackUrl,
      payload: {
        ticketId: failed.ticketId,
        sourceType: failed.sourceType,
        step: params.step,
        error: message,
      },
    });
    return { status: "executed", nextStep: null, record: failed };
  }
}

export async function triggerSignedStepCallback(params: {
  origin: string;
  fallbackOrigins?: string[];
  ticketId: string;
  step: ExecutableIngestStep;
  runNonce: string;
  fetchImpl?: typeof fetch;
  markFailedOnExhaustion?: boolean;
}): Promise<boolean> {
  const token = signIngestStepToken({
    ticketId: params.ticketId,
    step: params.step,
    runNonce: params.runNonce,
  });
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    [INTERNAL_STEP_HEADER]: token,
  };
  const bypassSecret = process.env.VERCEL_AUTOMATION_BYPASS_SECRET?.trim();
  if (bypassSecret) {
    headers["x-vercel-protection-bypass"] = bypassSecret;
  }

  const origins = Array.from(
    new Set(
      [params.origin, ...(params.fallbackOrigins ?? [])]
        .map((o) => o?.trim().replace(/\/+$/, ""))
        .filter((o): o is string => Boolean(o && /^https?:\/\//i.test(o))),
    ),
  );
  const fetchFn = params.fetchImpl ?? fetch;
  const failures: string[] = [];

  for (const candidate of origins) {
    const url = `${candidate}/api/v1/ingest/step`;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        const res = await fetchFn(url, {
          method: "POST",
          headers,
          redirect: "manual",
          body: JSON.stringify({
            ticketId: params.ticketId,
            step: params.step,
            runNonce: params.runNonce,
          }),
          signal: AbortSignal.timeout(20_000),
        });

        // Never follow 3xx redirects (e.g. Vercel SSO deployment protection -> vercel.com/sso-api)
        if (res.status >= 300 && res.status < 400) {
          const loc = res.headers.get("location") || "";
          const shortLoc = loc ? loc.split("?")[0].slice(0, 80) : "redirect";
          failures.push(`${candidate} -> HTTP ${res.status} (${shortLoc})`);
          break; // Try next candidate origin immediately
        }

        const ctype = (res.headers.get("content-type") || "").toLowerCase();
        if (res.ok) {
          if (!ctype.includes("application/json")) {
            failures.push(`${candidate} -> HTTP ${res.status} non-JSON (${ctype || "unknown"})`);
            break;
          }
          const json = (await res.json().catch(() => null)) as { ok?: unknown } | null;
          if (json && json.ok === true) {
            return true;
          }
          failures.push(`${candidate} -> HTTP ${res.status} missing ok:true`);
          break;
        }

        failures.push(`${candidate} -> HTTP ${res.status}`);
        // Retry once only on transient 5xx / 429
        if ((res.status >= 500 || res.status === 429) && attempt === 1) {
          await new Promise((r) => setTimeout(r, 500));
          continue;
        }
        break;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        failures.push(`${candidate} -> ${msg}`);
        if (attempt === 1) {
          await new Promise((r) => setTimeout(r, 500));
          continue;
        }
      }
    }
  }

  const summary = failures.join("; ").slice(0, 320) || "no valid callback origin";
  console.warn(
    `[ShiftStudio Ingest] Step callback ${params.step} for ${params.ticketId} failed across all origins: ${summary}`,
  );

  if (params.markFailedOnExhaustion !== false) {
    try {
      const errorMsg = `[${params.step}] Internal background step handoff failed (${summary}). Click Retry AI or Run Missing Steps.`;
      await patchPendingProductFields(params.ticketId, (cur) => {
        const curNonce = cur.sourcePayload?.ingest?.runNonce;
        if (
          cur.status !== "PROCESSING_AI" ||
          (curNonce && curNonce !== params.runNonce)
        ) {
          return {};
        }
        return {
          status: "ERROR_AI_GENERATION",
          needsManualAttention: true,
          lastError: errorMsg,
          sourcePayload: mergeIngestPatch(cur, {
            currentStep: "error",
            completedAt: new Date().toISOString(),
          }),
        };
      });
    } catch {
      // ignore persistence error during failure logging
    }
  }

  return false;
}

function pumpNodeWorkerQueue(): void {
  const queue = getMemQueue();
  const active = getActiveSet();

  void (async () => {
    const runtime = await getResolvedStudioRuntime();
    const maxConcurrent = Math.max(1, Math.min(6, runtime.config.ingestMaxConcurrency || 2));

    while (active.size < maxConcurrent && queue.length > 0) {
      const job = queue.shift();
      if (!job) break;
      if (active.has(job.ticketId)) continue;

      active.add(job.ticketId);
      void runNodeWorkerJob(job.ticketId, job.runNonce).finally(() => {
        active.delete(job.ticketId);
        if (getMemQueue().length > 0) {
          setImmediate(pumpNodeWorkerQueue);
        }
      });
    }
  })().catch((err) => {
    console.error("[ShiftStudio Ingest Worker] Queue pump error:", err);
  });
}

async function runNodeWorkerJob(ticketId: string, runNonce: string): Promise<void> {
  const r1 = await executeIngestStep({ ticketId, step: "shot0_and_draft", runNonce });
  if (r1.status !== "executed" || !r1.nextStep) return;

  const r2 = await executeIngestStep({ ticketId, step: "shot1", runNonce });
  if (r2.status !== "executed" || !r2.nextStep) return;

  await executeIngestStep({ ticketId, step: "finalize", runNonce });
}

/**
 * Initiates Step 2 (asynchronous AI processing) right after Step 1 commits a durable `QUEUED` row.
 * - `node_worker`: Atomically claims & pushes into the bounded in-process queue via `setImmediate` (HTTP 202 returns immediately).
 * - `vercel_after`: Atomically claims & chains `POST /api/v1/ingest/step` inside Next.js `after()`.
 */
export async function dispatchIngestTicket(params: {
  ticketId: string;
  requestOrigin?: string | null;
  scheduleAfter?: (fn: () => Promise<void> | void) => void;
  allowStaleClaim?: boolean;
  incrementAutoRetry?: boolean;
}): Promise<{
  dispatched: boolean;
  mode: IngestDispatchMode;
  runNonce: string | null;
  reason?: string;
}> {
  const mode = resolveIngestDispatchMode();
  const runtime = await getResolvedStudioRuntime();
  const staleAfterMs = (runtime.config.ingestStaleTimeoutMinutes || 5) * 60_000;
  const runNonce = crypto.randomBytes(10).toString("hex");

  const claim = await claimTicketForProcessing({
    ticketId: params.ticketId,
    runNonce,
    staleAfterMs,
    allowStaleClaim: params.allowStaleClaim,
    incrementAutoRetry: params.incrementAutoRetry,
  });

  if (!claim.claimed || !claim.record) {
    return {
      dispatched: false,
      mode,
      runNonce: null,
      reason: claim.reason ?? "not_claimed",
    };
  }

  if (mode === "vercel_after") {
    const [primaryOrigin, ...fallbackOrigins] = resolveInternalCallbackCandidates(
      params.requestOrigin,
    );
    const runTask = () =>
      triggerSignedStepCallback({
        origin: primaryOrigin,
        fallbackOrigins,
        ticketId: claim.record!.ticketId,
        step: "shot0_and_draft",
        runNonce,
      }).then(() => undefined);

    if (params.scheduleAfter) {
      params.scheduleAfter(runTask);
    } else {
      try {
        const nextServer = await import("next/server");
        if (typeof nextServer.after === "function") {
          nextServer.after(runTask);
        } else {
          setImmediate(() => {
            void runTask();
          });
        }
      } catch {
        setImmediate(() => {
          void runTask();
        });
      }
    }
    return { dispatched: true, mode, runNonce };
  }

  // node_worker mode
  const queue = getMemQueue();
  const active = getActiveSet();
  if (
    !active.has(claim.record.ticketId) &&
    !queue.some((q) => q.ticketId === claim.record!.ticketId)
  ) {
    queue.push({ ticketId: claim.record.ticketId, runNonce });
  }
  setImmediate(pumpNodeWorkerQueue);
  return { dispatched: true, mode, runNonce };
}

/**
 * Recovers orphaned `QUEUED` tickets and stale `PROCESSING_AI` tickets whose worker crashed or timed out.
 * Marks tickets `ERROR_AI_GENERATION` after `MAX_AUTO_RETRIES` automatic recovery attempts.
 */
export async function sweepRecoverableIngestTickets(params?: {
  requestOrigin?: string | null;
  scheduleAfter?: (fn: () => Promise<void> | void) => void;
  minQueueAgeMs?: number;
}): Promise<{
  sweptAt: string;
  queuedFound: number;
  staleFound: number;
  requeued: string[];
  failedMaxRetries: string[];
}> {
  const runtime = await getResolvedStudioRuntime();
  const staleAfterMs = (runtime.config.ingestStaleTimeoutMinutes || 5) * 60_000;
  const sweptAt = new Date().toISOString();
  g.__shiftStudioIngestLastSweepAt = sweptAt;

  const { queued, stale } = await listRecoverableIngestTickets({
    staleAfterMs,
    minQueueAgeMs: params?.minQueueAgeMs ?? 15_000,
    limit: 20,
  });

  const requeued: string[] = [];
  const failedMaxRetries: string[] = [];

  for (const rec of queued) {
    const res = await dispatchIngestTicket({
      ticketId: rec.ticketId,
      requestOrigin: params?.requestOrigin,
      scheduleAfter: params?.scheduleAfter,
    });
    if (res.dispatched) requeued.push(rec.ticketId);
  }

  for (const rec of stale) {
    const retries = rec.sourcePayload?.ingest?.autoRetryCount ?? 0;
    if (retries >= MAX_AUTO_RETRIES) {
      const msg = `AI worker timed out after ${MAX_AUTO_RETRIES} automatic recovery attempt(s). Use Retry AI to rerun.`;
      const updated = await patchPendingProductFields(rec.ticketId, (cur) => ({
        status: "ERROR_AI_GENERATION",
        needsManualAttention: true,
        lastError: msg,
        sourcePayload: mergeIngestPatch(cur, {
          currentStep: "error",
          completedAt: sweptAt,
        }),
      }));
      await dispatchLifecycleWebhook({
        event: "ticket.error",
        callbackUrl: updated.sourcePayload?.ingest?.callbackUrl,
        payload: {
          ticketId: updated.ticketId,
          sourceType: updated.sourceType,
          step: updated.sourcePayload?.ingest?.currentStep ?? "error",
          error: msg,
        },
      });
      failedMaxRetries.push(rec.ticketId);
      continue;
    }

    const res = await dispatchIngestTicket({
      ticketId: rec.ticketId,
      requestOrigin: params?.requestOrigin,
      scheduleAfter: params?.scheduleAfter,
      allowStaleClaim: true,
      incrementAutoRetry: true,
    });
    if (res.dispatched) requeued.push(rec.ticketId);
  }

  return {
    sweptAt,
    queuedFound: queued.length,
    staleFound: stale.length,
    requeued,
    failedMaxRetries,
  };
}

export async function getIngestWorkerStats(): Promise<{
  dispatchMode: IngestDispatchMode;
  sweeperStarted: boolean;
  activeTickets: string[];
  activeCount: number;
  pendingInMemory: number;
  queuedInDb: number;
  processingActiveInDb: number;
  staleInDb: number;
  maxConcurrency: number;
  staleTimeoutMinutes: number;
  autoMirrorUrls: boolean;
  autoPublishMinQaScore: number;
  lastSweepAt: string | null;
}> {
  const runtime = await getResolvedStudioRuntime();
  const staleAfterMs = (runtime.config.ingestStaleTimeoutMinutes || 5) * 60_000;
  const recoverable = await listRecoverableIngestTickets({
    staleAfterMs,
    minQueueAgeMs: 0,
    limit: 100,
  });
  const active = Array.from(getActiveSet());
  return {
    dispatchMode: resolveIngestDispatchMode(),
    sweeperStarted: Boolean(g.__shiftStudioIngestSweeperStarted),
    activeTickets: active,
    activeCount: active.length,
    pendingInMemory: getMemQueue().length,
    queuedInDb: recoverable.queued.length,
    processingActiveInDb: recoverable.processingActiveCount,
    staleInDb: recoverable.stale.length,
    maxConcurrency: runtime.config.ingestMaxConcurrency,
    staleTimeoutMinutes: runtime.config.ingestStaleTimeoutMinutes,
    autoMirrorUrls: runtime.config.ingestAutoMirrorUrls,
    autoPublishMinQaScore: runtime.config.ingestAutoPublishMinQaScore,
    lastSweepAt: g.__shiftStudioIngestLastSweepAt ?? null,
  };
}

/**
 * Starts the lightweight 30-second orphan/stale-heartbeat sweeper in local & self-hosted Node.js runtimes.
 * Ensures any `QUEUED` or mid-flight `PROCESSING_AI` ticket survives server crashes/restarts automatically.
 */
export function startInternalIngestSweeper(): void {
  if (g.__shiftStudioIngestSweeperStarted) return;
  if (process.env.ENABLE_INTERNAL_INGEST_SWEEPER?.trim().toLowerCase() === "false") return;
  if (process.env.VERCEL === "1") return;

  g.__shiftStudioIngestSweeperStarted = true;

  const timer = setInterval(() => {
    void sweepRecoverableIngestTickets({ minQueueAgeMs: 15_000 }).catch((err) => {
      console.error("[ShiftStudio Ingest Sweeper] Tick error:", err);
    });
  }, 30_000);
  if (typeof timer.unref === "function") timer.unref();

  // Initial gentle sweep 5s after startup to pick up tickets interrupted by a restart
  const bootTimer = setTimeout(() => {
    void sweepRecoverableIngestTickets({ minQueueAgeMs: 5_000 }).catch(() => undefined);
  }, 5_000);
  if (typeof bootTimer.unref === "function") bootTimer.unref();
}
