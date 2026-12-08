import crypto from "node:crypto";
import type { WebhookDeliveryRecord } from "@/lib/ai-queue/types";
import { assertSafeImageUrl } from "@/lib/ai-queue/url-safety.server";
import { signWebhookPayload } from "@/lib/crypto.server";
import {
  getResolvedStudioRuntime,
  type WebhookEventType,
} from "@/lib/settings.server";
import { mutateLocalJson, readLocalJson } from "@/lib/storage/local-db";
import { getSupabaseAdminClient, isSupabaseTableMissing } from "@/lib/supabase/server";

const LOCAL_DELIVERIES_FILE = "webhook-deliveries.json";
const MAX_LOCAL_LOGS = 100;

export async function recordWebhookDelivery(entry: WebhookDeliveryRecord): Promise<void> {
  return recordDelivery(entry);
}

async function recordDelivery(entry: WebhookDeliveryRecord): Promise<void> {
  const admin = getSupabaseAdminClient();
  if (admin) {
    const { error } = await admin.from("webhook_deliveries").insert({
      id: entry.id,
      event_type: entry.eventType,
      target_url: entry.targetUrl,
      http_status: entry.httpStatus,
      ok: entry.ok,
      duration_ms: entry.durationMs,
      payload_summary: entry.payloadSummary,
      response_snippet: entry.responseSnippet,
      error: entry.error,
      delivered_at: entry.deliveredAt,
    });
    if (!error) return;
    if (!isSupabaseTableMissing(error, "webhook_deliveries")) {
      console.warn("[ShiftStudio webhook] Failed logging delivery:", error.message);
      return;
    }
  }

  await mutateLocalJson<WebhookDeliveryRecord[], void>(
    LOCAL_DELIVERIES_FILE,
    () => [],
    (list) => ({
      next: [entry, ...list].slice(0, MAX_LOCAL_LOGS),
      result: undefined,
    }),
  ).catch(() => undefined);
}

export async function listWebhookDeliveries(
  limit = 40,
): Promise<WebhookDeliveryRecord[]> {
  const admin = getSupabaseAdminClient();
  if (admin) {
    const { data, error } = await admin
      .from("webhook_deliveries")
      .select("*")
      .order("delivered_at", { ascending: false })
      .limit(limit);
    if (!error) {
      return (data ?? []).map((r: any) => ({
        id: String(r.id),
        eventType: String(r.event_type),
        targetUrl: String(r.target_url),
        httpStatus: r.http_status !== null ? Number(r.http_status) : null,
        ok: Boolean(r.ok),
        durationMs: r.duration_ms !== null ? Number(r.duration_ms) : null,
        payloadSummary: (r.payload_summary as Record<string, unknown>) ?? {},
        responseSnippet: r.response_snippet ?? null,
        error: r.error ?? null,
        deliveredAt: String(r.delivered_at),
      }));
    }
    if (!isSupabaseTableMissing(error, "webhook_deliveries")) {
      throw new Error(`Failed reading webhook deliveries: ${error.message}`);
    }
  }

  const all = await readLocalJson<WebhookDeliveryRecord[]>(
    LOCAL_DELIVERIES_FILE,
    () => [],
  );
  return all.slice(0, limit);
}

/**
 * Emits a signed outbound JSON webhook event (HMAC-SHA256 in `X-ShiftStudio-Signature`).
 * Non-blocking: never throws for normal lifecycle calls unless `forceSend` is requested.
 */
export async function dispatchOutboundWebhook(params: {
  event: WebhookEventType | "webhook.test";
  payload: Record<string, unknown>;
  forceSend?: boolean;
  urlOverride?: string;
}): Promise<WebhookDeliveryRecord | null> {
  const runtime = await getResolvedStudioRuntime();
  const targetUrl = (params.urlOverride ?? runtime.config.outboundWebhookUrl).trim();

  if (!params.forceSend) {
    if (!runtime.config.outboundWebhookEnabled || !targetUrl) return null;
    if (
      params.event !== "webhook.test" &&
      !runtime.config.outboundWebhookEvents.includes(params.event)
    ) {
      return null;
    }
  } else if (!targetUrl) {
    throw new Error("Outbound webhook URL is required.");
  }

  // Validate SSRF safety (allow http://localhost only in non-production for local test receivers)
  const allowLocalHttp =
    process.env.NODE_ENV !== "production" &&
    /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//i.test(targetUrl);
  if (!allowLocalHttp) {
    try {
      assertSafeImageUrl(targetUrl, "");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const failed: WebhookDeliveryRecord = {
        id: crypto.randomUUID(),
        eventType: params.event,
        targetUrl,
        httpStatus: null,
        ok: false,
        durationMs: 0,
        payloadSummary: params.payload,
        responseSnippet: null,
        error: `Blocked webhook URL: ${msg}`,
        deliveredAt: new Date().toISOString(),
      };
      await recordDelivery(failed);
      return failed;
    }
  }

  const envelope = {
    id: crypto.randomUUID(),
    event: params.event,
    source: "ShiftStudio",
    store: runtime.config.storeName,
    timestamp: new Date().toISOString(),
    data: params.payload,
  };
  const body = JSON.stringify(envelope);
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "User-Agent": "ShiftStudio-Webhook/1.0",
    "X-ShiftStudio-Event": params.event,
    "X-ShiftStudio-Delivery": envelope.id,
  };
  if (runtime.secrets.outboundWebhookSecret) {
    headers["X-ShiftStudio-Signature"] = signWebhookPayload(
      body,
      runtime.secrets.outboundWebhookSecret,
    );
  }

  const startedAt = Date.now();
  try {
    const res = await fetch(targetUrl, {
      method: "POST",
      headers,
      body,
      signal: AbortSignal.timeout(10000),
    });
    const text = (await res.text()).slice(0, 300);
    const rec: WebhookDeliveryRecord = {
      id: envelope.id,
      eventType: params.event,
      targetUrl,
      httpStatus: res.status,
      ok: res.ok,
      durationMs: Date.now() - startedAt,
      payloadSummary: params.payload,
      responseSnippet: text || null,
      error: res.ok ? null : `HTTP ${res.status}`,
      deliveredAt: new Date().toISOString(),
    };
    await recordDelivery(rec);
    return rec;
  } catch (err) {
    const rec: WebhookDeliveryRecord = {
      id: envelope.id,
      eventType: params.event,
      targetUrl,
      httpStatus: null,
      ok: false,
      durationMs: Date.now() - startedAt,
      payloadSummary: params.payload,
      responseSnippet: null,
      error: err instanceof Error ? err.message : String(err),
      deliveredAt: new Date().toISOString(),
    };
    await recordDelivery(rec);
    return rec;
  }
}

/**
 * Dispatches both the configured global outbound webhook (if enabled & subscribed)
 * and an optional per-ticket `callbackUrl` provided at ingest time (avoiding duplicate delivery if identical).
 */
export async function dispatchLifecycleWebhook(params: {
  event: WebhookEventType;
  payload: Record<string, unknown>;
  callbackUrl?: string | null;
}): Promise<void> {
  const runtime = await getResolvedStudioRuntime();
  const globalUrl = runtime.config.outboundWebhookUrl.trim();
  const cbUrl = params.callbackUrl?.trim() || "";

  const tasks: Promise<unknown>[] = [
    dispatchOutboundWebhook({
      event: params.event,
      payload: params.payload,
    }),
  ];

  if (cbUrl && (!runtime.config.outboundWebhookEnabled || cbUrl !== globalUrl)) {
    tasks.push(
      dispatchOutboundWebhook({
        event: params.event,
        payload: params.payload,
        forceSend: true,
        urlOverride: cbUrl,
      }).catch(() => null),
    );
  }

  await Promise.allSettled(tasks);
}

