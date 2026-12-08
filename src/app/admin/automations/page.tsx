"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CheckCircle2,
  ChevronDown,
  Clock,
  Eye,
  KeyRound,
  Loader2,
  RefreshCw,
  Save,
  Send,
  Webhook,
  XCircle,
  Zap,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { PageHeader } from "@/components/admin/PageHeader";
import { StatCard } from "@/components/admin/StatCard";
import { BackdropPresetSelect } from "@/components/admin/ai-queue/BackdropPresetSelect";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/primitives";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { mapBackdropPresetToLegacySceneStyle } from "@/lib/ai-queue/backdrop-presets";
import type {
  BackdropPresetId,
  BatchRunRecord,
  SceneStyle,
  SecondShotMode,
  WebhookDeliveryRecord,
} from "@/lib/ai-queue/types";
import { apiJson } from "@/lib/api-client";
import { formatDurationMs, formatRelativeTime } from "@/lib/format";
import { cn } from "@/lib/utils";

interface AutomationsResponse {
  ingestWorker?: {
    dispatchMode: "node_worker" | "vercel_after";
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
  };
  scheduler: {
    enabled: boolean;
    running: boolean;
    timezone: string;
    times: [string, string];
    maxTicketsPerRun: number;
    sceneStyle: SceneStyle;
    backdropPreset?: BackdropPresetId;
    secondShotMode: SecondShotMode;
    postDeqxNote: boolean;
    customInstructions: string;
    deqxConfigured: boolean;
    cronSecretConfigured: boolean;
    nextRuns: Array<{ slot: string; iso: string; label: string }>;
  };
  outboundWebhook: {
    enabled: boolean;
    url: string;
    events: string[];
    secretConfigured: boolean;
  };
  batchRuns: BatchRunRecord[];
  deliveries: WebhookDeliveryRecord[];
}

export default function AutomationsPage() {
  const qc = useQueryClient();
  const autoQ = useQuery({
    queryKey: ["admin", "automations"],
    queryFn: () => apiJson<AutomationsResponse>("/api/admin/automations"),
    refetchInterval: (query) => {
      const w = query.state.data?.ingestWorker;
      return w && (w.activeCount > 0 || w.queuedInDb > 0 || w.processingActiveInDb > 0)
        ? 4_000
        : false;
    },
  });

  const [enabled, setEnabled] = useState(false);
  const [timezone, setTimezone] = useState("Asia/Kolkata");
  const [time1, setTime1] = useState("09:00");
  const [time2, setTime2] = useState("21:00");
  const [maxTickets, setMaxTickets] = useState(10);
  const [backdropPreset, setBackdropPreset] = useState<BackdropPresetId>("auto");
  const [secondShotMode, setSecondShotMode] =
    useState<SecondShotMode>("midshot_detail");
  const [postDeqxNote, setPostDeqxNote] = useState(true);
  const [expandedRun, setExpandedRun] = useState<string | null>(null);

  useEffect(() => {
    const s = autoQ.data?.scheduler;
    if (!s) return;
    setEnabled(s.enabled);
    setTimezone(s.timezone);
    setTime1(s.times[0]);
    setTime2(s.times[1]);
    setMaxTickets(s.maxTicketsPerRun);
    setBackdropPreset(
      s.backdropPreset ??
        (s.sceneStyle === "neutral_studio" ? "neutral_studio" : "auto"),
    );
    setSecondShotMode(s.secondShotMode);
    setPostDeqxNote(s.postDeqxNote);
  }, [autoQ.data]);

  const sweepMut = useMutation({
    mutationFn: () =>
      apiJson<{
        ok: boolean;
        queuedFound: number;
        staleFound: number;
        requeued: string[];
        failedMaxRetries: string[];
      }>("/api/cron/ingest-sweep", { method: "POST" }),
    onSuccess: (res) => {
      if (res.requeued.length > 0 || res.failedMaxRetries.length > 0) {
        toast.success(
          `Swept queue: ${res.requeued.length} re-dispatched, ${res.failedMaxRetries.length} marked error after max retries.`,
        );
      } else {
        toast.success("Queue healthy — no orphaned or stuck tickets found.");
      }
      qc.invalidateQueries({ queryKey: ["admin", "automations"] });
      qc.invalidateQueries({ queryKey: ["ai-queue"] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const saveScheduleMut = useMutation({
    mutationFn: () =>
      apiJson("/api/admin/settings", {
        method: "PATCH",
        json: {
          config: {
            batchEnabled: enabled,
            batchTimezone: timezone,
            batchTimes: [time1, time2],
            batchMaxTicketsPerRun: Math.max(1, Math.min(50, maxTickets)),
            batchSceneStyle: mapBackdropPresetToLegacySceneStyle(backdropPreset, "auto"),
            defaultBackdropPreset: backdropPreset,
            batchSecondShotMode: secondShotMode,
            batchPostDeqxNote: postDeqxNote,
          },
        },
      }),
    onSuccess: () => {
      toast.success(
        enabled
          ? "Fallback DEQX batch schedule enabled."
          : "Fallback DEQX batch schedule paused (real-time Push API active).",
      );
      qc.invalidateQueries({ queryKey: ["admin", "automations"] });
      qc.invalidateQueries({ queryKey: ["admin", "dashboard"] });
      qc.invalidateQueries({ queryKey: ["admin", "settings"] });
      qc.invalidateQueries({ queryKey: ["ai-queue", "diagnostics"] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const runBatchMut = useMutation({
    mutationFn: (dryRun: boolean) =>
      apiJson<{ run: BatchRunRecord }>("/api/cron/deqx-batch", {
        method: "POST",
        json: {
          dryRun,
          maxTickets,
          sceneStyle: mapBackdropPresetToLegacySceneStyle(backdropPreset, "auto"),
          backdropPreset,
          secondShotMode,
          postDeqxInternalNote: postDeqxNote,
        },
      }),
    onSuccess: ({ run }) => {
      if (run.status === "failed") toast.error(run.summary || run.error || "Batch failed");
      else toast.success(run.summary || "Fallback batch executed.");
      setExpandedRun(run.id);
      qc.invalidateQueries({ queryKey: ["admin", "automations"] });
      qc.invalidateQueries({ queryKey: ["admin", "dashboard"] });
      qc.invalidateQueries({ queryKey: ["ai-queue"] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const testWebhookMut = useMutation({
    mutationFn: () =>
      apiJson<{ ok: boolean; message: string }>("/api/admin/settings/test", {
        method: "POST",
        json: { target: "webhook" },
      }),
    onSuccess: (res) => {
      if (res.ok) toast.success(res.message);
      else toast.error(res.message);
      qc.invalidateQueries({ queryKey: ["admin", "automations"] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const data = autoQ.data;
  const worker = data?.ingestWorker;
  const totalSucceeded = (data?.batchRuns ?? []).reduce((s, r) => s + r.succeeded, 0);
  const webhookOkCount = (data?.deliveries ?? []).filter((d) => d.ok).length;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Push API & Event Pipeline"
        title="Push API & Webhooks"
        description="Real-time 3-step DEQX Push API (/api/v1/ingest/*) with automatic async AI worker, outbound v2.0 ShiftNStyle webhooks, and optional fallback batch polling."
        actions={
          <>
            <Button
              variant="outline"
              size="sm"
              onClick={() => autoQ.refetch()}
              disabled={autoQ.isFetching}
              className="gap-1.5"
            >
              <RefreshCw className={cn("h-3.5 w-3.5 text-muted-foreground", autoQ.isFetching && "animate-spin")} />
              Refresh
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={sweepMut.isPending}
              onClick={() => sweepMut.mutate()}
              className="gap-1.5"
            >
              {sweepMut.isPending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5 text-[#0b1933] dark:text-[#f4f6fb]" />
              )}
              Sweep Stuck Jobs
            </Button>
            <Button asChild size="sm" className="gap-1.5">
              <Link href="/admin/settings?tab=webhooks">
                <KeyRound className="h-3.5 w-3.5" />
                API Keys &amp; Snippets
              </Link>
            </Button>
          </>
        }
      />

      {/* Primary: Real-Time DEQX Push API & Async Worker Card */}
      <section className="bento-aurora relative overflow-hidden rounded-[26px] p-6 space-y-4">
        <div className="mint-hairline pointer-events-none absolute inset-x-0 top-0 opacity-85" />
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="mint" className="text-[10px]">
                Real-Time Active
              </Badge>
              <Badge variant="outline" className="font-mono text-[10px]">
                {worker?.dispatchMode === "vercel_after"
                  ? "Serverless after() Step Chain"
                  : "Node Bounded Worker"}
              </Badge>
              {worker?.sweeperStarted && (
                <Badge variant="success" className="text-[10px]">
                  30s Recovery Sweeper ON
                </Badge>
              )}
            </div>
            <h2 className="font-display text-lg font-medium tracking-[-0.02em] text-foreground pt-1">
              3-Step DEQX Push API &amp; Async AI Worker
            </h2>
            <p className="text-xs text-muted-foreground max-w-2xl">
              DEQX calls{" "}
              <code className="font-mono text-[11px] text-foreground">POST /api/v1/ingest/tickets</code>{" "}
              (or <code className="font-mono text-[11px] text-foreground">/presign</code> for &gt;4.5 MB files) at ticket creation → receives{" "}
              <strong className="text-foreground">202 Accepted</strong> immediately → ShiftStudio starts Gemini Shot 1, Draft, Shot 2 &amp; Vision QA automatically.
            </p>
          </div>
          <div className="text-right text-[11px] text-muted-foreground font-mono">
            <div>Concurrency: {worker?.activeCount ?? 0}/{worker?.maxConcurrency ?? 2}</div>
            <div>Stale timeout: {worker?.staleTimeoutMinutes ?? 5}m</div>
            <div>Last sweep: {formatRelativeTime(worker?.lastSweepAt ?? null)}</div>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div className="bento-tile-dark rounded-2xl px-4 py-3">
            <p className="text-[10px] uppercase tracking-wider text-[#9db0ce]">Queued</p>
            <p className="mt-1 font-display text-xl font-medium tabular-nums text-white">
              {worker?.queuedInDb ?? 0}
            </p>
          </div>
          <div className="bento-tile-dark rounded-2xl px-4 py-3">
            <p className="text-[10px] uppercase tracking-wider text-[#9db0ce]">Processing AI</p>
            <p className="mt-1 font-display text-xl font-medium tabular-nums text-[#f4f6fb]">
              {worker?.processingActiveInDb ?? 0}
            </p>
          </div>
          <div className="bento-tile-dark rounded-2xl px-4 py-3">
            <p className="text-[10px] uppercase tracking-wider text-[#9db0ce]">Stale / Stuck</p>
            <p
              className={cn(
                "mt-1 font-display text-xl font-medium tabular-nums",
                (worker?.staleInDb ?? 0) > 0 ? "text-amber-300" : "text-white",
              )}
            >
              {worker?.staleInDb ?? 0}
            </p>
          </div>
          <div className="bento-tile-dark rounded-2xl px-4 py-3">
            <p className="text-[10px] uppercase tracking-wider text-[#9db0ce]">Auto-Publish QA Min</p>
            <p className="mt-1 font-display text-xl font-medium tabular-nums text-white">
              {worker?.autoPublishMinQaScore ?? 80}
            </p>
          </div>
        </div>
      </section>

      {/* KPI Row */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard
          label="Fallback Batch"
          value={enabled ? "2× Daily" : "Paused"}
          icon={Clock}
          tone={enabled ? "mint" : "default"}
          hint={enabled ? `${time1} & ${time2} (${timezone})` : "Not needed with Push API"}
        />
        <StatCard
          label="URL Mirroring"
          value={worker?.autoMirrorUrls === false ? "Direct" : "Auto-Pin"}
          icon={Zap}
          tone="mint"
          hint="Pins remote HTTPS images on ingest"
        />
        <StatCard
          label="Batch Imported"
          value={totalSucceeded}
          icon={CheckCircle2}
          tone="success"
          hint={`Across ${data?.batchRuns.length ?? 0} logged run(s)`}
        />
        <StatCard
          label="Webhook Deliveries"
          value={`${webhookOkCount}/${data?.deliveries.length ?? 0}`}
          icon={Webhook}
          tone={data?.outboundWebhook.enabled ? "success" : "default"}
          hint={data?.outboundWebhook.enabled ? "v2.0 Outbound ON" : "Outbound disabled"}
        />
      </div>

      {/* Optional Fallback Batch Schedule Configuration Form */}
      <section className="bento-glass relative overflow-hidden rounded-[26px] p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/65 pb-4">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="font-display text-lg font-medium tracking-[-0.02em] text-foreground">
                Optional Fallback DEQX Batch
              </h2>
              <Badge variant={enabled ? "mint" : "secondary"} className="text-[10px]">
                {enabled ? "Active" : "Paused by default"}
              </Badge>
            </div>
            <p className="text-xs text-muted-foreground mt-0.5">
              Not required when DEQX pushes via <code className="font-mono text-[11px]">/api/v1/ingest/tickets</code>. Kept as a duplicate-safe manual catch-up safety net.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <Button
              variant="outline"
              size="sm"
              disabled={runBatchMut.isPending || !data?.scheduler.deqxConfigured}
              onClick={() => runBatchMut.mutate(true)}
              className="h-8 gap-1.5 text-xs"
            >
              <Eye className="h-3.5 w-3.5 text-muted-foreground" />
              Dry Run
            </Button>
            <Button
              variant="chip"
              size="sm"
              disabled={runBatchMut.isPending || !data?.scheduler.deqxConfigured}
              onClick={() => runBatchMut.mutate(false)}
              className="h-8 gap-1.5 text-xs"
            >
              {runBatchMut.isPending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Zap className="h-3.5 w-3.5 text-[#f4f6fb]" />
              )}
              Run Catch-Up Now
            </Button>
            <label className="flex items-center gap-2 text-xs font-medium cursor-pointer pl-1">
              <Switch checked={enabled} onCheckedChange={setEnabled} />
              {enabled ? "Auto ON" : "Paused"}
            </label>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
          <div className="space-y-1.5">
            <Label htmlFor="slot-1">Daily Run #1 (24h)</Label>
            <Input
              id="slot-1"
              type="time"
              value={time1}
              onChange={(e) => setTime1(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="slot-2">Daily Run #2 (24h)</Label>
            <Input
              id="slot-2"
              type="time"
              value={time2}
              onChange={(e) => setTime2(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="slot-tz">Timezone (IANA)</Label>
            <Input
              id="slot-tz"
              value={timezone}
              onChange={(e) => setTimezone(e.target.value)}
              placeholder="Asia/Kolkata"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="slot-max">Max Tickets / Batch</Label>
            <Input
              id="slot-max"
              type="number"
              min={1}
              max={50}
              value={maxTickets}
              onChange={(e) => setMaxTickets(Number(e.target.value) || 10)}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="batch-scene">Default Editorial Backdrop</Label>
            <BackdropPresetSelect
              id="batch-scene"
              value={backdropPreset}
              onValueChange={setBackdropPreset}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="batch-shot2">Default Shot 2 Mode</Label>
            <Select
              value={secondShotMode}
              onValueChange={(v) => setSecondShotMode(v as SecondShotMode)}
            >
              <SelectTrigger id="batch-shot2" className="text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="midshot_detail">3/4 Mid-Shot Detail</SelectItem>
                <SelectItem value="back_view">Full-Length Back View</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="sm:col-span-2 flex items-end justify-between gap-3 rounded-xl border border-border/60 bg-muted/25 px-3.5 py-2.5">
            <div>
              <p className="text-xs font-medium">Post DEQX internal dedupe note</p>
              <p className="text-[11px] text-muted-foreground">
                Staff-only comment; never alters ticket status.
              </p>
            </div>
            <Switch checked={postDeqxNote} onCheckedChange={setPostDeqxNote} />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div className="text-[11px] text-muted-foreground">
            Cron endpoint:{" "}
            <code className="rounded bg-muted px-1.5 py-0.5 font-mono">
              POST /api/cron/deqx-batch
            </code>{" "}
            · protected by <code className="font-mono">CRON_SECRET</code> or inbound API key.
          </div>
          <Button
            size="sm"
            disabled={saveScheduleMut.isPending}
            onClick={() => saveScheduleMut.mutate()}
            className="gap-1.5"
          >
            {saveScheduleMut.isPending ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Save className="h-3.5 w-3.5" />
            )}
            Save Schedule
          </Button>
        </div>
      </section>

      {/* Batch Run History */}
      <section className="bento-glass overflow-hidden rounded-[26px]">
        <header className="flex items-center justify-between border-b border-border/60 px-6 py-4.5">
          <div>
            <h2 className="font-display text-lg font-medium tracking-[-0.02em] text-foreground">
              Batch Run History
            </h2>
            <p className="text-xs text-muted-foreground">
              Click any run to inspect per-ticket outcomes (succeeded, skipped duplicates, errors)
            </p>
          </div>
        </header>
        {(data?.batchRuns ?? []).length === 0 ? (
          <div className="px-6 py-14 text-center text-xs text-muted-foreground">
            No batch runs yet. Click <strong>Dry Run</strong> or{" "}
            <strong>Run Batch Now</strong> above to test.
          </div>
        ) : (
          <div className="divide-y divide-border/50">
            {(data?.batchRuns ?? []).map((run) => {
              const isOpen = expandedRun === run.id;
              return (
                <Collapsible
                  key={run.id}
                  open={isOpen}
                  onOpenChange={(open) => setExpandedRun(open ? run.id : null)}
                >
                  <CollapsibleTrigger className="flex w-full flex-wrap items-center justify-between gap-3 px-6 py-4 text-left transition-colors hover:bg-accent/35 cursor-pointer">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge
                          variant={
                            run.status === "completed"
                              ? "success"
                              : run.status === "partial"
                                ? "warning"
                                : run.status === "failed"
                                  ? "danger"
                                  : "secondary"
                          }
                          className="text-[10px] capitalize"
                        >
                          {run.dryRun ? "Dry Run" : run.status}
                        </Badge>
                        <Badge variant="outline" className="text-[10px] capitalize">
                          {run.triggerType.replace("_", " ")}
                        </Badge>
                        {run.slotKey && (
                          <span className="font-mono text-[10px] text-muted-foreground">
                            slot {run.slotKey}
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-foreground">
                        {run.summary || `Found ${run.foundNew} new · ${run.succeeded} succeeded`}
                      </p>
                    </div>
                    <div className="flex items-center gap-3 text-[11px] text-muted-foreground shrink-0">
                      <span className="font-mono tabular-nums">
                        +{run.succeeded} ok · {run.skippedDuplicate} dup · {run.failed} err
                      </span>
                      <span>{formatRelativeTime(run.startedAt)}</span>
                      <ChevronDown
                        className={cn("h-4 w-4 transition", isOpen && "rotate-180")}
                      />
                    </div>
                  </CollapsibleTrigger>
                  <CollapsibleContent className="border-t border-border/50 bg-muted/30 px-6 py-3.5">
                    {run.items.length === 0 ? (
                      <p className="text-xs text-muted-foreground">
                        {run.error || "No per-ticket entries recorded."}
                      </p>
                    ) : (
                      <ul className="space-y-1.5 text-xs">
                        {run.items.map((item, idx) => (
                          <li
                            key={`${item.ticketId}-${idx}`}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/60 bg-card/90 px-3.5 py-2.5"
                          >
                            <div className="min-w-0">
                              <span className="font-mono text-[11px] font-semibold">
                                {item.ticketId}
                              </span>{" "}
                              <span className="text-muted-foreground">— {item.title}</span>
                              {item.error && (
                                <p className="text-[11px] text-rose-700 dark:text-rose-300 mt-0.5">
                                  {item.error}
                                </p>
                              )}
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              {item.durationMs !== undefined && (
                                <span className="font-mono text-[10px] text-muted-foreground">
                                  {formatDurationMs(item.durationMs)}
                                </span>
                              )}
                              <Badge
                                variant={
                                  item.outcome === "succeeded" || item.outcome === "would_import"
                                    ? "success"
                                    : item.outcome === "failed"
                                      ? "danger"
                                      : "secondary"
                                }
                                className="text-[10px]"
                              >
                                {item.outcome.replace("_", " ")}
                              </Badge>
                            </div>
                          </li>
                        ))}
                      </ul>
                    )}
                  </CollapsibleContent>
                </Collapsible>
              );
            })}
          </div>
        )}
      </section>

      {/* Outbound Webhook Deliveries */}
      <section className="bento-glass overflow-hidden rounded-[26px]">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 px-6 py-4.5">
          <div>
            <h2 className="font-display text-lg font-medium tracking-[-0.02em] text-foreground">
              Outbound Webhook Deliveries
            </h2>
            <p className="text-xs text-muted-foreground">
              {data?.outboundWebhook.url
                ? `Target: ${data.outboundWebhook.url}`
                : "Configure an outbound webhook URL in API Keys & Settings to push queue events."}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {data?.outboundWebhook.url && (
              <Button
                variant="outline"
                size="sm"
                className="h-8 text-xs gap-1.5"
                disabled={testWebhookMut.isPending}
                onClick={() => testWebhookMut.mutate()}
              >
                <Send className="h-3 w-3" />
                Send Test Ping
              </Button>
            )}
            <Button asChild variant="ghost" size="sm" className="h-8 text-xs">
              <Link href="/admin/settings?tab=webhooks">Configure</Link>
            </Button>
          </div>
        </header>

        {(data?.deliveries ?? []).length === 0 ? (
          <div className="px-6 py-12 text-center text-xs text-muted-foreground">
            No outbound webhook deliveries logged yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-muted/40 text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground border-b border-border/60">
                <tr>
                  <th className="px-4 py-2.5 text-left">Status</th>
                  <th className="px-4 py-2.5 text-left">Event</th>
                  <th className="px-4 py-2.5 text-left">Endpoint</th>
                  <th className="px-4 py-2.5 text-left">Latency</th>
                  <th className="px-4 py-2.5 text-left">When</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/50">
                {(data?.deliveries ?? []).map((d) => (
                  <tr key={d.id}>
                    <td className="px-4 py-2.5">
                      {d.ok ? (
                        <Badge variant="success" className="text-[10px] gap-1">
                          <CheckCircle2 className="h-2.5 w-2.5" />
                          {d.httpStatus}
                        </Badge>
                      ) : (
                        <Badge variant="danger" className="text-[10px] gap-1">
                          <XCircle className="h-2.5 w-2.5" />
                          {d.httpStatus ?? "ERR"}
                        </Badge>
                      )}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-[11px]">{d.eventType}</td>
                    <td className="px-4 py-2.5 max-w-[280px] truncate text-muted-foreground">
                      {d.targetUrl}
                      {d.error && (
                        <span className="block text-[10px] text-rose-600 dark:text-rose-400">
                          {d.error}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-[11px]">
                      {formatDurationMs(d.durationMs)}
                    </td>
                    <td className="px-4 py-2.5 text-muted-foreground">
                      {formatRelativeTime(d.deliveredAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
