"use client";

import {
  Link as LinkIcon,
  Loader2,
  Plus,
  Sparkles,
  Trash2,
  Upload,
} from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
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
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { BackdropPresetSelect } from "@/components/admin/ai-queue/BackdropPresetSelect";
import { Textarea } from "@/components/ui/textarea";
import { mapBackdropPresetToLegacySceneStyle } from "@/lib/ai-queue/backdrop-presets";
import type {
  BackdropPresetId,
  SceneStyle,
  SecondShotMode,
} from "@/lib/ai-queue/types";

export interface ManualJobPayload {
  title: string;
  productCategory: string;
  description: string;
  rawImageUrls: string[];
  garmentAttributes: string[];
  price: number | null;
  quantity: number;
  sceneStyle: SceneStyle;
  backdropPreset: BackdropPresetId;
  secondShotMode: SecondShotMode;
  customInstructions: string;
}

const PRESET_CATEGORIES = [
  "Kanjivaram Silk Saree",
  "Banarasi Silk Saree",
  "Set Saree",
  "Organza Saree",
  "Tissue Saree",
  "Semi Tussar Silk Saree",
  "Fancy Saree",
  "Cotton Saree",
  "Daily Wear Saree",
  "Women's Ethnic Kurti",
  "Anarkali Kurti",
  "Churidar",
  "Salwar Suit",
  "Sharara / Palazzo Suit",
  "Unstitched Salwar",
  "Dhawani / Half Saree",
  "Lehenga / Lacha",
  "Men's Formal Suit",
  "Men's Sherwani",
  "Men's Kurta",
  "Men's Cotton Dhoti",
  "Men's Shirt & Dhoti Combo",
  "Men's Formal Shirt",
  "Women's Dress",
  "Apparel",
];

export function ManualJobDialog({
  open,
  onOpenChange,
  onSubmitJob,
  busy,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmitJob: (payload: ManualJobPayload) => Promise<void> | void;
  busy: boolean;
}) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState("");
  const [productCategory, setProductCategory] = useState("Set Saree");
  const [price, setPrice] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [attributesText, setAttributesText] = useState("");
  const [description, setDescription] = useState("");
  const [backdropPreset, setBackdropPreset] = useState<BackdropPresetId>("auto");
  const [secondShotMode, setSecondShotMode] =
    useState<SecondShotMode>("midshot_detail");
  const [customInstructions, setCustomInstructions] = useState("");

  const [imageUrls, setImageUrls] = useState<string[]>([]);
  const [urlInput, setUrlInput] = useState("");
  const [uploading, setUploading] = useState(false);

  const resetForm = () => {
    setTitle("");
    setProductCategory("Set Saree");
    setPrice("");
    setQuantity("1");
    setAttributesText("");
    setDescription("");
    setBackdropPreset("auto");
    setSecondShotMode("midshot_detail");
    setCustomInstructions("");
    setImageUrls([]);
    setUrlInput("");
  };

  const handleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const remaining = 4 - imageUrls.length;
    if (remaining <= 0) {
      toast.warning("Maximum 4 raw images per product job.");
      return;
    }
    const batch = Array.from(files).slice(0, remaining);
    const fd = new FormData();
    batch.forEach((f) => fd.append("files", f));
    setUploading(true);
    try {
      const res = await fetch("/api/uploads", {
        method: "POST",
        body: fd,
        credentials: "same-origin",
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Upload failed");
      const added = (json.uploaded ?? []).map((u: { url: string }) => u.url);
      setImageUrls((prev) => Array.from(new Set([...prev, ...added])).slice(0, 4));
      toast.success(`Uploaded ${added.length} image(s).`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const addRemoteUrl = () => {
    const clean = urlInput.trim();
    if (!clean) return;
    if (!/^https:\/\//i.test(clean)) {
      toast.error("Remote image URL must start with https://");
      return;
    }
    if (imageUrls.length >= 4) {
      toast.warning("Maximum 4 raw images per job.");
      return;
    }
    setImageUrls((prev) => (prev.includes(clean) ? prev : [...prev, clean]));
    setUrlInput("");
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      toast.error("Please enter a product title.");
      return;
    }
    if (imageUrls.length === 0) {
      toast.error("Upload or paste at least 1 raw product image.");
      return;
    }

    const parsedPrice = price.trim() ? Number(price.replace(/,/g, "")) : null;
    const parsedQty = Math.max(0, Number.parseInt(quantity || "1", 10) || 1);
    const attrs = attributesText
      .split(/[\n,]/)
      .map((s) => s.trim())
      .filter(Boolean);

    const payload: ManualJobPayload = {
      title: title.trim(),
      productCategory: productCategory.trim(),
      description: description.trim(),
      rawImageUrls: imageUrls,
      garmentAttributes: attrs,
      price:
        parsedPrice !== null && Number.isFinite(parsedPrice) && parsedPrice > 0
          ? parsedPrice
          : null,
      quantity: parsedQty,
      sceneStyle: mapBackdropPresetToLegacySceneStyle(backdropPreset, "auto"),
      backdropPreset,
      secondShotMode,
      customInstructions: customInstructions.trim(),
    };

    resetForm();
    onOpenChange(false);
    await onSubmitJob(payload);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Upload className="h-4.5 w-4.5" />
            Manual Product Upload
          </DialogTitle>
          <DialogDescription>
            Upload 1–4 raw garment photos (or paste HTTPS URLs) to generate 2 consistent on-model AI
            catalog shots and structured copy without DEQX.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="flex flex-1 flex-col overflow-hidden">
          <div className="flex-1 overflow-y-auto px-6 py-4 space-y-4">
            {/* Dropzone + Upload */}
            <div className="space-y-2">
              <Label>Raw Garment Photos ({imageUrls.length}/4)</Label>
              <div
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  void handleFiles(e.dataTransfer.files);
                }}
                className="bento-inset flex flex-col items-center justify-center gap-2.5 rounded-[20px] border-dashed px-4 py-6 text-center transition hover:border-[#0b1933]/45 hover:bg-[#0b1933]/[0.04] dark:hover:border-[#f1f4f9]/55 dark:hover:bg-[#f1f4f9]/[0.05]"
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  multiple
                  className="sr-only"
                  id="manual-file-input"
                  onChange={(e) => void handleFiles(e.target.files)}
                />
                {uploading ? (
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <Loader2 className="h-4 w-4 animate-spin text-[#0b1933] dark:text-[#f1f4f9]" />
                    Uploading images…
                  </div>
                ) : (
                  <>
                    <div className="bento-orb flex h-11 w-11 items-center justify-center text-[#f4f6fb]">
                      <Upload className="h-4.5 w-4.5" />
                    </div>
                    <p className="text-xs text-muted-foreground">
                      Drag &amp; drop JPEG, PNG, or WebP photos here, or{" "}
                      <label
                        htmlFor="manual-file-input"
                        className="font-semibold text-foreground underline decoration-[#0b1933]/65 dark:decoration-[#f1f4f9]/75 underline-offset-4 cursor-pointer"
                      >
                        browse files
                      </label>
                    </p>
                    <p className="text-[11px] text-muted-foreground/80">
                      Image 1 = primary front · Image 2 = back/detail · Images 3–4 = fabric close-ups
                    </p>
                  </>
                )}
              </div>

              {/* Paste HTTPS URL */}
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <LinkIcon className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    name="rawImageUrl"
                    value={urlInput}
                    onChange={(e) => setUrlInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        addRemoteUrl();
                      }
                    }}
                    placeholder="Or paste https://... raw garment photo URL"
                    className="h-8.5 pl-8 text-xs"
                  />
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-8.5 gap-1"
                  onClick={addRemoteUrl}
                >
                  <Plus className="h-3.5 w-3.5" /> Add URL
                </Button>
              </div>

              {imageUrls.length > 0 && (
                <div className="grid grid-cols-4 gap-2.5 pt-1">
                  {imageUrls.map((url, idx) => (
                    <div
                      key={url}
                      className="group relative aspect-[3/4] overflow-hidden rounded-xl border border-border bg-muted"
                    >
                      <img
                        src={url}
                        alt={`Raw upload ${idx + 1}`}
                        className="h-full w-full object-cover"
                      />
                      <span className="absolute left-1.5 top-1.5 rounded bg-black/65 px-1.5 py-0.5 text-[9px] font-medium text-white">
                        {idx === 0 ? "Cover" : `Img ${idx + 1}`}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setImageUrls((prev) => prev.filter((_, i) => i !== idx))
                        }
                        aria-label={`Remove image ${idx + 1}`}
                        className="absolute right-1.5 top-1.5 rounded-md bg-black/65 p-1 text-white opacity-90 hover:bg-rose-600 cursor-pointer"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Metadata Fields */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="sm:col-span-2 space-y-1.5">
                <Label htmlFor="man-title">Product Title *</Label>
                <Input
                  id="man-title"
                  name="title"
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g. Tissue Set Saree with Small Gold Check Border"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="man-category">Category Profile *</Label>
                <Select value={productCategory} onValueChange={setProductCategory}>
                  <SelectTrigger id="man-category" className="text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {PRESET_CATEGORIES.map((c) => (
                      <SelectItem key={c} value={c}>
                        {c}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1.5">
                  <Label htmlFor="man-price">Price (INR)</Label>
                  <Input
                    id="man-price"
                    name="price"
                    type="number"
                    min={0}
                    step="0.01"
                    value={price}
                    onChange={(e) => setPrice(e.target.value)}
                    placeholder="2499"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="man-qty">Stock Qty</Label>
                  <Input
                    id="man-qty"
                    name="quantity"
                    type="number"
                    min={0}
                    value={quantity}
                    onChange={(e) => setQuantity(e.target.value)}
                    placeholder="1"
                  />
                </div>
              </div>

              <div className="sm:col-span-2 space-y-1.5">
                <Label htmlFor="man-attrs">
                  Garment Attributes &amp; Size (comma or newline separated)
                </Label>
                <Input
                  id="man-attrs"
                  name="garmentAttributes"
                  value={attributesText}
                  onChange={(e) => setAttributesText(e.target.value)}
                  placeholder="e.g. gold kasavu border, soft tissue cotton, free size, includes blouse piece"
                  className="text-xs"
                />
              </div>

              <div className="sm:col-span-2 space-y-1.5">
                <Label htmlFor="man-desc">Staff Notes / Description (optional)</Label>
                <Textarea
                  id="man-desc"
                  name="description"
                  rows={2}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Extra fabric, color, occasion, or brand details…"
                  className="min-h-[60px] text-xs"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="man-scene">Editorial Backdrop</Label>
                <BackdropPresetSelect
                  id="man-scene"
                  value={backdropPreset}
                  onValueChange={setBackdropPreset}
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="man-shot2">AI Image 2 Framing</Label>
                <Select
                  value={secondShotMode}
                  onValueChange={(v) => setSecondShotMode(v as SecondShotMode)}
                >
                  <SelectTrigger id="man-shot2" className="text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="midshot_detail">3/4 Mid-Shot Detail</SelectItem>
                    <SelectItem value="back_view">Full-Length Back View</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="sm:col-span-2 space-y-1.5">
                <Label htmlFor="man-extra">Art-Direction Instruction (optional)</Label>
                <Input
                  id="man-extra"
                  name="customInstructions"
                  value={customInstructions}
                  onChange={(e) => setCustomInstructions(e.target.value)}
                  placeholder="e.g. Subtle brass lamp glow, keep pleats sharp"
                  className="text-xs"
                />
              </div>
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={busy || uploading || imageUrls.length === 0 || !title.trim()}
              className="gap-1.5"
            >
              <Sparkles className="h-3.5 w-3.5" />
              Create &amp; Generate AI Shots
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
