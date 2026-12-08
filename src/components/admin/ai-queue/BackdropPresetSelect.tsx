"use client";

import { Sparkles } from "lucide-react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { BACKDROP_PRESET_LIST } from "@/lib/ai-queue/backdrop-presets";
import type { BackdropPresetId } from "@/lib/ai-queue/types";

export function BackdropPresetSelect({
  id,
  value,
  onValueChange,
  triggerClassName = "text-xs",
  autoLabel = "Smart Auto (Category + Dress Color)",
}: {
  id?: string;
  value: BackdropPresetId;
  onValueChange: (val: BackdropPresetId) => void;
  triggerClassName?: string;
  autoLabel?: string;
}) {
  return (
    <Select
      value={value}
      onValueChange={(v) => onValueChange(v as BackdropPresetId)}
    >
      <SelectTrigger id={id} className={triggerClassName}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent className="max-h-72">
        <SelectItem value="auto">
          <span className="inline-flex items-center gap-2">
            <Sparkles className="h-3 w-3 shrink-0 opacity-80" />
            <span>{autoLabel}</span>
          </span>
        </SelectItem>
        {BACKDROP_PRESET_LIST.map((preset) => (
          <SelectItem key={preset.id} value={preset.id}>
            <span className="inline-flex items-center gap-2">
              <span
                className="inline-flex shrink-0 items-center -space-x-1"
                aria-hidden="true"
              >
                <span
                  className="h-2.5 w-2.5 rounded-full ring-1 ring-black/20 dark:ring-white/25"
                  style={{ backgroundColor: preset.swatches[0] }}
                />
                <span
                  className="h-2.5 w-2.5 rounded-full ring-1 ring-black/20 dark:ring-white/25"
                  style={{ backgroundColor: preset.swatches[1] }}
                />
              </span>
              <span className="truncate">{preset.label}</span>
            </span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
