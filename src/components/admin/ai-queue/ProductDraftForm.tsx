"use client";

import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ExternalLink,
  FileCheck2,
  Globe,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  Rocket,
  Save,
  Sparkles,
  Trash2,
  UploadCloud,
  Volume2,
  X,
  XCircle,
} from "lucide-react";
import Link from "next/link";
import { useState } from "react";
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
import { Textarea } from "@/components/ui/textarea";
import {
  buildDeterministicSku,
  slugifyText,
  type CatalogCategoryRef,
  type CatalogCollectionRef,
  type CatalogProductDraft,
  type PendingProductRecord,
} from "@/lib/ai-queue/types";
import { formatINR, formatRelativeTime, resolvePublicImageSrc } from "@/lib/format";
import { cn } from "@/lib/utils";

export function ProductDraftForm({
  record,
  draft,
  onDraftChange,
  internalNote,
  onInternalNoteChange,
  reviewNotes,
  onReviewNotesChange,
  categories,
  collections,
  cdnBaseUrl,
  storeName = "StepNStyle",
  previewHeroSrc,
  selectedImageCount,
  postDeqxNote,
  onPostDeqxNoteChange,
  onRetryDeqxSync,
  syncingDeqx,
  onSyncStorefront,
  syncingStorefront = false,
  onSaveEdits,
  onRegenerateDraft,
  onReject,
  onPublish,
  saving,
  regeneratingDraft,
  publishing,
}: {
  record: PendingProductRecord;
  draft: CatalogProductDraft | null;
  onDraftChange: (next: CatalogProductDraft) => void;
  internalNote: string;
  onInternalNoteChange: (val: string) => void;
  reviewNotes: string;
  onReviewNotesChange: (val: string) => void;
  categories: CatalogCategoryRef[];
  collections: CatalogCollectionRef[];
  cdnBaseUrl?: string;
  storeName?: string;
  previewHeroSrc: string | null;
  selectedImageCount: number;
  postDeqxNote: boolean;
  onPostDeqxNoteChange: (val: boolean) => void;
  onRetryDeqxSync: () => void;
  syncingDeqx: boolean;
  onSyncStorefront?: (forceOverwriteStock?: boolean) => void;
  syncingStorefront?: boolean;
  onSaveEdits: () => void;
  onRegenerateDraft: () => void;
  onReject: () => void;
  onPublish: (mode: "live" | "draft", allowRepublish: boolean) => void;
  saving: boolean;
  regeneratingDraft: boolean;
  publishing: boolean;
}) {
  const [newTag, setNewTag] = useState("");
  const [newAttrKey, setNewAttrKey] = useState("");
  const [newAttrVal, setNewAttrVal] = useState("");
  const [seoOpen, setSeoOpen] = useState(false);
  const [faqsOpen, setFaqsOpen] = useState(false);

  if (!draft) {
    return (
      <div className="bento-glass rounded-[26px] p-8 text-center space-y-3.5">
        <div className="bento-orb mx-auto flex h-12 w-12 items-center justify-center text-[#f4f6fb]">
          <Sparkles className="h-5.5 w-5.5" />
        </div>
        <div className="space-y-1">
          <h3 className="font-display text-lg font-medium">Product Details Draft Pending</h3>
          <p className="mx-auto max-w-md text-xs text-muted-foreground leading-relaxed">
            Generate {storeName} catalog fields (title, slug, description, category, tags,
            attributes, SEO, and SKU/stock variants) directly from the ticket notes and photos.
          </p>
        </div>
        <Button
          size="sm"
          onClick={onRegenerateDraft}
          disabled={regeneratingDraft}
          className="gap-1.5"
        >
          {regeneratingDraft ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Sparkles className="h-3.5 w-3.5" />
          )}
          Generate Product Details
        </Button>
      </div>
    );
  }

  const patch = (partial: Partial<CatalogProductDraft>) =>
    onDraftChange({ ...draft, ...partial });

  const alreadyPublished = Boolean(record.publishedProductId);
  const sfSync = record.sourcePayload?.storefrontSync ?? null;
  const priceInvalid = !(draft.base_price > 0);
  const canPublish = !priceInvalid && selectedImageCount > 0 && draft.variants.some((v) => v.is_active);
  const resolvedPreviewHero = previewHeroSrc
    ? resolvePublicImageSrc(previewHeroSrc, cdnBaseUrl)
    : null;

  const addTag = () => {
    const clean = newTag.trim().toLowerCase();
    if (!clean) return;
    if (!draft.tags.includes(clean)) {
      patch({ tags: [...draft.tags, clean].slice(0, 20) });
    }
    setNewTag("");
  };

  const addAttr = () => {
    const k = newAttrKey.trim().toLowerCase();
    const v = newAttrVal.trim();
    if (!k || !v) return;
    patch({ attributes: { ...draft.attributes, [k]: v } });
    setNewAttrKey("");
    setNewAttrVal("");
  };

  const toggleCollection = (id: string) => {
    const has = draft.collection_ids.includes(id);
    patch({
      collection_ids: has
        ? draft.collection_ids.filter((c) => c !== id)
        : [...draft.collection_ids, id],
    });
  };

  const addVariant = () => {
    const sizeVal = `M${draft.variants.length + 1}`;
    patch({
      variants: [
        ...draft.variants,
        {
          sku: buildDeterministicSku(record.ticketId, sizeVal),
          option_values: { Size: sizeVal },
          price: null,
          compare_at_price: null,
          stock: 1,
          low_stock_threshold: 5,
          is_active: true,
        },
      ],
    });
  };

  return (
    <section className="bento-glass overflow-hidden rounded-[26px]">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/65 px-6 py-4">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="font-display text-lg font-medium tracking-[-0.02em] text-foreground">
            {storeName} Product Draft
          </h3>
          {draft.generated_by_model && (
            <Badge variant="outline" className="text-[10px] font-mono font-normal">
              {draft.generated_by_model}
            </Badge>
          )}
          {alreadyPublished && (
            <Badge variant="success" className="text-[10px] gap-1">
              <CheckCircle2 className="h-2.5 w-2.5" />
              Saved in catalog ({record.publishMode === "draft" ? "Draft" : "Live"})
            </Badge>
          )}
          {alreadyPublished && sfSync?.status === "synced" && (
            <Badge variant="info" className="text-[10px] gap-1">
              <Globe className="h-2.5 w-2.5" />
              ShiftNStyle Synced
            </Badge>
          )}
          {alreadyPublished && sfSync?.status === "failed" && (
            <Badge variant="danger" className="text-[10px] gap-1">
              <AlertTriangle className="h-2.5 w-2.5" />
              Sync Failed
            </Badge>
          )}
        </div>
        <Button
          variant="outline"
          size="sm"
          className="h-8 px-3.5 text-xs gap-1.5"
          disabled={regeneratingDraft}
          onClick={onRegenerateDraft}
        >
          <RefreshCw className={cn("h-3 w-3", regeneratingDraft && "animate-spin")} />
          Regenerate Copy
        </Button>
      </div>

      <div className="p-6 space-y-5">
        {/* ShiftNStyle Storefront Sync Status Banner */}
        {alreadyPublished && (
          <div
            className={cn(
              "flex flex-wrap items-center justify-between gap-3 rounded-2xl px-4 py-3 text-xs",
              sfSync?.status === "failed" ? "bento-banner-danger" : "bento-banner-info",
            )}
          >
            <div className="flex items-start gap-2.5 min-w-0 flex-1">
              {sfSync?.status === "failed" ? (
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              ) : sfSync?.status === "synced" ? (
                <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
              ) : (
                <Globe className="h-4 w-4 shrink-0 mt-0.5" />
              )}
              <div className="min-w-0 space-y-0.5">
                {sfSync?.status === "synced" ? (
                  <>
                    <p className="font-medium">
                      Synced to ShiftNStyle ({sfSync.action} ·{" "}
                      {sfSync.syncedIsActive === false ? "Inactive / Draft" : "Live"}
                      {sfSync.lastSyncedAt
                        ? ` · ${formatRelativeTime(sfSync.lastSyncedAt)}`
                        : ""}
                      )
                    </p>
                    {sfSync.remoteCategorySlug && (
                      <p className="text-[11px] opacity-80 font-mono truncate">
                        /{sfSync.remoteSlug || draft.slug} · category: {sfSync.remoteCategorySlug}
                      </p>
                    )}
                    {sfSync.warnings && sfSync.warnings.length > 0 && (
                      <p
                        className="text-[11px] opacity-85"
                        title={sfSync.warnings.join(" | ")}
                      >
                        Note: {sfSync.warnings.join(" · ")}
                      </p>
                    )}
                  </>
                ) : sfSync?.status === "failed" ? (
                  <>
                    <p className="font-medium">
                      ShiftNStyle storefront sync failed (saved safely in ShiftStudio)
                    </p>
                    <p className="text-[11px] opacity-90 break-words">
                      {sfSync.lastError || "Check credentials under API Keys & Settings → Webhooks."}
                    </p>
                  </>
                ) : (
                  <>
                    <p className="font-medium">
                      {sfSync?.status === "skipped"
                        ? "ShiftNStyle push skipped"
                        : "Not yet pushed to ShiftNStyle (shiftnstyle.com)"}
                    </p>
                    <p className="text-[11px] opacity-80">
                      {sfSync?.lastError || sfSync?.warnings?.[0] || (
                        <>
                          Configure direct sync in{" "}
                          <Link
                            href="/admin/settings?tab=webhooks"
                            className="underline font-medium"
                          >
                            Settings → Webhooks
                          </Link>{" "}
                          or push manually.
                        </>
                      )}
                    </p>
                  </>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
              {sfSync?.status === "synced" && sfSync.remoteUrl && (
                <Button asChild variant="outline" size="sm" className="h-7 px-2.5 text-[11px] gap-1">
                  <a
                    href={sfSync.remoteUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Open Live
                    <ExternalLink className="h-3 w-3" />
                  </a>
                </Button>
              )}
              {onSyncStorefront && (
                <Button
                  type="button"
                  variant={sfSync?.status === "failed" ? "default" : "outline"}
                  size="sm"
                  disabled={syncingStorefront || publishing}
                  onClick={() => onSyncStorefront(false)}
                  className="h-7 px-2.5 text-[11px] gap-1"
                >
                  {syncingStorefront ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : sfSync?.status === "synced" || sfSync?.status === "failed" ? (
                    <RefreshCw className="h-3 w-3" />
                  ) : (
                    <UploadCloud className="h-3 w-3" />
                  )}
                  {sfSync?.status === "synced"
                    ? "Re-Sync"
                    : sfSync?.status === "failed"
                      ? "Retry Push"
                      : "Push to ShiftNStyle"}
                </Button>
              )}
            </div>
          </div>
        )}

        {/* Missing price warning */}
        {priceInvalid && (
          <div
            role="alert"
            className="bento-banner-amber flex items-start gap-2.5 rounded-2xl px-4 py-3 text-xs"
          >
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
            <span>
              {draft.price_warning ||
                "Enter a valid Base Price greater than 0 before publishing to the catalog."}
            </span>
          </div>
        )}

        {/* Passive audio link reference (never transcribed) */}
        {record.sourcePayload.audioUrl && (
          <div className="flex items-center justify-between gap-2 rounded-xl border border-border/60 bg-muted/30 px-3.5 py-2 text-xs">
            <span className="flex items-center gap-2 text-muted-foreground">
              <Volume2 className="h-3.5 w-3.5" />
              Source DEQX ticket includes a staff audio note (not auto-transcribed).
            </span>
            <a
              href={record.sourcePayload.audioUrl}
              target="_blank"
              rel="noreferrer"
              className="font-medium text-foreground underline underline-offset-4 shrink-0"
            >
              Open audio
            </a>
          </div>
        )}

        {/* Two-column body + live storefront preview card */}
        <div className="grid grid-cols-1 xl:grid-cols-[1fr_220px] gap-5 items-start">
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="sm:col-span-2 space-y-1.5">
                <Label htmlFor="draft-title">Title *</Label>
                <Input
                  id="draft-title"
                  value={draft.title}
                  onChange={(e) => patch({ title: e.target.value })}
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <Label htmlFor="draft-slug">Slug *</Label>
                  <button
                    type="button"
                    className="text-[10px] text-muted-foreground hover:text-foreground underline cursor-pointer"
                    onClick={() => patch({ slug: slugifyText(draft.title) })}
                  >
                    Sync from title
                  </button>
                </div>
                <Input
                  id="draft-slug"
                  value={draft.slug}
                  onChange={(e) => patch({ slug: slugifyText(e.target.value) })}
                  className="font-mono text-xs"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="draft-brand">Brand</Label>
                <Input
                  id="draft-brand"
                  value={draft.brand ?? ""}
                  onChange={(e) => patch({ brand: e.target.value || null })}
                />
              </div>

              <div className="sm:col-span-2 space-y-1.5">
                <Label htmlFor="draft-subtitle">Subtitle / Tagline</Label>
                <Input
                  id="draft-subtitle"
                  value={draft.subtitle ?? ""}
                  onChange={(e) => patch({ subtitle: e.target.value || null })}
                  placeholder="Short 4–8 word tagline"
                />
              </div>

              <div className="sm:col-span-2 space-y-1.5">
                <Label htmlFor="draft-description">Description</Label>
                <Textarea
                  id="draft-description"
                  rows={3}
                  value={draft.description}
                  onChange={(e) => patch({ description: e.target.value })}
                  className="text-xs leading-relaxed"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="draft-price">Base Price ({draft.currency}) *</Label>
                <Input
                  id="draft-price"
                  type="number"
                  min={0}
                  step="0.01"
                  value={draft.base_price}
                  onChange={(e) =>
                    patch({
                      base_price: Math.max(0, Number(e.target.value) || 0),
                      price_warning:
                        Number(e.target.value) > 0 ? null : draft.price_warning,
                    })
                  }
                  className={cn("tabular-nums", priceInvalid && "border-amber-500")}
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="draft-compare-price">Compare-at Price (optional)</Label>
                <Input
                  id="draft-compare-price"
                  type="number"
                  min={0}
                  step="0.01"
                  value={draft.compare_at_price ?? ""}
                  onChange={(e) =>
                    patch({
                      compare_at_price: e.target.value
                        ? Math.max(0, Number(e.target.value) || 0)
                        : null,
                    })
                  }
                  placeholder="MRP / crossed-out price"
                  className="tabular-nums"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="draft-category">Category</Label>
                <Select
                  value={draft.category_id ?? "__none__"}
                  onValueChange={(v) =>
                    patch({
                      category_id: v === "__none__" ? null : v,
                      auto_create_category: v === "__none__" ? draft.auto_create_category : false,
                    })
                  }
                >
                  <SelectTrigger id="draft-category" className="text-xs">
                    <SelectValue placeholder="Select category" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none__">Unassigned / Auto-create</SelectItem>
                    {categories.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {!draft.category_id && draft.suggested_category_name && (
                <div className="flex items-center justify-between gap-2 rounded-xl border border-border/60 bg-muted/30 px-3 py-2 text-xs">
                  <span className="truncate">
                    Auto-create <strong>{draft.suggested_category_name}</strong>
                  </span>
                  <Switch
                    checked={Boolean(draft.auto_create_category)}
                    onCheckedChange={(v) => patch({ auto_create_category: v })}
                  />
                </div>
              )}
            </div>

            {/* Collections */}
            {collections.length > 0 && (
              <div className="space-y-1.5">
                <Label>Collections</Label>
                <div className="flex flex-wrap gap-1.5">
                  {collections.map((col) => {
                    const active = draft.collection_ids.includes(col.id);
                    return (
                      <button
                        key={col.id}
                        type="button"
                        onClick={() => toggleCollection(col.id)}
                        className={cn(
                          "rounded-full border px-2.5 py-1 text-[11px] transition cursor-pointer",
                          active
                            ? "border-primary bg-primary text-primary-foreground font-medium"
                            : "border-border bg-background text-muted-foreground hover:text-foreground",
                        )}
                      >
                        {col.name}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Variants & SKU Table */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label>Variants &amp; Deterministic SKUs</Label>
                <Button variant="ghost" size="sm" className="h-7 text-[11px] gap-1" onClick={addVariant}>
                  <Plus className="h-3 w-3" /> Add Variant
                </Button>
              </div>
              <div className="overflow-x-auto rounded-xl border border-border/70">
                <table className="w-full text-xs">
                  <thead className="bg-muted/40 text-[10px] uppercase tracking-wider text-muted-foreground">
                    <tr>
                      <th className="px-2.5 py-2 text-left">Size</th>
                      <th className="px-2.5 py-2 text-left">SKU</th>
                      <th className="px-2.5 py-2 text-left w-24">Stock</th>
                      <th className="px-2.5 py-2 text-left w-16">Active</th>
                      <th className="px-2 py-2 w-8" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/50">
                    {draft.variants.map((v, idx) => (
                      <tr key={idx}>
                        <td className="p-1.5">
                          <Input
                            value={v.option_values?.Size ?? ""}
                            onChange={(e) => {
                              const nextSize = e.target.value;
                              const nextVariants = draft.variants.map((row, i) =>
                                i === idx
                                  ? { ...row, option_values: { ...row.option_values, Size: nextSize } }
                                  : row,
                              );
                              const sizes = Array.from(
                                new Set(
                                  nextVariants
                                    .map((r) => r.option_values?.Size?.trim())
                                    .filter((s): s is string => Boolean(s)),
                                ),
                              );
                              patch({
                                variants: nextVariants,
                                options: sizes.length
                                  ? [{ name: "Size", values: sizes, position: 0 }]
                                  : [],
                              });
                            }}
                            className="h-7.5 text-xs"
                          />
                        </td>
                        <td className="p-1.5">
                          <Input
                            value={v.sku}
                            onChange={(e) =>
                              patch({
                                variants: draft.variants.map((row, i) =>
                                  i === idx ? { ...row, sku: e.target.value } : row,
                                ),
                              })
                            }
                            className="h-7.5 font-mono text-[11px]"
                          />
                        </td>
                        <td className="p-1.5">
                          <Input
                            type="number"
                            min={0}
                            value={v.stock}
                            onChange={(e) =>
                              patch({
                                variants: draft.variants.map((row, i) =>
                                  i === idx
                                    ? { ...row, stock: Math.max(0, Number(e.target.value) || 0) }
                                    : row,
                                ),
                              })
                            }
                            className="h-7.5 text-xs tabular-nums"
                          />
                        </td>
                        <td className="p-1.5 text-center">
                          <Switch
                            checked={v.is_active}
                            onCheckedChange={(checked) =>
                              patch({
                                variants: draft.variants.map((row, i) =>
                                  i === idx ? { ...row, is_active: checked } : row,
                                ),
                              })
                            }
                          />
                        </td>
                        <td className="p-1.5">
                          {draft.variants.length > 1 && (
                            <button
                              type="button"
                              aria-label="Remove variant"
                              onClick={() =>
                                patch({
                                  variants: draft.variants.filter((_, i) => i !== idx),
                                })
                              }
                              className="rounded p-1 text-muted-foreground hover:text-destructive cursor-pointer"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Tags */}
            <div className="space-y-1.5">
              <Label>Discovery Tags</Label>
              <div className="flex flex-wrap gap-1.5">
                {draft.tags.map((t) => (
                  <Badge key={t} variant="secondary" className="gap-1 pr-1 text-[11px]">
                    {t}
                    <button
                      type="button"
                      aria-label={`Remove tag ${t}`}
                      onClick={() => patch({ tags: draft.tags.filter((x) => x !== t) })}
                      className="rounded-full p-0.5 hover:bg-black/10 cursor-pointer"
                    >
                      <X className="h-2.5 w-2.5" />
                    </button>
                  </Badge>
                ))}
              </div>
              <div className="flex gap-2">
                <Input
                  value={newTag}
                  onChange={(e) => setNewTag(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      addTag();
                    }
                  }}
                  placeholder="Add tag…"
                  className="h-8 max-w-xs text-xs"
                />
                <Button variant="outline" size="sm" className="h-8 text-xs" onClick={addTag}>
                  Add
                </Button>
              </div>
            </div>

            {/* Attributes Key-Value */}
            <div className="space-y-1.5">
              <Label>Structured Attributes (JSONB)</Label>
              <div className="flex flex-wrap gap-1.5">
                {Object.entries(draft.attributes).map(([k, v]) => (
                  <span
                    key={k}
                    className="inline-flex items-center gap-1 rounded-lg border border-border/70 bg-muted/35 px-2 py-1 text-[11px]"
                  >
                    <span className="font-semibold capitalize">{k}:</span> {v}
                    <button
                      type="button"
                      aria-label={`Remove attribute ${k}`}
                      onClick={() => {
                        const copy = { ...draft.attributes };
                        delete copy[k];
                        patch({ attributes: copy });
                      }}
                      className="text-muted-foreground hover:text-destructive cursor-pointer"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>
              <div className="flex flex-wrap gap-2">
                <Input
                  value={newAttrKey}
                  onChange={(e) => setNewAttrKey(e.target.value)}
                  placeholder="Key (e.g. fabric)"
                  className="h-8 w-36 text-xs"
                />
                <Input
                  value={newAttrVal}
                  onChange={(e) => setNewAttrVal(e.target.value)}
                  placeholder="Value (e.g. Pure Silk)"
                  className="h-8 flex-1 min-w-[140px] text-xs"
                />
                <Button variant="outline" size="sm" className="h-8 text-xs" onClick={addAttr}>
                  Add
                </Button>
              </div>
            </div>

            {/* Collapsible SEO & Alt Texts */}
            <Collapsible open={seoOpen} onOpenChange={setSeoOpen} className="rounded-xl border border-border/60">
              <CollapsibleTrigger className="flex w-full items-center justify-between px-3.5 py-2.5 text-xs font-medium cursor-pointer hover:bg-muted/30">
                <span>SEO Metadata &amp; Image Alt Texts</span>
                <ChevronDown className={cn("h-4 w-4 transition", seoOpen && "rotate-180")} />
              </CollapsibleTrigger>
              <CollapsibleContent className="border-t border-border/50 p-3.5 space-y-3">
                <div className="space-y-1">
                  <Label htmlFor="draft-meta-title">Meta Title</Label>
                  <Input
                    id="draft-meta-title"
                    value={draft.meta_title ?? ""}
                    onChange={(e) => patch({ meta_title: e.target.value || null })}
                    className="h-8 text-xs"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="draft-meta-desc">Meta Description</Label>
                  <Textarea
                    id="draft-meta-desc"
                    rows={2}
                    value={draft.meta_description ?? ""}
                    onChange={(e) => patch({ meta_description: e.target.value || null })}
                    className="min-h-[54px] text-xs"
                  />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div className="space-y-1">
                    <Label htmlFor="draft-alt-1">Shot 1 Alt Text</Label>
                    <Input
                      id="draft-alt-1"
                      value={draft.hero_image_alt ?? ""}
                      onChange={(e) => patch({ hero_image_alt: e.target.value || null })}
                      className="h-8 text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="draft-alt-2">Shot 2 Alt Text</Label>
                    <Input
                      id="draft-alt-2"
                      value={draft.secondary_image_alt ?? ""}
                      onChange={(e) => patch({ secondary_image_alt: e.target.value || null })}
                      className="h-8 text-xs"
                    />
                  </div>
                </div>
              </CollapsibleContent>
            </Collapsible>

            {/* Collapsible FAQs */}
            <Collapsible open={faqsOpen} onOpenChange={setFaqsOpen} className="rounded-xl border border-border/60">
              <CollapsibleTrigger className="flex w-full items-center justify-between px-3.5 py-2.5 text-xs font-medium cursor-pointer hover:bg-muted/30">
                <span>Product FAQs ({draft.faqs.length})</span>
                <ChevronDown className={cn("h-4 w-4 transition", faqsOpen && "rotate-180")} />
              </CollapsibleTrigger>
              <CollapsibleContent className="border-t border-border/50 p-3.5 space-y-2.5">
                {draft.faqs.map((faq, idx) => (
                  <div key={idx} className="rounded-lg border border-border/60 p-2.5 space-y-1.5">
                    <div className="flex gap-2">
                      <Input
                        value={faq.question}
                        onChange={(e) =>
                          patch({
                            faqs: draft.faqs.map((f, i) =>
                              i === idx ? { ...f, question: e.target.value } : f,
                            ),
                          })
                        }
                        placeholder="Question"
                        className="h-7.5 text-xs"
                      />
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-7.5 w-7.5 shrink-0"
                        onClick={() =>
                          patch({ faqs: draft.faqs.filter((_, i) => i !== idx) })
                        }
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                    <Textarea
                      value={faq.answer}
                      onChange={(e) =>
                        patch({
                          faqs: draft.faqs.map((f, i) =>
                            i === idx ? { ...f, answer: e.target.value } : f,
                          ),
                        })
                      }
                      placeholder="Answer"
                      rows={2}
                      className="min-h-[48px] text-xs"
                    />
                  </div>
                ))}
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7.5 text-xs gap-1"
                  onClick={() =>
                    patch({
                      faqs: [
                        ...draft.faqs,
                        { question: "", answer: "", sort_order: draft.faqs.length },
                      ],
                    })
                  }
                >
                  <Plus className="h-3 w-3" /> Add FAQ
                </Button>
              </CollapsibleContent>
            </Collapsible>

            {/* Internal Dedupe Note & Reviewer Notes */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-xl border border-border/60 bg-muted/25 p-3.5">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <Label htmlFor="draft-internal-note" className="inline-flex items-center gap-1">
                    <Lock className="h-3 w-3" /> Internal Dedupe Note
                  </Label>
                  {record.deqxTicketUuid && (
                    <button
                      type="button"
                      disabled={syncingDeqx}
                      onClick={onRetryDeqxSync}
                      className="text-[10px] font-medium text-foreground underline cursor-pointer disabled:opacity-50"
                    >
                      {syncingDeqx
                        ? "Syncing…"
                        : record.deqxNoteStatus === "synced"
                          ? "Synced ✓ (Resend)"
                          : "Sync to DEQX"}
                    </button>
                  )}
                </div>
                <Input
                  id="draft-internal-note"
                  value={internalNote}
                  onChange={(e) => onInternalNoteChange(e.target.value)}
                  className="h-8 text-[11px] font-mono"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="draft-review-notes">Reviewer Notes (optional)</Label>
                <Input
                  id="draft-review-notes"
                  value={reviewNotes}
                  onChange={(e) => onReviewNotesChange(e.target.value)}
                  placeholder="QA remarks or reason for rejection…"
                  className="h-8 text-xs"
                />
              </div>
            </div>
          </div>

          {/* Live Boutique Catalog Card Preview */}
          <aside className="space-y-3 xl:sticky xl:top-20">
            <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-[#0b1933] dark:text-[#dce4f2]">
              Boutique Preview
            </p>
            <div className="bento-glass overflow-hidden rounded-[22px]">
              <div className="bento-photo-mat relative aspect-[3/4] w-full overflow-hidden">
                {resolvedPreviewHero ? (
                  <img
                    src={resolvedPreviewHero}
                    alt={draft.title}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <div className="flex h-full items-center justify-center text-xs text-muted-foreground">
                    No image selected
                  </div>
                )}
                {draft.compare_at_price && draft.compare_at_price > draft.base_price && (
                  <span className="absolute left-2.5 top-2.5 rounded-full bg-[#071124]/90 px-2.5 py-0.5 text-[9.5px] font-semibold tracking-wider text-[#f4f6fb] ring-1 ring-[#f1f4f9]/40 backdrop-blur-sm">
                    {Math.round(
                      ((draft.compare_at_price - draft.base_price) / draft.compare_at_price) * 100,
                    )}
                    % OFF
                  </span>
                )}
              </div>
              <div className="p-3.5 space-y-1.5">
                <p className="text-[9.5px] font-semibold uppercase tracking-[0.18em] text-[#0b1933] dark:text-[#cfd9ea] truncate">
                  {draft.brand || storeName}
                </p>
                <p className="font-display text-[14px] font-medium leading-snug line-clamp-2 text-foreground">
                  {draft.title || "Untitled Product"}
                </p>
                <div className="flex items-baseline gap-2 pt-0.5">
                  <span className="text-sm font-semibold tabular-nums text-foreground">
                    {formatINR(draft.base_price, draft.currency)}
                  </span>
                  {draft.compare_at_price && draft.compare_at_price > draft.base_price && (
                    <span className="text-[11px] text-muted-foreground line-through tabular-nums">
                      {formatINR(draft.compare_at_price, draft.currency)}
                    </span>
                  )}
                </div>
                <p className="border-t border-border/60 pt-2 text-[10px] font-mono text-muted-foreground">
                  {selectedImageCount} shot{selectedImageCount === 1 ? "" : "s"} ·{" "}
                  {draft.variants.length} variant{draft.variants.length === 1 ? "" : "s"}
                </p>
              </div>
            </div>
            {alreadyPublished && (
              <div className="space-y-1.5">
                <Button asChild variant="outline" size="sm" className="w-full text-xs">
                  <Link href="/admin/products">View in Published Catalog</Link>
                </Button>
                {sfSync?.status === "synced" && sfSync.remoteUrl && (
                  <Button
                    asChild
                    variant="secondary"
                    size="sm"
                    className="w-full text-xs gap-1.5"
                  >
                    <a
                      href={sfSync.remoteUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      Open on ShiftNStyle
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  </Button>
                )}
              </div>
            )}
          </aside>
        </div>
      </div>

      {/* Action Footer */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/65 bg-[#0b1933]/[0.03] dark:bg-[#050b16]/70 px-6 py-4">
        <div className="flex flex-wrap items-center gap-3">
          {record.deqxTicketUuid && (
            <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer">
              <Switch checked={postDeqxNote} onCheckedChange={onPostDeqxNoteChange} />
              Post internal note to DEQX
            </label>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            disabled={saving || publishing}
            onClick={onReject}
            className="text-xs text-muted-foreground hover:bg-rose-500/15 hover:text-destructive gap-1"
          >
            <XCircle className="h-3.5 w-3.5" />
            Reject
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={saving || publishing}
            onClick={onSaveEdits}
            className="text-xs gap-1.5"
          >
            {saving ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Save className="h-3.5 w-3.5" />
            )}
            Save Edits
          </Button>
          <Button
            variant="secondary"
            size="sm"
            disabled={publishing || !canPublish}
            onClick={() => onPublish("draft", alreadyPublished)}
            className="text-xs gap-1.5"
          >
            <FileCheck2 className="h-3.5 w-3.5" />
            {alreadyPublished ? "Update Draft" : "Save Draft"}
          </Button>
          <Button
            size="sm"
            disabled={publishing || !canPublish}
            onClick={() => onPublish("live", alreadyPublished)}
            className="text-xs gap-1.5"
          >
            {publishing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Rocket className="h-3.5 w-3.5" />
            )}
            {alreadyPublished ? "Update Live" : "Approve & Publish Live"}
          </Button>
        </div>
      </div>
    </section>
  );
}
