# ShiftStudio — AI Catalog Automation & Admin Console

Standalone **Next.js 15 (App Router)** Admin Dashboard and **StepNStyle AI Product Queue** with zero Lovable Cloud dependencies.

## Features

- **Executive Dashboard (`/admin`)**: KPI strip, 14-day AI throughput & publishing chart (Recharts), twice-daily DEQX batch scheduler widget (`Run Now`), recent queue activity, and batch run history.
- **AI Product Queue (`/admin/ai-queue`)**:
  - **DEQX `status="new"` Import**: Live workspace browser strictly filtered to `status="new"`, deduplicated by `ticket_number` and UUID, internal staff-only dedupe note (never changes DEQX ticket status), proactive JWT expiry countdown banner.
  - **Manual Upload**: Drag-and-drop 1–4 raw garment photos (`JPEG`/`PNG`/`WebP`) or paste HTTPS URLs to run the exact same 5-step pipeline without DEQX.
  - **5-Step AI Orchestration**: `init` → Shot 1 (Full-Length Hero `3:4`) + Gemini Product Copy Draft (in parallel, no audio transcription) → Shot 2 (3/4 Mid-Shot or Back View anchored to Shot 1 for same-model & scene consistency) → `finalize`.
  - **Review Workspace**: Split & accessible native range **Slider** before/after comparison, 7-check Gemini Vision QA breakdown (`Anatomy`, `Color`, `Pattern`, `Structure`, `Texture`, `No Artifacts`, `Backdrop`), `Use AI / Use Raw / Exclude` toggles, inline per-shot regeneration, full `shiftnstyle`-compatible Product Draft editor with deterministic SKUs & live catalog card preview.
- **Published Catalog (`/admin/products`)**: Independent database table matching `shiftnstyle`'s schema (`products`, `product_images`, `product_options`, `product_variants`, `product_collections`, `product_faqs`), Live/Draft toggle, **XLSX & JSON export**.
- **Twice-Daily DEQX Batch & Webhooks (`/admin/automations`)**:
  - Configurable twice-daily schedule (default `09:00` & `21:00` `Asia/Kolkata`).
  - Works on **Vercel Cron** (`vercel.json` → `GET /api/cron/deqx-batch` at `30 3,15 * * *` UTC) **and** on **self-hosted Node / Docker** via `src/instrumentation.ts`.
  - Slot-key idempotency + concurrency lock + Dry Run Preview + per-ticket outcome log.
- **API Keys & Settings (`/admin/settings`)**:
  - Save secrets from the UI encrypted at rest with **AES-256-GCM** (`GEMINI_API_KEY`, `DEQX_USER_TOKEN`, `S3_*`, `CRON_SECRET`, `OUTBOUND_WEBHOOK_SECRET`).
  - Scoped **Inbound API Keys** (`sst_live_*`, stored as SHA-256 hashes) for external webhooks & cron.
  - **Outbound Event Webhooks** with HMAC-SHA256 signing (`X-ShiftStudio-Signature`), delivery logs, and Test Ping.
  - Live connection test buttons for Gemini, DEQX, S3/R2, and webhooks.
  - Editable Brand / Queue profile (rename `StepNStyle`, SKU prefix, dedupe marker, currency, storefront URL anytime).

## Quick Start

```bash
npm install
npm run dev
```

Open **`http://localhost:3000/admin`**.

- Works immediately out of the box using **persistent local JSON** (`.data/`) and **zero-cost Mock AI mode** (`600×800` studio PNGs).
- Copy `.env.example` to `.env.local` (or enter credentials directly in `/admin/settings`) to connect your new independent **Supabase** database, **Google Gemini**, **DEQX**, and **AWS S3 / Cloudflare R2**.

## Setting Up the Independent Supabase Database

1. Create a new Supabase project.
2. Open the SQL Editor and execute [`supabase/migrations/001_shiftstudio_schema.sql`](./supabase/migrations/001_shiftstudio_schema.sql).
3. Add `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and a 32-byte hex `SETTINGS_ENCRYPTION_KEY` to `.env.local` (or your host's environment variables).
4. Set `LOCAL_DEV_ADMIN_PREVIEW=false` when testing real authentication, sign up at `/auth`, and click **Claim initial admin role**.

## Webhook & Cron Endpoints

| Method | Path | Auth Scope | Purpose |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/ai-images/process` | `ai:process` | Ingest a JSON garment payload & run the full 5-step pipeline |
| `GET` | `/api/ai-images/process?ticketId=...` | `ai:process` | Poll ticket status, QA summary, and comparison pairs |
| `POST` | `/api/webhooks/deqx` | `webhook:deqx` | Real-time inbound DEQX ticket webhook (`status="new"` enforced) |
| `GET/POST` | `/api/cron/deqx-batch` | `cron:batch` / `CRON_SECRET` / Staff | Twice-daily DEQX `status="new"` batch runner (`dryRun` supported) |
| `GET` | `/api/health` | Public | Active DB/media/AI backends & next scheduled batch slots |

## Scripts

- `npm run dev` — Start local Next.js dev server (`http://localhost:3000`)
- `npm run typecheck` — Strict TypeScript check (`tsc --noEmit`)
- `npm run lint` — ESLint check
- `npm test` — Run unit test suite (`node --test`)
- `npm run build` — Production Next.js build
