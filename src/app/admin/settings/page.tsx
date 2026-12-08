"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Ban,
  Check,
  Clock,
  Copy,
  Database,
  HardDrive,
  KeyRound,
  Loader2,
  Plus,
  PlugZap,
  Save,
  Send,
  ShieldCheck,
  Sparkles,
  Store,
  Trash2,
  Webhook,
} from "lucide-react";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { toast } from "sonner";
import { PageHeader } from "@/components/admin/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/primitives";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { apiJson } from "@/lib/api-client";
import { formatRelativeTime } from "@/lib/format";
import type {
  ApiKeyScope,
  PublicApiKeyRecord,
  PublicStudioSettings,
  SecretFieldName,
  StudioConfig,
  WebhookEventType,
} from "@/lib/settings.server";

interface SettingsApiResponse extends PublicStudioSettings {
  dbBackend: "supabase" | "local";
  mediaBackend: "s3" | "supabase-storage" | "local-disk";
  tokenExpiryWarning: string | null;
}

const ALL_API_SCOPES: ApiKeyScope[] = [
  "ingest:write",
  "ingest:read",
  "catalog:publish",
  "ai:process",
  "webhook:deqx",
  "cron:batch",
];

const ALL_WEBHOOK_EVENTS: Array<{ id: WebhookEventType; label: string }> = [
  { id: "ticket.queued", label: "ticket.queued" },
  { id: "ticket.imported", label: "ticket.imported" },
  { id: "ticket.ready_for_review", label: "ticket.ready_for_review" },
  { id: "ticket.error", label: "ticket.error" },
  { id: "ticket.published_live", label: "ticket.published_live" },
  { id: "ticket.published_draft", label: "ticket.published_draft" },
  { id: "ticket.rejected", label: "ticket.rejected" },
  { id: "batch.completed", label: "batch.completed" },
];

function SecretInputRow({
  id,
  label,
  hint,
  status,
  value,
  onChange,
  onClear,
  placeholder,
}: {
  id: string;
  label: string;
  hint?: string;
  status?: { configured: boolean; masked: string | null; source: "settings" | "env" | "none" };
  value: string;
  onChange: (v: string) => void;
  onClear: () => void;
  placeholder?: string;
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label htmlFor={id}>{label}</Label>
        <div className="flex items-center gap-1.5">
          {status?.configured ? (
            <Badge variant="success" className="text-[10px] font-mono">
              {status.source === "settings" ? "Saved (Encrypted)" : "From .env"} ·{" "}
              {status.masked}
            </Badge>
          ) : (
            <Badge variant="outline" className="text-[10px] text-muted-foreground">
              Not set
            </Badge>
          )}
          {status?.source === "settings" && (
            <button
              type="button"
              onClick={onClear}
              className="text-[10px] text-rose-600 dark:text-rose-400 hover:underline cursor-pointer"
            >
              Clear saved
            </button>
          )}
        </div>
      </div>
      <Input
        id={id}
        type="password"
        autoComplete="off"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={
          status?.configured
            ? "Leave blank to keep existing key, or paste new key to rotate…"
            : placeholder || "Paste secret key…"
        }
        className="font-mono text-xs"
      />
      {hint && <p className="text-[11px] text-muted-foreground">{hint}</p>}
    </div>
  );
}

function CopySnippet({ title, code }: { title: string; code: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="overflow-hidden rounded-[20px] border border-[#dce4f2]/20 bg-[#071124] text-[#f1f4f9] shadow-lg">
      <div className="flex items-center justify-between border-b border-white/[0.09] bg-white/[0.035] px-4 py-2.5 text-[11px]">
        <span className="font-medium text-[#f4f6fb]">{title}</span>
        <button
          type="button"
          onClick={async () => {
            await navigator.clipboard.writeText(code);
            setCopied(true);
            setTimeout(() => setCopied(false), 1800);
          }}
          className="inline-flex items-center gap-1 rounded-full border border-white/15 bg-white/[0.06] px-2.5 py-0.5 text-[10px] text-[#c5d2e8] transition hover:border-[#f1f4f9]/55 hover:text-white cursor-pointer"
        >
          {copied ? <Check className="h-3 w-3 text-[#f4f6fb]" /> : <Copy className="h-3 w-3" />}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className="overflow-x-auto p-3.5 font-mono text-[10.5px] leading-relaxed text-[#dce4f2]">
        {code}
      </pre>
    </div>
  );
}

function SettingsContent() {
  const qc = useQueryClient();
  const searchParams = useSearchParams();
  const initialTab = searchParams.get("tab") || "ai";
  const [activeTab, setActiveTab] = useState(initialTab);

  useEffect(() => {
    const t = searchParams.get("tab");
    if (t) setActiveTab(t);
  }, [searchParams]);

  const settingsQ = useQuery({
    queryKey: ["admin", "settings"],
    queryFn: () => apiJson<SettingsApiResponse>("/api/admin/settings"),
  });

  const keysQ = useQuery({
    queryKey: ["admin", "api-keys"],
    queryFn: () =>
      apiJson<{ keys: PublicApiKeyRecord[]; envFallbackConfigured: boolean }>(
        "/api/admin/api-keys",
      ),
  });

  const [cfg, setCfg] = useState<StudioConfig | null>(null);
  const [secretInputs, setSecretInputs] = useState<Record<SecretFieldName, string>>({
    geminiApiKey: "",
    deqxUserToken: "",
    deqxApiToken: "",
    s3AccessKeyId: "",
    s3SecretAccessKey: "",
    outboundWebhookSecret: "",
    cronSecret: "",
  });

  // Inbound API key generator
  const [newKeyName, setNewKeyName] = useState("");
  const [newKeyScopes, setNewKeyScopes] = useState<ApiKeyScope[]>([
    "ingest:write",
    "ingest:read",
  ]);
  const [justCreatedRawKey, setJustCreatedRawKey] = useState<string | null>(null);
  const [origin, setOrigin] = useState("http://localhost:3000");

  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  useEffect(() => {
    if (settingsQ.data?.config) {
      setCfg(structuredClone(settingsQ.data.config));
    }
  }, [settingsQ.data]);

  const saveMut = useMutation({
    mutationFn: (payload: {
      config?: Partial<StudioConfig>;
      secrets?: Partial<Record<SecretFieldName, string | null>>;
    }) =>
      apiJson<SettingsApiResponse>("/api/admin/settings", {
        method: "PATCH",
        json: payload,
      }),
    onSuccess: () => {
      toast.success("Settings saved & secrets encrypted.");
      setSecretInputs({
        geminiApiKey: "",
        deqxUserToken: "",
        deqxApiToken: "",
        s3AccessKeyId: "",
        s3SecretAccessKey: "",
        outboundWebhookSecret: "",
        cronSecret: "",
      });
      qc.invalidateQueries({ queryKey: ["admin", "settings"] });
      qc.invalidateQueries({ queryKey: ["ai-queue", "diagnostics"] });
      qc.invalidateQueries({ queryKey: ["auth", "whoami"] });
      qc.invalidateQueries({ queryKey: ["admin", "dashboard"] });
      qc.invalidateQueries({ queryKey: ["admin", "automations"] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const testMut = useMutation({
    mutationFn: (payload: { target: "gemini" | "deqx" | "s3" | "webhook"; urlOverride?: string }) =>
      apiJson<{ ok: boolean; message: string }>("/api/admin/settings/test", {
        method: "POST",
        json: payload,
      }),
    onSuccess: (res) => {
      if (res.ok) toast.success(res.message);
      else toast.error(res.message);
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const createKeyMut = useMutation({
    mutationFn: () =>
      apiJson<{ record: PublicApiKeyRecord; rawKey: string }>("/api/admin/api-keys", {
        method: "POST",
        json: { name: newKeyName.trim(), scopes: newKeyScopes },
      }),
    onSuccess: ({ rawKey }) => {
      setJustCreatedRawKey(rawKey);
      setNewKeyName("");
      toast.success("API key created. Copy it now — it will only be shown once.");
      qc.invalidateQueries({ queryKey: ["admin", "api-keys"] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const revokeKeyMut = useMutation({
    mutationFn: (id: string) =>
      apiJson(`/api/admin/api-keys/${encodeURIComponent(id)}`, { method: "PATCH" }),
    onSuccess: () => {
      toast.info("API key revoked.");
      qc.invalidateQueries({ queryKey: ["admin", "api-keys"] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const deleteKeyMut = useMutation({
    mutationFn: (id: string) =>
      apiJson(`/api/admin/api-keys/${encodeURIComponent(id)}`, { method: "DELETE" }),
    onSuccess: () => {
      toast.success("API key deleted.");
      qc.invalidateQueries({ queryKey: ["admin", "api-keys"] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  if (settingsQ.isLoading || !cfg) {
    return (
      <div className="flex items-center justify-center gap-2 py-20 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" />
        Loading API Keys &amp; Settings…
      </div>
    );
  }

  const data = settingsQ.data!;
  const patchCfg = (p: Partial<StudioConfig>) => setCfg({ ...cfg, ...p });

  const clearSecret = (field: SecretFieldName) => {
    if (!window.confirm("Remove the saved encrypted value for this secret?")) return;
    saveMut.mutate({ secrets: { [field]: null } });
  };

  const toggleWebhookEvent = (ev: WebhookEventType) => {
    const exists = cfg.outboundWebhookEvents.includes(ev);
    patchCfg({
      outboundWebhookEvents: exists
        ? cfg.outboundWebhookEvents.filter((x) => x !== ev)
        : [...cfg.outboundWebhookEvents, ev],
    });
  };

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Security · AES-256-GCM Encrypted"
        title="API Keys & Settings"
        description="Configure Gemini AI keys, DEQX credentials, inbound/outbound webhooks, S3/R2 storage, and StepNStyle brand identity."
        actions={
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <Badge variant="outline" className="gap-1.5 py-1">
              <Database className="h-3 w-3 text-muted-foreground" />
              {data.dbBackend === "supabase" ? "Supabase Postgres" : "Local JSON"}
            </Badge>
            <Badge variant="outline" className="gap-1.5 py-1">
              <HardDrive className="h-3 w-3 text-muted-foreground" />
              {data.mediaBackend === "s3"
                ? "AWS S3 / R2"
                : data.mediaBackend === "supabase-storage"
                  ? "Supabase Bucket"
                  : "Local Disk"}
            </Badge>
            <Badge variant={data.encryptionKeyFromEnv ? "mint" : "secondary"} className="gap-1.5 py-1">
              <ShieldCheck className="h-3 w-3" />
              AES-256-GCM ({data.encryptionKeyFromEnv ? "ENV" : "Local"})
            </Badge>
          </div>
        }
      />

      {data.tokenExpiryWarning && (
        <div className="bento-banner-amber flex items-center gap-2.5 rounded-2xl px-4 py-3 text-xs">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#0b1933]/10 text-[#0b1933] dark:bg-[#f4f6fb]/14 dark:text-[#f4f6fb]">
            <Clock className="h-3.5 w-3.5" />
          </span>
          <span>{data.tokenExpiryWarning}</span>
        </div>
      )}

      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList>
          <TabsTrigger value="ai">
            <Sparkles className="h-3.5 w-3.5" /> AI &amp; Gemini
          </TabsTrigger>
          <TabsTrigger value="deqx">
            <PlugZap className="h-3.5 w-3.5" /> DEQX API
          </TabsTrigger>
          <TabsTrigger value="webhooks">
            <Webhook className="h-3.5 w-3.5" /> Webhooks &amp; API Keys
          </TabsTrigger>
          <TabsTrigger value="storage">
            <HardDrive className="h-3.5 w-3.5" /> Storage &amp; S3
          </TabsTrigger>
          <TabsTrigger value="brand">
            <Store className="h-3.5 w-3.5" /> Brand &amp; Queue
          </TabsTrigger>
        </TabsList>

        {/* TAB 1: AI & GEMINI */}
        <TabsContent value="ai">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              saveMut.mutate({
                config: {
                  aiProvider: cfg.aiProvider,
                  geminiImageModel: cfg.geminiImageModel,
                  geminiImageModelPro: cfg.geminiImageModelPro,
                  geminiValidatorModel: cfg.geminiValidatorModel,
                  aiSkipValidation: cfg.aiSkipValidation,
                },
                ...(secretInputs.geminiApiKey.trim()
                  ? { secrets: { geminiApiKey: secretInputs.geminiApiKey.trim() } }
                  : {}),
              });
            }}
            className="bento-glass rounded-[26px] p-6 md:p-7 space-y-5 max-w-3xl"
          >
            <div className="space-y-1.5">
              <Label htmlFor="ai-provider">Active AI Provider</Label>
              <Select
                value={cfg.aiProvider}
                onValueChange={(v) => patchCfg({ aiProvider: v as "gemini" | "mock" })}
              >
                <SelectTrigger id="ai-provider">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="gemini">Google Gemini (Live Photorealistic)</SelectItem>
                  <SelectItem value="mock">
                    Mock Studio Provider (Zero-Cost Local Testing)
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>

            <SecretInputRow
              id="gemini-key"
              label="GEMINI_API_KEY"
              status={data.secrets.geminiApiKey}
              value={secretInputs.geminiApiKey}
              onChange={(v) => setSecretInputs((p) => ({ ...p, geminiApiKey: v }))}
              onClear={() => clearSecret("geminiApiKey")}
              placeholder="AIzaSy..."
              hint="Google AI Studio / Gemini Developer API key used for image generation, Vision QA, and product draft copy."
            />

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="m-flash">Flash Image Model</Label>
                <Input
                  id="m-flash"
                  value={cfg.geminiImageModel}
                  onChange={(e) => patchCfg({ geminiImageModel: e.target.value })}
                  className="font-mono text-xs"
                />
                <p className="text-[10px] text-muted-foreground">Kurtis, shirts, dhotis</p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="m-pro">Pro Image Model</Label>
                <Input
                  id="m-pro"
                  value={cfg.geminiImageModelPro}
                  onChange={(e) => patchCfg({ geminiImageModelPro: e.target.value })}
                  className="font-mono text-xs"
                />
                <p className="text-[10px] text-muted-foreground">Sarees &amp; formal suits</p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="m-val">QA &amp; Copy Model</Label>
                <Input
                  id="m-val"
                  value={cfg.geminiValidatorModel}
                  onChange={(e) => patchCfg({ geminiValidatorModel: e.target.value })}
                  className="font-mono text-xs"
                />
                <p className="text-[10px] text-muted-foreground">7-check QA + draft JSON</p>
              </div>
            </div>

            <div className="flex items-center justify-between gap-3 rounded-xl border border-border/60 bg-muted/25 px-4 py-3">
              <div>
                <p className="text-xs font-medium">Skip Gemini Vision QA step</p>
                <p className="text-[11px] text-muted-foreground">
                  Only runs fast binary/resolution check (faster generation, lower token usage).
                </p>
              </div>
              <Switch
                checked={cfg.aiSkipValidation}
                onCheckedChange={(v) => patchCfg({ aiSkipValidation: v })}
              />
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-border/50">
              <Button
                variant="outline"
                size="sm"
                disabled={testMut.isPending}
                onClick={() => testMut.mutate({ target: "gemini" })}
                className="gap-1.5"
              >
                {testMut.isPending ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <PlugZap className="h-3.5 w-3.5" />
                )}
                Test Gemini Key
              </Button>
              <Button type="submit" size="sm" disabled={saveMut.isPending} className="gap-1.5">
                {saveMut.isPending ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Save className="h-3.5 w-3.5" />
                )}
                Save AI Settings
              </Button>
            </div>
          </form>
        </TabsContent>

        {/* TAB 2: DEQX API */}
        <TabsContent value="deqx">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const secrets: Partial<Record<SecretFieldName, string>> = {};
              if (secretInputs.deqxUserToken.trim()) {
                secrets.deqxUserToken = secretInputs.deqxUserToken.trim();
              }
              if (secretInputs.deqxApiToken.trim()) {
                secrets.deqxApiToken = secretInputs.deqxApiToken.trim();
              }
              saveMut.mutate({
                config: {
                  deqxApiBaseUrl: cfg.deqxApiBaseUrl,
                  deqxWorkspaceId: cfg.deqxWorkspaceId,
                  deqxAuthHeader: cfg.deqxAuthHeader,
                  autoPostDeqxNote: cfg.autoPostDeqxNote,
                },
                ...(Object.keys(secrets).length ? { secrets } : {}),
              });
            }}
            className="bento-glass rounded-[26px] p-6 md:p-7 space-y-5 max-w-3xl"
          >
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div className="space-y-1.5">
                <Label htmlFor="deqx-base">DEQX API Base URL</Label>
                <Input
                  id="deqx-base"
                  value={cfg.deqxApiBaseUrl}
                  onChange={(e) => patchCfg({ deqxApiBaseUrl: e.target.value })}
                  className="font-mono text-xs"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="deqx-ws">Workspace ID (UUID or prefix)</Label>
                <Input
                  id="deqx-ws"
                  value={cfg.deqxWorkspaceId}
                  onChange={(e) => patchCfg({ deqxWorkspaceId: e.target.value })}
                  placeholder="06be39b8-d13a-..."
                  className="font-mono text-xs"
                />
              </div>
            </div>

            <SecretInputRow
              id="deqx-user-token"
              label="DEQX_USER_TOKEN (Recommended — Long-Lived JWT)"
              status={data.secrets.deqxUserToken}
              value={secretInputs.deqxUserToken}
              onChange={(v) => setSecretInputs((p) => ({ ...p, deqxUserToken: v }))}
              onClear={() => clearSecret("deqxUserToken")}
              placeholder="eyJhbGciOi..."
              hint="Mint a long-lived JWT via POST /api/v1/auth/login-long-lived. Expiry is monitored automatically."
            />

            <SecretInputRow
              id="deqx-api-token"
              label="DEQX_API_TOKEN (Optional fallback API key)"
              status={data.secrets.deqxApiToken}
              value={secretInputs.deqxApiToken}
              onChange={(v) => setSecretInputs((p) => ({ ...p, deqxApiToken: v }))}
              onClear={() => clearSecret("deqxApiToken")}
              placeholder="deqx_..."
            />

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 items-center">
              <div className="space-y-1.5">
                <Label htmlFor="deqx-hdr">Fallback Auth Header Mode</Label>
                <Input
                  id="deqx-hdr"
                  value={cfg.deqxAuthHeader}
                  onChange={(e) => patchCfg({ deqxAuthHeader: e.target.value })}
                  className="font-mono text-xs"
                />
              </div>
              <div className="flex items-center justify-between gap-2 rounded-xl border border-border/60 bg-muted/25 px-3.5 py-2.5 mt-4">
                <div>
                  <p className="text-xs font-medium">Auto internal dedupe note</p>
                  <p className="text-[10px] text-muted-foreground">
                    Never mutates DEQX ticket status
                  </p>
                </div>
                <Switch
                  checked={cfg.autoPostDeqxNote}
                  onCheckedChange={(v) => patchCfg({ autoPostDeqxNote: v })}
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-border/50">
              <Button
                variant="outline"
                size="sm"
                disabled={testMut.isPending}
                onClick={() => testMut.mutate({ target: "deqx" })}
                className="gap-1.5"
              >
                {testMut.isPending ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <PlugZap className="h-3.5 w-3.5" />
                )}
                Test DEQX Connection
              </Button>
              <Button type="submit" size="sm" disabled={saveMut.isPending} className="gap-1.5">
                <Save className="h-3.5 w-3.5" />
                Save DEQX Settings
              </Button>
            </div>
          </form>
        </TabsContent>

        {/* TAB 3: WEBHOOKS & INBOUND API KEYS */}
        <TabsContent value="webhooks" className="space-y-5">
          {/* Inbound API Keys */}
          <section className="bento-glass rounded-[26px] p-6 md:p-7 space-y-4">
            <div>
              <h2 className="font-display text-sm font-bold flex items-center gap-1.5">
                <KeyRound className="h-4 w-4" />
                Inbound Webhook &amp; Automation API Keys
              </h2>
              <p className="text-xs text-muted-foreground mt-0.5">
                Generate scoped Bearer tokens (stored as SHA-256 hashes) for external webhooks,
                n8n/Zapier flows, and twice-daily cron callers.
              </p>
            </div>

            {justCreatedRawKey && (
              <div
                role="status"
                className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-4 space-y-2"
              >
                <p className="text-xs font-semibold text-emerald-800 dark:text-emerald-200">
                  Copy your new API key now — for security it will never be displayed again:
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <code className="flex-1 rounded-lg bg-background/90 px-3 py-2 font-mono text-xs border border-border select-all">
                    {justCreatedRawKey}
                  </code>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={async () => {
                      await navigator.clipboard.writeText(justCreatedRawKey);
                      toast.success("Copied to clipboard!");
                    }}
                    className="gap-1"
                  >
                    <Copy className="h-3.5 w-3.5" /> Copy
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setJustCreatedRawKey(null)}
                  >
                    Dismiss
                  </Button>
                </div>
              </div>
            )}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!newKeyName.trim()) return;
                createKeyMut.mutate();
              }}
              className="flex flex-wrap items-end gap-3 rounded-xl border border-border/60 bg-muted/25 p-3.5"
            >
              <div className="flex-1 min-w-[200px] space-y-1">
                <Label htmlFor="new-api-key-name">Key Label</Label>
                <Input
                  id="new-api-key-name"
                  value={newKeyName}
                  onChange={(e) => setNewKeyName(e.target.value)}
                  placeholder="e.g. DEQX Production Webhook / n8n Cron"
                  className="h-8.5 text-xs"
                />
              </div>
              <div className="flex flex-wrap items-center gap-3 pb-1">
                {ALL_API_SCOPES.map((sc) => (
                  <label key={sc} className="inline-flex items-center gap-1.5 text-[11px] font-mono cursor-pointer">
                    <Checkbox
                      checked={newKeyScopes.includes(sc)}
                      onCheckedChange={(checked) =>
                        setNewKeyScopes((prev) =>
                          checked ? Array.from(new Set([...prev, sc])) : prev.filter((x) => x !== sc),
                        )
                      }
                    />
                    {sc}
                  </label>
                ))}
              </div>
              <Button
                type="submit"
                size="sm"
                className="h-8.5 gap-1.5"
                disabled={createKeyMut.isPending || !newKeyName.trim() || newKeyScopes.length === 0}
              >
                <Plus className="h-3.5 w-3.5" />
                Generate Key
              </Button>
            </form>

            <p className="text-[11px] text-muted-foreground">
              Recommended for DEQX server-to-server push:{" "}
              <code className="font-mono text-foreground">ingest:write</code> +{" "}
              <code className="font-mono text-foreground">ingest:read</code>. Add{" "}
              <code className="font-mono text-foreground">catalog:publish</code> only if DEQX is allowed to request{" "}
              <code className="font-mono text-foreground">autoPublish</code> (<code className="font-mono">draft</code> / <code className="font-mono">live_if_qa_passed</code>).
              Never embed <code className="font-mono">sst_live_*</code> keys inside client-side browser or mobile apps.
            </p>

            {/* Key Table */}
            <div className="overflow-x-auto rounded-xl border border-border/60">
              <table className="w-full text-xs">
                <thead className="bg-muted/35 text-[10px] uppercase tracking-wider text-muted-foreground border-b border-border/50">
                  <tr>
                    <th className="px-3.5 py-2.5 text-left">Label</th>
                    <th className="px-3.5 py-2.5 text-left">Prefix</th>
                    <th className="px-3.5 py-2.5 text-left">Scopes</th>
                    <th className="px-3.5 py-2.5 text-left">Last Used</th>
                    <th className="px-3.5 py-2.5 text-left">Status</th>
                    <th className="px-3.5 py-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/50">
                  {(keysQ.data?.keys ?? []).map((k) => (
                    <tr key={k.id}>
                      <td className="px-3.5 py-2.5 font-medium">{k.name}</td>
                      <td className="px-3.5 py-2.5 font-mono text-[11px] text-muted-foreground">
                        {k.keyPrefix}••••
                      </td>
                      <td className="px-3.5 py-2.5">
                        <div className="flex flex-wrap gap-1">
                          {k.scopes.map((s) => (
                            <Badge key={s} variant="outline" className="font-mono text-[9.5px]">
                              {s}
                            </Badge>
                          ))}
                        </div>
                      </td>
                      <td className="px-3.5 py-2.5 text-muted-foreground">
                        {formatRelativeTime(k.lastUsedAt)}
                      </td>
                      <td className="px-3.5 py-2.5">
                        <Badge variant={k.isActive ? "success" : "secondary"} className="text-[10px]">
                          {k.isActive ? "Active" : "Revoked"}
                        </Badge>
                      </td>
                      <td className="px-3.5 py-2.5 text-right">
                        <div className="inline-flex items-center gap-1">
                          {k.isActive && (
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-7 w-7 text-muted-foreground hover:text-amber-600"
                              title="Revoke key"
                              onClick={() => revokeKeyMut.mutate(k.id)}
                            >
                              <Ban className="h-3.5 w-3.5" />
                            </Button>
                          )}
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7 text-muted-foreground hover:text-destructive"
                            title="Delete key"
                            onClick={() => deleteKeyMut.mutate(k.id)}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                  {(keysQ.data?.keys ?? []).length === 0 && (
                    <tr>
                      <td colSpan={6} className="px-4 py-6 text-center text-muted-foreground">
                        No generated inbound keys yet.
                        {keysQ.data?.envFallbackConfigured && (
                          <span className="ml-1 text-emerald-700 dark:text-emerald-300">
                            (Env fallback AI_INGESTION_API_KEY is active.)
                          </span>
                        )}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {/* Cron Secret */}
            <div className="pt-2 border-t border-border/50 space-y-3 max-w-xl">
              <SecretInputRow
                id="cron-secret"
                label="CRON_SECRET (Optional — for /api/cron/ingest-sweep or Fallback Batch)"
                status={data.secrets.cronSecret}
                value={secretInputs.cronSecret}
                onChange={(v) => setSecretInputs((p) => ({ ...p, cronSecret: v }))}
                onClear={() => clearSecret("cronSecret")}
                placeholder="cron_sec_..."
              />
              {secretInputs.cronSecret.trim() && (
                <Button
                  size="sm"
                  onClick={() =>
                    saveMut.mutate({ secrets: { cronSecret: secretInputs.cronSecret.trim() } })
                  }
                >
                  Save CRON_SECRET
                </Button>
              )}
            </div>

            {/* 3-Step Real-Time DEQX Push API Snippets */}
            <div className="space-y-2.5 pt-3 border-t border-border/50">
              <div>
                <h3 className="font-display text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  3-Step Real-Time DEQX Push API (Returns 202 Accepted → Auto-Starts AI)
                </h3>
                <p className="text-[11px] text-muted-foreground">
                  Supports Mode A presigned uploads (&gt;4.5 MB safe), Mode B single-call multipart, and Mode C auto-mirrored HTTPS URLs. Include an <code className="font-mono">Idempotency-Key</code> header to prevent duplicate Gemini runs.
                </p>
              </div>
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                <CopySnippet
                  title="Mode A — Step 1a: Presign Direct PUT URLs (>4.5 MB)"
                  code={`curl -X POST ${origin}/api/v1/ingest/presign \\
  -H "Authorization: Bearer YOUR_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "ticketId": "TKT-369470B7",
    "files": [
      { "fileName": "front.jpg", "contentType": "image/jpeg" },
      { "fileName": "border.jpg", "contentType": "image/jpeg" }
    ]
  }'
# Then PUT raw JPEG/PNG/WebP bytes to each uploadUrl, then commit storageKeys below:`}
                />
                <CopySnippet
                  title="Mode A — Step 1b: Commit Ticket & Auto-Start AI (202)"
                  code={`curl -X POST ${origin}/api/v1/ingest/tickets \\
  -H "Authorization: Bearer YOUR_API_KEY" \\
  -H "Idempotency-Key: deqx-tkt-369470b7-v1" \\
  -H "Content-Type: application/json" \\
  -d '{
    "ticketId": "TKT-369470B7",
    "title": "Tissue Set Saree",
    "productCategory": "Set Saree",
    "price": 2499,
    "quantity": 2,
    "storageKeys": ["uploads/ingest-TKT-369470B7/raw1.jpg"],
    "autoPublish": "none"
  }'`}
                />
                <CopySnippet
                  title="Mode B — Direct Single-Call Multipart (≤4.5 MB on Vercel)"
                  code={`curl -X POST ${origin}/api/v1/ingest/tickets \\
  -H "Authorization: Bearer YOUR_API_KEY" \\
  -H "Idempotency-Key: deqx-tkt-369470b8-v1" \\
  -F "files=@./front.jpg" \\
  -F "files=@./detail.jpg" \\
  -F 'payload={"ticketId":"TKT-369470B8","title":"Kasavu Saree","productCategory":"Set Saree","price":2999,"quantity":1}'`}
                />
                <CopySnippet
                  title="Mode C — DEQX Workflow Push · Poll · Retry · Pull v2.0"
                  code={`curl -X POST "${origin}/api/v1/ingest/tickets" \\
  -H "Authorization: Bearer sst_live_YOUR_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "title": "{{ nodes.product_name.text }}",
    "description": "{{ nodes.text_description.text }}",
    "price": "{{ nodes.price.text }}",
    "quantity": "{{ nodes.quantity.text }}",
    "audioUrl": "{{ nodes.audio_description.url }}",
    "rawImageUrls": [
      "{{ nodes.cover_image.url }}",
      "{{ nodes.image_2.url }}",
      "{{ nodes.image_3.url }}",
      "{{ nodes.image_4.url }}"
    ]
  }'

# Poll progress / Retry / Step 3 pull v2.0 product:
curl "${origin}/api/v1/ingest/tickets/TICKET_ID" -H "Authorization: Bearer sst_live_YOUR_API_KEY"
curl -X POST "${origin}/api/v1/ingest/tickets/TICKET_ID/retry" -H "Authorization: Bearer sst_live_YOUR_API_KEY"
curl "${origin}/api/v1/ingest/products/TICKET_ID" -H "Authorization: Bearer sst_live_YOUR_API_KEY"`}
                />
              </div>
            </div>
          </section>

          {/* Push Ingest & Async AI Worker Settings */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              saveMut.mutate({
                config: {
                  ingestAutoMirrorUrls: cfg.ingestAutoMirrorUrls,
                  ingestMaxConcurrency: cfg.ingestMaxConcurrency,
                  ingestStaleTimeoutMinutes: cfg.ingestStaleTimeoutMinutes,
                  ingestAutoPublishMinQaScore: cfg.ingestAutoPublishMinQaScore,
                },
              });
            }}
            className="bento-glass rounded-[26px] p-6 md:p-7 space-y-4 max-w-3xl"
          >
            <div>
              <h2 className="font-display text-sm font-bold">
                Real-Time Push Worker Settings
              </h2>
              <p className="text-xs text-muted-foreground">
                Controls automatic Step 2 AI processing when files arrive at{" "}
                <code className="font-mono text-[10px]">POST /api/v1/ingest/tickets</code>.
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
              <div className="space-y-1.5">
                <Label htmlFor="ingest-concurrency">Max Concurrent Jobs (1–6)</Label>
                <Input
                  id="ingest-concurrency"
                  type="number"
                  min={1}
                  max={6}
                  value={cfg.ingestMaxConcurrency ?? 2}
                  onChange={(e) =>
                    patchCfg({
                      ingestMaxConcurrency: Math.max(
                        1,
                        Math.min(6, Number(e.target.value) || 2),
                      ),
                    })
                  }
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="ingest-stale">Stale Heartbeat (min)</Label>
                <Input
                  id="ingest-stale"
                  type="number"
                  min={2}
                  max={60}
                  value={cfg.ingestStaleTimeoutMinutes ?? 5}
                  onChange={(e) =>
                    patchCfg({
                      ingestStaleTimeoutMinutes: Math.max(
                        2,
                        Math.min(60, Number(e.target.value) || 5),
                      ),
                    })
                  }
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="ingest-qa-min">Auto-Publish Min QA (50–100)</Label>
                <Input
                  id="ingest-qa-min"
                  type="number"
                  min={50}
                  max={100}
                  value={cfg.ingestAutoPublishMinQaScore ?? 80}
                  onChange={(e) =>
                    patchCfg({
                      ingestAutoPublishMinQaScore: Math.max(
                        50,
                        Math.min(100, Number(e.target.value) || 80),
                      ),
                    })
                  }
                />
              </div>
            </div>
            <label className="flex items-center justify-between gap-3 rounded-xl border border-border/60 bg-muted/20 px-3.5 py-2.5 text-xs cursor-pointer">
              <div>
                <p className="font-medium text-foreground">
                  Auto-mirror Mode C remote HTTPS image URLs
                </p>
                <p className="text-[11px] text-muted-foreground">
                  Downloads and pins external DEQX CDN images into ShiftStudio storage on ingest so temporary signed links never expire mid-generation.
                </p>
              </div>
              <Switch
                checked={cfg.ingestAutoMirrorUrls !== false}
                onCheckedChange={(v) => patchCfg({ ingestAutoMirrorUrls: v })}
              />
            </label>
            <div className="flex justify-end pt-1">
              <Button type="submit" size="sm" disabled={saveMut.isPending} className="gap-1.5">
                <Save className="h-3.5 w-3.5" />
                Save Worker Settings
              </Button>
            </div>
          </form>

          {/* Outbound Webhook */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              saveMut.mutate({
                config: {
                  outboundWebhookEnabled: cfg.outboundWebhookEnabled,
                  outboundWebhookUrl: cfg.outboundWebhookUrl,
                  outboundWebhookEvents: cfg.outboundWebhookEvents,
                },
                ...(secretInputs.outboundWebhookSecret.trim()
                  ? {
                      secrets: {
                        outboundWebhookSecret: secretInputs.outboundWebhookSecret.trim(),
                      },
                    }
                  : {}),
              });
            }}
            className="bento-glass rounded-[26px] p-6 md:p-7 space-y-4 max-w-3xl"
          >
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="font-display text-sm font-bold">
                  Outbound Event Webhook (v2.0 ShiftNStyle Schema)
                </h2>
                <p className="text-xs text-muted-foreground">
                  Push signed JSON payloads (<code className="font-mono text-[10px]">X-ShiftStudio-Signature: sha256=...</code>)
                  to ShiftNStyle or n8n. <code className="font-mono text-[10px]">ticket.published_live</code> /{" "}
                  <code className="font-mono text-[10px]">_draft</code> include the full <code className="font-mono text-[10px]">product</code> object (variants, images with alt, options, SEO, FAQs).
                </p>
              </div>
              <Switch
                checked={cfg.outboundWebhookEnabled}
                onCheckedChange={(v) => patchCfg({ outboundWebhookEnabled: v })}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="out-wh-url">Target Webhook URL (HTTPS)</Label>
              <Input
                id="out-wh-url"
                type="url"
                value={cfg.outboundWebhookUrl}
                onChange={(e) => patchCfg({ outboundWebhookUrl: e.target.value })}
                placeholder="https://your-storefront.com/api/webhooks/shiftstudio"
                className="font-mono text-xs"
              />
            </div>

            <SecretInputRow
              id="out-wh-secret"
              label="HMAC-SHA256 Signing Secret (optional)"
              status={data.secrets.outboundWebhookSecret}
              value={secretInputs.outboundWebhookSecret}
              onChange={(v) => setSecretInputs((p) => ({ ...p, outboundWebhookSecret: v }))}
              onClear={() => clearSecret("outboundWebhookSecret")}
              placeholder="whsec_..."
            />

            <fieldset className="space-y-2">
              <legend className="text-xs font-medium">Subscribed Events</legend>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {ALL_WEBHOOK_EVENTS.map((ev) => (
                  <label
                    key={ev.id}
                    className="flex items-center gap-2 rounded-lg border border-border/60 bg-muted/20 px-2.5 py-2 text-[11px] font-mono cursor-pointer"
                  >
                    <Checkbox
                      checked={cfg.outboundWebhookEvents.includes(ev.id)}
                      onCheckedChange={() => toggleWebhookEvent(ev.id)}
                    />
                    <span className="truncate">{ev.label}</span>
                  </label>
                ))}
              </div>
            </fieldset>

            <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-border/50">
              <Button
                variant="outline"
                size="sm"
                disabled={testMut.isPending || !cfg.outboundWebhookUrl.trim()}
                onClick={() =>
                  testMut.mutate({
                    target: "webhook",
                    urlOverride: cfg.outboundWebhookUrl.trim(),
                  })
                }
                className="gap-1.5"
              >
                <Send className="h-3.5 w-3.5" />
                Send Test Ping
              </Button>
              <Button type="submit" size="sm" disabled={saveMut.isPending} className="gap-1.5">
                <Save className="h-3.5 w-3.5" />
                Save Webhook Settings
              </Button>
            </div>
          </form>
        </TabsContent>

        {/* TAB 4: STORAGE & S3 */}
        <TabsContent value="storage">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const secrets: Partial<Record<SecretFieldName, string>> = {};
              if (secretInputs.s3AccessKeyId.trim()) {
                secrets.s3AccessKeyId = secretInputs.s3AccessKeyId.trim();
              }
              if (secretInputs.s3SecretAccessKey.trim()) {
                secrets.s3SecretAccessKey = secretInputs.s3SecretAccessKey.trim();
              }
              saveMut.mutate({
                config: {
                  s3Bucket: cfg.s3Bucket,
                  s3Region: cfg.s3Region,
                  s3Endpoint: cfg.s3Endpoint,
                  cdnBaseUrl: cfg.cdnBaseUrl,
                  supabaseStorageBucket: cfg.supabaseStorageBucket,
                },
                ...(Object.keys(secrets).length ? { secrets } : {}),
              });
            }}
            className="bento-glass rounded-[26px] p-6 md:p-7 space-y-5 max-w-3xl"
          >
            <p className="text-xs text-muted-foreground">
              Media routes automatically in priority order:{" "}
              <strong className="text-foreground">Direct AWS S3 / Cloudflare R2</strong> →{" "}
              <strong className="text-foreground">Supabase Storage bucket</strong> →{" "}
              <strong className="text-foreground">Local Disk (.data/media)</strong>.
            </p>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div className="space-y-1.5">
                <Label htmlFor="s3-bucket">S3 / R2 Bucket Name</Label>
                <Input
                  id="s3-bucket"
                  value={cfg.s3Bucket}
                  onChange={(e) => patchCfg({ s3Bucket: e.target.value })}
                  placeholder="stepnstyle-media"
                  className="font-mono text-xs"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="s3-region">AWS Region (or &quot;auto&quot; for R2)</Label>
                <Input
                  id="s3-region"
                  value={cfg.s3Region}
                  onChange={(e) => patchCfg({ s3Region: e.target.value })}
                  placeholder="ap-south-1"
                  className="font-mono text-xs"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="s3-endpoint">Custom Endpoint (Cloudflare R2 / MinIO)</Label>
                <Input
                  id="s3-endpoint"
                  value={cfg.s3Endpoint}
                  onChange={(e) => patchCfg({ s3Endpoint: e.target.value })}
                  placeholder="https://<account>.r2.cloudflarestorage.com"
                  className="font-mono text-xs"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="cdn-base">Public CDN / CloudFront Base URL</Label>
                <Input
                  id="cdn-base"
                  value={cfg.cdnBaseUrl}
                  onChange={(e) => patchCfg({ cdnBaseUrl: e.target.value })}
                  placeholder="https://img.example.com"
                  className="font-mono text-xs"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <SecretInputRow
                id="s3-ak"
                label="S3_ACCESS_KEY_ID"
                status={data.secrets.s3AccessKeyId}
                value={secretInputs.s3AccessKeyId}
                onChange={(v) => setSecretInputs((p) => ({ ...p, s3AccessKeyId: v }))}
                onClear={() => clearSecret("s3AccessKeyId")}
                placeholder="AKIA..."
              />
              <SecretInputRow
                id="s3-sk"
                label="S3_SECRET_ACCESS_KEY"
                status={data.secrets.s3SecretAccessKey}
                value={secretInputs.s3SecretAccessKey}
                onChange={(v) => setSecretInputs((p) => ({ ...p, s3SecretAccessKey: v }))}
                onClear={() => clearSecret("s3SecretAccessKey")}
                placeholder="••••••••"
              />
            </div>

            <div className="space-y-1.5 max-w-xs">
              <Label htmlFor="sb-bucket">Supabase Fallback Bucket</Label>
              <Input
                id="sb-bucket"
                value={cfg.supabaseStorageBucket}
                onChange={(e) => patchCfg({ supabaseStorageBucket: e.target.value })}
                className="font-mono text-xs"
              />
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-border/50">
              <Button
                variant="outline"
                size="sm"
                disabled={testMut.isPending}
                onClick={() => testMut.mutate({ target: "s3" })}
                className="gap-1.5"
              >
                <PlugZap className="h-3.5 w-3.5" />
                Test S3 Bucket
              </Button>
              <Button type="submit" size="sm" disabled={saveMut.isPending} className="gap-1.5">
                <Save className="h-3.5 w-3.5" />
                Save Storage Settings
              </Button>
            </div>
          </form>
        </TabsContent>

        {/* TAB 5: BRAND & QUEUE */}
        <TabsContent value="brand">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              saveMut.mutate({
                config: {
                  appName: cfg.appName,
                  storeName: cfg.storeName,
                  brandName: cfg.brandName,
                  storefrontUrl: cfg.storefrontUrl,
                  skuPrefix: cfg.skuPrefix,
                  dedupeMarker: cfg.dedupeMarker,
                  defaultCurrency: cfg.defaultCurrency,
                },
              });
            }}
            className="bento-glass rounded-[26px] p-6 md:p-7 space-y-5 max-w-3xl"
          >
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div className="space-y-1.5">
                <Label htmlFor="b-app">Console Name</Label>
                <Input
                  id="b-app"
                  value={cfg.appName}
                  onChange={(e) => patchCfg({ appName: e.target.value })}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="b-store">Queue / Store Label</Label>
                <Input
                  id="b-store"
                  value={cfg.storeName}
                  onChange={(e) => patchCfg({ storeName: e.target.value })}
                  placeholder="StepNStyle"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="b-brand">Default Product Brand (AI Copy)</Label>
                <Input
                  id="b-brand"
                  value={cfg.brandName}
                  onChange={(e) => patchCfg({ brandName: e.target.value })}
                  placeholder="StepNStyle"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="b-url">Target Storefront URL</Label>
                <Input
                  id="b-url"
                  value={cfg.storefrontUrl}
                  onChange={(e) => patchCfg({ storefrontUrl: e.target.value })}
                  placeholder="https://shiftnstyle.com"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="b-sku">Deterministic SKU Prefix</Label>
                <Input
                  id="b-sku"
                  value={cfg.skuPrefix}
                  onChange={(e) =>
                    patchCfg({
                      skuPrefix: e.target.value.replace(/[^A-Za-z0-9]/g, "").toUpperCase(),
                    })
                  }
                  className="font-mono text-xs"
                />
                <p className="text-[10px] text-muted-foreground">
                  Example: {cfg.skuPrefix || "SNS"}-369470B7-40
                </p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="b-marker">DEQX Internal Dedupe Marker</Label>
                <Input
                  id="b-marker"
                  value={cfg.dedupeMarker}
                  onChange={(e) => patchCfg({ dedupeMarker: e.target.value })}
                  className="font-mono text-xs"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="b-cur">Default Currency</Label>
                <Input
                  id="b-cur"
                  value={cfg.defaultCurrency}
                  onChange={(e) => patchCfg({ defaultCurrency: e.target.value.toUpperCase() })}
                  className="font-mono text-xs"
                />
              </div>
            </div>

            <div className="flex justify-end pt-2 border-t border-border/50">
              <Button type="submit" size="sm" disabled={saveMut.isPending} className="gap-1.5">
                <Save className="h-3.5 w-3.5" />
                Save Brand Profile
              </Button>
            </div>
          </form>
        </TabsContent>
      </Tabs>
    </div>
  );
}

export default function SettingsPage() {
  return (
    <Suspense
      fallback={
        <div className="py-16 text-center text-sm text-muted-foreground">
          Loading API Keys &amp; Settings…
        </div>
      }
    >
      <SettingsContent />
    </Suspense>
  );
}
