"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Download,
  FileJson,
  Image as ImageIcon,
  Loader2,
  Package,
  Search,
  Sparkles,
  Trash2,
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
import type { PublishedProductRecord } from "@/lib/ai-queue/types";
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

  const listQ = useQuery({
    queryKey: ["admin", "products", filter, search.trim()],
    queryFn: () => {
      const qs = new URLSearchParams({ active: filter });
      if (search.trim()) qs.set("q", search.trim());
      return apiJson<{
        items: PublishedProductRecord[];
        cdnBaseUrl: string;
        storefrontUrl: string;
      }>(`/api/admin/products?${qs.toString()}`);
    },
  });

  const toggleMut = useMutation({
    mutationFn: ({ id, is_active }: { id: string; is_active: boolean }) =>
      apiJson(`/api/admin/products/${encodeURIComponent(id)}`, {
        method: "PATCH",
        json: { is_active },
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["admin", "products"] });
      qc.invalidateQueries({ queryKey: ["admin", "dashboard"] });
      toast.success("Product status updated.");
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const deleteMut = useMutation({
    mutationFn: (id: string) =>
      apiJson(`/api/admin/products/${encodeURIComponent(id)}`, {
        method: "DELETE",
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["admin", "products"] });
      qc.invalidateQueries({ queryKey: ["admin", "dashboard"] });
      toast.success("Product removed from catalog.");
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const items = listQ.data?.items ?? [];
  const cdnBaseUrl = listQ.data?.cdnBaseUrl ?? "";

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
        description="ShiftStudio product database compatible 1:1 with shiftnstyle. Approve items in AI Queue to publish them here, then export or sync via webhook."
        actions={
          <>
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
                return (
                  <tr key={p.id} className="group hover:bg-[#0b1933]/[0.035] dark:hover:bg-[#f1f4f9]/[0.045] transition-colors">
                    <td className="px-5 py-3.5">
                      <div className="flex items-center gap-3.5 min-w-[230px]">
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
                          <p className="text-[13px] font-semibold text-foreground truncate max-w-[280px]">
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
                    <td className="px-4 py-3 font-semibold tabular-nums">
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
                    <td className="px-4 py-3 text-muted-foreground whitespace-nowrap">
                      {formatRelativeTime(p.updated_at)}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 text-muted-foreground hover:text-destructive"
                        aria-label={`Delete ${p.title}`}
                        onClick={() => {
                          if (window.confirm(`Delete "${p.title}" from the catalog?`)) {
                            deleteMut.mutate(p.id);
                          }
                        }}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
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
