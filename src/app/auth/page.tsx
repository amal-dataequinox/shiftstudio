"use client";

import { ArrowRight, Loader2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  getSupabaseBrowserClient,
  isSupabaseBrowserConfigured,
} from "@/lib/supabase/client";

export default function AuthPage() {
  const router = useRouter();
  const [mode, setMode] = useState<"signin" | "signup" | "forgot">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [fullName, setFullName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const configured = isSupabaseBrowserConfigured();

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfo(null);
    const sb = getSupabaseBrowserClient();
    if (!sb) {
      setError("Supabase Auth environment variables are not configured. Use local mode on /admin.");
      return;
    }
    setBusy(true);
    try {
      if (mode === "signin") {
        const { error: signInErr } = await sb.auth.signInWithPassword({ email, password });
        if (signInErr) throw signInErr;
        router.push("/admin");
        router.refresh();
      } else if (mode === "signup") {
        const { error: signUpErr } = await sb.auth.signUp({
          email,
          password,
          options: {
            emailRedirectTo: `${window.location.origin}/admin`,
            data: { full_name: fullName },
          },
        });
        if (signUpErr) throw signUpErr;
        setInfo("Account created. Check your inbox if email confirmation is enabled, or continue to /admin.");
      } else {
        const { error: resetErr } = await sb.auth.resetPasswordForEmail(email, {
          redirectTo: `${window.location.origin}/auth`,
        });
        if (resetErr) throw resetErr;
        setInfo("Password reset link sent. Check your email.");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Authentication failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="flex min-h-screen items-center justify-center aurora-canvas px-4 py-12">
      <div className="bento-aurora relative w-full max-w-md overflow-hidden rounded-[28px] p-8 md:p-9">
        <div className="mb-7 flex items-center gap-3.5">
          <img
            src="/shiftstudio-emblem.svg"
            alt="ShiftStudio"
            className="h-11 w-11 rounded-2xl shadow-[0_6px_22px_-6px_rgba(232,239,252,0.42)]"
          />
          <div>
            <p className="font-display text-lg font-semibold leading-tight text-foreground">
              ShiftStudio
            </p>
            <p className="text-[10px] font-medium uppercase tracking-[0.2em] text-[#0b1933] dark:text-[#dce4f2]">
              StepNStyle · AI Studio Console
            </p>
          </div>
        </div>

        <h1 className="font-display text-[1.85rem] font-medium tracking-[-0.03em] text-foreground">
          {mode === "signin"
            ? "Welcome back"
            : mode === "signup"
              ? "Create staff account"
              : "Reset password"}
        </h1>
        <p className="mt-1.5 text-xs text-muted-foreground leading-relaxed">
          {mode === "signin"
            ? "Sign in with your Supabase Auth credentials."
            : mode === "signup"
              ? "The first account created can claim the admin role automatically."
              : "We will email you a password recovery link."}
        </p>

        {!configured && (
          <div className="bento-tile-dark mt-5 rounded-2xl p-4 text-xs space-y-3">
            <p className="leading-relaxed text-[#cfd9ea]">
              <strong className="text-white">Local Persistence Mode:</strong> Supabase Auth keys are
              not set yet. On localhost you can enter the studio console directly.
            </p>
            <Button asChild size="sm" className="gap-1.5">
              <Link href="/admin">
                Open local admin console <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </Button>
          </div>
        )}

        <form onSubmit={onSubmit} className="mt-5 space-y-4">
          {mode === "signup" && (
            <div className="space-y-1.5">
              <Label htmlFor="auth-fullname">Full name</Label>
              <Input
                id="auth-fullname"
                name="fullName"
                autoComplete="name"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="Aarav Menon"
              />
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="auth-email">Email address</Label>
            <Input
              id="auth-email"
              name="email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="admin@stepnstyle.com"
            />
          </div>

          {mode !== "forgot" && (
            <div className="space-y-1.5">
              <Label htmlFor="auth-password">Password</Label>
              <Input
                id="auth-password"
                name="password"
                type="password"
                required
                minLength={6}
                autoComplete={mode === "signin" ? "current-password" : "new-password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
              />
            </div>
          )}

          {error && (
            <p role="alert" className="rounded-lg bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300 border border-rose-500/30">
              {error}
            </p>
          )}
          {info && (
            <p role="status" className="rounded-lg bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
              {info}
            </p>
          )}

          <Button type="submit" disabled={busy || !configured} className="w-full">
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            {mode === "signin"
              ? "Sign in"
              : mode === "signup"
                ? "Create account"
                : "Send reset link"}
          </Button>
        </form>

        <div className="mt-5 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          {mode === "signin" ? (
            <>
              <button
                type="button"
                className="hover:text-foreground underline-offset-4 hover:underline cursor-pointer"
                onClick={() => setMode("signup")}
              >
                Create account
              </button>
              <button
                type="button"
                className="hover:text-foreground underline-offset-4 hover:underline cursor-pointer"
                onClick={() => setMode("forgot")}
              >
                Forgot password?
              </button>
            </>
          ) : (
            <button
              type="button"
              className="hover:text-foreground underline-offset-4 hover:underline cursor-pointer"
              onClick={() => setMode("signin")}
            >
              Back to sign in
            </button>
          )}
        </div>
      </div>
    </main>
  );
}
