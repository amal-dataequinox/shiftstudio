import { NextResponse } from "next/server";
import {
  cleanTicketTitle,
  extractImageUrlsFromMarkdown,
  extractStructuredFieldsFromMarkdown,
  inferCategoryFromTicketText,
  listNewDeqxTickets,
} from "@/lib/ai-queue/deqx.server";
import { getImportedTicketLookup } from "@/lib/ai-queue/store.server";
import type { DeqxNewTicketListItem } from "@/lib/ai-queue/types";
import { jsonError, requireStaff } from "@/lib/supabase/auth";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    await requireStaff(request);
    const { searchParams } = new URL(request.url);
    const search = searchParams.get("search")?.trim() || undefined;
    const page = Math.max(1, Number(searchParams.get("page") || "1") || 1);
    const size = Math.min(50, Math.max(1, Number(searchParams.get("size") || "30") || 30));

    const [deqxRes, lookup] = await Promise.all([
      listNewDeqxTickets({ search, page, size }),
      getImportedTicketLookup(),
    ]);

    const items: DeqxNewTicketListItem[] = deqxRes.items.map((ticket) => {
      const desc = ticket.description ?? "";
      const structured = extractStructuredFieldsFromMarkdown(desc);
      const imageUrls = Array.from(
        new Set(extractImageUrlsFromMarkdown(desc)),
      ).slice(0, 4);
      const existing =
        lookup.byTicketId.get((ticket.ticket_number || "").toLowerCase()) ??
        lookup.byUuid.get(ticket.id.toLowerCase()) ??
        null;

      return {
        id: ticket.id,
        ticketNumber: ticket.ticket_number || ticket.id,
        subject: ticket.subject || "",
        cleanTitle: cleanTicketTitle(
          ticket.subject || "",
          ticket.ticket_number || ticket.id,
        ),
        status: ticket.status,
        priority: ticket.priority || "medium",
        inferredCategory: inferCategoryFromTicketText(
          ticket.subject || "",
          desc,
          ticket.category?.name ?? null,
        ),
        coverImageUrl: imageUrls[0] ?? null,
        rawImageCount: imageUrls.length,
        price: structured.price,
        quantity: structured.quantity,
        hasAudioLink: Boolean(structured.audioUrl),
        createdAt: ticket.created_at ?? null,
        alreadyImported: Boolean(existing),
        existingQueueStatus: existing?.status ?? null,
        existingPublishedSlug: existing?.publishedSlug ?? null,
        existingInternalNote: existing?.internalNote ?? null,
      };
    });

    return NextResponse.json({
      workspaceId: deqxRes.workspaceId,
      items,
    });
  } catch (err) {
    return jsonError(err);
  }
}
