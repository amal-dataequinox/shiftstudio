"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Bell,
  ChevronRight,
  Clock,
  ExternalLink,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Menu,
  Moon,
  Package,
  PanelLeft,
  Search,
  ShieldCheck,
  Sparkles,
  Sun,
  X,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiJson } from "@/lib/api-client";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";

interface WhoAmIResponse {
  authenticated: boolean;
  userId: string | null;
  email: string | null;
  role: "admin" | "staff" | "dev preview" | null;
  isAdmin: boolean;
  isStaff: boolean;
  isDevPreview: boolean;
  dbBackend: "supabase" | "local";
  supabaseAuthConfigured: boolean;
  appName: string;
  storeName: string;
  storefrontUrl: string;
}

interface LiveQueuePulseItem {
  id: string;
  ticketId: string;
  title: string | null;
  sourceType: "deqx" | "manual" | "webhook" | "batch_cron";
  status: string;
  createdAt: string;
  updatedAt: string;
}

interface LiveQueuePulseResponse {
  total: number;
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
  items: LiveQueuePulseItem[];
}

const CRUMB_LABELS: Record<string, string> = {
  admin: "Overview",
  "ai-queue": "AI Product Queue",
  products: "Published Catalog",
  automations: "Push API & Webhooks",
  settings: "API Keys & Settings",
};

export function AdminShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const qc = useQueryClient();
  const searchInputRef = useRef<HTMLInputElement>(null);
  const seenTicketIdsRef = useRef<Set<string> | null>(null);
  const prevStatusesRef = useRef<Map<string, string>>(new Map());
  const baselineCreatedMsRef = useRef<number>(0);
  const prevDigestRef = useRef<string | null>(null);

  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [globalQuery, setGlobalQuery] = useState("");
  const [dark, setDark] = useState(true);
  const [unreadArrivals, setUnreadArrivals] = useState(0);

  useEffect(() => {
    const saved = window.localStorage.getItem("shiftstudio-theme");
    const isLight = saved === "light";
    setDark(!isLight);
    document.documentElement.classList.toggle("dark", !isLight);
  }, []);

  useEffect(() => {
    if (pathname === "/admin/ai-queue" || pathname.startsWith("/admin/ai-queue/")) {
      setUnreadArrivals(0);
    }
  }, [pathname]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (e.key === "Escape" && mobileOpen) {
        setMobileOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mobileOpen]);

  const toggleTheme = () => {
    const next = !dark;
    setDark(next);
    document.documentElement.classList.toggle("dark", next);
    window.localStorage.setItem("shiftstudio-theme", next ? "dark" : "light");
  };

  const whoamiQ = useQuery({
    queryKey: ["auth", "whoami"],
    queryFn: () => apiJson<WhoAmIResponse>("/api/auth/whoami"),
    retry: false,
    staleTime: 30_000,
  });

  const diagQ = useQuery({
    queryKey: ["ai-queue", "diagnostics-pill"],
    queryFn: () =>
      apiJson<{
        tokenExpiryWarning: string | null;
        aiProvider: "gemini" | "openai" | "mock";
        dbBackend: "supabase" | "local";
      }>("/api/ai-queue/diagnostics"),
    enabled: Boolean(whoamiQ.data?.isStaff),
    retry: false,
    staleTime: 60_000,
  });

  const queuePulseQ = useQuery({
    queryKey: ["ai-queue", "live-pulse"],
    queryFn: () =>
      apiJson<LiveQueuePulseResponse>("/api/ai-queue/tickets?limit=15&summary=true"),
    enabled: Boolean(whoamiQ.data?.isStaff),
    refetchInterval: (query) => {
      const c = query.state.data?.counts;
      if (!c) return 15_000;
      return (c.QUEUED ?? 0) > 0 || (c.PROCESSING_AI ?? 0) > 0 ? 6_000 : 15_000;
    },
    refetchIntervalInBackground: false,
    retry: false,
    staleTime: 5_000,
  });

  useEffect(() => {
    const pulse = queuePulseQ.data;
    if (!pulse) return;

    const digest = `${pulse.counts.ALL}:${pulse.counts.QUEUED}:${pulse.counts.PROCESSING_AI}:${pulse.counts.READY_FOR_REVIEW}:${pulse.counts.ERROR_AI_GENERATION}:${pulse.counts.APPROVED}:${pulse.items[0]?.ticketId ?? ""}:${pulse.items[0]?.updatedAt ?? ""}`;

    // First poll: seed seen IDs & status map silently so page loads never fire stale toasts.
    if (seenTicketIdsRef.current === null) {
      const initialSet = new Set<string>();
      const initialStatuses = new Map<string, string>();
      let maxCreated = 0;
      for (const item of pulse.items) {
        initialSet.add(item.ticketId);
        initialStatuses.set(item.ticketId, item.status);
        const ts = Date.parse(item.createdAt);
        if (Number.isFinite(ts) && ts > maxCreated) maxCreated = ts;
      }
      seenTicketIdsRef.current = initialSet;
      prevStatusesRef.current = initialStatuses;
      baselineCreatedMsRef.current = maxCreated;
      prevDigestRef.current = digest;
      return;
    }

    const seen = seenTicketIdsRef.current;
    const prevStatuses = prevStatusesRef.current;
    const newArrivals: LiveQueuePulseItem[] = [];
    const becameReady: LiveQueuePulseItem[] = [];
    const becameError: LiveQueuePulseItem[] = [];
    let anyApproved = false;

    for (const item of pulse.items) {
      const createdMs = Date.parse(item.createdAt);
      const isFresh =
        Number.isFinite(createdMs) && createdMs >= baselineCreatedMsRef.current;

      if (!seen.has(item.ticketId)) {
        seen.add(item.ticketId);
        if (isFresh) {
          newArrivals.push(item);
        }
        if (Number.isFinite(createdMs) && createdMs > baselineCreatedMsRef.current) {
          baselineCreatedMsRef.current = createdMs;
        }
      } else {
        const prev = prevStatuses.get(item.ticketId);
        if (
          prev &&
          prev !== item.status &&
          (prev === "QUEUED" || prev === "PROCESSING_AI")
        ) {
          if (item.status === "READY_FOR_REVIEW") becameReady.push(item);
          else if (item.status === "ERROR_AI_GENERATION") becameError.push(item);
          else if (item.status === "APPROVED") anyApproved = true;
        }
      }
      prevStatuses.set(item.ticketId, item.status);
    }

    const isOnQueuePage =
      pathname === "/admin/ai-queue" || pathname.startsWith("/admin/ai-queue/");

    if (newArrivals.length > 0) {
      if (!isOnQueuePage) {
        setUnreadArrivals((n) => n + newArrivals.length);
      }

      const openTicket = (ticketId: string) => {
        setUnreadArrivals(0);
        router.push(`/admin/ai-queue?ticket=${encodeURIComponent(ticketId)}`);
      };

      if (newArrivals.length <= 3) {
        for (const item of newArrivals) {
          const isPush = item.sourceType === "webhook";
          const label = item.title?.trim() || item.ticketId;
          toast.info(isPush ? "New DEQX API Push arrived" : "New product in AI Queue", {
            description: `${label} (${item.ticketId}) · ${
              item.status === "READY_FOR_REVIEW"
                ? "ready for review"
                : "AI processing queued"
            }`,
            duration: 8_000,
            action: {
              label: "View",
              onClick: () => openTicket(item.ticketId),
            },
          });
        }
      } else {
        const pushCount = newArrivals.filter((i) => i.sourceType === "webhook").length;
        toast.info(`${newArrivals.length} new products arrived`, {
          description:
            pushCount > 0
              ? `${pushCount} via DEQX API Push — AI queue updated automatically.`
              : "AI queue updated automatically.",
          duration: 8_000,
          action: {
            label: "Open Queue",
            onClick: () => {
              setUnreadArrivals(0);
              router.push("/admin/ai-queue");
            },
          },
        });
      }
    }

    if (becameReady.length === 1) {
      const item = becameReady[0];
      toast.success("AI shots ready for review", {
        description: `${item.title?.trim() || item.ticketId} (${item.ticketId})`,
        duration: 7_000,
        action: {
          label: "Review",
          onClick: () => {
            setUnreadArrivals(0);
            router.push(`/admin/ai-queue?ticket=${encodeURIComponent(item.ticketId)}`);
          },
        },
      });
    } else if (becameReady.length > 1) {
      toast.success(`${becameReady.length} products ready for review`, {
        duration: 7_000,
        action: {
          label: "Open Queue",
          onClick: () => {
            setUnreadArrivals(0);
            router.push("/admin/ai-queue");
          },
        },
      });
    }

    if (becameError.length > 0) {
      const first = becameError[0];
      toast.error(
        becameError.length === 1
          ? `AI generation failed for ${first.ticketId}`
          : `${becameError.length} AI jobs need attention`,
        {
          description: first.title?.trim() || undefined,
          duration: 8_000,
          action: {
            label: "Inspect",
            onClick: () =>
              router.push(`/admin/ai-queue?ticket=${encodeURIComponent(first.ticketId)}`),
          },
        },
      );
    }

    if (prevDigestRef.current !== digest) {
      prevDigestRef.current = digest;
      void qc.invalidateQueries({ queryKey: ["ai-queue", "list"] });
      void qc.invalidateQueries({ queryKey: ["admin", "dashboard"] });
      void qc.invalidateQueries({ queryKey: ["admin", "automations"] });
      if (newArrivals.some((i) => i.sourceType === "webhook")) {
        void qc.invalidateQueries({ queryKey: ["admin", "api-keys"] });
      }
      if (anyApproved) {
        void qc.invalidateQueries({ queryKey: ["admin", "products"] });
      }
    }
  }, [queuePulseQ.data, pathname, qc, router]);

  const claimMut = useMutation({
    mutationFn: () => apiJson<{ ok: boolean }>("/api/auth/whoami", { method: "POST" }),
    onSuccess: () => {
      toast.success("Admin role claimed. Welcome to ShiftStudio!");
      qc.invalidateQueries({ queryKey: ["auth", "whoami"] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const handleSignOut = async () => {
    const sb = getSupabaseBrowserClient();
    if (sb) await sb.auth.signOut();
    qc.clear();
    router.push("/auth");
  };

  const handleGlobalSearch = (e: React.FormEvent) => {
    e.preventDefault();
    const q = globalQuery.trim();
    if (!q) return;
    router.push(`/admin/ai-queue?q=${encodeURIComponent(q)}`);
  };

  if (whoamiQ.isLoading) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3.5 aurora-canvas text-xs text-muted-foreground">
        <img
          src="/shiftstudio-emblem.svg"
          alt="ShiftStudio"
          className="h-12 w-12 rounded-2xl shadow-[0_0_28px_-6px_rgba(232,239,252,0.45)] animate-pulse"
        />
        <span className="uppercase tracking-[0.2em] text-[10px] font-medium">
          Initializing ShiftStudio…
        </span>
      </div>
    );
  }

  const me = whoamiQ.data;
  if (!me?.authenticated) {
    return (
      <div className="flex min-h-screen items-center justify-center aurora-canvas px-4">
        <div className="bento-aurora relative w-full max-w-md overflow-hidden rounded-[28px] p-8 text-center space-y-5">
          <img
            src="/shiftstudio-emblem.svg"
            alt="ShiftStudio"
            className="mx-auto h-14 w-14 rounded-2xl shadow-lg"
          />
          <div className="space-y-1.5">
            <p className="text-[10px] font-semibold uppercase tracking-[0.22em] text-[#0b1933] dark:text-[#dce4f2]">
              Private Studio Console
            </p>
            <h1 className="font-display text-2xl font-medium tracking-[-0.03em]">
              Sign in to ShiftStudio
            </h1>
            <p className="text-xs text-muted-foreground leading-relaxed">
              Authenticate with your staff account to access the AI Product Queue and API Key settings.
            </p>
          </div>
          <Button asChild className="w-full" size="lg">
            <Link href="/auth">Continue to Sign In</Link>
          </Button>
        </div>
      </div>
    );
  }

  if (!me.isStaff) {
    return (
      <div className="flex min-h-screen items-center justify-center aurora-canvas px-4">
        <div className="bento-aurora-soft relative w-full max-w-md overflow-hidden rounded-[28px] p-8 text-center space-y-5">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-[#0b1933]/10 text-[#0b1933] ring-1 ring-[#0b1933]/25 dark:bg-[#f1f4f9]/14 dark:text-[#f4f6fb] dark:ring-[#f1f4f9]/35">
            <ShieldCheck className="h-6 w-6" />
          </div>
          <div className="space-y-1.5">
            <h1 className="font-display text-xl font-medium">Admin Access Required</h1>
            <p className="text-xs text-muted-foreground leading-relaxed">
              Signed in as <span className="font-semibold text-foreground">{me.email}</span>. If no
              admin exists in this new ShiftStudio database yet, you can claim the initial admin role.
            </p>
          </div>
          <div className="flex flex-col gap-2">
            <Button disabled={claimMut.isPending} onClick={() => claimMut.mutate()}>
              {claimMut.isPending ? "Claiming…" : "Claim initial admin role"}
            </Button>
            <Button variant="ghost" size="sm" onClick={handleSignOut}>
              Sign out
            </Button>
          </div>
        </div>
      </div>
    );
  }

  const storeName = me.storeName || "StepNStyle";
  const appName = me.appName || "ShiftStudio";
  const roleLabel = me.role || "admin";

  const workspaceNav = [
    { href: "/admin", label: "Dashboard", icon: LayoutDashboard, exact: true },
    { href: "/admin/ai-queue", label: "AI Queue", sub: storeName, icon: Sparkles },
    { href: "/admin/products", label: "Published Catalog", icon: Package },
    { href: "/admin/automations", label: "Push API & Webhooks", icon: Clock },
  ];

  const configNav = [
    { href: "/admin/settings", label: "API Keys & Settings", icon: KeyRound },
  ];

  const isActive = (href: string, exact?: boolean) =>
    exact ? pathname === href : pathname === href || pathname.startsWith(`${href}/`);

  const segments = pathname.split("/").filter(Boolean);
  const pulseCounts = queuePulseQ.data?.counts;
  const activeProcessingCount =
    (pulseCounts?.QUEUED ?? 0) + (pulseCounts?.PROCESSING_AI ?? 0);
  const readyReviewCount = pulseCounts?.READY_FOR_REVIEW ?? 0;
  const hasAlert = Boolean(diagQ.data?.tokenExpiryWarning);
  const hasBellSignal = hasAlert || unreadArrivals > 0 || activeProcessingCount > 0;
  const aiIsLive = diagQ.data?.aiProvider !== "mock";
  const dbLabel =
    (diagQ.data?.dbBackend ?? me.dbBackend) === "supabase" ? "Supabase" : "Local JSON";

  const renderNavLink = (
    item: { href: string; label: string; sub?: string; icon: typeof LayoutDashboard; exact?: boolean },
    showText: boolean,
  ) => {
    const active = isActive(item.href, item.exact);
    const isQueueItem = item.href === "/admin/ai-queue";
    const showCollapsedDot =
      !showText &&
      isQueueItem &&
      (activeProcessingCount > 0 || unreadArrivals > 0 || readyReviewCount > 0);
    const queueBadgeTooltip = isQueueItem
      ? activeProcessingCount > 0
        ? `${item.label} (${activeProcessingCount} processing)`
        : unreadArrivals > 0
          ? `${item.label} (${unreadArrivals} new arrival${unreadArrivals === 1 ? "" : "s"})`
          : readyReviewCount > 0
            ? `${item.label} (${readyReviewCount} ready for review)`
            : item.label
      : item.label;

    return (
      <Link
        key={item.href}
        href={item.href}
        title={!showText ? queueBadgeTooltip : undefined}
        onClick={() => {
          setMobileOpen(false);
          if (isQueueItem) setUnreadArrivals(0);
        }}
        aria-current={active ? "page" : undefined}
        className={cn(
          "group relative flex items-center gap-3 rounded-2xl px-3.5 py-2.5 text-[13px] transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0b1933]/55 dark:focus-visible:ring-[#f1f4f9]/60",
          active
            ? "bg-[#0b1933]/[0.09] text-[#09152b] font-semibold ring-1 ring-[#0b1933]/20 dark:bg-[#f1f4f9]/[0.12] dark:text-[#f8f9fc] dark:ring-[#f1f4f9]/28 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.22),0_8px_20px_-10px_rgba(232,239,252,0.28)]"
            : "text-sidebar-foreground/70 hover:bg-[#0b1933]/[0.04] hover:text-sidebar-foreground dark:hover:bg-white/[0.05]",
          !showText && "justify-center px-0",
        )}
      >
        {active && (
          <span
            aria-hidden="true"
            className="absolute left-0 top-1/2 h-5 w-[3px] -translate-y-1/2 rounded-r-full bg-gradient-to-b from-[#2c4f8a] via-[#0b1933] to-[#060f20] dark:from-white dark:via-[#eef2f8] dark:to-[#9eb3d6] dark:shadow-[0_0_12px_rgba(241,244,249,0.85)]"
          />
        )}
        <span className="relative inline-flex shrink-0">
          <item.icon
            className={cn(
              "h-[17px] w-[17px] shrink-0 transition-colors",
              active
                ? "text-[#0b1933] dark:text-[#f8f9fc]"
                : "text-muted-foreground group-hover:text-[#0b1933] dark:group-hover:text-[#eef2f8]",
            )}
          />
          {showCollapsedDot && (
            <span className="absolute -right-1 -top-1 flex h-2 w-2">
              {(activeProcessingCount > 0 || unreadArrivals > 0) && (
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[#0b1933] dark:bg-[#f4f6fb] opacity-80" />
              )}
              <span className="relative inline-flex h-2 w-2 rounded-full bg-[#0b1933] dark:bg-[#f4f6fb] ring-1 ring-background" />
            </span>
          )}
        </span>
        {showText && (
          <span className="flex min-w-0 flex-1 items-center justify-between gap-2">
            <span className="truncate">{item.label}</span>
            {isQueueItem && activeProcessingCount > 0 ? (
              <span
                title={`${activeProcessingCount} job${activeProcessingCount === 1 ? "" : "s"} running`}
                className="inline-flex items-center gap-1.5 rounded-full bg-[#0b1933] px-2 py-0.5 font-mono text-[9.5px] font-semibold tabular-nums text-[#f6f8fc] dark:bg-[#f1f4f9] dark:text-[#071124] shadow-[0_0_12px_-3px_rgba(11,25,51,0.45)] dark:shadow-[0_0_12px_-3px_rgba(241,244,249,0.75)]"
              >
                <span className="relative flex h-1.5 w-1.5">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[#f6f8fc] dark:bg-[#071124] opacity-75" />
                  <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-[#f6f8fc] dark:bg-[#071124]" />
                </span>
                {activeProcessingCount}
              </span>
            ) : isQueueItem && unreadArrivals > 0 ? (
              <span
                title={`${unreadArrivals} new arrival${unreadArrivals === 1 ? "" : "s"}`}
                className="inline-flex items-center rounded-full bg-[#0b1933] px-2 py-0.5 font-mono text-[9.5px] font-semibold tabular-nums text-[#f6f8fc] dark:bg-[#f1f4f9] dark:text-[#071124] shadow-[0_0_12px_-3px_rgba(11,25,51,0.45)] dark:shadow-[0_0_12px_-3px_rgba(241,244,249,0.75)]"
              >
                +{unreadArrivals}
              </span>
            ) : isQueueItem && readyReviewCount > 0 ? (
              <span
                title={`${readyReviewCount} ready for review`}
                className={cn(
                  "rounded-full border px-2 py-0.5 font-mono text-[9.5px] font-semibold tabular-nums",
                  active
                    ? "border-[#0b1933]/30 bg-[#0b1933]/12 text-[#0b1933] dark:border-[#f1f4f9]/40 dark:bg-[#071124]/90 dark:text-[#f4f6fb]"
                    : "border-[#0b1933]/20 bg-[#0b1933]/[0.06] text-[#0b1933] dark:border-[#f1f4f9]/25 dark:bg-[#f1f4f9]/10 dark:text-[#f4f6fb]",
                )}
              >
                {readyReviewCount}
              </span>
            ) : item.sub ? (
              <span
                className={cn(
                  "rounded-full border px-2 py-0.5 text-[9.5px] font-medium tracking-wide",
                  active
                    ? "border-[#0b1933]/25 bg-[#0b1933]/10 text-[#0b1933] dark:border-[#f1f4f9]/35 dark:bg-[#071124]/85 dark:text-[#f4f6fb]"
                    : "border-border/70 bg-muted/60 text-muted-foreground",
                )}
              >
                {item.sub}
              </span>
            ) : null}
          </span>
        )}
      </Link>
    );
  };

  const renderSidebarInner = (isMobile = false) => {
    const showText = isMobile || !collapsed;
    return (
      <div className="bento-sidebar relative flex h-full flex-col text-sidebar-foreground">
        <div className="mint-hairline pointer-events-none absolute inset-x-0 top-0 opacity-75" />

        {/* Brand Header */}
        <div className="flex h-16 items-center justify-between border-b border-sidebar-border px-4">
          <Link
            href="/admin"
            onClick={() => setMobileOpen(false)}
            className={cn(
              "flex min-w-0 items-center gap-3 rounded-xl py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0b1933]/55 dark:focus-visible:ring-[#f1f4f9]/60",
              !showText && "mx-auto",
            )}
          >
            <img
              src="/shiftstudio-emblem.svg"
              alt={appName}
              className="h-9 w-9 shrink-0 rounded-xl shadow-[0_6px_20px_-6px_rgba(11,25,51,0.38)] dark:shadow-[0_6px_20px_-6px_rgba(232,239,252,0.35)]"
            />
            {showText && (
              <div className="flex min-w-0 flex-col leading-none">
                <span className="truncate font-display text-[15px] font-semibold tracking-[-0.02em] text-sidebar-foreground">
                  {appName}
                </span>
                <span className="mt-1 truncate text-[9.5px] font-medium uppercase tracking-[0.18em] text-[#2c4a7c] dark:text-[#b9c8e0]">
                  {storeName} · {me.isDevPreview ? "Studio" : roleLabel}
                </span>
              </div>
            )}
          </Link>
          {isMobile && (
            <button
              type="button"
              className="inline-flex h-8 w-8 items-center justify-center rounded-full text-muted-foreground transition hover:bg-accent hover:text-foreground cursor-pointer"
              onClick={() => setMobileOpen(false)}
              aria-label="Close navigation menu"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        {/* Nav Groups */}
        <nav aria-label="Main navigation" className="flex-1 overflow-y-auto px-3 py-5 space-y-6">
          <div className="space-y-1">
            {showText && (
              <p className="px-3.5 pb-1.5 text-[10px] font-semibold uppercase tracking-[0.18em] text-muted-foreground/80">
                Workspace
              </p>
            )}
            {workspaceNav.map((item) => renderNavLink(item, showText))}
          </div>

          <div className="space-y-1">
            {showText && (
              <p className="px-3.5 pb-1.5 text-[10px] font-semibold uppercase tracking-[0.18em] text-muted-foreground/80">
                Configuration
              </p>
            )}
            {configNav.map((item) => renderNavLink(item, showText))}
          </div>
        </nav>

        {/* Footer Telemetry + Storefront / Sign Out */}
        <div className="border-t border-sidebar-border p-3 space-y-2.5">
          {showText && (
            <div className="bento-aurora-soft relative overflow-hidden rounded-2xl px-3.5 py-3 text-[11px]">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-2 font-medium text-foreground">
                  <span
                    className={cn(
                      "h-2 w-2 rounded-full",
                      aiIsLive
                        ? "bg-[#0b1933] dark:bg-[#f4f6fb] dark:shadow-[0_0_10px_rgba(244,246,251,0.95)]"
                        : "bg-[#6082b6]",
                    )}
                  />
                  {diagQ.data?.aiProvider === "openai"
                    ? "OpenAI Live"
                    : aiIsLive
                      ? "Gemini Live"
                      : "Mock Mode"}
                </span>
                <span className="rounded-full bg-[#071124] px-2 py-0.5 font-mono text-[9px] text-[#f1f4f9] ring-1 ring-white/12">
                  Push API
                </span>
              </div>
              <p className="mt-1.5 flex items-center justify-between gap-2 text-[10px] text-muted-foreground">
                <span className="truncate">
                  Storage · <span className="text-foreground/90 font-medium">{dbLabel}</span>
                </span>
                <span className="shrink-0 font-mono text-[9px] text-foreground/75">
                  {activeProcessingCount > 0 ? `${activeProcessingCount} running` : "Live · 15s"}
                </span>
              </p>
            </div>
          )}

          <div className="space-y-0.5">
            {me.storefrontUrl && (
              <a
                href={me.storefrontUrl}
                target="_blank"
                rel="noreferrer"
                title={!showText ? "View storefront" : undefined}
                className={cn(
                  "flex items-center gap-2.5 rounded-2xl px-3.5 py-2 text-xs text-muted-foreground transition hover:bg-accent hover:text-foreground",
                  !showText && "justify-center px-0",
                )}
              >
                <ExternalLink className="h-3.5 w-3.5 shrink-0 text-[#0b1933] dark:text-[#eef2f8]" />
                {showText && <span className="truncate">View storefront</span>}
              </a>
            )}
            {!me.isDevPreview && (
              <button
                type="button"
                onClick={handleSignOut}
                className={cn(
                  "flex w-full items-center gap-2.5 rounded-2xl px-3.5 py-2 text-xs text-muted-foreground transition hover:bg-accent hover:text-foreground cursor-pointer",
                  !showText && "justify-center px-0",
                )}
              >
                <LogOut className="h-3.5 w-3.5 shrink-0" />
                {showText && <span>Sign out</span>}
              </button>
            )}
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="flex min-h-screen w-full">
      {/* Desktop sidebar */}
      <aside
        className={cn(
          "hidden md:block shrink-0 border-r border-sidebar-border transition-[width] duration-200 ease-out sticky top-0 h-screen z-40",
          collapsed ? "w-[74px]" : "w-[254px]",
        )}
      >
        {renderSidebarInner(false)}
      </aside>

      {/* Mobile slide-over drawer */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-50 md:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Navigation menu"
        >
          <div
            className="overlay-in absolute inset-0 bg-[#030712]/78 backdrop-blur-md"
            onClick={() => setMobileOpen(false)}
          />
          <aside className="relative h-full w-68 border-r border-sidebar-border shadow-2xl">
            {renderSidebarInner(true)}
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-16 items-center gap-3 border-b border-border/70 bg-background/75 px-4 backdrop-blur-2xl md:px-7">
          <Button
            variant="ghost"
            size="icon"
            className="md:hidden h-8.5 w-8.5 -ml-1"
            onClick={() => setMobileOpen(true)}
            aria-label="Open navigation menu"
          >
            <Menu className="h-4 w-4" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="hidden md:inline-flex h-8.5 w-8.5 -ml-1 text-muted-foreground hover:text-foreground"
            onClick={() => setCollapsed((c) => !c)}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          >
            <PanelLeft className="h-4 w-4" />
          </Button>

          <div className="h-4 w-px bg-border/80 hidden sm:block" />

          {/* Breadcrumbs */}
          <nav aria-label="Breadcrumb" className="hidden sm:flex items-center gap-1.5 text-xs">
            <span className="text-[11px] font-medium text-muted-foreground">
              {storeName}
            </span>
            <ChevronRight className="h-3 w-3 text-muted-foreground/50" />
            {segments.map((seg, idx) => {
              const href = `/${segments.slice(0, idx + 1).join("/")}`;
              const last = idx === segments.length - 1;
              const label = CRUMB_LABELS[seg] ?? seg;
              return (
                <span key={href} className="inline-flex items-center gap-1.5">
                  {last ? (
                    <span className="font-semibold text-foreground">{label}</span>
                  ) : (
                    <Link
                      href={href}
                      className="text-muted-foreground hover:text-foreground transition-colors"
                    >
                      {label}
                    </Link>
                  )}
                  {!last && <ChevronRight className="h-3 w-3 text-muted-foreground/50" />}
                </span>
              );
            })}
          </nav>

          {/* Global search with Cmd+K */}
          <search className="relative ml-auto hidden md:block">
            <form onSubmit={handleGlobalSearch} className="relative">
              <label htmlFor="global-studio-search" className="sr-only">
                Search tickets and products
              </label>
              <Search className="pointer-events-none absolute left-3.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                ref={searchInputRef}
                id="global-studio-search"
                name="q"
                type="search"
                value={globalQuery}
                onChange={(e) => setGlobalQuery(e.target.value)}
                placeholder="Search tickets, SKUs, products…"
                className="h-9 w-72 rounded-full pl-9 pr-14 text-xs focus-visible:w-80 transition-[width,border-color,box-shadow] duration-200"
              />
              {!globalQuery && (
                <kbd
                  aria-hidden="true"
                  className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 rounded-full border border-border bg-muted/80 px-1.5 py-0.5 font-mono text-[9.5px] font-medium text-muted-foreground"
                >
                  ⌘K
                </kbd>
              )}
            </form>
          </search>

          <div className="flex items-center gap-1.5 ml-auto md:ml-1">
            <Button
              variant="ghost"
              size="icon"
              className="h-9 w-9 text-muted-foreground hover:bg-accent hover:text-foreground"
              onClick={toggleTheme}
              aria-label={dark ? "Switch to light mode" : "Switch to dark mode"}
              title={dark ? "Switch to Pearl White light mode" : "Switch to Ink Navy dark mode"}
            >
              {dark ? (
                <Sun className="h-4 w-4 text-[#f4f6fb]" />
              ) : (
                <Moon className="h-4 w-4 text-[#0b1933]" />
              )}
            </Button>

            <Link
              href={
                unreadArrivals > 0 || activeProcessingCount > 0
                  ? "/admin/ai-queue"
                  : "/admin/settings"
              }
              onClick={() => {
                if (unreadArrivals > 0) setUnreadArrivals(0);
              }}
              className="relative inline-flex h-9 w-9 items-center justify-center rounded-full text-muted-foreground transition hover:bg-accent hover:text-foreground"
              aria-label={
                unreadArrivals > 0
                  ? `${unreadArrivals} new queue arrivals`
                  : activeProcessingCount > 0
                    ? `${activeProcessingCount} AI jobs processing`
                    : "Alerts and diagnostics"
              }
              title={
                unreadArrivals > 0
                  ? `${unreadArrivals} new arrival${unreadArrivals === 1 ? "" : "s"} — open AI Queue`
                  : activeProcessingCount > 0
                    ? `${activeProcessingCount} AI job${activeProcessingCount === 1 ? "" : "s"} running — open AI Queue`
                    : hasAlert
                      ? diagQ.data?.tokenExpiryWarning ?? "Action needed"
                      : "System settings"
              }
            >
              <Bell className="h-4 w-4" />
              {unreadArrivals > 0 ? (
                <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-[#0b1933] px-1 font-mono text-[9px] font-bold leading-none text-[#f6f8fc] ring-2 ring-background dark:bg-[#f1f4f9] dark:text-[#071124]">
                  {unreadArrivals > 9 ? "9+" : unreadArrivals}
                </span>
              ) : (
                hasBellSignal && (
                  <span className="absolute right-2 top-2 flex h-2 w-2">
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[#0b1933] dark:bg-[#f4f6fb] opacity-80" />
                    <span className="relative inline-flex h-2 w-2 rounded-full bg-[#0b1933] dark:bg-[#f4f6fb] ring-2 ring-background" />
                  </span>
                )
              )}
            </Link>

            <div className="ml-0.5 flex items-center gap-2 rounded-full border border-border bg-white/80 dark:bg-white/[0.045] py-1 pl-1.5 pr-3.5 backdrop-blur-md">
              <div className="flex h-6 w-6 items-center justify-center rounded-full bg-[#0b1933] text-[#f6f8fc] dark:bg-[#f1f4f9] dark:text-[#071124] text-[10px] font-bold uppercase shadow-[0_0_12px_-2px_rgba(11,25,51,0.4)] dark:shadow-[0_0_12px_-2px_rgba(241,244,249,0.65)]">
                {me.isDevPreview ? "A" : roleLabel[0]}
              </div>
              <span className="hidden sm:inline text-xs font-medium capitalize text-foreground">
                {me.isDevPreview ? "Local Admin" : roleLabel}
              </span>
            </div>
          </div>
        </header>

        <main className="flex-1 px-4 py-6 md:px-7 md:py-7 lg:px-9 lg:py-8 content-in">
          <div className="mx-auto max-w-[1440px]">{children}</div>
        </main>
      </div>
    </div>
  );
}
