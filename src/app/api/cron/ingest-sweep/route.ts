import { after, NextResponse } from "next/server";
import {
  getIngestWorkerStats,
  sweepRecoverableIngestTickets,
} from "@/lib/ai-queue/dispatcher.server";
import { jsonError, requireApiKeyOrStaff } from "@/lib/supabase/auth";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function getRequestOrigin(request: Request): string {
  const proto =
    request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() ||
    (() => {
      try {
        return new URL(request.url).protocol.replace(":", "");
      } catch {
        return "http";
      }
    })();
  const host =
    request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ||
    request.headers.get("host")?.trim() ||
    (() => {
      try {
        return new URL(request.url).host;
      } catch {
        return "localhost:3000";
      }
    })();
  return `${proto}://${host}`;
}

async function handleSweep(request: Request) {
  try {
    await requireApiKeyOrStaff(request, "cron:batch");
    const result = await sweepRecoverableIngestTickets({
      requestOrigin: getRequestOrigin(request),
      scheduleAfter: (fn) => after(fn),
      minQueueAgeMs: 0,
    });
    const worker = await getIngestWorkerStats();
    return NextResponse.json({
      ok: true,
      ...result,
      worker,
    });
  } catch (err) {
    return jsonError(err);
  }
}

/**
 * Recovers orphaned `QUEUED` or stale `PROCESSING_AI` ingest tickets.
 * Callable manually from `/admin/automations` or by an external/Vercel Pro cron (`Authorization: Bearer <CRON_SECRET>`).
 */
export async function GET(request: Request) {
  return handleSweep(request);
}

export async function POST(request: Request) {
  return handleSweep(request);
}
