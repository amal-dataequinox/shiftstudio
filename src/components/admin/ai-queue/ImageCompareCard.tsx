"use client";

import {
  AlertTriangle,
  Check,
  ChevronDown,
  Columns2,
  Download,
  Expand,
  ExternalLink,
  Eye,
  Link2,
  Loader2,
  RefreshCw,
  SlidersHorizontal,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useState } from "react";
import { BackdropPresetSelect } from "@/components/admin/ai-queue/BackdropPresetSelect";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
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
import {
  getBackdropPresetSpec,
  mapBackdropPresetToLegacySceneStyle,
} from "@/lib/ai-queue/backdrop-presets";
import type {
  AiProviderId,
  BackdropPresetId,
  CatalogSelection,
  ImageComparisonPair,
  SceneStyle,
  SecondShotMode,
} from "@/lib/ai-queue/types";
import { formatDurationMs, resolvePublicImageSrc } from "@/lib/format";
import { cn } from "@/lib/utils";

const CHECK_LABELS: Array<{
  key: keyof NonNullable<NonNullable<ImageComparisonPair["validation"]>["checks"]>;
  label: string;
}> = [
  { key: "anatomyAndLimbs", label: "Anatomy" },
  { key: "garmentColorMatch", label: "Color" },
  { key: "patternPreservation", label: "Pattern" },
  { key: "structuralDetails", label: "Structure" },
  { key: "fabricTextureMatch", label: "Texture" },
  { key: "noHallucinatedObjects", label: "No Artifacts" },
  { key: "backgroundCleanliness", label: "Backdrop" },
  { key: "backgroundContrastOk", label: "Contrast" },
];

export function ImageCompareCard({
  pair,
  title,
  subtitle,
  cdnBaseUrl,
  selection,
  onSelectionChange,
  onRegenerate,
  regenerating,
  defaultSceneStyle,
  defaultBackdropPreset,
  defaultSecondShotMode,
  activeProvider,
}: {
  pair: ImageComparisonPair;
  title: string;
  subtitle: string;
  cdnBaseUrl?: string;
  selection: CatalogSelection;
  onSelectionChange: (next: CatalogSelection) => void;
  onRegenerate: (opts: {
    sceneStyle: SceneStyle;
    backdropPreset: BackdropPresetId;
    secondShotMode: SecondShotMode;
    customInstructions: string;
    providerOverride?: AiProviderId;
  }) => void;
  regenerating: boolean;
  defaultSceneStyle: SceneStyle;
  defaultBackdropPreset?: BackdropPresetId;
  defaultSecondShotMode: SecondShotMode;
  activeProvider?: AiProviderId;
}) {
  const initialBackdrop: BackdropPresetId =
    defaultBackdropPreset ??
    pair.backdropPresetUsed ??
    (defaultSceneStyle === "neutral_studio" ? "neutral_studio" : "auto");

  const [viewMode, setViewMode] = useState<"split" | "slider">("split");
  const [sliderPos, setSliderPos] = useState(50);
  const [showRegen, setShowRegen] = useState(false);
  const [backdropPreset, setBackdropPreset] = useState<BackdropPresetId>(initialBackdrop);
  const [secondShotMode, setSecondShotMode] =
    useState<SecondShotMode>(defaultSecondShotMode);
  const [engineChoice, setEngineChoice] = useState<"default" | AiProviderId>("default");
  const [extraNote, setExtraNote] = useState("");
  const [inspectOpen, setInspectOpen] = useState(false);
  const [lightboxMode, setLightboxMode] = useState<"ai" | "raw" | "both" | null>(null);
  const [zoomed, setZoomed] = useState(false);

  const rawSrc = resolvePublicImageSrc(pair.rawUrl, cdnBaseUrl);
  const aiSrc = pair.aiUrl ? resolvePublicImageSrc(pair.aiUrl, cdnBaseUrl) : null;
  const qa = pair.validation;
  const resolvedPresetSpec = pair.backdropPresetUsed
    ? getBackdropPresetSpec(pair.backdropPresetUsed)
    : null;

  const renderQaBadge = () => {
    if (pair.status === "pending") return <Badge variant="outline">Pending</Badge>;
    if (pair.status === "failed") return <Badge variant="danger">Failed</Badge>;
    if (!qa || qa.status === "skipped") return <Badge variant="secondary">Generated</Badge>;
    if (qa.status === "passed") {
      return (
        <Badge variant="success">
          QA Passed{qa.score !== null ? ` · ${qa.score}/100` : ""}
        </Badge>
      );
    }
    if (qa.status === "flagged") {
      return (
        <Badge variant="warning">
          Flagged{qa.score !== null ? ` · ${qa.score}/100` : ""}
        </Badge>
      );
    }
    return (
      <Badge variant="danger">
        QA Failed{qa.score !== null ? ` · ${qa.score}/100` : ""}
      </Badge>
    );
  };

  const defaultProviderLabel =
    activeProvider === "openai"
      ? "OpenAI"
      : activeProvider === "mock"
        ? "Mock"
        : "Gemini";

  const sliderId = `compare-slider-${pair.slotLabel}-${pair.index}`;

  return (
    <article className="bento-glass overflow-hidden rounded-[26px]">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/65 px-5 py-3.5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <h4 className="font-display text-[13.5px] font-medium tracking-tight text-foreground">
              {title}
            </h4>
            {renderQaBadge()}
            {resolvedPresetSpec ? (
              <Badge
                variant="outline"
                title={pair.backdropReason ?? resolvedPresetSpec.tagline}
                className="text-[10px] font-normal gap-1.5"
              >
                <span
                  className="inline-flex shrink-0 items-center -space-x-1"
                  aria-hidden="true"
                >
                  <span
                    className="h-2 w-2 rounded-full ring-1 ring-black/20 dark:ring-white/25"
                    style={{ backgroundColor: resolvedPresetSpec.swatches[0] }}
                  />
                  <span
                    className="h-2 w-2 rounded-full ring-1 ring-black/20 dark:ring-white/25"
                    style={{ backgroundColor: resolvedPresetSpec.swatches[1] }}
                  />
                </span>
                {resolvedPresetSpec.shortLabel}
              </Badge>
            ) : (
              pair.sceneStyleUsed && (
                <Badge variant="outline" className="text-[10px] font-normal">
                  {pair.sceneStyleUsed === "kerala_heritage"
                    ? "Kerala Heritage"
                    : "Neutral Studio"}
                </Badge>
              )
            )}
            {pair.fidelityRetryApplied && (
              <Badge
                variant="info"
                title="Automatic 1× color/pattern/fabric fidelity retry ran and kept the highest-scoring image"
                className="text-[10px] font-normal"
              >
                Fidelity Retry
              </Badge>
            )}
            {pair.usedShot1Anchor && (
              <Badge variant="mint" className="text-[10px] font-normal gap-1">
                <Link2 className="h-2.5 w-2.5" />
                Same-Model Anchor
              </Badge>
            )}
            {pair.providerId === "openai" && (
              <Badge
                variant="info"
                title={pair.modelId ? `OpenAI · ${pair.modelId}` : "OpenAI GPT Image"}
                className="text-[10px] font-normal"
              >
                OpenAI
              </Badge>
            )}
            {pair.providerId === "gemini" && (
              <Badge
                variant="outline"
                title={pair.modelId ? `Gemini · ${pair.modelId}` : "Google Gemini"}
                className="text-[10px] font-normal"
              >
                Gemini
              </Badge>
            )}
            {pair.providerId === "mock" && (
              <Badge variant="secondary" className="text-[10px] font-normal">
                Mock
              </Badge>
            )}
          </div>
          <p className="mt-0.5 text-[11.5px] text-muted-foreground">{subtitle}</p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {aiSrc && (
            <div
              role="group"
              aria-label="Comparison view mode"
              className="inline-flex rounded-full border border-border/75 bg-muted/55 p-0.5"
            >
              <button
                type="button"
                onClick={() => setViewMode("split")}
                className={cn(
                  "flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] transition cursor-pointer",
                  viewMode === "split"
                    ? "bg-card text-foreground font-semibold shadow-2xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <Columns2 className="h-3 w-3" />
                Split
              </button>
              <button
                type="button"
                onClick={() => setViewMode("slider")}
                className={cn(
                  "flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] transition cursor-pointer",
                  viewMode === "slider"
                    ? "bg-card text-foreground font-semibold shadow-2xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <SlidersHorizontal className="h-3 w-3" />
                Slider
              </button>
            </div>
          )}

          {aiSrc && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 rounded-full px-3 text-[11px] gap-1"
              onClick={() => {
                setZoomed(false);
                setLightboxMode("ai");
              }}
            >
              <Eye className="h-3 w-3" />
              View AI
            </Button>
          )}

          <Button
            variant="outline"
            size="sm"
            className="h-8 rounded-full px-3 text-[11px] gap-1"
            disabled={regenerating}
            onClick={() => setShowRegen((v) => !v)}
          >
            <RefreshCw className={cn("h-3 w-3", regenerating && "animate-spin")} />
            Regenerate
          </Button>
        </div>
      </div>

      {/* Inline Regenerate Controls */}
      {showRegen && (
        <div className="border-b border-border/60 bg-muted/40 px-5 py-3.5 space-y-2.5">
          <div
            className={cn(
              "grid grid-cols-1 gap-2.5",
              pair.index === 1 ? "sm:grid-cols-3" : "sm:grid-cols-2",
            )}
          >
            <div className="space-y-1">
              <label className="text-[11px] font-medium text-muted-foreground">
                Editorial Backdrop
              </label>
              <BackdropPresetSelect
                value={backdropPreset}
                onValueChange={setBackdropPreset}
                triggerClassName="h-8.5 text-xs"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[11px] font-medium text-muted-foreground">
                AI Engine
              </label>
              <Select
                value={engineChoice}
                onValueChange={(v) => setEngineChoice(v as "default" | AiProviderId)}
              >
                <SelectTrigger className="h-8.5 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="default">
                    Default ({defaultProviderLabel})
                  </SelectItem>
                  <SelectItem value="openai">OpenAI (GPT Image 2.6)</SelectItem>
                  <SelectItem value="gemini">Google Gemini</SelectItem>
                  <SelectItem value="mock">Mock Preview</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {pair.index === 1 && (
              <div className="space-y-1">
                <label className="text-[11px] font-medium text-muted-foreground">
                  Shot 2 Angle
                </label>
                <Select
                  value={secondShotMode}
                  onValueChange={(v) => setSecondShotMode(v as SecondShotMode)}
                >
                  <SelectTrigger className="h-8.5 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="midshot_detail">3/4 Mid-Shot Detail</SelectItem>
                    <SelectItem value="back_view">Full-Length Back View</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <Input
              value={extraNote}
              onChange={(e) => setExtraNote(e.target.value)}
              placeholder="Optional art-direction tweak (e.g. softer bokeh, relaxed pose — dress stays unchanged)…"
              className="h-8.5 flex-1 text-xs"
            />
            <Button
              size="sm"
              className="h-8.5 text-xs"
              disabled={regenerating}
              onClick={() => {
                onRegenerate({
                  sceneStyle: mapBackdropPresetToLegacySceneStyle(
                    backdropPreset,
                    backdropPreset === "auto" ? "auto" : defaultSceneStyle,
                  ),
                  backdropPreset,
                  secondShotMode,
                  customInstructions: extraNote.trim(),
                  ...(engineChoice !== "default"
                    ? { providerOverride: engineChoice }
                    : {}),
                });
                setShowRegen(false);
              }}
            >
              {regenerating ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              Run Shot {pair.index + 1}
            </Button>
          </div>
        </div>
      )}

      {/* Visual Compare Canvas */}
      <div className="p-4">
        {viewMode === "split" || !aiSrc ? (
          <div className="grid grid-cols-2 gap-3">
            <figure className="space-y-1">
              <div className="bento-photo-mat relative aspect-[3/4] overflow-hidden rounded-[20px] p-1">
                <button
                  type="button"
                  onClick={() => {
                    setZoomed(false);
                    setLightboxMode("raw");
                  }}
                  aria-label={`View full raw image for ${title}`}
                  className="group relative block h-full w-full overflow-hidden rounded-[15px] text-left cursor-zoom-in focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0b1933] dark:focus-visible:ring-[#f1f4f9]"
                >
                  <img
                    src={rawSrc}
                    alt={`Raw source ${pair.index + 1}`}
                    className="h-full w-full object-cover transition duration-300 group-hover:scale-[1.02]"
                    loading="lazy"
                  />
                  <span className="absolute left-2.5 top-2.5 rounded-full border border-white/15 bg-[#071124]/84 px-2.5 py-0.5 text-[9.5px] font-semibold uppercase tracking-[0.14em] text-white/95 backdrop-blur-md">
                    Raw
                  </span>
                  <span className="absolute bottom-2.5 right-2.5 inline-flex items-center gap-1 rounded-full border border-white/15 bg-[#071124]/78 px-2 py-1 text-[10px] font-medium text-white/90 backdrop-blur-md transition group-hover:bg-[#071124]/95">
                    <Expand className="h-3 w-3" />
                    <span className="hidden sm:inline">View</span>
                  </span>
                </button>
              </div>
            </figure>

            <figure className="space-y-1">
              {/* Neutral matte photo border preserves true silk/fabric colors during QA */}
              <div className="bento-photo-mat relative aspect-[3/4] overflow-hidden rounded-[20px] p-1">
                <div className="relative flex h-full w-full items-center justify-center overflow-hidden rounded-[15px]">
                  {regenerating ? (
                    <div className="flex flex-col items-center gap-2 p-4 text-center text-xs text-muted-foreground">
                      <Loader2 className="h-5 w-5 animate-spin text-[#0b1933] dark:text-[#f1f4f9]" />
                      <span>Generating Shot {pair.index + 1}…</span>
                    </div>
                  ) : aiSrc ? (
                    <button
                      type="button"
                      onClick={() => {
                        setZoomed(false);
                        setLightboxMode("ai");
                      }}
                      aria-label={`View full AI image for ${title}`}
                      className="group relative block h-full w-full overflow-hidden rounded-[15px] text-left cursor-zoom-in focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0b1933] dark:focus-visible:ring-[#f1f4f9]"
                    >
                      <img
                        src={aiSrc}
                        alt={`AI generated ${title}`}
                        className="h-full w-full object-cover object-top transition duration-300 group-hover:scale-[1.02]"
                        loading="lazy"
                      />
                      <span className="absolute left-2.5 top-2.5 inline-flex items-center gap-1.5 rounded-full border border-[#f1f4f9]/45 bg-[#071124]/90 px-2.5 py-0.5 text-[9.5px] font-semibold uppercase tracking-[0.14em] text-[#f4f6fb] backdrop-blur-md">
                        <span className="h-1.5 w-1.5 rounded-full bg-[#f4f6fb] shadow-[0_0_6px_rgba(255,255,255,0.9)]" />
                        AI Studio
                      </span>
                      <span className="absolute bottom-2.5 right-2.5 inline-flex items-center gap-1 rounded-full border border-[#f1f4f9]/30 bg-[#071124]/82 px-2 py-1 text-[10px] font-medium text-[#f4f6fb] backdrop-blur-md transition group-hover:bg-[#071124]">
                        <Expand className="h-3 w-3" />
                        <span className="hidden sm:inline">View full</span>
                      </span>
                    </button>
                  ) : pair.status === "failed" ? (
                    <div className="flex flex-col items-center gap-1.5 p-4 text-center text-xs text-rose-500 dark:text-rose-300">
                      <AlertTriangle className="h-5 w-5" />
                      <span className="font-medium">Generation failed</span>
                      <span className="text-[11px] opacity-85 line-clamp-4">
                        {pair.errorMessage || "Click Regenerate to retry."}
                      </span>
                    </div>
                  ) : (
                    <div className="flex flex-col items-center gap-1.5 p-4 text-center text-xs text-muted-foreground">
                      <Loader2 className="h-4 w-4 animate-spin opacity-60" />
                      <span>Waiting for generation…</span>
                    </div>
                  )}
                </div>
              </div>
            </figure>
          </div>
        ) : (
          <div className="bento-photo-mat relative mx-auto aspect-[3/4] max-w-[420px] overflow-hidden rounded-[20px] p-1 select-none">
            <div className="relative h-full w-full overflow-hidden rounded-[15px]">
              {/* Base layer: AI image */}
              <img
                src={aiSrc}
                alt={`AI generated ${title}`}
                className="h-full w-full object-cover object-top"
              />
              {/* Clipped top layer: RAW image */}
              <div
                className="pointer-events-none absolute inset-0 overflow-hidden"
                style={{ clipPath: `inset(0 ${100 - sliderPos}% 0 0)` }}
              >
                <img
                  src={rawSrc}
                  alt={`Raw source ${pair.index + 1}`}
                  className="h-full w-full object-cover"
                />
              </div>

              {/* Visual divider handle */}
              <div
                className="pointer-events-none absolute inset-y-0 w-[1.5px] bg-gradient-to-b from-[#dce4f2] via-white to-[#b9c8e0] shadow-[0_0_12px_rgba(241,244,249,0.65)]"
                style={{ left: `${sliderPos}%` }}
              >
                <div className="absolute left-1/2 top-1/2 flex h-9 w-9 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-[#f4f6fb]/85 bg-[#071124]/92 text-[#f4f6fb] shadow-[0_6px_20px_rgba(2,6,15,0.65),0_0_14px_rgba(241,244,249,0.4)] backdrop-blur-md">
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                </div>
              </div>

              <span className="pointer-events-none absolute left-2.5 top-2.5 rounded-full border border-white/15 bg-[#071124]/84 px-2.5 py-0.5 text-[9.5px] font-semibold uppercase tracking-[0.14em] text-white/95 backdrop-blur-md">
                Raw
              </span>
              <span className="pointer-events-none absolute right-2.5 top-2.5 inline-flex items-center gap-1.5 rounded-full border border-[#f1f4f9]/45 bg-[#071124]/90 px-2.5 py-0.5 text-[9.5px] font-semibold uppercase tracking-[0.14em] text-[#f4f6fb] backdrop-blur-md">
                <span className="h-1.5 w-1.5 rounded-full bg-[#f4f6fb] shadow-[0_0_6px_rgba(255,255,255,0.9)]" />
                AI Studio
              </span>

              {/* Accessible native range input overlay */}
              <label htmlFor={sliderId} className="sr-only">
                Before and after comparison for {title}
              </label>
              <input
                id={sliderId}
                type="range"
                min={0}
                max={100}
                step={1}
                value={sliderPos}
                aria-valuetext={`${sliderPos}% raw image, ${100 - sliderPos}% AI image`}
                onChange={(e) => setSliderPos(Number(e.target.value))}
                className="compare-slider absolute inset-0 h-full w-full"
              />
            </div>
          </div>
        )}

        {/* 7–8 check QA Breakdown */}
        {qa && (
          <div className="mt-3.5 space-y-2">
            {qa.summary && (
              <p className="text-[11.5px] leading-relaxed text-muted-foreground">{qa.summary}</p>
            )}
            {qa.checks && (
              <div className="flex flex-wrap gap-1.5">
                {CHECK_LABELS.filter((item) => qa.checks![item.key] !== undefined).map((item) => {
                  const ok = Boolean(qa.checks![item.key]);
                  return (
                    <span
                      key={item.key}
                      className={cn(
                        "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium",
                        ok
                          ? "border-emerald-600/20 bg-emerald-600/8 text-emerald-800 dark:border-emerald-400/20 dark:bg-emerald-400/10 dark:text-emerald-300"
                          : "border-rose-600/25 bg-rose-600/8 text-rose-800 dark:border-rose-400/25 dark:bg-rose-400/10 dark:text-rose-300",
                      )}
                    >
                      {ok ? <Check className="h-2.5 w-2.5" /> : <X className="h-2.5 w-2.5" />}
                      {item.label}
                    </span>
                  );
                })}
                {(qa.colorShiftSeverity === "noticeable" || qa.colorShiftSeverity === "severe") && (
                  <span
                    className={cn(
                      "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium",
                      qa.colorShiftSeverity === "severe"
                        ? "border-rose-600/30 bg-rose-600/12 text-rose-800 dark:border-rose-400/30 dark:bg-rose-400/15 dark:text-rose-200"
                        : "border-amber-600/30 bg-amber-600/10 text-amber-800 dark:border-amber-400/30 dark:bg-amber-400/12 dark:text-amber-200",
                    )}
                  >
                    <AlertTriangle className="h-2.5 w-2.5" />
                    Color shift: {qa.colorShiftSeverity}
                  </span>
                )}
              </div>
            )}
            {qa.reasons.length > 0 && (
              <ul className="list-disc pl-4 text-[11px] text-amber-800 dark:text-amber-300 space-y-0.5">
                {qa.reasons.map((r, i) => (
                  <li key={i}>{r}</li>
                ))}
              </ul>
            )}
          </div>
        )}

        {/* Catalog Selection Toggle */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-border/55 pt-3.5">
          <span className="text-[10.5px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
            Publish selection
          </span>
          <div
            role="radiogroup"
            aria-label={`Publish selection for ${title}`}
            className="inline-flex rounded-full border border-border/75 bg-muted/55 p-0.5"
          >
            {(
              [
                { id: "ai", label: "Use AI", disabled: !aiSrc },
                { id: "raw", label: "Use Raw", disabled: false },
                { id: "exclude", label: "Exclude", disabled: false },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                role="radio"
                aria-checked={selection === opt.id}
                disabled={opt.disabled}
                onClick={() => onSelectionChange(opt.id)}
                className={cn(
                  "rounded-full px-3 py-1 text-[11px] transition-all cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed",
                  selection === opt.id
                    ? "bg-primary text-primary-foreground font-semibold shadow-2xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* Collapsible Technical Inspector */}
        {(pair.promptUsed || pair.modelId || pair.attemptLogs.length > 0) && (
          <Collapsible open={inspectOpen} onOpenChange={setInspectOpen} className="mt-2.5">
            <CollapsibleTrigger className="flex w-full items-center justify-between rounded-xl px-2.5 py-1.5 text-[11px] text-muted-foreground transition hover:bg-muted/50 hover:text-foreground cursor-pointer">
              <span className="font-mono text-[10.5px]">
                Inspector · {pair.modelId || "—"} · {formatDurationMs(pair.durationMs)}
                {qa?.dimensions ? ` · ${qa.dimensions.width}×${qa.dimensions.height}` : ""}
              </span>
              <ChevronDown
                className={cn(
                  "h-3.5 w-3.5 transition-transform",
                  inspectOpen && "rotate-180",
                )}
              />
            </CollapsibleTrigger>
            <CollapsibleContent className="bento-inset mt-2 space-y-2 rounded-2xl p-3.5 text-[11px]">
              {resolvedPresetSpec && (
                <p className="text-muted-foreground">
                  <strong className="text-foreground">Backdrop preset:</strong>{" "}
                  {resolvedPresetSpec.label}
                  {pair.backdropReason ? ` — ${pair.backdropReason}` : ""}
                </p>
              )}
              {pair.modelNotes && (
                <p className="text-muted-foreground">
                  <strong className="text-foreground">Model note:</strong> {pair.modelNotes}
                </p>
              )}
              {pair.promptUsed && (
                <div>
                  <p className="font-semibold text-foreground mb-1">Prompt</p>
                  <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded-lg bg-background/80 p-2 font-mono text-[10px] leading-relaxed border border-border/50">
                    {pair.promptUsed}
                  </pre>
                </div>
              )}
              {pair.attemptLogs.length > 0 && (
                <div>
                  <p className="font-semibold text-foreground mb-1">
                    Retry attempts ({pair.attempts})
                  </p>
                  <ul className="space-y-1 font-mono text-[10px] text-muted-foreground">
                    {pair.attemptLogs.map((l) => (
                      <li key={l.attempt}>
                        #{l.attempt} [{l.statusCode ?? "err"}] {l.durationMs}ms — {l.error}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </CollapsibleContent>
          </Collapsible>
        )}
      </div>

      {/* Full-Resolution Image Viewer Lightbox */}
      <Dialog
        open={lightboxMode !== null}
        onOpenChange={(open) => {
          if (!open) {
            setLightboxMode(null);
            setZoomed(false);
          }
        }}
      >
        <DialogContent className="max-w-5xl max-h-[92vh]">
          <DialogHeader className="py-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <DialogTitle className="text-base">{title}</DialogTitle>
                <DialogDescription className="mt-0.5 font-mono text-[11px]">
                  {pair.modelId || "Source image"}
                  {qa?.dimensions ? ` · ${qa.dimensions.width}×${qa.dimensions.height}` : ""}
                  {resolvedPresetSpec ? ` · ${resolvedPresetSpec.shortLabel}` : ""}
                </DialogDescription>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {aiSrc && (
                  <div
                    role="group"
                    aria-label="Lightbox image source"
                    className="inline-flex rounded-full border border-border/75 bg-muted/55 p-0.5"
                  >
                    {(
                      [
                        { id: "ai", label: "AI Studio" },
                        { id: "raw", label: "Raw" },
                        { id: "both", label: "Side-by-Side" },
                      ] as const
                    ).map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => {
                          setLightboxMode(tab.id);
                          if (tab.id === "both") setZoomed(false);
                        }}
                        className={cn(
                          "rounded-full px-3 py-1 text-[11px] transition cursor-pointer",
                          lightboxMode === tab.id
                            ? "bg-card text-foreground font-semibold shadow-2xs"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>
                )}

                {lightboxMode !== "both" && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-8 rounded-full px-3 text-[11px] gap-1"
                    onClick={() => setZoomed((z) => !z)}
                  >
                    {zoomed ? (
                      <>
                        <ZoomOut className="h-3.5 w-3.5" />
                        Fit
                      </>
                    ) : (
                      <>
                        <ZoomIn className="h-3.5 w-3.5" />
                        100% Zoom
                      </>
                    )}
                  </Button>
                )}
              </div>
            </div>
          </DialogHeader>

          <div className="flex-1 overflow-auto p-4 sm:p-5">
            {lightboxMode === "both" && aiSrc ? (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
                <div className="space-y-1.5">
                  <p className="text-[10.5px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                    Raw Source
                  </p>
                  <div className="bento-photo-mat flex items-center justify-center overflow-hidden rounded-[20px] p-1.5">
                    <img
                      src={rawSrc}
                      alt={`Full raw source ${pair.index + 1}`}
                      className="max-h-[65vh] w-auto max-w-full rounded-[14px] object-contain"
                    />
                  </div>
                </div>
                <div className="space-y-1.5">
                  <p className="text-[10.5px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                    AI Studio
                  </p>
                  <div className="bento-photo-mat flex items-center justify-center overflow-hidden rounded-[20px] p-1.5">
                    <img
                      src={aiSrc}
                      alt={`Full AI generated ${title}`}
                      className="max-h-[65vh] w-auto max-w-full rounded-[14px] object-contain"
                    />
                  </div>
                </div>
              </div>
            ) : (
              <div
                className={cn(
                  "flex justify-center",
                  zoomed ? "items-start" : "items-center",
                )}
              >
                <div className="bento-photo-mat inline-flex overflow-hidden rounded-[22px] p-1.5">
                  <img
                    src={lightboxMode === "raw" || !aiSrc ? rawSrc : aiSrc}
                    alt={
                      lightboxMode === "raw" || !aiSrc
                        ? `Full raw source ${pair.index + 1}`
                        : `Full AI generated ${title}`
                    }
                    onClick={() => setZoomed((z) => !z)}
                    className={cn(
                      "rounded-[16px] transition",
                      zoomed
                        ? "max-w-none w-auto h-auto cursor-zoom-out"
                        : "max-h-[68vh] w-auto max-w-full object-contain cursor-zoom-in",
                    )}
                  />
                </div>
              </div>
            )}
          </div>

          <DialogFooter className="justify-between py-3">
            <span className="text-[11px] text-muted-foreground">
              {lightboxMode === "both"
                ? "Full uncropped comparison inside neutral color-accurate frames"
                : zoomed
                  ? "Showing 100% native resolution — scroll or click image to fit"
                  : "Showing full uncropped frame — click image to zoom 100%"}
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <Button asChild variant="outline" size="sm" className="h-8 rounded-full px-3 text-[11px] gap-1.5">
                <a
                  href={lightboxMode === "raw" || !aiSrc ? rawSrc : aiSrc}
                  target="_blank"
                  rel="noreferrer"
                >
                  <ExternalLink className="h-3 w-3" />
                  Open in New Tab
                </a>
              </Button>
              <Button asChild variant="outline" size="sm" className="h-8 rounded-full px-3 text-[11px] gap-1.5">
                <a
                  href={lightboxMode === "raw" || !aiSrc ? rawSrc : aiSrc}
                  download={`${pair.slotLabel}-${lightboxMode === "raw" ? "raw" : "ai"}.jpg`}
                >
                  <Download className="h-3 w-3" />
                  Download
                </a>
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </article>
  );
}
