"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Download,
  Image as ImageIcon,
  Layers,
  Loader2,
  Play,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Upload,
  Webhook,
  XCircle,
  Zap,
} from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { PageHeader } from "@/components/admin/PageHeader";
import { StatCard } from "@/components/admin/StatCard";
import {
  DeqxImportDialog,
  type ImportBatchConfig,
} from "@/components/admin/ai-queue/DeqxImportDialog";
import { ImageCompareCard } from "@/components/admin/ai-queue/ImageCompareCard";
import {
  ManualJobDialog,
  type ManualJobPayload,
} from "@/components/admin/ai-queue/ManualJobDialog";
import { ProductDraftForm } from "@/components/admin/ai-queue/ProductDraftForm";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { getBackdropPresetSpec } from "@/lib/ai-queue/backdrop-presets";
import type {
  AiProviderId,
  AiQueueDiagnostics,
  BackdropPresetId,
  BatchRunRecord,
  CatalogCategoryRef,
  CatalogCollectionRef,
  CatalogProductDraft,
  CatalogSelection,
  ImageComparisonPair,
  PendingProductRecord,
  PendingProductStatus,
  SceneStyle,
  SecondShotMode,
  StorefrontSyncMeta,
  TicketSourceType,
} from "@/lib/ai-queue/types";
import { apiJson } from "@/lib/api-client";
import { formatINR, resolvePublicImageSrc } from "@/lib/format";
import { cn } from "@/lib/utils";

type FilterTab =
  | "ALL"
  | "READY_FOR_REVIEW"
  | "NEEDS_ATTENTION"
  | "PROCESSING_AI"
  | "APPROVED"
  | "ERROR_AI_GENERATION"
  | "REJECTED";

const TABS: Array<{ id: FilterTab; label: string }> = [
  { id: "ALL", label: "All" },
  { id: "READY_FOR_REVIEW", label: "Ready" },
  { id: "NEEDS_ATTENTION", label: "Attention" },
  { id: "PROCESSING_AI", label: "Processing" },
  { id: "APPROVED", label: "Published" },
  { id: "ERROR_AI_GENERATION", label: "Errors" },
  { id: "REJECTED", label: "Rejected" },
];

const SOURCE_FILTERS: Array<{ id: "ALL" | TicketSourceType; label: string }> = [
  { id: "ALL", label: "All sources" },
  { id: "webhook", label: "API Push" },
  { id: "deqx", label: "DEQX" },
  { id: "manual", label: "Manual" },
  { id: "batch_cron", label: "Batch" },
];

interface BatchProgressState {
  active: boolean;
  totalTickets: number;
  currentIndex: number;
  currentTicket: string;
  stepLabel: string;
  percent: number;
}

function renderStatusBadge(
  status: PendingProductStatus,
  publishMode?: "live" | "draft" | null,
  ingestStep?: string | null,
) {
  switch (status) {
    case "READY_FOR_REVIEW":
      return <Badge variant="mint" className="text-[10px]">Ready</Badge>;
    case "APPROVED":
      return (
        <Badge variant="success" className="text-[10px]">
          {publishMode === "draft" ? "Draft" : "Live"}
        </Badge>
      );
    case "QUEUED":
      return (
        <Badge variant="info" className="text-[10px] gap-1">
          <Loader2 className="h-2.5 w-2.5 animate-spin" />
          Queued
        </Badge>
      );
    case "PROCESSING_AI": {
      const stepText =
        ingestStep === "shot0_and_draft"
          ? "Shot 1 & Draft"
          : ingestStep === "shot1"
            ? "Shot 2"
            : ingestStep === "finalize"
              ? "Finalizing"
              : "Processing";
      return (
        <Badge variant="warning" className="text-[10px] gap-1">
          <Loader2 className="h-2.5 w-2.5 animate-spin" />
          {stepText}
        </Badge>
      );
    }
    case "ERROR_AI_GENERATION":
      return <Badge variant="danger" className="text-[10px]">Error</Badge>;
    case "REJECTED":
      return (
        <Badge variant="outline" className="text-[10px] text-muted-foreground">
          Rejected
        </Badge>
      );
  }
}

function sourceLabel(src: TicketSourceType): string {
  switch (src) {
    case "batch_cron":
      return "Batch";
    case "manual":
      return "Manual";
    case "webhook":
      return "API Push";
    default:
      return "DEQX";
  }
}

export function AiQueueClient() {
  const qc = useQueryClient();
  const searchParams = useSearchParams();
  const initialQuery = searchParams.get("q") ?? "";
  const initialTicket = searchParams.get("ticket") ?? null;

  const [activeTab, setActiveTab] = useState<FilterTab>("ALL");
  const [sourceFilter, setSourceFilter] = useState<"ALL" | TicketSourceType>("ALL");
  const [searchText, setSearchText] = useState(initialQuery);
  const [selectedTicketId, setSelectedTicketId] = useState<string | null>(initialTicket);

  const [importOpen, setImportOpen] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const [batchProgress, setBatchProgress] = useState<BatchProgressState | null>(null);
  const [serverBatchBusy, setServerBatchBusy] = useState(false);

  const [regenShotIndex, setRegenShotIndex] = useState<number | null>(null);
  const [regenDraftBusy, setRegenDraftBusy] = useState(false);
  const [retryingAsyncBusy, setRetryingAsyncBusy] = useState(false);
  const [savingBusy, setSavingBusy] = useState(false);
  const [publishingBusy, setPublishingBusy] = useState(false);
  const [syncingDeqxBusy, setSyncingDeqxBusy] = useState(false);
  const [syncingStorefrontBusy, setSyncingStorefrontBusy] = useState(false);
  const [postDeqxNoteOnPublish, setPostDeqxNoteOnPublish] = useState(true);

  const [draftBuf, setDraftBuf] = useState<CatalogProductDraft | null>(null);
  const [internalNoteBuf, setInternalNoteBuf] = useState("");
  const [reviewNotesBuf, setReviewNotesBuf] = useState("");
  const [selectionsBuf, setSelectionsBuf] = useState<Record<number, CatalogSelection>>({});
  const syncedKeyRef = useRef("");

  useEffect(() => {
    const q = searchParams.get("q");
    if (q !== null) setSearchText(q);
    const t = searchParams.get("ticket");
    if (t) setSelectedTicketId(t);
  }, [searchParams]);

  const diagQ = useQuery({
    queryKey: ["ai-queue", "diagnostics"],
    queryFn: () => apiJson<AiQueueDiagnostics>("/api/ai-queue/diagnostics"),
    staleTime: 60_000,
    retry: false,
  });

  const listQ = useQuery({
    queryKey: ["ai-queue", "list", activeTab, sourceFilter, searchText.trim()],
    queryFn: () => {
      const qs = new URLSearchParams({
        status: activeTab,
        source: sourceFilter,
        limit: "60",
        offset: "0",
      });
      if (searchText.trim()) qs.set("q", searchText.trim());
      return apiJson<{
        items: PendingProductRecord[];
        total: number;
        counts: Record<FilterTab | "QUEUED", number>;
        categories: CatalogCategoryRef[];
        collections: CatalogCollectionRef[];
        migrationMissing?: boolean;
      }>(`/api/ai-queue/tickets?${qs.toString()}`);
    },
    refetchInterval: (query) => {
      const c = query.state.data?.counts;
      if (!c) return false;
      return (c.QUEUED ?? 0) > 0 || (c.PROCESSING_AI ?? 0) > 0 ? 4_000 : false;
    },
    retry: false,
  });

  const items = useMemo(() => listQ.data?.items ?? [], [listQ.data]);
  const counts = listQ.data?.counts ?? {
    ALL: 0,
    NEEDS_ATTENTION: 0,
    QUEUED: 0,
    PROCESSING_AI: 0,
    READY_FOR_REVIEW: 0,
    ERROR_AI_GENERATION: 0,
    APPROVED: 0,
    REJECTED: 0,
  };
  const categories = listQ.data?.categories ?? [];
  const collections = listQ.data?.collections ?? [];

  const selectedRecord = useMemo(() => {
    if (items.length === 0) return null;
    if (selectedTicketId) {
      const found = items.find((i) => i.ticketId === selectedTicketId);
      if (found) return found;
    }
    return items[0];
  }, [items, selectedTicketId]);

  useEffect(() => {
    if (!selectedRecord) {
      syncedKeyRef.current = "";
      setDraftBuf(null);
      setInternalNoteBuf("");
      setReviewNotesBuf("");
      setSelectionsBuf({});
      return;
    }
    const key = `${selectedRecord.ticketId}:${selectedRecord.updatedAt}`;
    if (syncedKeyRef.current === key) return;
    syncedKeyRef.current = key;
    setDraftBuf(
      selectedRecord.productDraft ? structuredClone(selectedRecord.productDraft) : null,
    );
    setInternalNoteBuf(selectedRecord.internalNote ?? "");
    setReviewNotesBuf(selectedRecord.reviewNotes ?? "");
    const sel: Record<number, CatalogSelection> = {};
    for (const p of selectedRecord.comparisonPairs) {
      sel[p.index] = p.selectedForCatalog;
    }
    setSelectionsBuf(sel);
  }, [selectedRecord]);

  const refreshAll = async () => {
    await qc.invalidateQueries({ queryKey: ["ai-queue"] });
    await qc.invalidateQueries({ queryKey: ["admin", "dashboard"] });
  };

  const runTicketSteps = async (
    ticketId: string,
    opts?: {
      sceneStyle?: SceneStyle;
      backdropPreset?: BackdropPresetId;
      secondShotMode?: SecondShotMode;
      customInstructions?: string;
      forceShots?: boolean;
      index?: number;
      total?: number;
    },
  ) => {
    const idx = opts?.index ?? 0;
    const total = opts?.total ?? 1;
    const basePct = (idx / total) * 100;
    const span = 100 / total;
    const encId = encodeURIComponent(ticketId);

    const setStep = (stepLabel: string, frac: number) =>
      setBatchProgress({
        active: true,
        totalTickets: total,
        currentIndex: idx + 1,
        currentTicket: ticketId,
        stepLabel,
        percent: Math.min(99, Math.round(basePct + span * frac)),
      });

    setStep("Generating AI Shot 1 (Full-Length Hero) & Product Details…", 0.28);
    const [shot1Res, draftRes] = await Promise.allSettled([
      apiJson<{ record: PendingProductRecord; pair: ImageComparisonPair }>(
        `/api/ai-queue/tickets/${encId}/shot`,
        {
          method: "POST",
          json: {
            shotIndex: 0,
            sceneStyle: opts?.sceneStyle,
            backdropPreset: opts?.backdropPreset,
            secondShotMode: opts?.secondShotMode,
            customInstructions: opts?.customInstructions,
            forceRegenerate: opts?.forceShots ?? false,
          },
        },
      ),
      apiJson<{ record: PendingProductRecord }>(
        `/api/ai-queue/tickets/${encId}/draft`,
        { method: "POST", json: {} },
      ),
    ]);

    if (draftRes.status === "rejected") {
      toast.warning(`${ticketId}: Draft warning — ${draftRes.reason?.message ?? "retry later"}`);
    }
    if (shot1Res.status === "rejected") {
      toast.error(`${ticketId}: Shot 1 error — ${shot1Res.reason?.message ?? "failed"}`);
    }

    await qc.invalidateQueries({ queryKey: ["ai-queue", "list"] });

    // When Smart Auto is active, omit backdropPreset on Shot 2 so it inherits Shot 1's resolved backdrop
    const shot2Backdrop =
      opts?.backdropPreset && opts.backdropPreset !== "auto"
        ? opts.backdropPreset
        : undefined;

    setStep("Generating AI Shot 2 (Same-Model Consistency Anchor)…", 0.68);
    try {
      await apiJson(`/api/ai-queue/tickets/${encId}/shot`, {
        method: "POST",
        json: {
          shotIndex: 1,
          sceneStyle: opts?.sceneStyle,
          backdropPreset: shot2Backdrop,
          secondShotMode: opts?.secondShotMode,
          customInstructions: opts?.customInstructions,
          forceRegenerate: opts?.forceShots ?? false,
        },
      });
    } catch (err: any) {
      toast.error(`${ticketId}: Shot 2 error — ${err?.message ?? "failed"}`);
    }

    setStep("Finalizing QA summary…", 0.94);
    const fin = await apiJson<{ record: PendingProductRecord }>(
      `/api/ai-queue/tickets/${encId}/finalize`,
      { method: "POST" },
    );
    return fin.record;
  };

  const handleStartDeqxImport = async (config: ImportBatchConfig) => {
    const total = config.ticketRefs.length;
    let succeeded = 0;
    let skipped = 0;
    let failed = 0;

    setActiveTab("ALL");
    setSourceFilter("ALL");
    try {
      for (let i = 0; i < total; i += 1) {
        const ref = config.ticketRefs[i];
        setBatchProgress({
          active: true,
          totalTickets: total,
          currentIndex: i + 1,
          currentTicket: ref,
          stepLabel: "Fetching DEQX ticket & locking internal dedupe note…",
          percent: Math.round(((i + 0.08) / total) * 100),
        });
        try {
          const initRes = await apiJson<{
            record: PendingProductRecord;
            skippedDuplicate: boolean;
          }>("/api/ai-queue/deqx/init", {
            method: "POST",
            json: {
              ticketRef: ref,
              sceneStyle: config.sceneStyle,
              backdropPreset: config.backdropPreset,
              secondShotMode: config.secondShotMode,
              customInstructions: config.customInstructions || undefined,
              postDeqxInternalNote: config.postDeqxInternalNote,
              forceReimport: false,
            },
          });

          setSelectedTicketId(initRes.record.ticketId);
          await qc.invalidateQueries({ queryKey: ["ai-queue", "list"] });

          if (initRes.skippedDuplicate) {
            skipped += 1;
            toast.info(`Skipped ${initRes.record.ticketId} — already tracked.`);
            continue;
          }

          const finalRec = await runTicketSteps(initRes.record.ticketId, {
            sceneStyle: config.sceneStyle,
            backdropPreset: config.backdropPreset,
            secondShotMode: config.secondShotMode,
            customInstructions: config.customInstructions || undefined,
            index: i,
            total,
          });
          setSelectedTicketId(finalRec.ticketId);
          succeeded += 1;
        } catch (err: any) {
          failed += 1;
          toast.error(`${ref}: ${err?.message ?? "Import failed"}`);
        }
      }

      if (succeeded > 0) {
        toast.success(`Processed ${succeeded} ticket(s) → Ready for review`);
      } else if (skipped > 0 && failed === 0) {
        toast.info(`All ${skipped} selected ticket(s) were already in the queue.`);
      }
    } finally {
      setBatchProgress(null);
      await refreshAll();
    }
  };

  const handleManualJobSubmit = async (payload: ManualJobPayload) => {
    setActiveTab("ALL");
    setSourceFilter("ALL");
    try {
      setBatchProgress({
        active: true,
        totalTickets: 1,
        currentIndex: 1,
        currentTicket: "NEW",
        stepLabel: "Creating manual studio job…",
        percent: 10,
      });
      const created = await apiJson<{ record: PendingProductRecord }>(
        "/api/ai-queue/tickets",
        {
          method: "POST",
          json: {
            ...payload,
            sourceType: "manual",
          },
        },
      );
      setSelectedTicketId(created.record.ticketId);
      await qc.invalidateQueries({ queryKey: ["ai-queue", "list"] });

      const finalRec = await runTicketSteps(created.record.ticketId, {
        sceneStyle: payload.sceneStyle,
        backdropPreset: payload.backdropPreset,
        secondShotMode: payload.secondShotMode,
        customInstructions: payload.customInstructions || undefined,
        index: 0,
        total: 1,
      });
      setSelectedTicketId(finalRec.ticketId);
      toast.success(`${finalRec.ticketId} is ready for review!`);
    } catch (err: any) {
      toast.error(err?.message ?? "Manual job creation failed");
    } finally {
      setBatchProgress(null);
      await refreshAll();
    }
  };

  const handleRunServerBatch = async () => {
    setServerBatchBusy(true);
    try {
      const { run } = await apiJson<{ run: BatchRunRecord }>("/api/cron/deqx-batch", {
        method: "POST",
        json: { dryRun: false },
      });
      if (run.status === "failed") {
        toast.error(run.summary || run.error || "Batch run failed");
      } else {
        toast.success(run.summary || `Batch completed (${run.succeeded} processed).`);
      }
      await refreshAll();
    } catch (err: any) {
      toast.error(err?.message ?? "Could not run DEQX batch");
    } finally {
      setServerBatchBusy(false);
    }
  };

  const handleResumeIncomplete = async (rec: PendingProductRecord) => {
    try {
      await runTicketSteps(rec.ticketId, {
        sceneStyle: rec.sceneStyle,
        backdropPreset: rec.sourcePayload?.backdropPreset,
        secondShotMode: rec.secondShotMode,
      });
      toast.success(`${rec.ticketId} updated.`);
    } catch (err: any) {
      toast.error(err?.message ?? "Could not complete missing steps");
    } finally {
      setBatchProgress(null);
      await refreshAll();
    }
  };

  const handleRegenerateShot = async (
    shotIndex: 0 | 1,
    opts: {
      sceneStyle: SceneStyle;
      backdropPreset: BackdropPresetId;
      secondShotMode: SecondShotMode;
      customInstructions: string;
      providerOverride?: AiProviderId;
    },
  ) => {
    if (!selectedRecord) return;
    setRegenShotIndex(shotIndex);
    try {
      const res = await apiJson<{ pair: ImageComparisonPair }>(
        `/api/ai-queue/tickets/${encodeURIComponent(selectedRecord.ticketId)}/shot`,
        {
          method: "POST",
          json: {
            shotIndex,
            sceneStyle: opts.sceneStyle,
            backdropPreset: opts.backdropPreset,
            secondShotMode: opts.secondShotMode,
            customInstructions: opts.customInstructions || undefined,
            providerOverride: opts.providerOverride,
            forceRegenerate: true,
          },
        },
      );
      if (res.pair.status === "generated") {
        const engineLabel =
          res.pair.providerId === "openai"
            ? " (OpenAI)"
            : res.pair.providerId === "gemini"
              ? " (Gemini)"
              : "";
        toast.success(`Shot ${shotIndex + 1} regenerated${engineLabel}.`);
      } else {
        toast.error(`Shot ${shotIndex + 1} failed: ${res.pair.errorMessage ?? "error"}`);
      }
      await refreshAll();
    } catch (err: any) {
      toast.error(err?.message ?? `Shot ${shotIndex + 1} failed`);
    } finally {
      setRegenShotIndex(null);
    }
  };

  const handleRegenerateDraft = async () => {
    if (!selectedRecord) return;
    setRegenDraftBusy(true);
    try {
      await apiJson(
        `/api/ai-queue/tickets/${encodeURIComponent(selectedRecord.ticketId)}/draft`,
        { method: "POST", json: {} },
      );
      toast.success("Product details regenerated.");
      await refreshAll();
    } catch (err: any) {
      toast.error(err?.message ?? "Draft regeneration failed");
    } finally {
      setRegenDraftBusy(false);
    }
  };

  const pairSelectionsPayload = () =>
    Object.entries(selectionsBuf).map(([idx, selectedForCatalog]) => ({
      index: Number(idx),
      selectedForCatalog,
    }));

  const handleSaveEdits = async () => {
    if (!selectedRecord) return;
    setSavingBusy(true);
    try {
      await apiJson(
        `/api/ai-queue/tickets/${encodeURIComponent(selectedRecord.ticketId)}`,
        {
          method: "PATCH",
          json: {
            internalNote: internalNoteBuf,
            reviewNotes: reviewNotesBuf || null,
            pairSelections: pairSelectionsPayload(),
            productDraft: draftBuf ?? undefined,
          },
        },
      );
      toast.success("Edits saved.");
      await refreshAll();
    } catch (err: any) {
      toast.error(err?.message ?? "Failed saving edits");
    } finally {
      setSavingBusy(false);
    }
  };

  const handleReject = async () => {
    if (!selectedRecord) return;
    setSavingBusy(true);
    try {
      await apiJson(
        `/api/ai-queue/tickets/${encodeURIComponent(selectedRecord.ticketId)}`,
        {
          method: "PATCH",
          json: {
            status: "REJECTED",
            internalNote: internalNoteBuf,
            reviewNotes: reviewNotesBuf || null,
          },
        },
      );
      toast.info(`${selectedRecord.ticketId} marked as rejected (dedupe lock kept).`);
      await refreshAll();
    } catch (err: any) {
      toast.error(err?.message ?? "Failed rejecting ticket");
    } finally {
      setSavingBusy(false);
    }
  };

  const handlePublish = async (mode: "live" | "draft", allowRepublish: boolean) => {
    if (!selectedRecord || !draftBuf) return;
    setPublishingBusy(true);
    try {
      const res = await apiJson<{
        alreadyPublished: boolean;
        storefrontPath: string;
        createdCategory: { name: string } | null;
        storefrontSync?: StorefrontSyncMeta | null;
      }>(`/api/ai-queue/tickets/${encodeURIComponent(selectedRecord.ticketId)}/publish`, {
        method: "POST",
        json: {
          mode,
          productDraft: draftBuf,
          pairSelections: pairSelectionsPayload(),
          internalNote: internalNoteBuf,
          postDeqxInternalNote: postDeqxNoteOnPublish,
          allowRepublish,
        },
      });
      if (res.alreadyPublished) {
        toast.info(`Already published (${res.storefrontPath})`);
      } else {
        const extra = res.createdCategory
          ? ` · created category "${res.createdCategory.name}"`
          : "";
        const sync = res.storefrontSync;
        if (sync?.status === "synced") {
          toast.success(
            mode === "live"
              ? `Published live & synced to ShiftNStyle (${sync.action})${extra}`
              : `Saved draft & synced to ShiftNStyle (${sync.action})${extra}`,
            sync.remoteUrl
              ? {
                  action: {
                    label: "View ↗",
                    onClick: () =>
                      window.open(sync.remoteUrl!, "_blank", "noopener,noreferrer"),
                  },
                }
              : undefined,
          );
        } else {
          toast.success(
            mode === "live"
              ? `Published live to catalog (${res.storefrontPath})${extra}`
              : `Saved as catalog draft (${res.storefrontPath})${extra}`,
          );
          if (sync?.status === "failed") {
            toast.warning(
              `Saved in ShiftStudio, but ShiftNStyle sync failed: ${sync.lastError || "unknown error"}. Use Retry Push in the draft panel.`,
            );
          }
        }
      }
      await refreshAll();
      await qc.invalidateQueries({ queryKey: ["admin", "products"] });
    } catch (err: any) {
      toast.error(err?.message ?? "Publish failed");
    } finally {
      setPublishingBusy(false);
    }
  };

  const handleSyncStorefront = async (forceOverwriteStock = false) => {
    if (!selectedRecord) return;
    setSyncingStorefrontBusy(true);
    try {
      const res = await apiJson<{
        ok: boolean;
        ticketId: string;
        storefrontSync: StorefrontSyncMeta | null;
      }>(
        `/api/ai-queue/tickets/${encodeURIComponent(selectedRecord.ticketId)}/storefront-sync`,
        {
          method: "POST",
          json: { forceOverwriteStock },
        },
      );
      const sync = res.storefrontSync;
      if (sync?.status === "synced") {
        toast.success(
          `Synced to ShiftNStyle (${sync.action}${sync.remoteSlug ? ` · /products/${sync.remoteSlug}` : ""}).`,
          sync.remoteUrl
            ? {
                action: {
                  label: "Open Live ↗",
                  onClick: () =>
                    window.open(sync.remoteUrl!, "_blank", "noopener,noreferrer"),
                },
              }
            : undefined,
        );
      } else {
        toast.error(
          sync?.lastError || "ShiftNStyle sync failed. Check Settings → Webhooks.",
        );
      }
      await refreshAll();
      await qc.invalidateQueries({ queryKey: ["admin", "products"] });
    } catch (err: any) {
      toast.error(err?.message ?? "ShiftNStyle sync failed");
    } finally {
      setSyncingStorefrontBusy(false);
    }
  };

  const handleRetryDeqxSync = async () => {
    if (!selectedRecord) return;
    setSyncingDeqxBusy(true);
    try {
      const res = await apiJson<{ result: { status: string; error: string | null } }>(
        `/api/ai-queue/tickets/${encodeURIComponent(selectedRecord.ticketId)}/deqx-sync`,
        { method: "POST" },
      );
      if (res.result.status === "synced") {
        toast.success("Internal dedupe note synced to DEQX.");
      } else {
        toast.error(res.result.error || "DEQX sync skipped/failed.");
      }
      await refreshAll();
    } catch (err: any) {
      toast.error(err?.message ?? "DEQX sync failed");
    } finally {
      setSyncingDeqxBusy(false);
    }
  };

  const handleDelete = async (ticketId: string) => {
    if (
      !window.confirm(
        `Remove ${ticketId} from the AI queue? (Published catalog products are NOT deleted.)`,
      )
    ) {
      return;
    }
    try {
      await apiJson(`/api/ai-queue/tickets/${encodeURIComponent(ticketId)}`, {
        method: "DELETE",
      });
      toast.success(`Removed ${ticketId} from queue.`);
      if (selectedTicketId === ticketId) setSelectedTicketId(null);
      await refreshAll();
    } catch (err: any) {
      toast.error(err?.message ?? "Delete failed");
    }
  };

  const previewInfo = useMemo(() => {
    if (!selectedRecord) return { heroSrc: null as string | null, count: 0 };
    const ordered = [...selectedRecord.comparisonPairs].sort((a, b) => a.index - b.index);
    const picked: string[] = [];
    for (const p of ordered) {
      const sel = selectionsBuf[p.index] ?? p.selectedForCatalog;
      if (sel === "exclude") continue;
      if (sel === "ai" && p.aiUrl) picked.push(p.aiUrl);
      else if (sel === "raw" && p.rawUrl) picked.push(p.rawUrl);
    }
    return { heroSrc: picked[0] ?? null, count: picked.length };
  }, [selectedRecord, selectionsBuf]);

  const diag = diagQ.data;
  const storeName = diag?.storeName || "StepNStyle";
  const cdnBaseUrl = diag?.cdnBaseUrl || "";
  const migrationReady = diag?.migrationReady ?? !listQ.data?.migrationMissing;
  const storageHint = diag
    ? `Storage: ${
        diag.mediaBackend === "s3"
          ? "AWS S3 / R2"
          : diag.mediaBackend === "supabase-storage"
            ? "Supabase Bucket"
            : "Local Disk (.data)"
      }`
    : undefined;

  const targetPairs = (selectedRecord?.comparisonPairs ?? []).filter(
    (p) => p.index === 0 || p.index === 1,
  );
  const extraRawPairs = (selectedRecord?.comparisonPairs ?? []).filter(
    (p) => p.index >= 2,
  );

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow={`${storeName} · AI Photography Studio`}
        title="AI Product Queue"
        description={`Import DEQX status='new' tickets, upload manually, or ingest via webhook → generate 2 consistent hybrid AI catalog photos & ${storeName} copy → approve and publish.`}
        actions={
          <>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void refreshAll()}
              disabled={listQ.isFetching}
              className="gap-1.5"
            >
              <RefreshCw className={cn("h-3.5 w-3.5 text-muted-foreground", listQ.isFetching && "animate-spin")} />
              Refresh
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setManualOpen(true)}
              disabled={Boolean(batchProgress?.active)}
              className="gap-1.5"
            >
              <Upload className="h-3.5 w-3.5 text-muted-foreground" />
              Manual Upload
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void handleRunServerBatch()}
              disabled={serverBatchBusy || Boolean(batchProgress?.active) || !diag?.deqxConfigured}
              title={
                diag?.deqxConfigured
                  ? "Trigger twice-daily DEQX batch sync right now"
                  : "Configure DEQX token in API Keys & Settings first"
              }
              className="gap-1.5"
            >
              {serverBatchBusy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Zap className="h-3.5 w-3.5 text-[#0b1933] dark:text-[#f4f6fb]" />
              )}
              Run Batch
            </Button>
            <Button
              size="sm"
              onClick={() => setImportOpen(true)}
              disabled={Boolean(batchProgress?.active)}
              className="gap-1.5"
            >
              <Download className="h-3.5 w-3.5" />
              Import DEQX (new)
            </Button>
          </>
        }
      />

      {/* Readiness / Warnings Banners */}
      {diag && (
        <div className="space-y-2.5">
          {!diag.migrationReady && (
            <div className="bento-banner-danger flex items-start gap-2.5 rounded-2xl px-4 py-3 text-xs">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <p className="font-semibold">Database migration required</p>
                <p className="opacity-90">{diag.migrationError}</p>
              </div>
            </div>
          )}

          {diag.tokenExpiryWarning && (
            <div className="bento-banner-amber flex flex-wrap items-center justify-between gap-3 rounded-2xl px-4 py-2.5 text-xs">
              <span className="flex items-center gap-2.5 min-w-0">
                <Clock className="h-3.5 w-3.5 shrink-0" />
                <span className="leading-snug">{diag.tokenExpiryWarning}</span>
              </span>
              <Link
                href="/admin/settings?tab=deqx"
                className="btn-chip-dark rounded-full px-3 py-1 text-[11px] font-medium shrink-0"
              >
                Update key
              </Link>
            </div>
          )}

          {diag.aiProvider === "mock" && (
            <div className="bento-banner-info flex flex-wrap items-center justify-between gap-2 rounded-2xl px-4 py-3 text-xs">
              <span className="flex items-center gap-2">
                <Sparkles className="h-3.5 w-3.5 shrink-0" />
                <span>
                  <strong>Mock AI Mode</strong> active (zero-cost 600×800 PNG preview). Switch to{" "}
                  <strong>OpenAI (GPT Image)</strong> or <strong>Gemini Live</strong> in Settings anytime.
                </span>
              </span>
              <Link
                href="/admin/settings"
                className="font-semibold underline underline-offset-4 shrink-0"
              >
                API Keys &amp; Settings
              </Link>
            </div>
          )}

          {diag.aiProvider === "gemini" && !diag.geminiConfigured && (
            <div className="bento-banner-amber flex flex-wrap items-center justify-between gap-2 rounded-2xl px-4 py-3 text-xs">
              <span className="flex items-center gap-2">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                Missing <code className="font-mono">GEMINI_API_KEY</code> while Gemini provider is
                selected.
              </span>
              <Link
                href="/admin/settings"
                className="font-semibold underline underline-offset-4 shrink-0"
              >
                Add API Key
              </Link>
            </div>
          )}

          {diag.aiProvider === "openai" && !diag.openaiConfigured && (
            <div className="bento-banner-amber flex flex-wrap items-center justify-between gap-2 rounded-2xl px-4 py-3 text-xs">
              <span className="flex items-center gap-2">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                Missing <code className="font-mono">OPENAI_API_KEY</code> while OpenAI provider is
                selected.
              </span>
              <Link
                href="/admin/settings?tab=ai"
                className="font-semibold underline underline-offset-4 shrink-0"
              >
                Add OpenAI Key
              </Link>
            </div>
          )}
        </div>
      )}

      {/* Live Step Progress Banner */}
      {batchProgress?.active && (
        <div
          role="status"
          aria-live="polite"
          className="bento-aurora relative overflow-hidden rounded-[22px] p-4.5 space-y-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="flex items-center gap-2.5 font-medium text-foreground">
              <Loader2 className="h-4 w-4 animate-spin text-[#0b1933] dark:text-[#f4f6fb]" />
              <span className="rounded-full bg-[#071124]/90 px-2.5 py-0.5 font-mono text-[10px] text-[#f4f6fb]">
                {batchProgress.currentIndex}/{batchProgress.totalTickets}
              </span>
              <span className="font-mono font-semibold text-foreground">
                {batchProgress.currentTicket}
              </span>
              <span className="text-muted-foreground dark:text-[#b9c8e0]">
                — {batchProgress.stepLabel}
              </span>
            </span>
            <span className="rounded-full bg-[#071124]/90 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-[#f4f6fb] tabular-nums">
              {batchProgress.percent}%
            </span>
          </div>
          <Progress value={batchProgress.percent} />
        </div>
      )}

      {/* 4 KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard
          label="Ready for Review"
          value={counts.READY_FOR_REVIEW}
          icon={Sparkles}
          tone="mint"
          hint={storageHint}
        />
        <StatCard
          label="Needs Attention"
          value={counts.NEEDS_ATTENTION}
          icon={AlertTriangle}
          tone={counts.NEEDS_ATTENTION > 0 ? "warning" : "default"}
          hint="QA flagged or missing price"
        />
        <StatCard
          label="Published"
          value={counts.APPROVED}
          icon={CheckCircle2}
          tone="success"
          hint={`Saved to ${storeName} catalog`}
          href="/admin/products"
        />
        <StatCard
          label="Total Tracked"
          value={counts.ALL}
          icon={Layers}
          tone={counts.ERROR_AI_GENERATION > 0 ? "danger" : "default"}
          hint={
            counts.ERROR_AI_GENERATION > 0
              ? `${counts.ERROR_AI_GENERATION} error(s)`
              : "Locked against duplicates"
          }
        />
      </div>

      {/* Filter Tabs + Source Filter + Search */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <div
            role="tablist"
            aria-label="Filter queue by status"
            className="bento-glass flex flex-wrap items-center gap-0.5 rounded-full p-1"
          >
            {TABS.map((tab) => {
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  onClick={() => setActiveTab(tab.id)}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs transition-all duration-150 cursor-pointer",
                    isActive
                      ? "bg-[#0b1933] text-[#f6f8fc] font-semibold shadow-[0_6px_16px_-6px_rgba(11,25,51,0.45)] dark:bg-[#f1f4f9] dark:text-[#071124] dark:shadow-[0_6px_16px_-6px_rgba(241,244,249,0.5)]"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {tab.label}
                  <span
                    className={cn(
                      "rounded-full px-1.5 py-0.2 text-[10px] font-mono tabular-nums",
                      isActive
                        ? "bg-white/20 text-[#f6f8fc] dark:bg-[#071124]/15 dark:text-[#071124]"
                        : "bg-muted text-muted-foreground",
                    )}
                  >
                    {counts[tab.id] ?? 0}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="bento-glass inline-flex items-center gap-0.5 rounded-full p-1 text-[11px]">
            {SOURCE_FILTERS.map((sf) => (
              <button
                key={sf.id}
                type="button"
                onClick={() => setSourceFilter(sf.id)}
                className={cn(
                  "rounded-full px-2.5 py-1 transition-all duration-150 cursor-pointer",
                  sourceFilter === sf.id
                    ? "bg-[#071124] text-[#f4f6fb] font-medium ring-1 ring-[#dce4f2]/35"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {sf.label}
              </button>
            ))}
          </div>
        </div>

        <search className="relative w-full sm:w-64">
          <label htmlFor="queue-filter-input" className="sr-only">
            Filter tickets by ID, title, or note
          </label>
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            id="queue-filter-input"
            type="search"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            placeholder="Filter ticket, title, note…"
            className="h-9.5 rounded-full pl-9 text-xs"
          />
        </search>
      </div>

      {/* Main Master-Detail Workspace */}
      {listQ.isLoading ? (
        <div className="bento-glass flex items-center justify-center gap-2.5 rounded-[26px] py-20 text-xs text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin text-[#0b1933] dark:text-[#f1f4f9]" />
          Loading AI Product Queue…
        </div>
      ) : items.length === 0 ? (
        <div className="bento-glass rounded-[26px] border-dashed px-6 py-20 text-center space-y-4">
          <div className="bento-orb mx-auto flex h-14 w-14 items-center justify-center text-[#f4f6fb]">
            <Sparkles className="h-6 w-6" />
          </div>
          <div className="space-y-1.5">
            <h2 className="font-display text-xl font-medium">No tickets in this view yet</h2>
            <p className="mx-auto max-w-md text-xs text-muted-foreground leading-relaxed">
              Push new tickets from DEQX via{" "}
              <code className="font-mono">/api/v1/ingest/tickets</code>, upload raw garment photos
              manually, or import <code className="font-mono">status=&quot;new&quot;</code> DEQX tickets.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
            <Button
              size="sm"
              onClick={() => setImportOpen(true)}
              disabled={!migrationReady}
              className="gap-1.5"
            >
              <Download className="h-3.5 w-3.5" />
              Import from DEQX
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setManualOpen(true)}
              disabled={!migrationReady}
              className="gap-1.5"
            >
              <Upload className="h-3.5 w-3.5" />
              Manual Upload
            </Button>
            <Button asChild variant="ghost" size="sm" className="gap-1.5 text-xs">
              <Link href="/admin/settings?tab=webhooks">
                <Webhook className="h-3.5 w-3.5" />
                Push API Keys
              </Link>
            </Button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-[320px_1fr] gap-5 items-start">
          {/* Left: Ticket Queue Rail */}
          <div className="bento-glass rounded-[26px] p-2.5 space-y-1.5 lg:max-h-[calc(100vh-120px)] lg:overflow-y-auto lg:sticky lg:top-20">
            <div className="flex items-center justify-between px-3 pt-1.5 pb-2 text-[10px] font-semibold uppercase tracking-[0.16em] text-muted-foreground">
              <span>Queue Items</span>
              <span className="font-mono">{items.length}</span>
            </div>
            {items.map((item) => {
              const active = selectedRecord?.ticketId === item.ticketId;
              const rawThumb = item.comparisonPairs[0]?.aiUrl ?? item.rawImageUrls[0] ?? null;
              const thumb = rawThumb ? resolvePublicImageSrc(rawThumb, cdnBaseUrl) : null;
              const displayPrice =
                item.productDraft?.base_price ?? item.sourcePayload.parsedPrice;

              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSelectedTicketId(item.ticketId)}
                  className={cn(
                    "group relative flex w-full items-center gap-3 rounded-[18px] border p-2.5 text-left transition-all duration-150 cursor-pointer",
                    active
                      ? "border-[#0b1933]/30 bg-[#0b1933]/[0.08] shadow-[0_8px_22px_-12px_rgba(11,25,51,0.3)] dark:border-[#f1f4f9]/40 dark:bg-[#f1f4f9]/[0.1] dark:shadow-[0_8px_22px_-12px_rgba(241,244,249,0.35)]"
                      : "border-transparent hover:border-border/80 hover:bg-[#0b1933]/[0.03] dark:hover:bg-white/[0.04]",
                  )}
                >
                  {active && (
                    <span
                      aria-hidden="true"
                      className="absolute left-0 top-1/2 h-9 w-[3px] -translate-y-1/2 rounded-r-full bg-gradient-to-b from-[#2c4f8a] via-[#0b1933] to-[#060f20] dark:from-white dark:via-[#eef2f8] dark:to-[#9eb3d6] dark:shadow-[0_0_12px_rgba(241,244,249,0.85)]"
                    />
                  )}
                  <div className="bento-photo-mat flex h-15 w-11.5 shrink-0 items-center justify-center overflow-hidden rounded-xl">
                    {thumb ? (
                      <img
                        src={thumb}
                        alt={item.title ?? item.ticketId}
                        className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                        loading="lazy"
                      />
                    ) : (
                      <ImageIcon className="h-4 w-4 text-muted-foreground" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="truncate font-mono text-[10px] text-muted-foreground">
                        {item.ticketId}
                      </span>
                      {renderStatusBadge(
                        item.status,
                        item.publishMode,
                        item.sourcePayload?.ingest?.currentStep,
                      )}
                    </div>
                    <p className="truncate text-[12.5px] font-medium text-foreground leading-snug">
                      {item.title || item.ticketId}
                    </p>
                    <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
                      <span className="rounded-full border border-border/70 bg-black/[0.04] dark:bg-white/[0.05] px-1.5 py-0.2 font-medium text-[9px] uppercase tracking-wider">
                        {sourceLabel(item.sourceType)}
                      </span>
                      <span className="truncate">{item.productCategory}</span>
                      {displayPrice !== null && displayPrice > 0 && (
                        <span className="ml-auto shrink-0 font-semibold text-foreground tabular-nums">
                          {formatINR(displayPrice)}
                        </span>
                      )}
                      {item.needsManualAttention &&
                        item.status !== "APPROVED" &&
                        item.status !== "REJECTED" && (
                          <AlertTriangle className="h-3 w-3 shrink-0 text-amber-400" />
                        )}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Right: Active Ticket Review & Publish Workspace */}
          {selectedRecord && (
            <div className="min-w-0 space-y-5">
              {/* Ticket Header Bar */}
              <div className="bento-aurora-soft relative flex flex-wrap items-center justify-between gap-3 overflow-hidden rounded-[26px] px-6 py-4.5">
                <div className="mint-hairline pointer-events-none absolute inset-x-0 top-0 opacity-75" />
                <div className="min-w-0 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="rounded-full bg-[#071124]/90 px-2.5 py-0.5 font-mono text-[10.5px] font-medium text-[#f4f6fb]">
                      {selectedRecord.ticketId}
                    </span>
                    {renderStatusBadge(
                      selectedRecord.status,
                      selectedRecord.publishMode,
                      selectedRecord.sourcePayload?.ingest?.currentStep,
                    )}
                    <Badge variant="outline" className="text-[10px]">
                      {sourceLabel(selectedRecord.sourceType)}
                    </Badge>
                    {(() => {
                      const presetId =
                        selectedRecord.sourcePayload?.resolvedBackdropPreset ??
                        selectedRecord.comparisonPairs[0]?.backdropPresetUsed ??
                        null;
                      if (!presetId) {
                        return (
                          <Badge variant="outline" className="text-[10px]">
                            {selectedRecord.resolvedSceneStyle === "kerala_heritage"
                              ? "Hybrid → Kerala Heritage"
                              : "Hybrid → Neutral Studio"}
                          </Badge>
                        );
                      }
                      const spec = getBackdropPresetSpec(presetId);
                      const isAuto =
                        (selectedRecord.sourcePayload?.backdropPreset ?? "auto") === "auto";
                      return (
                        <Badge
                          variant="outline"
                          title={
                            selectedRecord.sourcePayload?.backdropReason ??
                            selectedRecord.comparisonPairs[0]?.backdropReason ??
                            spec.tagline
                          }
                          className="text-[10px] gap-1.5"
                        >
                          <span
                            className="inline-flex shrink-0 items-center -space-x-1"
                            aria-hidden="true"
                          >
                            <span
                              className="h-2 w-2 rounded-full ring-1 ring-black/20 dark:ring-white/25"
                              style={{ backgroundColor: spec.swatches[0] }}
                            />
                            <span
                              className="h-2 w-2 rounded-full ring-1 ring-black/20 dark:ring-white/25"
                              style={{ backgroundColor: spec.swatches[1] }}
                            />
                          </span>
                          {isAuto ? `Auto → ${spec.shortLabel}` : spec.shortLabel}
                        </Badge>
                      );
                    })()}
                    {selectedRecord.sourcePayload?.garmentVisualLock && (
                      <Badge
                        variant="outline"
                        title={`Color lock: ${selectedRecord.sourcePayload.garmentVisualLock.primaryColorName} (${selectedRecord.sourcePayload.garmentVisualLock.primaryColorHex}) · ${selectedRecord.sourcePayload.garmentVisualLock.fabricTypeAndFinish} · source: ${selectedRecord.sourcePayload.garmentVisualLock.source === "gemini_vision" ? "Gemini Vision" : "Text heuristic"}`}
                        className="text-[10px] gap-1.5 font-normal"
                      >
                        <span
                          className="h-2.5 w-2.5 shrink-0 rounded-full ring-1 ring-black/20 dark:ring-white/30"
                          style={{
                            backgroundColor:
                              selectedRecord.sourcePayload.garmentVisualLock.primaryColorHex,
                          }}
                          aria-hidden="true"
                        />
                        <span className="max-w-[140px] truncate">
                          {selectedRecord.sourcePayload.garmentVisualLock.primaryColorName}
                        </span>
                      </Badge>
                    )}
                    <Badge variant="outline" className="text-[10px]">
                      {selectedRecord.rawImageUrls.length} raw photo
                      {selectedRecord.rawImageUrls.length === 1 ? "" : "s"}
                    </Badge>
                    {selectedRecord.aiValidationSummary?.averageScore !== null &&
                      selectedRecord.aiValidationSummary?.averageScore !== undefined && (
                        <Badge
                          variant={
                            selectedRecord.aiValidationSummary.averageScore >= 80
                              ? "success"
                              : "warning"
                          }
                          className="text-[10px] font-mono tabular-nums"
                        >
                          QA {selectedRecord.aiValidationSummary.averageScore}/100
                        </Badge>
                      )}
                  </div>
                  <h2 className="truncate font-display text-xl font-medium tracking-[-0.025em] text-foreground leading-tight">
                    {selectedRecord.title || selectedRecord.ticketId}
                  </h2>
                  {selectedRecord.sourcePayload?.ingest?.autoPublishReason && (
                    <p className="text-[11px] text-amber-600 dark:text-amber-300">
                      {selectedRecord.sourcePayload.ingest.autoPublishReason}
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {(() => {
                    const lastBeatIso =
                      selectedRecord.sourcePayload?.ingest?.heartbeatAt ??
                      selectedRecord.sourcePayload?.ingest?.startedAt ??
                      selectedRecord.updatedAt;
                    const beatMs = lastBeatIso ? Date.parse(lastBeatIso) : Number.NaN;
                    const isStaleProcessing =
                      selectedRecord.status === "PROCESSING_AI" &&
                      Number.isFinite(beatMs) &&
                      Date.now() - beatMs > 3 * 60_000;
                    const canRetryAsync =
                      selectedRecord.status === "QUEUED" ||
                      selectedRecord.status === "ERROR_AI_GENERATION" ||
                      isStaleProcessing;
                    if (!canRetryAsync) return null;
                    return (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={retryingAsyncBusy || Boolean(batchProgress?.active)}
                        onClick={async () => {
                          setRetryingAsyncBusy(true);
                          try {
                            await apiJson(
                              `/api/v1/ingest/tickets/${encodeURIComponent(selectedRecord.ticketId)}/retry`,
                              { method: "POST", json: { forceRegenerate: false } },
                            );
                            toast.success(
                              `Queued ${selectedRecord.ticketId} for background AI retry.`,
                            );
                            await qc.invalidateQueries({ queryKey: ["ai-queue"] });
                          } catch (err) {
                            toast.error(
                              err instanceof Error ? err.message : "Failed to retry AI job.",
                            );
                          } finally {
                            setRetryingAsyncBusy(false);
                          }
                        }}
                        className="h-8.5 text-xs gap-1.5"
                      >
                        {retryingAsyncBusy ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <RefreshCw className="h-3.5 w-3.5 text-[#0b1933] dark:text-[#f4f6fb]" />
                        )}
                        Retry AI
                      </Button>
                    );
                  })()}
                  {(selectedRecord.status === "PROCESSING_AI" ||
                    selectedRecord.status === "ERROR_AI_GENERATION" ||
                    selectedRecord.comparisonPairs.some(
                      (p) => (p.index === 0 || p.index === 1) && p.status !== "generated",
                    )) && (
                    <Button
                      variant="chip"
                      size="sm"
                      disabled={Boolean(batchProgress?.active)}
                      onClick={() => void handleResumeIncomplete(selectedRecord)}
                      className="h-8.5 text-xs gap-1.5"
                    >
                      <Play className="h-3.5 w-3.5 text-[#f4f6fb]" />
                      Run Missing Steps
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-8.5 w-8.5 text-muted-foreground hover:bg-rose-500/15 hover:text-destructive"
                    title="Delete from queue"
                    aria-label="Delete ticket from queue"
                    onClick={() => void handleDelete(selectedRecord.ticketId)}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              </div>

              {(() => {
                if (selectedRecord.status !== "PROCESSING_AI" || selectedRecord.lastError) {
                  return null;
                }
                const lastBeatIso =
                  selectedRecord.sourcePayload?.ingest?.heartbeatAt ??
                  selectedRecord.sourcePayload?.ingest?.startedAt ??
                  selectedRecord.updatedAt;
                const beatMs = lastBeatIso ? Date.parse(lastBeatIso) : Number.NaN;
                const ageMin = Number.isFinite(beatMs)
                  ? Math.floor((Date.now() - beatMs) / 60_000)
                  : 0;
                if (ageMin < 3) return null;
                return (
                  <div
                    role="status"
                    className="bento-banner-amber flex items-start gap-2.5 rounded-2xl px-4 py-3 text-xs"
                  >
                    <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                    <span>
                      Background AI step has not reported a heartbeat for{" "}
                      <strong>{ageMin} min</strong>. Click <strong>Retry AI</strong> to re-trigger
                      in the background, or <strong>Run Missing Steps</strong> to watch live
                      progress here.
                    </span>
                  </div>
                );
              })()}

              {selectedRecord.lastError && (
                <div
                  role="alert"
                  className="bento-banner-danger flex items-start gap-2.5 rounded-2xl px-4 py-3 text-xs"
                >
                  <XCircle className="h-4 w-4 shrink-0 mt-0.5" />
                  <span>{selectedRecord.lastError}</span>
                </div>
              )}

              {/* The 2 Generated AI Catalog Images */}
              <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
                {targetPairs.map((pair) => (
                  <ImageCompareCard
                    key={`${selectedRecord.ticketId}-${pair.index}`}
                    pair={pair}
                    cdnBaseUrl={cdnBaseUrl}
                    title={
                      pair.index === 0
                        ? "AI Image 1 · Hero (Full-Length)"
                        : pair.angle === "back"
                          ? "AI Image 2 · Back View"
                          : "AI Image 2 · 3/4 Mid-Shot Detail"
                    }
                    subtitle={
                      pair.index === 0
                        ? "Card thumbnail & first gallery slide"
                        : "Second gallery slide (same-model consistency)"
                    }
                    selection={selectionsBuf[pair.index] ?? pair.selectedForCatalog}
                    onSelectionChange={(next) =>
                      setSelectionsBuf((prev) => ({ ...prev, [pair.index]: next }))
                    }
                    onRegenerate={(opts) =>
                      void handleRegenerateShot(pair.index as 0 | 1, opts)
                    }
                    regenerating={regenShotIndex === pair.index}
                    defaultSceneStyle={selectedRecord.sceneStyle}
                    defaultBackdropPreset={selectedRecord.sourcePayload?.backdropPreset}
                    defaultSecondShotMode={selectedRecord.secondShotMode}
                    activeProvider={diag?.aiProvider}
                  />
                ))}
              </div>

              {/* Additional Raw Reference Photos Strip (Img 3 & 4) */}
              {extraRawPairs.length > 0 && (
                <div className="bento-glass rounded-[26px] p-4.5 space-y-3">
                  <p className="text-[11px] font-medium text-muted-foreground">
                    Additional Raw Reference Photos{" "}
                    <span className="opacity-75">
                      (fed into AI · excluded from publish by default)
                    </span>
                  </p>
                  <div className="flex flex-wrap gap-3">
                    {extraRawPairs.map((p) => {
                      const sel = selectionsBuf[p.index] ?? p.selectedForCatalog;
                      const included = sel === "raw";
                      const src = resolvePublicImageSrc(p.rawUrl, cdnBaseUrl);
                      return (
                        <div
                          key={p.index}
                          className="bento-inset flex items-center gap-3 rounded-2xl p-2 pr-3.5"
                        >
                          <a href={src} target="_blank" rel="noreferrer">
                            <img
                              src={src}
                              alt={`Raw reference ${p.index + 1}`}
                              className="bento-photo-mat h-16 w-12 rounded-xl object-cover"
                              loading="lazy"
                            />
                          </a>
                          <div className="space-y-1.5">
                            <p className="text-[11px] font-medium">Raw Image {p.index + 1}</p>
                            <button
                              type="button"
                              onClick={() =>
                                setSelectionsBuf((prev) => ({
                                  ...prev,
                                  [p.index]: included ? "exclude" : "raw",
                                }))
                              }
                              className={cn(
                                "rounded-full border px-2.5 py-0.5 text-[10px] transition cursor-pointer",
                                included
                                  ? "border-[#0b1933] bg-[#0b1933] text-[#f6f8fc] dark:border-[#f1f4f9] dark:bg-[#f1f4f9] dark:text-[#071124] font-semibold"
                                  : "border-border bg-card text-muted-foreground hover:text-foreground",
                              )}
                            >
                              {included ? "Included (Raw)" : "Reference Only"}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Product Draft Editor + Publish Controls */}
              <ProductDraftForm
                record={selectedRecord}
                draft={draftBuf}
                onDraftChange={setDraftBuf}
                internalNote={internalNoteBuf}
                onInternalNoteChange={setInternalNoteBuf}
                reviewNotes={reviewNotesBuf}
                onReviewNotesChange={setReviewNotesBuf}
                categories={categories}
                collections={collections}
                cdnBaseUrl={cdnBaseUrl}
                storeName={storeName}
                previewHeroSrc={previewInfo.heroSrc}
                selectedImageCount={previewInfo.count}
                postDeqxNote={postDeqxNoteOnPublish}
                onPostDeqxNoteChange={setPostDeqxNoteOnPublish}
                onRetryDeqxSync={() => void handleRetryDeqxSync()}
                syncingDeqx={syncingDeqxBusy}
                onSyncStorefront={(force) => void handleSyncStorefront(Boolean(force))}
                syncingStorefront={syncingStorefrontBusy}
                onSaveEdits={() => void handleSaveEdits()}
                onRegenerateDraft={() => void handleRegenerateDraft()}
                onReject={() => void handleReject()}
                onPublish={(mode, allowRepublish) =>
                  void handlePublish(mode, allowRepublish)
                }
                saving={savingBusy}
                regeneratingDraft={regenDraftBusy}
                publishing={publishingBusy}
              />
            </div>
          )}
        </div>
      )}

      <DeqxImportDialog
        open={importOpen}
        onOpenChange={setImportOpen}
        onStartImport={(cfg) => void handleStartDeqxImport(cfg)}
        busy={Boolean(batchProgress?.active)}
        migrationReady={migrationReady}
        storeName={storeName}
      />

      <ManualJobDialog
        open={manualOpen}
        onOpenChange={setManualOpen}
        onSubmitJob={handleManualJobSubmit}
        busy={Boolean(batchProgress?.active)}
      />
    </div>
  );
}
