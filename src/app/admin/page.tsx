"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowRight,
  ArrowUpRight,
  Clock,
  Download,
  Image as ImageIcon,
  KeyRound,
  Loader2,
  Sparkles,
  Upload,
  Webhook,
  Zap,
} from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import {
  Area,
  AreaChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { toast } from "sonner";
import {
  AuroraAiOrbVisual,
  GlowingCapsuleBarChart,
  SegmentedAuroraDonut,
  type CapsuleBarItem,
  type DonutSegment,
} from "@/components/admin/BentoCharts";
import { PageHeader } from "@/components/admin/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/primitives";
import type {
  BatchRunRecord,
  PendingProductRecord,
  WebhookDeliveryRecord,
} from "@/lib/ai-queue/types";
import { apiJson } from "@/lib/api-client";
import {
  formatINR,
  formatRelativeTime,
  resolvePublicImageSrc,
} from "@/lib/format";
import { cn } from "@/lib/utils";

interface DashboardResponse {
  storeName: string;
  brandName: string;
  aiProvider: "gemini" | "openai" | "mock";
  dbBackend: "supabase" | "local";
  mediaBackend: "s3" | "supabase-storage" | "local-disk";
  cdnBaseUrl: string;
  counts: {
    ALL: number;
    NEEDS_ATTENTION: number;
    QUEUED: number;
    PROCESSING_AI: number;
    READY_FOR_REVIEW: number;
    ERROR_AI_GENERATION: number;
    APPROVED: number;
    REJECTED: number;
  };
  avgQaScore: number | null;
  qaSampleSize: number;
  publishedTotal: number;
  publishedLive: number;
  publishedDraft: number;
  bySource: {
    deqx: number;
    manual: number;
    webhook: number;
    batch_cron: number;
  };
  series: Array<{
    date: string;
    label: string;
    processed: number;
    published: number;
    errors: number;
  }>;
  recentTickets: PendingProductRecord[];
  recentBatchRuns: BatchRunRecord[];
  recentWebhooks: WebhookDeliveryRecord[];
  scheduler: {
    enabled: boolean;
    running: boolean;
    timezone: string;
    times: [string, string];
    maxTicketsPerRun: number;
    nextRuns: Array<{ slot: string; iso: string; label: string }>;
    lastRun: BatchRunRecord | null;
  };
  warnings: {
    missingGemini: boolean;
    missingOpenAi?: boolean;
    missingDeqx: boolean;
    tokenExpiry: string | null;
  };
}

function ticketStatusBadge(status: PendingProductRecord["status"]) {
  switch (status) {
    case "READY_FOR_REVIEW":
      return <Badge variant="mint" className="text-[10px]">Ready</Badge>;
    case "APPROVED":
      return <Badge variant="success" className="text-[10px]">Published</Badge>;
    case "ERROR_AI_GENERATION":
      return <Badge variant="danger" className="text-[10px]">Error</Badge>;
    case "REJECTED":
      return <Badge variant="outline" className="text-[10px] text-muted-foreground">Rejected</Badge>;
    default:
      return <Badge variant="warning" className="text-[10px]">Processing</Badge>;
  }
}

interface TooltipPayloadEntry {
  name?: string;
  value?: number;
  color?: string;
}

function AuroraChartTooltip({
  active,
  payload,
  label,
}: {
  active?: boolean;
  payload?: TooltipPayloadEntry[];
  label?: string;
}) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-2xl border border-[#dce4f2]/30 bg-[#071124]/95 px-3.5 py-2.5 text-xs text-[#f4f6fb] shadow-2xl backdrop-blur-xl">
      <p className="mb-1 text-[10px] font-medium uppercase tracking-[0.14em] text-[#98abc9]">
        {label}
      </p>
      <div className="space-y-1">
        {payload.map((entry) => (
          <div key={entry.name} className="flex items-center justify-between gap-4">
            <span className="inline-flex items-center gap-1.5 text-[#dce4f2]">
              <span
                className="h-2 w-2 rounded-full"
                style={{ backgroundColor: entry.color }}
              />
              {entry.name}
            </span>
            <span className="font-mono font-semibold tabular-nums text-white">
              {entry.value ?? 0}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

export default function AdminDashboardPage() {
  const qc = useQueryClient();
  const [barMode, setBarMode] = useState<"stages" | "days">("stages");

  const dashQ = useQuery({
    queryKey: ["admin", "dashboard"],
    queryFn: () => apiJson<DashboardResponse>("/api/admin/dashboard"),
  });

  const runBatchMut = useMutation({
    mutationFn: () =>
      apiJson<{ run: BatchRunRecord }>("/api/cron/deqx-batch", {
        method: "POST",
        json: { dryRun: false },
      }),
    onSuccess: ({ run }) => {
      if (run.status === "failed") toast.error(run.summary || run.error || "Batch failed");
      else toast.success(run.summary || "Batch completed.");
      qc.invalidateQueries({ queryKey: ["admin", "dashboard"] });
      qc.invalidateQueries({ queryKey: ["ai-queue"] });
      qc.invalidateQueries({ queryKey: ["admin", "automations"] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const data = dashQ.data;
  const storeName = data?.storeName || "StepNStyle";

  const total14dProcessed = (data?.series ?? []).reduce((acc, s) => acc + s.processed, 0);
  const total14dPublished = (data?.series ?? []).reduce((acc, s) => acc + s.published, 0);

  const stageBars: CapsuleBarItem[] = data
    ? [
        { code: "01", label: "Queued", value: data.counts.QUEUED + data.counts.PROCESSING_AI },
        { code: "02", label: "Ready", value: data.counts.READY_FOR_REVIEW },
        { code: "03", label: "Flagged", value: data.counts.NEEDS_ATTENTION },
        { code: "04", label: "Live", value: data.publishedLive },
        { code: "05", label: "Draft", value: data.publishedDraft },
      ]
    : [];

  const dayBars: CapsuleBarItem[] = (data?.series ?? []).slice(-5).map((pt, idx) => ({
    code: `0${idx + 1}`,
    label: pt.label,
    value: pt.processed,
  }));

  const sourceSegments: DonutSegment[] = data
    ? [
        { label: "DEQX Direct", value: data.bySource.deqx, kind: "mint" },
        { label: "Manual Upload", value: data.bySource.manual, kind: "ice" },
        { label: "Fallback Batch", value: data.bySource.batch_cron, kind: "cyan" },
        { label: "DEQX API Push", value: data.bySource.webhook, kind: "teal" },
      ]
    : [];

  const nextSlot = data?.scheduler.nextRuns[0];
  const mediaLabel =
    data?.mediaBackend === "s3"
      ? "S3 / R2"
      : data?.mediaBackend === "supabase-storage"
        ? "Supabase"
        : "Local Disk";

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow={`${storeName} · AI Studio Overview`}
        title="Dashboard"
        description={`Real-time bento telemetry for ${storeName} AI photography automation, DEQX Push API ingest, and catalog publishing.`}
        actions={
          <>
            <Button asChild variant="outline" size="sm" className="gap-1.5">
              <Link href="/admin/settings">
                <KeyRound className="h-3.5 w-3.5" />
                API Keys
              </Link>
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={runBatchMut.isPending || data?.warnings.missingDeqx}
              onClick={() => runBatchMut.mutate()}
              className="gap-1.5"
            >
              {runBatchMut.isPending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Zap className="h-3.5 w-3.5 text-[#0b1933] dark:text-[#f4f6fb]" />
              )}
              Run Batch
            </Button>
            <Button asChild size="sm" className="gap-1.5">
              <Link href="/admin/ai-queue">
                <Sparkles className="h-3.5 w-3.5" />
                Open AI Queue
              </Link>
            </Button>
          </>
        }
      />

      {dashQ.error && (
        <div role="alert" className="bento-banner-danger rounded-2xl px-4 py-3 text-xs">
          {(dashQ.error as Error).message}
        </div>
      )}

      {data?.warnings.tokenExpiry && (
        <div className="bento-banner-amber flex flex-wrap items-center justify-between gap-3 rounded-2xl px-4 py-2.5 text-xs">
          <span className="flex items-center gap-2.5 min-w-0">
            <Clock className="h-3.5 w-3.5 shrink-0" />
            <span className="leading-snug">{data.warnings.tokenExpiry}</span>
          </span>
          <Link
            href="/admin/settings?tab=deqx"
            className="btn-chip-dark inline-flex items-center gap-1 rounded-full px-3 py-1 text-[11px] font-medium shrink-0"
          >
            Rotate token
            <ArrowRight className="h-3 w-3" />
          </Link>
        </div>
      )}

      {dashQ.isLoading || !data ? (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div className="space-y-4">
            <Skeleton className="h-72 rounded-[26px]" />
            <Skeleton className="h-96 rounded-[26px]" />
          </div>
          <div className="space-y-4">
            <Skeleton className="h-[460px] rounded-[26px]" />
            <Skeleton className="h-52 rounded-[26px]" />
          </div>
          <div className="space-y-4">
            <Skeleton className="h-52 rounded-[26px]" />
            <Skeleton className="h-56 rounded-[26px]" />
            <Skeleton className="h-56 rounded-[26px]" />
          </div>
        </div>
      ) : (
        <>
          {/* ==============================================================
              SIGNATURE 3-COLUMN AURORA BENTO GRID (Ink Navy & Pearl White)
             ============================================================== */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-[1.06fr_1.16fr_0.84fr] gap-4 items-stretch">
            {/* COLUMN 1: AI Throughput Wave + Ticket Sources Donut */}
            <div className="flex flex-col gap-4">
              {/* Top-Left: Luminous Ink Navy & Pearl wave card */}
              <section className="bento-aurora bento-hover relative flex flex-col justify-between overflow-hidden rounded-[26px] pt-5 pb-4 [--wave-primary:#0b1933] dark:[--wave-primary:#f4f6fb] [--wave-secondary:#5c7fb5] dark:[--wave-secondary:#9eb4d6]">
                <div className="relative z-10 flex items-center justify-between gap-2 px-5">
                  <h2 className="font-display text-[17px] font-medium tracking-[-0.02em] text-foreground">
                    AI Throughput
                  </h2>
                  <Link
                    href="/admin/ai-queue"
                    className="btn-chip-dark inline-flex items-center rounded-full px-3.5 py-1 text-[11px] font-medium transition"
                  >
                    Detail
                  </Link>
                </div>

                <div className="relative z-10 mt-3 px-5 text-center">
                  <p className="font-display text-[2rem] font-medium leading-none tracking-[-0.03em] tabular-nums text-foreground">
                    +{total14dProcessed}
                  </p>
                  <p className="mt-1 text-[11px] text-muted-foreground dark:text-[#b9c8e0]">
                    14-day ingested · {total14dPublished} published
                  </p>
                </div>

                {/* Edge-to-edge luminous pearl / ink-navy wave spline */}
                <div className="mt-2 h-32 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart
                      data={data.series}
                      margin={{ top: 10, right: 0, left: 0, bottom: 0 }}
                    >
                      <defs>
                        <linearGradient id="auroraWaveIngested" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor="var(--wave-primary)" stopOpacity={0.44} />
                          <stop offset="55%" stopColor="#4f74ab" stopOpacity={0.18} />
                          <stop offset="100%" stopColor="#071124" stopOpacity={0} />
                        </linearGradient>
                        <linearGradient id="auroraWavePublished" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor="var(--wave-secondary)" stopOpacity={0.32} />
                          <stop offset="100%" stopColor="#071124" stopOpacity={0} />
                        </linearGradient>
                      </defs>
                      <XAxis dataKey="label" hide />
                      <YAxis hide allowDecimals={false} domain={[0, "dataMax + 1"]} />
                      <Tooltip
                        content={<AuroraChartTooltip />}
                        cursor={{ stroke: "var(--wave-primary)", strokeOpacity: 0.35, strokeDasharray: "3 3" }}
                      />
                      <Area
                        type="monotone"
                        dataKey="processed"
                        name="Ingested"
                        stroke="var(--wave-primary)"
                        strokeWidth={2}
                        fillOpacity={1}
                        fill="url(#auroraWaveIngested)"
                        activeDot={{
                          r: 4.5,
                          fill: "#071124",
                          stroke: "#f4f6fb",
                          strokeWidth: 2,
                        }}
                      />
                      <Area
                        type="monotone"
                        dataKey="published"
                        name="Published"
                        stroke="var(--wave-secondary)"
                        strokeWidth={1.6}
                        strokeOpacity={0.8}
                        fillOpacity={1}
                        fill="url(#auroraWavePublished)"
                        activeDot={{ r: 3.5, fill: "#ffffff", stroke: "#071124", strokeWidth: 1.5 }}
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>

                <p className="relative z-10 mt-2 px-5 text-[11px] leading-relaxed text-muted-foreground dark:text-[#a2b4d1]">
                  Track incoming garments and optimize automated photography throughput.
                </p>
              </section>

              {/* Bottom-Left: Website Traffic style segmented donut card */}
              <section className="bento-glass bento-hover relative flex flex-1 flex-col justify-between overflow-hidden rounded-[26px] p-5.5">
                <div className="mb-4 flex items-center justify-between gap-2">
                  <h2 className="font-display text-[17px] font-medium tracking-[-0.02em] text-foreground">
                    Ticket Sources
                  </h2>
                  <Link
                    href="/admin/automations"
                    className="btn-chip-dark inline-flex items-center rounded-full px-3.5 py-1 text-[11px] font-medium transition"
                  >
                    More
                  </Link>
                </div>

                <div className="my-auto pt-1">
                  <SegmentedAuroraDonut
                    total={data.counts.ALL}
                    centerCaption={data.counts.ALL === 1 ? "Ticket" : "Tickets"}
                    segments={sourceSegments}
                  />
                </div>
              </section>
            </div>

            {/* COLUMN 2: Center Tall Glowing Capsule Bars + AI-Enhanced Studio Score */}
            <div className="flex flex-col gap-4">
              {/* Center Tall: Customer Retention Insight style */}
              <section className="bento-glass bento-hover relative flex flex-1 flex-col justify-between overflow-hidden rounded-[26px] p-6">
                <div className="flex flex-col items-center gap-3 text-center">
                  <div className="flex w-full items-center justify-between gap-2">
                    <span className="w-16 hidden sm:block" aria-hidden="true" />
                    <h2 className="font-display text-[18px] font-medium tracking-[-0.025em] text-foreground">
                      Pipeline Stage Insight
                    </h2>
                    <div
                      role="group"
                      aria-label="Bar chart view mode"
                      className="inline-flex rounded-full border border-white/12 bg-[#071124] p-0.5 text-[10px]"
                    >
                      <button
                        type="button"
                        onClick={() => setBarMode("stages")}
                        className={cn(
                          "rounded-full px-2.5 py-0.5 transition cursor-pointer",
                          barMode === "stages"
                            ? "bg-[#f1f4f9] text-[#071124] font-semibold"
                            : "text-[#9db0ce] hover:text-white",
                        )}
                      >
                        Stage
                      </button>
                      <button
                        type="button"
                        onClick={() => setBarMode("days")}
                        className={cn(
                          "rounded-full px-2.5 py-0.5 transition cursor-pointer",
                          barMode === "days"
                            ? "bg-[#f1f4f9] text-[#071124] font-semibold"
                            : "text-[#9db0ce] hover:text-white",
                        )}
                      >
                        5D
                      </button>
                    </div>
                  </div>
                </div>

                <div className="my-auto py-4">
                  <GlowingCapsuleBarChart
                    items={barMode === "stages" ? stageBars : dayBars}
                    unit="ticket(s)"
                  />
                </div>

                <p className="text-center text-[11px] text-muted-foreground">
                  {barMode === "stages"
                    ? "Inspect live StepNStyle queue stages and clear review bottlenecks."
                    : "Daily ticket intake across the last 5 calendar days."}
                </p>
              </section>

              {/* Bottom-Center: AI-Enhanced Web Score style */}
              <section className="bento-aurora bento-hover relative overflow-hidden rounded-[26px] p-5.5">
                <div className="relative z-10 flex items-center justify-between gap-4">
                  <div className="min-w-0 flex-1 space-y-2.5">
                    <h2 className="font-display text-[19px] font-medium leading-[1.18] tracking-[-0.025em] text-foreground">
                      AI-Enhanced
                      <br />
                      Studio Score
                    </h2>
                    <p className="text-[11px] leading-relaxed text-muted-foreground dark:text-[#b2c2db] max-w-[230px]">
                      {data.aiProvider === "openai"
                        ? "OpenAI Live"
                        : data.aiProvider === "gemini"
                          ? "Gemini Live"
                          : "Mock Engine"}{" "}
                      active ·{" "}
                      {data.dbBackend === "supabase" ? "Supabase" : "Local JSON"} · {mediaLabel}.
                    </p>
                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      <Link
                        href="/admin/settings"
                        className="btn-chip-dark inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[10.5px] font-medium transition"
                      >
                        <span
                          className={cn(
                            "h-1.5 w-1.5 rounded-full",
                            data.warnings.missingGemini || data.warnings.missingOpenAi
                              ? "bg-amber-400"
                              : "bg-[#f4f6fb] shadow-[0_0_8px_rgba(244,246,251,0.9)]",
                          )}
                        />
                        {data.aiProvider === "openai"
                          ? data.warnings.missingOpenAi
                            ? "Add OpenAI Key"
                            : "OpenAI Connected"
                          : data.aiProvider === "gemini"
                            ? data.warnings.missingGemini
                              ? "Add Gemini Key"
                              : "Gemini Connected"
                            : "Mock Engine"}
                      </Link>
                    </div>
                  </div>

                  <AuroraAiOrbVisual score={data.avgQaScore} />
                </div>
              </section>
            </div>

            {/* COLUMN 3: Comprehensive Report (Batch) + Bounce Rate (Health) + Inverted CTA */}
            <div className="flex flex-col gap-4 md:col-span-2 lg:col-span-1">
              {/* Top-Right: Comprehensive Report style with floating dark orbs + primary pill */}
              <section className="bento-glass bento-hover relative flex flex-col justify-between overflow-hidden rounded-[26px] p-5.5 min-h-[214px]">
                {/* Floating rim-lit dark glass orbs matching reference */}
                <span
                  aria-hidden="true"
                  className="bento-orb pointer-events-none absolute -left-8 top-1/2 h-18 w-18 -translate-y-1/2 opacity-90"
                />
                <span
                  aria-hidden="true"
                  className="bento-orb pointer-events-none absolute left-1/2 top-[44%] h-7 w-7 -translate-x-1/2 opacity-90"
                />
                <span
                  aria-hidden="true"
                  className="bento-orb pointer-events-none absolute -right-6 top-[48%] h-14 w-14 opacity-85"
                />

                <div className="relative z-10 flex items-start justify-between gap-2">
                  <h2 className="font-display text-[17px] font-medium leading-[1.2] tracking-[-0.02em] text-foreground">
                    Twice-Daily
                    <br />
                    DEQX Batch
                  </h2>
                  <span className="font-mono text-[10.5px] text-muted-foreground">
                    {data.scheduler.times[0]} · {data.scheduler.times[1]}
                  </span>
                </div>

                <div className="relative z-10 my-4 flex items-center justify-center">
                  <span className="rounded-full border border-border/70 bg-background/70 dark:bg-[#071124]/85 px-3 py-1 text-[10.5px] font-medium text-foreground backdrop-blur-md">
                    {data.scheduler.running
                      ? "Batch running now…"
                      : !data.scheduler.enabled
                        ? "Push API live · batch paused"
                        : nextSlot
                          ? `Next: ${nextSlot.label}`
                          : "Scheduler active"}
                  </span>
                </div>

                <div className="relative z-10">
                  <Button
                    size="default"
                    className="w-full h-10 text-xs gap-1.5"
                    disabled={runBatchMut.isPending || data.warnings.missingDeqx}
                    onClick={() => runBatchMut.mutate()}
                  >
                    {runBatchMut.isPending ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Zap className="h-3.5 w-3.5" />
                    )}
                    {data.scheduler.enabled ? "Run Batch Now" : "Run Fallback Sync"}
                  </Button>
                </div>
              </section>

              {/* Mid-Right: Bounce Rate Overview style (3 dark recessed mini tiles over aurora glow) */}
              <section className="bento-aurora bento-hover relative flex flex-col justify-between overflow-hidden rounded-[26px] p-5.5 min-h-[214px]">
                <h2 className="relative z-10 font-display text-[15.5px] font-medium tracking-[-0.02em] text-foreground">
                  Queue Health Overview
                </h2>

                <div className="relative z-10 my-3.5 grid grid-cols-3 gap-2">
                  <Link
                    href="/admin/ai-queue"
                    className="bento-tile-dark rounded-[16px] px-2 py-3 text-center transition hover:border-[#f1f4f9]/55"
                  >
                    <p className="text-[10px] text-[#9db0ce]">Ready</p>
                    <p className="mt-1 font-display text-lg font-semibold tabular-nums text-white">
                      {data.counts.READY_FOR_REVIEW}
                    </p>
                  </Link>
                  <Link
                    href="/admin/ai-queue"
                    className="bento-tile-dark rounded-[16px] px-2 py-3 text-center transition hover:border-amber-300/55"
                  >
                    <p className="text-[10px] text-[#9db0ce]">Attention</p>
                    <p
                      className={cn(
                        "mt-1 font-display text-lg font-semibold tabular-nums",
                        data.counts.NEEDS_ATTENTION > 0 ? "text-amber-300" : "text-white",
                      )}
                    >
                      {data.counts.NEEDS_ATTENTION}
                    </p>
                  </Link>
                  <Link
                    href="/admin/products"
                    className="bento-tile-dark rounded-[16px] px-2 py-3 text-center transition hover:border-[#f1f4f9]/55"
                  >
                    <p className="text-[10px] text-[#9db0ce]">Catalog</p>
                    <p className="mt-1 font-display text-lg font-semibold tabular-nums text-[#f4f6fb]">
                      {data.publishedTotal}
                    </p>
                  </Link>
                </div>

                <div className="relative z-10 flex items-end justify-between gap-3">
                  <div>
                    <p className="font-display text-[1.75rem] font-medium leading-none tracking-[-0.03em] tabular-nums text-foreground">
                      {data.avgQaScore !== null ? `${data.avgQaScore}%` : "—"}
                    </p>
                    <p className="mt-1 text-[10px] text-muted-foreground dark:text-[#b2c2db]">
                      Avg Vision QA
                    </p>
                  </div>
                  <p className="text-[10px] leading-snug text-muted-foreground dark:text-[#b2c2db] text-right max-w-[118px]">
                    {data.qaSampleSize > 0
                      ? `Scored across ${data.qaSampleSize} ticket${data.qaSampleSize === 1 ? "" : "s"}`
                      : "Awaiting first AI shot"}
                  </p>
                </div>
              </section>

              {/* Bottom-Right: Inverted CTA Card (Ink Navy in light mode, Satin Pearl White in dark mode) */}
              <Link
                href="/admin/ai-queue"
                className="bento-mint-cta bento-hover group relative flex flex-1 flex-col justify-between overflow-hidden rounded-[26px] p-6 min-h-[208px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0b1933] dark:focus-visible:ring-[#f1f4f9] focus-visible:ring-offset-2 focus-visible:ring-offset-background"
              >
                <p className="font-display text-[1.78rem] font-normal leading-[1.08] tracking-[-0.035em] text-[#f4f6fb] dark:text-[#071124]">
                  {data.counts.READY_FOR_REVIEW > 0 ? (
                    <>
                      Ready to
                      <br />
                      review {data.counts.READY_FOR_REVIEW}
                      <br />
                      ticket{data.counts.READY_FOR_REVIEW === 1 ? "" : "s"}
                    </>
                  ) : (
                    <>
                      Ready to
                      <br />
                      elevate your
                      <br />
                      catalog
                    </>
                  )}
                </p>

                <div className="mt-5 flex items-center justify-between gap-3">
                  <span className="text-[11px] font-medium text-[#dce4f2] dark:text-[#0b1933]/80">
                    Open {storeName} AI Queue
                  </span>
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#f4f6fb] text-[#071124] dark:bg-[#071124] dark:text-[#f4f6fb] shadow-lg transition-transform duration-200 group-hover:translate-x-0.5 group-hover:scale-105">
                    <ArrowRight className="h-4 w-4" />
                  </span>
                </div>
              </Link>
            </div>
          </div>

          {/* ==============================================================
              BELOW-THE-FOLD BENTO SPLIT: Recent Tickets & Batch Run History
             ============================================================== */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <section className="bento-glass overflow-hidden rounded-[26px]">
              <header className="flex items-center justify-between gap-2 border-b border-border/65 px-6 py-4.5">
                <div>
                  <h2 className="font-display text-base font-medium tracking-[-0.02em] text-foreground">
                    Recent AI Queue Tickets
                  </h2>
                  <p className="text-xs text-muted-foreground">
                    Latest garments across DEQX, manual upload &amp; webhooks
                  </p>
                </div>
                <Link
                  href="/admin/ai-queue"
                  className="btn-chip-dark inline-flex items-center gap-1 rounded-full px-3.5 py-1 text-[11px] font-medium shrink-0"
                >
                  View all <ArrowRight className="h-3 w-3" />
                </Link>
              </header>
              <ul className="divide-y divide-border/55">
                {data.recentTickets.map((t) => {
                  const rawThumb = t.comparisonPairs[0]?.aiUrl ?? t.rawImageUrls[0] ?? null;
                  const thumb = rawThumb
                    ? resolvePublicImageSrc(rawThumb, data.cdnBaseUrl)
                    : null;
                  const price = t.productDraft?.base_price ?? t.sourcePayload.parsedPrice;
                  return (
                    <li key={t.id}>
                      <Link
                        href={`/admin/ai-queue?ticket=${encodeURIComponent(t.ticketId)}`}
                        className="group flex items-center gap-3.5 px-6 py-3.5 transition-colors hover:bg-[#0b1933]/[0.035] dark:hover:bg-[#f1f4f9]/[0.05]"
                      >
                        <div className="bento-photo-mat flex h-13 w-10 shrink-0 items-center justify-center overflow-hidden rounded-xl">
                          {thumb ? (
                            <img
                              src={thumb}
                              alt={t.title || t.ticketId}
                              className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                            />
                          ) : (
                            <ImageIcon className="h-3.5 w-3.5 text-muted-foreground" />
                          )}
                        </div>
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <p className="truncate text-[13px] font-medium text-foreground group-hover:text-[#0b1933] dark:group-hover:text-white transition-colors">
                            {t.title || t.ticketId}
                          </p>
                          <p className="text-[11px] text-muted-foreground truncate">
                            <span className="font-mono text-[10.5px]">{t.ticketId}</span> ·{" "}
                            {t.productCategory} · {formatRelativeTime(t.updatedAt)}
                          </p>
                        </div>
                        {ticketStatusBadge(t.status)}
                        {price !== null && price > 0 && (
                          <span className="text-xs font-semibold tabular-nums shrink-0 text-foreground">
                            {formatINR(price)}
                          </span>
                        )}
                        <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground/50 transition-all group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-[#0b1933] dark:group-hover:text-[#f4f6fb]" />
                      </Link>
                    </li>
                  );
                })}
                {data.recentTickets.length === 0 && (
                  <li className="px-6 py-12 text-center space-y-3">
                    <div className="bento-orb mx-auto flex h-12 w-12 items-center justify-center text-[#f4f6fb]">
                      <Sparkles className="h-5 w-5" />
                    </div>
                    <p className="text-xs text-muted-foreground">No tickets processed yet.</p>
                    <div className="flex justify-center gap-2">
                      <Button asChild size="sm" variant="outline" className="text-xs gap-1.5">
                        <Link href="/admin/ai-queue">
                          <Upload className="h-3.5 w-3.5" /> Manual Upload
                        </Link>
                      </Button>
                      <Button asChild size="sm" className="text-xs gap-1.5">
                        <Link href="/admin/ai-queue">
                          <Download className="h-3.5 w-3.5" /> Import DEQX
                        </Link>
                      </Button>
                    </div>
                  </li>
                )}
              </ul>
            </section>

            <section className="bento-glass flex flex-col justify-between overflow-hidden rounded-[26px]">
              <div>
                <header className="flex items-center justify-between gap-2 border-b border-border/65 px-6 py-4.5">
                  <div>
                    <h2 className="font-display text-base font-medium tracking-[-0.02em] text-foreground">
                      Recent Batch Runs
                    </h2>
                    <p className="text-xs text-muted-foreground">
                      Twice-daily automated DEQX pulls &amp; manual triggers
                    </p>
                  </div>
                  <Link
                    href="/admin/automations"
                    className="btn-chip-dark inline-flex items-center gap-1 rounded-full px-3.5 py-1 text-[11px] font-medium shrink-0"
                  >
                    Open log <ArrowRight className="h-3 w-3" />
                  </Link>
                </header>
                <ul className="divide-y divide-border/55">
                  {data.recentBatchRuns.map((run) => (
                    <li
                      key={run.id}
                      className="flex items-center justify-between gap-3 px-6 py-3.5 transition-colors hover:bg-[#0b1933]/[0.03] dark:hover:bg-[#f1f4f9]/[0.04]"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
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
                          <span className="text-[11px] font-medium capitalize text-muted-foreground">
                            {run.triggerType.replace("_", " ")}
                          </span>
                        </div>
                        <p className="mt-1 truncate text-xs text-foreground">
                          {run.summary || `Processed ${run.processed} ticket(s)`}
                        </p>
                      </div>
                      <span className="shrink-0 font-mono text-[10.5px] text-muted-foreground">
                        {formatRelativeTime(run.startedAt)}
                      </span>
                    </li>
                  ))}
                  {data.recentBatchRuns.length === 0 && (
                    <li className="px-6 py-12 text-center space-y-3">
                      <div className="bento-orb mx-auto flex h-12 w-12 items-center justify-center text-[#f4f6fb]">
                        <Clock className="h-5 w-5" />
                      </div>
                      <p className="mx-auto max-w-sm text-xs leading-relaxed text-muted-foreground">
                        No batch runs logged yet. Trigger a sync anytime or connect webhooks for
                        instant automation.
                      </p>
                      <Button asChild variant="outline" size="sm" className="text-xs gap-1.5">
                        <Link href="/admin/settings?tab=webhooks">
                          <Webhook className="h-3.5 w-3.5" /> Configure Webhooks &amp; Keys
                        </Link>
                      </Button>
                    </li>
                  )}
                </ul>
              </div>

              {/* Integration Readiness Bar */}
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-border/65 bg-[#0b1933]/[0.03] dark:bg-[#050b16]/70 px-6 py-3 text-[11px] text-muted-foreground">
                <span className="inline-flex items-center gap-1.5">
                  <span
                    className={cn(
                      "h-1.5 w-1.5 rounded-full",
                      data.warnings.missingGemini || data.warnings.missingOpenAi
                        ? "bg-amber-400"
                        : "bg-[#0b1933] dark:bg-[#f4f6fb] dark:shadow-[0_0_8px_rgba(244,246,251,0.85)]",
                    )}
                  />
                  AI:{" "}
                  <strong className="font-medium text-foreground">
                    {data.aiProvider === "mock"
                      ? "Mock Ready"
                      : data.aiProvider === "openai"
                        ? data.warnings.missingOpenAi
                          ? "Key Needed"
                          : "OpenAI Ready"
                        : data.warnings.missingGemini
                          ? "Key Needed"
                          : "Gemini Ready"}
                  </strong>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span
                    className={cn(
                      "h-1.5 w-1.5 rounded-full",
                      data.warnings.missingDeqx
                        ? "bg-amber-400"
                        : "bg-[#0b1933] dark:bg-[#f4f6fb] dark:shadow-[0_0_8px_rgba(244,246,251,0.85)]",
                    )}
                  />
                  DEQX:{" "}
                  <strong className="font-medium text-foreground">
                    {data.warnings.missingDeqx ? "Not Set" : "Connected"}
                  </strong>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-1.5 w-1.5 rounded-full bg-[#0b1933]/65 dark:bg-[#dce4f2]" />
                  Schema: <strong className="font-medium text-foreground">shiftnstyle 1:1</strong>
                </span>
              </div>
            </section>
          </div>
        </>
      )}
    </div>
  );
}
