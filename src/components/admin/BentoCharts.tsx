"use client";

import { useState } from "react";
import { cn } from "@/lib/utils";

export interface CapsuleBarItem {
  code: string;
  label: string;
  value: number;
}

/**
 * Hollow-core luminous pearl-white vertical capsule bar chart inside ink-navy recessed tracks.
 * Includes accessible screen-reader <dl> summary alongside interactive hover tooltips.
 */
export function GlowingCapsuleBarChart({
  items,
  unit = "ticket(s)",
}: {
  items: CapsuleBarItem[];
  unit?: string;
}) {
  const [hovered, setHovered] = useState<string | null>(null);
  const maxVal = Math.max(1, ...items.map((i) => i.value));

  return (
    <div className="flex flex-col">
      <div
        className="grid gap-3 sm:gap-4 items-end px-1 pt-6 pb-2"
        style={{ gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))` }}
      >
        {items.map((item) => {
          const isZero = item.value === 0;
          const pct = isZero
            ? 14
            : Math.max(24, Math.min(92, Math.round((item.value / maxVal) * 86) + 8));
          const trackTopPct = Math.max(0, 100 - pct - 6);
          const active = hovered === item.code;

          return (
            <div
              key={item.code}
              className="group relative flex flex-col items-center gap-3 outline-none"
              tabIndex={0}
              onMouseEnter={() => setHovered(item.code)}
              onMouseLeave={() => setHovered(null)}
              onFocus={() => setHovered(item.code)}
              onBlur={() => setHovered(null)}
              aria-label={`${item.label}: ${item.value} ${unit}`}
            >
              {/* Floating value tooltip */}
              <div
                className={cn(
                  "pointer-events-none absolute -top-7 left-1/2 z-10 -translate-x-1/2 whitespace-nowrap rounded-full border border-[#dce4f2]/35 bg-[#071124]/95 px-2.5 py-0.5 text-[10px] font-medium text-[#f4f6fb] shadow-lg transition-all duration-150",
                  active ? "opacity-100 -translate-y-0.5" : "opacity-0 translate-y-1",
                )}
              >
                <span className="font-mono text-white font-semibold">{item.value}</span>{" "}
                <span className="text-[#a8b8d4]">{item.label}</span>
              </div>

              {/* Capsule Column Container */}
              <div className="relative flex h-56 w-full max-w-[42px] flex-col justify-between gap-2">
                {/* Upper recessed pill track */}
                {trackTopPct > 10 && (
                  <div
                    className="w-full rounded-full bg-[#0b1933]/[0.07] border border-[#0b1933]/[0.08] dark:bg-[#050b16]/85 dark:border-white/[0.06] dark:shadow-[inset_0_2px_8px_rgba(2,6,15,0.88)] transition-all duration-500"
                    style={{ height: `${trackTopPct}%` }}
                  />
                )}

                {/* Hollow-core luminous pearl / ink-navy glass cylinder */}
                <div
                  className={cn(
                    "relative mt-auto w-full rounded-full transition-all duration-500 ease-out",
                    isZero
                      ? "bg-[#0b1933]/18 dark:bg-[#081326]/90 border border-[#0b1933]/22 dark:border-[#dce4f2]/25 shadow-[inset_0_3px_8px_rgba(232,239,252,0.16)]"
                      : "bg-[#0b1933] dark:bg-[#0c1c38] border border-[#1d3969] dark:border-[#f4f6fb]/85 shadow-[inset_0_7px_14px_rgba(244,247,255,0.62),inset_0_0_16px_rgba(148,176,222,0.42),0_10px_24px_-10px_rgba(11,25,51,0.5)] dark:shadow-[inset_0_7px_14px_rgba(255,255,255,0.92),inset_0_0_16px_rgba(220,232,252,0.52),inset_4px_0_9px_rgba(166,188,224,0.42),inset_-4px_0_9px_rgba(166,188,224,0.42),0_0_26px_-6px_rgba(232,239,252,0.52)]",
                    active &&
                      !isZero &&
                      "scale-[1.04] dark:shadow-[inset_0_8px_16px_rgba(255,255,255,1),inset_0_0_20px_rgba(235,241,252,0.78),0_0_34px_-4px_rgba(244,247,255,0.72)]",
                  )}
                  style={{ height: `${pct}%` }}
                >
                  {/* Specular top inner rim sheen */}
                  {!isZero && (
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-x-[22%] top-[5px] h-[3px] rounded-full bg-white/85 blur-[0.8px]"
                    />
                  )}
                </div>
              </div>

              {/* Axis Labels */}
              <div className="text-center leading-tight">
                <p
                  className={cn(
                    "font-mono text-xs tabular-nums transition-colors",
                    active
                      ? "text-[#0b1933] dark:text-white font-semibold"
                      : "text-foreground/85",
                  )}
                >
                  {item.code}
                </p>
                <p className="mt-0.5 text-[9.5px] text-muted-foreground truncate max-w-[56px]">
                  {item.label}
                </p>
              </div>
            </div>
          );
        })}
      </div>

      {/* Screen-reader accessible tabular fallback */}
      <dl className="sr-only">
        {items.map((item) => (
          <div key={item.code}>
            <dt>{item.label}</dt>
            <dd>
              {item.value} {unit}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export interface DonutSegment {
  label: string;
  value: number;
  kind: "mint" | "ice" | "cyan" | "teal";
}

/**
 * Luminous rounded-cap segmented donut ring (Ink Navy & Pearl White spectrum)
 * with centered dark medallion & sculptural pearl sphere legend.
 */
export function SegmentedAuroraDonut({
  total,
  centerCaption,
  segments,
}: {
  total: number;
  centerCaption: string;
  segments: DonutSegment[];
}) {
  const size = 192;
  const strokeWidth = 14;
  const radius = (size - strokeWidth * 2) / 2;
  const circumference = 2 * Math.PI * radius;

  const activeSegments = segments.filter((s) => s.value > 0);
  const sum = activeSegments.reduce((acc, s) => acc + s.value, 0);

  const gapPx = activeSegments.length > 1 ? 22 : 0;
  let runningOffset = 0;

  const strokeMap: Record<DonutSegment["kind"], string> = {
    mint: "var(--donut-primary)",
    ice: "var(--donut-pearl)",
    cyan: "url(#auroraDonutSlate)",
    teal: "url(#auroraDonutNavy)",
  };

  const dotStyle: Record<DonutSegment["kind"], string> = {
    mint: "bg-gradient-to-br from-[#2c4f8a] via-[#0b1933] to-[#050a14] dark:from-white dark:via-[#edf1f8] dark:to-[#9eb3d6] shadow-[0_0_10px_rgba(11,25,51,0.35)] dark:shadow-[0_0_10px_rgba(241,244,249,0.72)] ring-1 ring-[#0b1933]/30 dark:ring-white/70",
    ice: "bg-gradient-to-br from-white via-[#d6dfee] to-[#7d93b8] shadow-[0_0_8px_rgba(220,232,252,0.45)] ring-1 ring-white/60",
    cyan: "bg-gradient-to-br from-[#b8cbe8] via-[#5e80b4] to-[#1a335e] shadow-[0_0_8px_rgba(94,128,180,0.45)] ring-1 ring-[#b8cbe8]/45",
    teal: "bg-gradient-to-br from-[#6d8dc0] via-[#244173] to-[#09152b] ring-1 ring-[#8ca6d1]/35",
  };

  return (
    <div className="flex flex-col items-center gap-5 [--donut-primary:#0b1933] dark:[--donut-primary:url(#auroraDonutPearl)] [--donut-pearl:#7d95bc] dark:[--donut-pearl:#b9c8e0]">
      <div className="relative flex items-center justify-center">
        <svg
          width={size}
          height={size}
          viewBox={`0 0 ${size} ${size}`}
          className="-rotate-90 overflow-visible"
          aria-hidden="true"
        >
          <defs>
            <linearGradient id="auroraDonutPearl" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#ffffff" />
              <stop offset="52%" stopColor="#edf1f8" />
              <stop offset="100%" stopColor="#b9c8e0" />
            </linearGradient>
            <linearGradient id="auroraDonutSlate" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#9fb6da" />
              <stop offset="100%" stopColor="#4c6fa6" />
            </linearGradient>
            <linearGradient id="auroraDonutNavy" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#5c7fb5" />
              <stop offset="100%" stopColor="#1b3563" />
            </linearGradient>
            <filter id="auroraRingGlow" x="-30%" y="-30%" width="160%" height="160%">
              <feDropShadow dx="0" dy="0" stdDeviation="4" floodColor="#dce6f7" floodOpacity="0.48" />
            </filter>
          </defs>

          {/* Subtle recessed base ring track */}
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke="currentColor"
            strokeOpacity={0.11}
            strokeWidth={strokeWidth}
          />

          {sum === 0 ? (
            <circle
              cx={size / 2}
              cy={size / 2}
              r={radius}
              fill="none"
              stroke="var(--donut-primary)"
              strokeOpacity={0.35}
              strokeWidth={strokeWidth}
              strokeDasharray={`${circumference * 0.58} ${circumference * 0.42}`}
              strokeLinecap="round"
            />
          ) : (
            activeSegments.map((seg) => {
              const rawLen = (seg.value / sum) * circumference;
              const drawLen = Math.max(8, rawLen - gapPx);
              const dashOffset = -runningOffset;
              runningOffset += rawLen;
              return (
                <circle
                  key={seg.label}
                  cx={size / 2}
                  cy={size / 2}
                  r={radius}
                  fill="none"
                  stroke={strokeMap[seg.kind]}
                  strokeWidth={strokeWidth}
                  strokeLinecap="round"
                  strokeDasharray={`${drawLen} ${circumference}`}
                  strokeDashoffset={dashOffset}
                  filter={seg.kind === "mint" ? "url(#auroraRingGlow)" : undefined}
                  className="transition-all duration-700 ease-out"
                />
              );
            })
          )}
        </svg>

        {/* Centered recessed glowing ink-navy medallion */}
        <div className="bento-orb absolute flex h-[86px] w-[86px] flex-col items-center justify-center text-center">
          <span className="font-display text-2xl font-semibold leading-none tracking-[-0.03em] tabular-nums text-[#f4f6fb]">
            {total}
          </span>
          <span className="mt-1 text-[10px] font-medium text-[#a3b5d1]">
            {centerCaption}
          </span>
        </div>
      </div>

      {/* Legend with pearl/navy sphere dots */}
      <dl className="w-full space-y-2.5 text-xs">
        {segments.map((seg) => {
          const pct = sum > 0 ? Math.round((seg.value / sum) * 100) : 0;
          return (
            <div key={seg.label} className="flex items-center justify-between gap-3">
              <dt className="flex items-center gap-2.5 text-foreground/85 min-w-0">
                <span className={cn("h-3 w-3 shrink-0 rounded-full", dotStyle[seg.kind])} />
                <span className="truncate">{seg.label}</span>
              </dt>
              <dd className="flex items-center gap-2 shrink-0 font-mono tabular-nums">
                <span className="text-[11px] text-muted-foreground">{seg.value}</span>
                <span className="w-9 text-right text-xs font-semibold text-foreground">
                  {pct}%
                </span>
              </dd>
            </div>
          );
        })}
      </dl>
    </div>
  );
}

/**
 * Minimalist sculptural Ink Navy & Pearl White glass AI orb/lens visual.
 */
export function AuroraAiOrbVisual({ score }: { score: number | null }) {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none relative flex h-32 w-32 shrink-0 items-center justify-center select-none"
    >
      {/* Outer luminous pearl refraction ring */}
      <div className="absolute inset-0 rounded-full border border-[#0b1933]/20 bg-[#0b1933]/[0.04] dark:border-[#eef2f8]/35 dark:bg-[#f1f4f9]/[0.06] dark:shadow-[0_0_40px_-6px_rgba(232,239,252,0.48)]" />
      <div className="absolute inset-2.5 rounded-full border border-dashed border-[#0b1933]/20 dark:border-[#dce4f2]/30" />

      {/* Sculpted ink-navy glass core orb */}
      <div className="bento-orb relative flex h-20 w-20 flex-col items-center justify-center shadow-[0_12px_32px_rgba(2,6,15,0.75),inset_-4px_4px_16px_rgba(244,247,255,0.58)]">
        {/* Twin minimalist pearl visor nodes */}
        <div className="mb-1 flex items-center gap-2.5 rounded-full bg-[#040914]/95 px-2.5 py-1 ring-1 ring-[#e8eef8]/45">
          <span className="h-1.5 w-1.5 rounded-full bg-[#f6f8fc] shadow-[0_0_8px_rgba(255,255,255,0.95)]" />
          <span className="h-1.5 w-1.5 rounded-full bg-[#f6f8fc] shadow-[0_0_8px_rgba(255,255,255,0.95)]" />
        </div>
        <span className="font-mono text-[10px] font-semibold tracking-wider text-[#f4f6fb]">
          {score !== null ? `${score}%` : "AI"}
        </span>
      </div>

      {/* Tiny orbiting glass pearls */}
      <span className="bento-orb absolute right-1 top-3 h-4 w-4" />
      <span className="bento-orb absolute bottom-2 left-2 h-2.5 w-2.5" />
    </div>
  );
}
