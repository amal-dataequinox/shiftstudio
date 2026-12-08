import { NextResponse } from "next/server";
import {
  buildPublishedCatalogWebhookPayload,
  resolveSelectedCatalogImages,
} from "@/lib/ai-queue/publisher.server";
import {
  getPendingProductByTicketId,
  listPublishedProducts,
  loadCatalogRefs,
} from "@/lib/ai-queue/store.server";
import { getResolvedStudioRuntime } from "@/lib/settings.server";
import { jsonError, requireApiKeyOrStaff } from "@/lib/supabase/auth";

export const dynamic = "force-dynamic";

/**
 * Step 3 replayable pull endpoint:
 * GET /api/v1/ingest/products/[ticketId]
 * Returns the full `schemaVersion: "2.0"` ShiftNStyle-compatible catalog payload for an approved ticket.
 * Useful when ShiftNStyle wants to pull/re-sync a product or recover from a missed outbound webhook.
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ ticketId: string }> },
) {
  try {
    await requireApiKeyOrStaff(request, "ingest:read");
    const { ticketId } = await context.params;
    const clean = decodeURIComponent(ticketId).trim();

    const [record, runtime] = await Promise.all([
      getPendingProductByTicketId(clean),
      getResolvedStudioRuntime(),
    ]);
    if (!record) {
      return NextResponse.json(
        { error: `Ticket "${clean}" not found.` },
        { status: 404 },
      );
    }
    if (record.status !== "APPROVED" || !record.publishedProductId || !record.productDraft) {
      return NextResponse.json(
        {
          error: `Ticket "${record.ticketId}" has not been published yet (current status: ${record.status}).`,
          status: record.status,
          reviewUrl: `/admin/ai-queue?ticket=${encodeURIComponent(record.ticketId)}`,
        },
        { status: 409 },
      );
    }

    const [{ categories }, publishedList] = await Promise.all([
      loadCatalogRefs().catch(() => ({ categories: [] })),
      listPublishedProducts({ active: "all" }).catch(() => []),
    ]);

    const published = publishedList.find(
      (p) =>
        p.id === record.publishedProductId ||
        (record.publishedSlug && p.slug === record.publishedSlug),
    );
    const draft = record.productDraft;
    const categoryId = published?.category_id ?? draft.category_id ?? null;
    const matchedCat = categoryId
      ? categories.find((c) => c.id === categoryId) ?? null
      : null;

    const imageRows =
      published?.images && published.images.length > 0
        ? published.images.map((img, idx) => ({
            url: img.url,
            alt: img.alt ?? `${draft.title} — view ${idx + 1}`,
            sort_order: typeof img.sort_order === "number" ? img.sort_order : idx,
          }))
        : resolveSelectedCatalogImages(record.comparisonPairs).map((sel, idx) => ({
            url: sel.sourceRef,
            alt:
              idx === 0
                ? draft.hero_image_alt?.trim() || `${draft.title} — full-length view`
                : idx === 1
                  ? draft.secondary_image_alt?.trim() || `${draft.title} — detail view`
                  : `${draft.title} — view ${idx + 1}`,
            sort_order: idx,
          }));

    const heroImage =
      published?.hero_image ?? imageRows[0]?.url ?? record.rawImageUrls[0] ?? "";

    const payload = buildPublishedCatalogWebhookPayload({
      record,
      draft,
      productId: record.publishedProductId,
      slug: published?.slug ?? record.publishedSlug ?? draft.slug,
      mode: record.publishMode ?? (published?.is_active ? "live" : "draft"),
      heroImage,
      imageRows,
      category: matchedCat,
      runtime,
    });

    return NextResponse.json(payload);
  } catch (err) {
    return jsonError(err);
  }
}
