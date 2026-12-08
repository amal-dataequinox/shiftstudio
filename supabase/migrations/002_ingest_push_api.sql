-- ShiftStudio — Additive Indexes for 3-Step Real-Time DEQX Push API (/api/v1/ingest/*)
-- Safe to run multiple times (idempotent). Zero breaking changes to 001_shiftstudio_schema.sql.

-- Fast lookup for orphaned QUEUED or stale PROCESSING_AI tickets during worker sweeps
CREATE INDEX IF NOT EXISTS idx_pending_products_status_updated
  ON public.pending_products (status, updated_at ASC)
  WHERE status IN ('QUEUED', 'PROCESSING_AI');

-- Fast deduplication for Idempotency-Key header / body field stored inside source_payload.ingest
CREATE UNIQUE INDEX IF NOT EXISTS uidx_pending_products_idempotency_key
  ON public.pending_products ((source_payload->'ingest'->>'idempotencyKey'))
  WHERE (source_payload->'ingest'->>'idempotencyKey') IS NOT NULL
    AND (source_payload->'ingest'->>'idempotencyKey') <> '';
