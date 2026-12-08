"use client";

import { useQuery } from "@tanstack/react-query";
import {
  CheckCircle2,
  Download,
  Image as ImageIcon,
  Loader2,
  RefreshCw,
  Search,
  Sparkles,
  Volume2,
} from "lucide-react";
import { useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import type {
  DeqxNewTicketListItem,
  SceneStyle,
  SecondShotMode,
} from "@/lib/ai-queue/types";
import { apiJson } from "@/lib/api-client";
import { formatINR } from "@/lib/format";
import { cn } from "@/lib/utils";

export interface ImportBatchConfig {
  ticketRefs: string[];
  sceneStyle: SceneStyle;
  secondShotMode: SecondShotMode;
  postDeqxInternalNote: boolean;
  customInstructions: string;
}

export function DeqxImportDialog({
  open,
  onOpenChange,
  onStartImport,
  busy,
  migrationReady,
  storeName = "StepNStyle",
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onStartImport: (config: ImportBatchConfig) => void;
  busy: boolean;
  migrationReady: boolean;
  storeName?: string;
}) {
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [sceneStyle, setSceneStyle] = useState<SceneStyle>("auto");
  const [secondShotMode, setSecondShotMode] =
    useState<SecondShotMode>("midshot_detail");
  const [postDeqxInternalNote, setPostDeqxInternalNote] = useState(true);
  const [customInstructions, setCustomInstructions] = useState("");
  const [hideImported, setHideImported] = useState(false);

  const ticketsQ = useQuery({
    queryKey: ["ai-queue", "deqx-new", debouncedSearch],
    queryFn: () => {
      const qs = new URLSearchParams({ page: "1", size: "30" });
      if (debouncedSearch) qs.set("search", debouncedSearch);
      return apiJson<{ workspaceId: string; items: DeqxNewTicketListItem[] }>(
        `/api/ai-queue/deqx?${qs.toString()}`,
      );
    },
    enabled: open,
    retry: false,
  });

  const allItems = useMemo(
    () => ticketsQ.data?.items ?? [],
    [ticketsQ.data],
  );
  const eligibleNewItems = useMemo(
    () => allItems.filter((t) => !t.alreadyImported && t.rawImageCount > 0),
    [allItems],
  );
  const visibleItems = useMemo(
    () => (hideImported ? allItems.filter((t) => !t.alreadyImported) : allItems),
    [allItems, hideImported],
  );

  const toggleTicket = (ticketNumber: string) => {
    setSelectedIds((prev) =>
      prev.includes(ticketNumber)
        ? prev.filter((id) => id !== ticketNumber)
        : [...prev, ticketNumber],
    );
  };

  const launch = (refs: string[]) => {
    if (refs.length === 0) return;
    onStartImport({
      ticketRefs: refs,
      sceneStyle,
      secondShotMode,
      postDeqxInternalNote,
      customInstructions: customInstructions.trim(),
    });
    setSelectedIds([]);
    onOpenChange(false);
  };

  const renderStatusPill = (item: DeqxNewTicketListItem) => {
    if (!item.alreadyImported) {
      if (item.rawImageCount === 0) {
        return <Badge variant="outline" className="text-[10px]">No images</Badge>;
      }
      return <Badge variant="success" className="text-[10px]">New · Ready</Badge>;
    }
    if (item.existingQueueStatus === "APPROVED") {
      return (
        <Badge variant="info" className="text-[10px] gap-1">
          <CheckCircle2 className="h-2.5 w-2.5" />
          Published
        </Badge>
      );
    }
    return (
      <Badge variant="secondary" className="text-[10px]">
        {item.existingQueueStatus === "READY_FOR_REVIEW"
          ? "In Review"
          : item.existingQueueStatus === "REJECTED"
            ? "Rejected"
            : item.existingQueueStatus === "ERROR_AI_GENERATION"
              ? "Needs Retry"
              : "Queued"}
      </Badge>
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Download className="h-4.5 w-4.5" />
            Import DEQX Tickets (status=&quot;new&quot;)
          </DialogTitle>
          <DialogDescription>
            Strictly pulls <code className="font-mono text-[11px]">status=&quot;new&quot;</code>{" "}
            tickets for {storeName}, locks duplicates with an internal note, and never alters DEQX
            ticket status.
          </DialogDescription>
        </DialogHeader>

        <div className="flex-1 overflow-y-auto px-6 py-4 space-y-4">
          {/* Search + Refresh + Hide imported */}
          <div className="flex flex-wrap items-center gap-2">
            <search className="flex-1 min-w-[200px]">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  setDebouncedSearch(search.trim());
                }}
                className="relative flex gap-2"
              >
                <div className="relative flex-1">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    name="deqxSearch"
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search ticket number or subject…"
                    className="h-8.5 pl-8 text-xs"
                  />
                </div>
                <Button type="submit" variant="outline" size="sm" className="h-8.5">
                  Search
                </Button>
              </form>
            </search>
            <Button
              variant="outline"
              size="sm"
              className="h-8.5"
              onClick={() => ticketsQ.refetch()}
              disabled={ticketsQ.isFetching}
            >
              <RefreshCw className={cn("h-3.5 w-3.5", ticketsQ.isFetching && "animate-spin")} />
            </Button>
            <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer pl-1">
              <Switch checked={hideImported} onCheckedChange={setHideImported} />
              Hide imported
            </label>
          </div>

          {/* Ticket list */}
          <div className="bento-inset max-h-72 overflow-y-auto rounded-2xl divide-y divide-border/55">
            {ticketsQ.isLoading ? (
              <div className="flex items-center justify-center gap-2 py-12 text-xs text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin text-[#0b1933] dark:text-[#f1f4f9]" />
                Fetching live DEQX tickets…
              </div>
            ) : ticketsQ.error ? (
              <div className="p-6 text-center space-y-2">
                <p className="text-xs font-medium text-rose-700 dark:text-rose-300">
                  {(ticketsQ.error as Error).message}
                </p>
                <p className="text-[11px] text-muted-foreground">
                  Configure your DEQX Workspace ID &amp; token in{" "}
                  <strong>API Keys &amp; Settings → DEQX Integration</strong>, or use{" "}
                  <strong>Manual Upload</strong> instead.
                </p>
              </div>
            ) : visibleItems.length === 0 ? (
              <div className="py-12 text-center text-xs text-muted-foreground">
                No matching <code className="font-mono">status=&quot;new&quot;</code> tickets found.
              </div>
            ) : (
              visibleItems.map((item) => {
                const disabled = item.alreadyImported || item.rawImageCount === 0;
                const checked = selectedIds.includes(item.ticketNumber);
                return (
                  <label
                    key={item.id}
                    className={cn(
                      "flex items-center gap-3 px-3.5 py-2.5 text-left transition-colors",
                      disabled
                        ? "opacity-50 cursor-not-allowed"
                        : "cursor-pointer hover:bg-[#0b1933]/[0.04] dark:hover:bg-[#f1f4f9]/[0.05]",
                      checked && "bg-[#0b1933]/[0.09] dark:bg-[#f1f4f9]/[0.11]",
                    )}
                  >
                    <Checkbox
                      checked={checked}
                      disabled={disabled}
                      onCheckedChange={() => toggleTicket(item.ticketNumber)}
                    />
                    <div className="bento-photo-mat h-12 w-9 shrink-0 overflow-hidden rounded-xl flex items-center justify-center">
                      {item.coverImageUrl ? (
                        <img
                          src={item.coverImageUrl}
                          alt={item.cleanTitle}
                          className="h-full w-full object-cover"
                          loading="lazy"
                        />
                      ) : (
                        <ImageIcon className="h-3.5 w-3.5 text-muted-foreground" />
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-mono text-[10px] text-muted-foreground">
                          {item.ticketNumber}
                        </span>
                        {renderStatusPill(item)}
                        {item.hasAudioLink && (
                          <span
                            title="Audio note attached (ignored automatically; passive link kept)"
                            className="inline-flex items-center gap-0.5 text-[10px] text-muted-foreground"
                          >
                            <Volume2 className="h-3 w-3" /> audio
                          </span>
                        )}
                      </div>
                      <p className="truncate text-xs font-semibold text-foreground">
                        {item.cleanTitle}
                      </p>
                      <p className="text-[11px] text-muted-foreground truncate">
                        {item.inferredCategory} · {item.rawImageCount} photo
                        {item.rawImageCount === 1 ? "" : "s"}
                        {item.price !== null && item.price > 0
                          ? ` · ${formatINR(item.price)}`
                          : " · price missing"}
                      </p>
                    </div>
                  </label>
                );
              })
            )}
          </div>

          {/* Batch Generation Options */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-xl border border-border/60 bg-muted/25 p-3.5">
            <div className="space-y-1.5">
              <Label htmlFor="deqx-scene-style">Hybrid Backdrop Style</Label>
              <Select
                value={sceneStyle}
                onValueChange={(v) => setSceneStyle(v as SceneStyle)}
              >
                <SelectTrigger id="deqx-scene-style" className="h-8.5 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="auto">
                    Auto (Ethnic → Heritage, Formal → Studio)
                  </SelectItem>
                  <SelectItem value="kerala_heritage">Kerala Heritage Interior</SelectItem>
                  <SelectItem value="neutral_studio">Neutral Studio Cyclorama</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="deqx-shot2-mode">AI Image 2 Framing</Label>
              <Select
                value={secondShotMode}
                onValueChange={(v) => setSecondShotMode(v as SecondShotMode)}
              >
                <SelectTrigger id="deqx-shot2-mode" className="h-8.5 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="midshot_detail">3/4 Mid-Shot Detail</SelectItem>
                  <SelectItem value="back_view">Full-Length Back View</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="sm:col-span-2 space-y-1.5">
              <Label htmlFor="deqx-instructions">
                Custom Art-Direction Instructions (optional)
              </Label>
              <Textarea
                id="deqx-instructions"
                value={customInstructions}
                onChange={(e) => setCustomInstructions(e.target.value)}
                rows={2}
                placeholder="e.g. Keep zari border sharp and drape pallu open over left shoulder…"
                className="min-h-[58px] text-xs"
              />
            </div>

            <div className="sm:col-span-2 flex items-center justify-between gap-2 pt-1">
              <div>
                <p className="text-xs font-medium">Post internal DEQX deduplication note</p>
                <p className="text-[11px] text-muted-foreground">
                  Adds a hidden staff-only comment (never changes DEQX ticket status).
                </p>
              </div>
              <Switch
                checked={postDeqxInternalNote}
                onCheckedChange={setPostDeqxInternalNote}
              />
            </div>
          </div>
        </div>

        <DialogFooter className="justify-between">
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <span>{selectedIds.length} selected</span>
            {eligibleNewItems.length > 0 && (
              <button
                type="button"
                className="text-foreground underline-offset-4 hover:underline cursor-pointer"
                onClick={() =>
                  setSelectedIds(
                    selectedIds.length === eligibleNewItems.length
                      ? []
                      : eligibleNewItems.map((i) => i.ticketNumber),
                  )
                }
              >
                {selectedIds.length === eligibleNewItems.length
                  ? "Clear all"
                  : `Select all eligible (${eligibleNewItems.length})`}
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            {eligibleNewItems.length > 0 && selectedIds.length === 0 && (
              <Button
                size="sm"
                disabled={busy || !migrationReady}
                onClick={() =>
                  launch(eligibleNewItems.slice(0, 10).map((i) => i.ticketNumber))
                }
                className="gap-1.5"
              >
                <Sparkles className="h-3.5 w-3.5" />
                Import next {Math.min(10, eligibleNewItems.length)} new
              </Button>
            )}
            <Button
              size="sm"
              disabled={busy || !migrationReady || selectedIds.length === 0}
              onClick={() => launch(selectedIds)}
              className="gap-1.5"
            >
              <Sparkles className="h-3.5 w-3.5" />
              Import &amp; Generate ({selectedIds.length})
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
