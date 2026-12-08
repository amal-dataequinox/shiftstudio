"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  ExternalLink,
  FileJson,
  Image as ImageIcon,
  Loader2,
  Package,
  RefreshCw,
  Search,
  Sparkles,
  Store,
  Trash2,
  UploadCloud,
} from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import * as XLSX from "xlsx";
import { PageHeader } from "@/components/admin/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import type {
  PublishedProductRecord,
  StorefrontSyncMeta,
  StorefrontSyncMode,
} from "@/lib/ai-queue/types";
import { apiJson } from "@/lib/api-client";
import {
  formatINR,
  formatRelativeTime,
  resolvePublicImageSrc,
} from "@/lib/format";
import { cn } from "@/lib/utils";

export default function PublishedProductsPage() {
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<"all" | "live" | "draft">("all");
  const [syncingTicketId, setSyncingTicketId] = useState<string | null>(null);

  const listQ = useQuery({
    queryKey: ["admin", "products", filter, search.trim()],
    queryFn: () => {
      const qs = new URLSearchParams({ active: filter });
      if (search.trim()) qs.set("q", search.trim());
      return apiJson<{
        items: PublishedProductRecord[];
        cdnBaseUrl: string;
        storefrontUrl: string;
        storefrontSyncMode: StorefrontSyncMode;
      }>(`/api/admin/products?${qs.toString()}`);
    },
  });

  const syncMut = useMutation({
    mutationFn: ({ ticketId }: { ticketId: string }) => {
      setSyncingTicketId(ticketId);
      return apiJson<{
        ok: boolean;
        ticketId: string;
        storefrontSync: StorefrontSyncMeta | null;
      }>(`/api/ai-queue/tickets/${encodeURIComponent(ticketId)}/storefront-sync`, {
        method: "POST",
        json: { forceOverwriteStock: false },
      });
    },
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ["admin", "products"] });
      qc.invalidateQueries({ queryKey: ["ai-queue"] });
      const sync = res.storefrontSync;
      if (sync?.status === "synced") {
        toast.success(
          `Synced to ShiftNStyle (${sync.action}${sync.remoteSlug ? ` · /products/${sync.remoteSlug}` : ""}).`,
          sync.remoteUrl
            ? {
                action: {
                  label: "Open ↗",
                  onClick: () => window.open(sync.remoteUrl!, "_blank", "noopener,noreferrer"),
                },
              }
            : undefined,
        );
      } else {
        toast.error(
          `ShiftNStyle sync failed: ${sync?.lastError || "Unknown error. Check Settings → Webhooks."}`,
        );
      }
    },
    onError: (err: Error) => toast.error(err.message),
    onSettled: () => setSyncingTicketId(null),
  });

  const toggleMut = useMutation({
    mutationFn: ({ id, is_active }: { id: string; is_active: boolean }) =>
      apiJson<{ ok: boolean; storefrontSync?: StorefrontSyncMeta | null }>(
        `/api/admin/products/${encodeURIComponent(id)}`,
        {
          method: "PATCH",
          json: { is_active },
        },
      ),
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ["admin", "products"] });
      qc.invalidateQueries({ queryKey: ["admin", "dashboard"] });
      qc.invalidateQueries({ queryKey: ["ai-queue"] });
      if (res.storefrontSync?.status === "failed") {
        toast.warning(
          `Updated locally, but ShiftNStyle status sync failed: ${res.storefrontSync.lastError || "unknown error"}`,
        );
      } else if (res.storefrontSync?.status === "synced") {
        toast.success("Product status updated & synced to ShiftNStyle.");
      } else {
        toast.success("Product status updated.");
      }
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const deleteMut = useMutation({
    mutationFn: (id: string) =>
      apiJson<{ ok: boolean; storefrontSync?: StorefrontSyncMeta | null }>(
        `/api/admin/products/${encodeURIComponent(id)}`,
        {
          method: "DELETE",
        },
      ),
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ["admin", "products"] });
      qc.invalidateQueries({ queryKey: ["admin", "dashboard"] });
      qc.invalidateQueries({ queryKey: ["ai-queue"] });
      if (res.storefrontSync?.status === "failed") {
        toast.warning(
          `Removed from ShiftStudio, but failed deactivating on ShiftNStyle: ${res.storefrontSync.lastError || "unknown error"}`,
        );
      } else if (res.storefrontSync?.status === "synced") {
        toast.success("Removed locally & deactivated (set inactive) on ShiftNStyle.");
      } else {
        toast.success("Product removed from catalog.");
      }
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const items = listQ.data?.items ?? [];
  const cdnBaseUrl = listQ.data?.cdnBaseUrl ?? "";
  const storefrontSyncMode = listQ.data?.storefrontSyncMode ?? "disabled";
  const syncEnabled = storefrontSyncMode !== "disabled";

  const exportXlsx = () => {
    const rows = items.map((p) => ({
      ID: p.id,
      Title: p.title,
      Slug: p.slug,
      Brand: p.brand ?? "",
      Category: p.category_name ?? "",
      BasePrice: p.base_price,
      Currency: p.currency,
      Status: p.is_active ? "Live" : "Draft",
      ShiftNStyleSync: p.storefront_sync?.status ?? "not_synced",
      ShiftNStyleUrl: p.storefront_sync?.remoteUrl ?? "",
      PrimarySKU: p.variants[0]?.sku ?? "",
      TotalStock: p.variants.reduce((sum, v) => sum + Number(v.stock || 0), 0),
      HeroImage: resolvePublicImageSrc(p.hero_image, cdnBaseUrl),
      Tags: p.tags.join(", "),
      UpdatedAt: p.updated_at,
    }));
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Products");
    XLSX.writeFile(wb, `shiftstudio-catalog-${new Date().toISOString().slice(0, 10)}.xlsx`);
    toast.success(`Exported ${rows.length} product(s) to XLSX.`);
  };

  const exportJson = () => {
    const blob = new Blob([JSON.stringify(items, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `shiftstudio-catalog-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success(`Exported ${items.length} product(s) to JSON.`);
  };

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Independent Catalog · 1:1 Schema"
        title="Published Catalog"
        description="ShiftStudio product database compatible 1:1 with shiftnstyle.com. Approve items in AI Queue to publish locally and sync live to ShiftNStyle."
        actions={
          <>
            <Button asChild variant="outline" size="sm" className="gap-1.5">
              <Link href="/admin/settings?tab=webhooks">
                <Store className="h-3.5 w-3.5 text-muted-foreground" />
                {syncEnabled ? "Sync Settings" : "Connect ShiftNStyle"}
              </Link>
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={items.length === 0}
              onClick={exportJson}
              className="gap-1.5"
            >
              <FileJson className="h-3.5 w-3.5 text-muted-foreground" />
              Export JSON
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={items.length === 0}
              onClick={exportXlsx}
              className="gap-1.5"
            >
              <Download className="h-3.5 w-3.5 text-muted-foreground" />
              Export XLSX
            </Button>
            <Button asChild size="sm" className="gap-1.5">
              <Link href="/admin/ai-queue">
                <Sparkles className="h-3.5 w-3.5" />
                Go to AI Queue
              </Link>
            </Button>
          </>
        }
      />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="bento-glass inline-flex rounded-full p-1 text-xs">
          {(["all", "live", "draft"] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setFilter(tab)}
              className={cn(
                "rounded-full px-3.5 py-1.5 capitalize transition-all cursor-pointer",
                filter === tab
                  ? "bg-[#0b1933] font-semibold text-[#f6f8fc] shadow-[0_6px_16px_-6px_rgba(11,25,51,0.45)] dark:bg-[#f1f4f9] dark:text-[#071124] dark:shadow-[0_6px_16px_-6px_rgba(241,244,249,0.5)]"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {tab}
            </button>
          ))}
        </div>

        <search className="relative w-full sm:w-68">
          <label htmlFor="catalog-search" className="sr-only">
            Search published products
          </label>
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            id="catalog-search"
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter title, slug, SKU…"
            className="h-9.5 rounded-full pl-9 text-xs"
          />
        </search>
      </div>

      {listQ.isLoading ? (
        <div className="bento-glass flex items-center justify-center gap-2.5 rounded-[26px] py-20 text-xs text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin text-[#0b1933] dark:text-[#f1f4f9]" />
          Loading published catalog…
        </div>
      ) : items.length === 0 ? (
        <div className="bento-glass rounded-[26px] border-dashed px-6 py-20 text-center space-y-4">
          <div className="bento-orb mx-auto flex h-14 w-14 items-center justify-center text-[#f4f6fb]">
            <Package className="h-6 w-6" />
          </div>
          <div className="space-y-1.5">
            <h2 className="font-display text-xl font-medium">No published products yet</h2>
            <p className="mx-auto max-w-md text-xs text-muted-foreground leading-relaxed">
              Approve and publish an item from the AI Product Queue to create its product row,
              gallery images, options, and deterministic SKU variants here.
            </p>
          </div>
          <Button asChild size="sm" className="gap-1.5">
            <Link href="/admin/ai-queue">
              <Sparkles className="h-3.5 w-3.5" />
              Open AI Queue
            </Link>
          </Button>
        </div>
      ) : (
        <div className="bento-glass overflow-x-auto rounded-[26px]">
          <table className="w-full text-xs">
            <thead className="border-b border-border/65 bg-[#0b1933]/[0.03] dark:bg-[#050b16]/65 text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
              <tr>
                <th className="px-5 py-3.5 text-left">Product</th>
                <th className="px-4 py-3.5 text-left">Category</th>
                <th className="px-4 py-3.5 text-left">SKU / Stock</th>
                <th className="px-4 py-3.5 text-left">Price</th>
                <th className="px-4 py-3.5 text-left">Status</th>
                <th className="px-4 py-3.5 text-left">ShiftNStyle</th>
                <th className="px-4 py-3.5 text-left">Updated</th>
                <th className="px-5 py-3.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/55">
              {items.map((p) => {
                const thumb = p.hero_image
                  ? resolvePublicImageSrc(p.hero_image, cdnBaseUrl)
                  : null;
                const totalStock = p.variants.reduce(
                  (sum, v) => sum + Number(v.stock || 0),
                  0,
                );
                const sync = p.storefront_sync ?? null;
                const isSyncingThis =
                  Boolean(p.source_ticket_id) && syncingTicketId === p.source_ticket_id;
                return (
                  <tr
                    key={p.id}
                    className="group hover:bg-[#0b1933]/[0.035] dark:hover:bg-[#f1f4f9]/[0.045] transition-colors"
                  >
                    <td className="px-5 py-3.5">
                      <div className="flex items-center gap-3.5 min-w-[220px]">
                        <div className="bento-photo-mat flex h-15 w-11.5 shrink-0 items-center justify-center overflow-hidden rounded-xl">
                          {thumb ? (
                            <img
                              src={thumb}
                              alt={p.title}
                              className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                            />
                          ) : (
                            <ImageIcon className="h-4 w-4 text-muted-foreground" />
                          )}
                        </div>
                        <div className="min-w-0 space-y-0.5">
                          <p className="text-[13px] font-semibold text-foreground truncate max-w-[260px]">
                            {p.title}
                          </p>
                          <p className="font-mono text-[10px] text-muted-foreground truncate">
                            /{p.slug} · {p.images.length} img
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <Badge variant="outline" className="text-[10px]">
                        {p.category_name || "Unassigned"}
                      </Badge>
                    </td>
                    <td className="px-4 py-3">
                      <p className="font-mono text-[11px]">{p.variants[0]?.sku ?? "—"}</p>
                      <p className="text-[10px] text-muted-foreground">
                        {totalStock} in stock · {p.variants.length} var
                      </p>
                    </td>
                    <td className="px-4 py-3 font-semibold tabular-nums whitespace-nowrap">
                      {formatINR(p.base_price, p.currency)}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <Switch
                          checked={p.is_active}
                          onCheckedChange={(checked) =>
                            toggleMut.mutate({ id: p.id, is_active: checked })
                          }
                        />
                        <Badge
                          variant={p.is_active ? "success" : "secondary"}
                          className="text-[10px]"
                        >
                          {p.is_active ? "Live" : "Draft"}
                        </Badge>
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      {sync?.status === "synced" ? (
                        <div className="space-y-0.5">
                          <div className="flex items-center gap-1.5">
                            {sync.remoteUrl ? (
                              <a
                                href={sync.remoteUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 hover:opacity-85"
                                title={
                                  sync.warnings?.length
                                    ? `Warnings: ${sync.warnings.join(" | ")}`
                                    : `Open ${sync.remoteUrl}`
                                }
                              >
                                <Badge
                                  variant={sync.syncedIsActive === false ? "secondary" : "success"}
                                  className="text-[10px] gap-1"
                                >
                                  <CheckCircle2 className="h-2.5 w-2.5" />
                                  {sync.syncedIsActive === false ? "Synced (Draft)" : "Synced"}
                                  <ExternalLink className="h-2.5 w-2.5" />
                                </Badge>
                              </a>
                            ) : (
                              <Badge
                                variant={sync.syncedIsActive === false ? "secondary" : "success"}
                                className="text-[10px] gap-1"
                              >
                                <CheckCircle2 className="h-2.5 w-2.5" />
                                {sync.syncedIsActive === false ? "Synced (Draft)" : "Synced"}
                              </Badge>
                            )}
                          </div>
                          {sync.lastSyncedAt && (
                            <p className="text-[10px] text-muted-foreground whitespace-nowrap">
                              {formatRelativeTime(sync.lastSyncedAt)}
                              {sync.warnings?.length ? ` · ${sync.warnings.length} note` : ""}
                            </p>
                          )}
                        </div>
                      ) : sync?.status === "failed" ? (
                        <div className="space-y-0.5 max-w-[170px]">
                          <Badge
                            variant="danger"
                            className="text-[10px] gap-1"
                            title={sync.lastError ?? "ShiftNStyle sync failed"}
                          >
                            <AlertTriangle className="h-2.5 w-2.5" />
                            Failed
                          </Badge>
                          {sync.lastError && (
                            <p
                              className="text-[10px] text-rose-600 dark:text-rose-300 truncate"
                              title={sync.lastError}
                            >
                              {sync.lastError}
                            </p>
                          )}
                        </div>
                      ) : (
                        <Badge
                          variant="outline"
                          className="text-[10px] text-muted-foreground"
                          title={
                            sync?.status === "skipped"
                              ? sync.lastError ||
                                sync.warnings?.[0] ||
                                "Skipped by sync policy"
                              : "Saved in ShiftStudio only"
                          }
                        >
                          {sync?.status === "skipped" ? "Skipped" : "Local Only"}
                        </Badge>
                      )}
                    </td>
                    <td className="px-4 py-3 text-muted-foreground whitespace-nowrap">
                      {formatRelativeTime(p.updated_at)}
                    </td>
                    <td className="px-5 py-3 text-right">
                      <div className="inline-flex items-center justify-end gap-1">
                        {p.source_ticket_id && syncEnabled && (
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={syncMut.isPending}
                            onClick={() =>
                              syncMut.mutate({ ticketId: p.source_ticket_id! })
                            }
                            className="h-7 px-2.5 text-[11px] gap-1"
                            title={
                              sync?.status === "synced"
                                ? "Re-sync updated catalog fields to ShiftNStyle"
                                : sync?.status === "failed"
                                  ? "Retry pushing this product to ShiftNStyle"
                                  : "Push this product to ShiftNStyle"
                            }
                          >
                            {isSyncingThis ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : sync?.status === "synced" || sync?.status === "failed" ? (
                              <RefreshCw className="h-3 w-3" />
                            ) : (
                              <UploadCloud className="h-3 w-3" />
                            )}
                            {sync?.status === "synced"
                              ? "Re-Sync"
                              : sync?.status === "failed"
                                ? "Retry"
                                : "Push"}
                          </Button>
                        )}
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8 text-muted-foreground hover:text-destructive"
                          aria-label={`Delete ${p.title}`}
                          onClick={() => {
                            const msg = sync?.remoteProductId
                              ? `Delete "${p.title}" from ShiftStudio? On ShiftNStyle it will be soft-deactivated (is_active = false), never hard-deleted.`
                              : `Delete "${p.title}" from the catalog?`;
                            if (window.confirm(msg)) {
                              deleteMut.mutate(p.id);
                            }
                          }}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
