import crypto from "node:crypto";
import { getResolvedStudioRuntime } from "@/lib/settings.server";
import { mutateLocalJson, readLocalJson } from "@/lib/storage/local-db";
import { getSupabaseAdminClient, isSupabaseTableMissing } from "@/lib/supabase/server";
import { dispatchOutboundWebhook } from "@/lib/webhooks.server";
import {
  cleanTicketTitle,
  extractImageUrlsFromMarkdown,
  listNewDeqxTickets,
} from "./deqx.server";
import { initDeqxTicketStep, runFullTicketPipeline } from "./steps.server";
import { getImportedTicketLookup } from "./store.server";
import type {
  BackdropPresetId,
  BatchRunItemOutcome,
  BatchRunRecord,
  SceneStyle,
  SecondShotMode,
} from "./types";

const LOCAL_BATCH_FILE = "batch-runs.json";
const MAX_LOCAL_RUNS = 60;

// Global process lock prevents overlapping twice-daily batch runs
const g = globalThis as unknown as {
  __shiftStudioBatchRunning?: boolean;
  __shiftStudioSchedulerStarted?: boolean;
};

function getZonedClockParts(
  date: Date,
  timeZone: string,
): { dateKey: string; hhmm: string; hour: number; minute: number } {
  try {
    const fmt = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
    const parts = Object.fromEntries(
      fmt.formatToParts(date).map((p) => [p.type, p.value]),
    );
    const hour = Number(parts.hour === "24" ? "0" : parts.hour);
    const minute = Number(parts.minute);
    const hh = String(hour).padStart(2, "0");
    const mm = String(minute).padStart(2, "0");
    return {
      dateKey: `${parts.year}-${parts.month}-${parts.day}`,
      hhmm: `${hh}:${mm}`,
      hour,
      minute,
    };
  } catch {
    const iso = date.toISOString();
    return {
      dateKey: iso.slice(0, 10),
      hhmm: iso.slice(11, 16),
      hour: date.getUTCHours(),
      minute: date.getUTCMinutes(),
    };
  }
}

/**
 * Computes the next 2 upcoming scheduled batch timestamps in the configured timezone.
 */
export function computeNextScheduledRuns(
  times: [string, string],
  timeZone: string,
  now = new Date(),
): Array<{ slot: string; iso: string; label: string }> {
  const uniqueTimes = Array.from(new Set(times)).sort();
  const upcoming: Array<{ slot: string; iso: string; label: string }> = [];

  // Scan forward minute-aligned by checking candidate offsets over the next 48 hours
  // Fast deterministic approach: find local offset via formatter difference
  const cursor = new Date(now.getTime() + 60_000);
  cursor.setUTCSeconds(0, 0);

  for (let step = 0; step < 48 * 60 && upcoming.length < 2; step += 1) {
    const candidate = new Date(cursor.getTime() + step * 60_000);
    const parts = getZonedClockParts(candidate, timeZone);
    if (uniqueTimes.includes(parts.hhmm)) {
      const slot = `${parts.dateKey}@${parts.hhmm}`;
      if (!upcoming.some((u) => u.slot === slot)) {
        let label = `${parts.dateKey} ${parts.hhmm} (${timeZone})`;
        try {
          label = new Intl.DateTimeFormat("en-IN", {
            timeZone,
            weekday: "short",
            day: "2-digit",
            month: "short",
            hour: "2-digit",
            minute: "2-digit",
            hour12: true,
          }).format(candidate);
        } catch {
          // keep fallback label
        }
        upcoming.push({ slot, iso: candidate.toISOString(), label });
      }
      // Jump ahead 14 minutes since daily slots differ
      step += 14;
    }
  }
  return upcoming;
}

function rowToBatchRun(r: any): BatchRunRecord {
  return {
    id: String(r.id),
    triggerType: r.trigger_type ?? "manual",
    slotKey: r.slot_key ?? null,
    dryRun: Boolean(r.dry_run),
    status: r.status ?? "completed",
    foundNew: Number(r.found_new ?? 0),
    skippedDuplicate: Number(r.skipped_duplicate ?? 0),
    skippedNoImages: Number(r.skipped_no_images ?? 0),
    processed: Number(r.processed ?? 0),
    succeeded: Number(r.succeeded ?? 0),
    failed: Number(r.failed ?? 0),
    items: Array.isArray(r.items_json) ? (r.items_json as BatchRunItemOutcome[]) : [],
    summary: r.summary ?? null,
    error: r.error ?? null,
    startedAt: String(r.started_at),
    finishedAt: r.finished_at ? String(r.finished_at) : null,
  };
}

async function saveBatchRun(run: BatchRunRecord): Promise<BatchRunRecord> {
  const admin = getSupabaseAdminClient();
  if (admin) {
    const { data, error } = await admin
      .from("batch_runs")
      .upsert(
        {
          id: run.id,
          trigger_type: run.triggerType,
          slot_key: run.slotKey,
          dry_run: run.dryRun,
          status: run.status,
          found_new: run.foundNew,
          skipped_duplicate: run.skippedDuplicate,
          skipped_no_images: run.skippedNoImages,
          processed: run.processed,
          succeeded: run.succeeded,
          failed: run.failed,
          items_json: run.items,
          summary: run.summary,
          error: run.error,
          started_at: run.startedAt,
          finished_at: run.finishedAt,
        },
        { onConflict: "id" },
      )
      .select("*")
      .single();
    if (!error && data) return rowToBatchRun(data);
    if (error && !isSupabaseTableMissing(error, "batch_runs")) {
      console.warn("[ShiftStudio batch] Supabase batch_runs write error:", error.message);
    }
  }

  return mutateLocalJson<BatchRunRecord[], BatchRunRecord>(
    LOCAL_BATCH_FILE,
    () => [],
    (list) => {
      const idx = list.findIndex((r) => r.id === run.id);
      const next = [...list];
      if (idx >= 0) next[idx] = run;
      else next.unshift(run);
      return { next: next.slice(0, MAX_LOCAL_RUNS), result: run };
    },
  );
}

export async function listBatchRuns(limit = 30): Promise<BatchRunRecord[]> {
  const admin = getSupabaseAdminClient();
  if (admin) {
    const { data, error } = await admin
      .from("batch_runs")
      .select("*")
      .order("started_at", { ascending: false })
      .limit(limit);
    if (!error) return (data ?? []).map(rowToBatchRun);
    if (!isSupabaseTableMissing(error, "batch_runs")) {
      throw new Error(`Failed reading batch_runs: ${error.message}`);
    }
  }
  const list = await readLocalJson<BatchRunRecord[]>(LOCAL_BATCH_FILE, () => []);
  return list.slice(0, limit);
}

export async function hasBatchRunForSlot(slotKey: string): Promise<boolean> {
  const admin = getSupabaseAdminClient();
  if (admin) {
    const { data, error } = await admin
      .from("batch_runs")
      .select("id")
      .eq("slot_key", slotKey)
      .maybeSingle();
    if (!error) return Boolean(data?.id);
  }
  const list = await readLocalJson<BatchRunRecord[]>(LOCAL_BATCH_FILE, () => []);
  return list.some((r) => r.slotKey === slotKey);
}

export function isBatchCurrentlyRunning(): boolean {
  return Boolean(g.__shiftStudioBatchRunning);
}

/**
 * Executes a full DEQX `status="new"` batch run:
 *  - Deduplicates strictly against existing `pending_products` (by ticket_id or UUID)
 *  - Skips tickets with zero images
 *  - Runs up to `maxTickets` tickets sequentially through the 5-step AI pipeline
 *  - Never mutates DEQX ticket status (posts internal dedupe note when enabled)
 *  - Logs detailed per-ticket outcomes to `batch_runs` & emits `batch.completed` webhook
 */
export async function runDeqxNewBatch(params: {
  triggerType: "cron" | "internal_scheduler" | "manual" | "webhook";
  slotKey?: string | null;
  dryRun?: boolean;
  maxTickets?: number;
  sceneStyle?: SceneStyle;
  backdropPreset?: BackdropPresetId;
  secondShotMode?: SecondShotMode;
  postDeqxInternalNote?: boolean;
  customInstructions?: string;
}): Promise<BatchRunRecord> {
  if (g.__shiftStudioBatchRunning) {
    throw new Error("A DEQX batch run is already in progress. Please wait for it to finish.");
  }

  if (params.slotKey && (await hasBatchRunForSlot(params.slotKey))) {
    const skipped: BatchRunRecord = {
      id: crypto.randomUUID(),
      triggerType: params.triggerType,
      slotKey: null,
      dryRun: Boolean(params.dryRun),
      status: "skipped",
      foundNew: 0,
      skippedDuplicate: 0,
      skippedNoImages: 0,
      processed: 0,
      succeeded: 0,
      failed: 0,
      items: [],
      summary: `Scheduled slot ${params.slotKey} was already executed.`,
      error: null,
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
    };
    return skipped;
  }

  const runtime = await getResolvedStudioRuntime();
  const maxTickets = Math.max(
    1,
    Math.min(50, params.maxTickets ?? runtime.config.batchMaxTicketsPerRun),
  );
  const sceneStyle = params.sceneStyle ?? runtime.config.batchSceneStyle;
  const backdropPreset = params.backdropPreset ?? runtime.config.defaultBackdropPreset;
  const secondShotMode = params.secondShotMode ?? runtime.config.batchSecondShotMode;
  const postDeqxNote =
    params.postDeqxInternalNote ?? runtime.config.batchPostDeqxNote;
  const customInstructions =
    params.customInstructions ?? runtime.config.batchCustomInstructions;
  const dryRun = Boolean(params.dryRun);

  const run: BatchRunRecord = {
    id: crypto.randomUUID(),
    triggerType: params.triggerType,
    slotKey: dryRun ? null : (params.slotKey ?? null),
    dryRun,
    status: "running",
    foundNew: 0,
    skippedDuplicate: 0,
    skippedNoImages: 0,
    processed: 0,
    succeeded: 0,
    failed: 0,
    items: [],
    summary: null,
    error: null,
    startedAt: new Date().toISOString(),
    finishedAt: null,
  };

  g.__shiftStudioBatchRunning = true;
  await saveBatchRun(run);

  try {
    const [{ items: newTickets }, lookup] = await Promise.all([
      listNewDeqxTickets({ page: 1, size: 50, runtime }),
      getImportedTicketLookup(),
    ]);

    run.foundNew = newTickets.length;
    const candidates: typeof newTickets = [];

    for (const ticket of newTickets) {
      const ticketNumber = ticket.ticket_number || ticket.id;
      const title = cleanTicketTitle(ticket.subject || "", ticketNumber);
      const isDup =
        lookup.byTicketId.has(ticketNumber.toLowerCase()) ||
        lookup.byUuid.has(ticket.id.toLowerCase());

      if (isDup) {
        run.skippedDuplicate += 1;
        run.items.push({
          ticketId: ticketNumber,
          deqxTicketUuid: ticket.id,
          title,
          outcome: "skipped_duplicate",
        });
        continue;
      }

      const mdImages = extractImageUrlsFromMarkdown(ticket.description ?? "");
      if (dryRun && mdImages.length === 0) {
        // Attachments aren't fetched in list endpoint; flag likely no-image in dry run
        run.skippedNoImages += 1;
        run.items.push({
          ticketId: ticketNumber,
          deqxTicketUuid: ticket.id,
          title,
          outcome: "skipped_no_images",
        });
        continue;
      }

      candidates.push(ticket);
    }

    const slice = candidates.slice(0, maxTickets);

    if (dryRun) {
      for (const ticket of slice) {
        const ticketNumber = ticket.ticket_number || ticket.id;
        run.items.push({
          ticketId: ticketNumber,
          deqxTicketUuid: ticket.id,
          title: cleanTicketTitle(ticket.subject || "", ticketNumber),
          outcome: "would_import",
        });
      }
      run.status = "completed";
      run.summary = `Dry run: ${run.foundNew} DEQX status="new" ticket(s) found — ${slice.length} eligible to import, ${run.skippedDuplicate} already tracked, ${run.skippedNoImages} without markdown images.`;
      run.finishedAt = new Date().toISOString();
      return await saveBatchRun(run);
    }

    for (const ticket of slice) {
      const ticketNumber = ticket.ticket_number || ticket.id;
      const title = cleanTicketTitle(ticket.subject || "", ticketNumber);
      const itemStart = Date.now();
      run.processed += 1;

      try {
        const initRes = await initDeqxTicketStep({
          ticketRef: ticket.id,
          sceneStyle,
          backdropPreset,
          secondShotMode,
          customInstructions: customInstructions || undefined,
          postDeqxInternalNote: postDeqxNote,
          forceReimport: false,
          sourceType:
            params.triggerType === "cron" || params.triggerType === "internal_scheduler"
              ? "batch_cron"
              : params.triggerType === "webhook"
                ? "webhook"
                : "deqx",
          batchRunId: run.id,
        });

        if (initRes.skippedDuplicate) {
          run.processed -= 1;
          run.skippedDuplicate += 1;
          run.items.push({
            ticketId: initRes.record.ticketId,
            deqxTicketUuid: ticket.id,
            title,
            outcome: "skipped_duplicate",
          });
          continue;
        }

        const finalized = await runFullTicketPipeline({
          ticketId: initRes.record.ticketId,
          sceneStyle,
          backdropPreset,
          secondShotMode,
          customInstructions: customInstructions || undefined,
        });

        if (finalized.status === "ERROR_AI_GENERATION") {
          run.failed += 1;
          run.items.push({
            ticketId: finalized.ticketId,
            deqxTicketUuid: ticket.id,
            title: finalized.title || title,
            outcome: "failed",
            status: finalized.status,
            error: finalized.lastError ?? "AI generation failed",
            durationMs: Date.now() - itemStart,
          });
        } else {
          run.succeeded += 1;
          run.items.push({
            ticketId: finalized.ticketId,
            deqxTicketUuid: ticket.id,
            title: finalized.title || title,
            outcome: "succeeded",
            status: finalized.status,
            avgQaScore: finalized.aiValidationSummary?.averageScore ?? null,
            durationMs: Date.now() - itemStart,
          });
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/contains no HTTPS product images/i.test(msg)) {
          run.processed -= 1;
          run.skippedNoImages += 1;
          run.items.push({
            ticketId: ticketNumber,
            deqxTicketUuid: ticket.id,
            title,
            outcome: "skipped_no_images",
            error: msg,
          });
        } else {
          run.failed += 1;
          run.items.push({
            ticketId: ticketNumber,
            deqxTicketUuid: ticket.id,
            title,
            outcome: "failed",
            error: msg,
            durationMs: Date.now() - itemStart,
          });
        }
      }
      await saveBatchRun(run);
    }

    run.status =
      run.failed > 0 && run.succeeded > 0
        ? "partial"
        : run.failed > 0 && run.succeeded === 0
          ? "failed"
          : "completed";
    run.summary = `Scanned ${run.foundNew} new DEQX ticket(s): ${run.succeeded} ready for review, ${run.failed} failed, ${run.skippedDuplicate} duplicate(s) skipped.`;
    run.finishedAt = new Date().toISOString();
    const saved = await saveBatchRun(run);

    await dispatchOutboundWebhook({
      event: "batch.completed",
      payload: {
        batchRunId: saved.id,
        triggerType: saved.triggerType,
        status: saved.status,
        foundNew: saved.foundNew,
        processed: saved.processed,
        succeeded: saved.succeeded,
        failed: saved.failed,
        skippedDuplicate: saved.skippedDuplicate,
        summary: saved.summary,
      },
    });

    return saved;
  } catch (err) {
    run.status = "failed";
    run.error = err instanceof Error ? err.message : String(err);
    run.summary = `Batch failed: ${run.error}`;
    run.finishedAt = new Date().toISOString();
    return await saveBatchRun(run);
  } finally {
    g.__shiftStudioBatchRunning = false;
  }
}

/**
 * Starts the built-in self-hosted twice-daily DEQX batch scheduler loop (checks every 60s).
 * Ideal for Node.js VPS / Docker deployments; safe alongside Vercel Cron thanks to `slotKey` lock.
 */
export function startInternalBatchScheduler(): void {
  if (g.__shiftStudioSchedulerStarted) return;
  if (process.env.ENABLE_INTERNAL_SCHEDULER?.trim().toLowerCase() === "false") return;
  if (process.env.VERCEL === "1") return; // Vercel runs vercel.json cron instead

  g.__shiftStudioSchedulerStarted = true;

  const tick = async () => {
    try {
      if (g.__shiftStudioBatchRunning) return;
      const runtime = await getResolvedStudioRuntime();
      if (!runtime.config.batchEnabled) return;
      if (!runtime.secrets.deqxUserToken && !runtime.secrets.deqxApiToken) return;

      const clock = getZonedClockParts(new Date(), runtime.config.batchTimezone);
      if (!runtime.config.batchTimes.includes(clock.hhmm)) return;

      const slotKey = `${clock.dateKey}@${clock.hhmm}`;
      if (await hasBatchRunForSlot(slotKey)) return;

      console.info(
        `[ShiftStudio Scheduler] Triggering scheduled DEQX batch for slot ${slotKey} (${runtime.config.batchTimezone})`,
      );
      await runDeqxNewBatch({
        triggerType: "internal_scheduler",
        slotKey,
      });
    } catch (err) {
      console.error("[ShiftStudio Scheduler] Tick error:", err);
    }
  };

  const timer = setInterval(() => {
    void tick();
  }, 60_000);
  if (typeof timer.unref === "function") timer.unref();
}
