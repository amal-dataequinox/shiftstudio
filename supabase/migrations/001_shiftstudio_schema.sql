-- ==============================================================================
-- ShiftStudio — Standalone Independent Database Schema (Supabase / PostgreSQL)
-- Catalog tables mirror shiftnstyle 1:1 so approved products can also be synced
-- or exported cleanly without transformation.
-- Safe to run multiple times (idempotent CREATE IF NOT EXISTS / DO blocks).
-- ==============================================================================

-- ============ ENUMS ============
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'app_role') THEN
    CREATE TYPE public.app_role AS ENUM ('admin', 'staff', 'viewer');
  END IF;
END $$;

-- ============ HELPER FUNCTIONS ============
CREATE OR REPLACE FUNCTION public.update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = public;

-- ============ PROFILES & USER ROLES ============
CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT,
  full_name TEXT,
  avatar_url TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE ON public.profiles TO authenticated;
GRANT ALL ON public.profiles TO service_role;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "profiles_self_select" ON public.profiles;
CREATE POLICY "profiles_self_select" ON public.profiles
  FOR SELECT TO authenticated USING (auth.uid() = id);
DROP POLICY IF EXISTS "profiles_self_upsert" ON public.profiles;
CREATE POLICY "profiles_self_upsert" ON public.profiles
  FOR INSERT TO authenticated WITH CHECK (auth.uid() = id);
DROP POLICY IF EXISTS "profiles_self_update" ON public.profiles;
CREATE POLICY "profiles_self_update" ON public.profiles
  FOR UPDATE TO authenticated USING (auth.uid() = id);

DROP TRIGGER IF EXISTS trg_profiles_updated ON public.profiles;
CREATE TRIGGER trg_profiles_updated
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO public.profiles (id, email, full_name)
  VALUES (
    NEW.id,
    NEW.email,
    COALESCE(NEW.raw_user_meta_data->>'full_name', NEW.raw_user_meta_data->>'name')
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

CREATE TABLE IF NOT EXISTS public.user_roles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role public.app_role NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, role)
);

GRANT SELECT ON public.user_roles TO authenticated;
GRANT ALL ON public.user_roles TO service_role;
ALTER TABLE public.user_roles ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.has_role(_user_id UUID, _role public.app_role)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles WHERE user_id = _user_id AND role = _role
  )
$$;

DROP POLICY IF EXISTS "user_roles_self_select" ON public.user_roles;
CREATE POLICY "user_roles_self_select" ON public.user_roles
  FOR SELECT TO authenticated USING (user_id = auth.uid());
DROP POLICY IF EXISTS "user_roles_admin_all" ON public.user_roles;
CREATE POLICY "user_roles_admin_all" ON public.user_roles
  FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));

-- ============ CATEGORIES (1:1 shiftnstyle schema) ============
CREATE TABLE IF NOT EXISTS public.categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT,
  parent_id UUID REFERENCES public.categories(id) ON DELETE SET NULL,
  hero_image TEXT,
  sort_order INT NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  meta_title TEXT,
  meta_description TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

GRANT SELECT ON public.categories TO anon, authenticated;
GRANT INSERT, UPDATE, DELETE ON public.categories TO authenticated;
GRANT ALL ON public.categories TO service_role;
ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "categories_public_read" ON public.categories;
CREATE POLICY "categories_public_read" ON public.categories
  FOR SELECT USING (is_active = TRUE);
DROP POLICY IF EXISTS "categories_staff_all" ON public.categories;
CREATE POLICY "categories_staff_all" ON public.categories
  FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'staff'))
  WITH CHECK (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'staff'));

DROP TRIGGER IF EXISTS trg_categories_updated ON public.categories;
CREATE TRIGGER trg_categories_updated
  BEFORE UPDATE ON public.categories
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- ============ COLLECTIONS (1:1 shiftnstyle schema) ============
CREATE TABLE IF NOT EXISTS public.collections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT,
  rule_json JSONB,
  hero_image TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  meta_title TEXT,
  meta_description TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

GRANT SELECT ON public.collections TO anon, authenticated;
GRANT INSERT, UPDATE, DELETE ON public.collections TO authenticated;
GRANT ALL ON public.collections TO service_role;
ALTER TABLE public.collections ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "collections_public_read" ON public.collections;
CREATE POLICY "collections_public_read" ON public.collections
  FOR SELECT USING (is_active = TRUE);
DROP POLICY IF EXISTS "collections_staff_all" ON public.collections;
CREATE POLICY "collections_staff_all" ON public.collections
  FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'staff'))
  WITH CHECK (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'staff'));

DROP TRIGGER IF EXISTS trg_collections_updated ON public.collections;
CREATE TRIGGER trg_collections_updated
  BEFORE UPDATE ON public.collections
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- ============ PRODUCTS (1:1 shiftnstyle schema) ============
CREATE TABLE IF NOT EXISTS public.products (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  subtitle TEXT,
  description TEXT,
  brand TEXT,
  category_id UUID REFERENCES public.categories(id) ON DELETE SET NULL,
  base_price NUMERIC(12,2) NOT NULL DEFAULT 0,
  compare_at_price NUMERIC(12,2),
  currency TEXT NOT NULL DEFAULT 'INR',
  hero_image TEXT,
  tags TEXT[] DEFAULT '{}',
  attributes JSONB DEFAULT '{}'::jsonb,
  meta_title TEXT,
  meta_description TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  is_featured BOOLEAN NOT NULL DEFAULT FALSE,
  rating_avg NUMERIC(3,2) DEFAULT 0,
  rating_count INT DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_products_category ON public.products(category_id);
CREATE INDEX IF NOT EXISTS idx_products_tags ON public.products USING GIN(tags);
CREATE INDEX IF NOT EXISTS idx_products_active ON public.products(is_active);
GRANT SELECT ON public.products TO anon, authenticated;
GRANT INSERT, UPDATE, DELETE ON public.products TO authenticated;
GRANT ALL ON public.products TO service_role;
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "products_public_read" ON public.products;
CREATE POLICY "products_public_read" ON public.products
  FOR SELECT USING (is_active = TRUE);
DROP POLICY IF EXISTS "products_staff_all" ON public.products;
CREATE POLICY "products_staff_all" ON public.products
  FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'staff'))
  WITH CHECK (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'staff'));

DROP TRIGGER IF EXISTS trg_products_updated ON public.products;
CREATE TRIGGER trg_products_updated
  BEFORE UPDATE ON public.products
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- ============ PRODUCT IMAGES / OPTIONS / VARIANTS / COLLECTIONS / FAQs ============
CREATE TABLE IF NOT EXISTS public.product_images (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  alt TEXT,
  sort_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_product_images_product ON public.product_images(product_id);
GRANT SELECT ON public.product_images TO anon, authenticated;
GRANT INSERT, UPDATE, DELETE ON public.product_images TO authenticated;
GRANT ALL ON public.product_images TO service_role;
ALTER TABLE public.product_images ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "product_images_public_read" ON public.product_images;
CREATE POLICY "product_images_public_read" ON public.product_images FOR SELECT USING (TRUE);
DROP POLICY IF EXISTS "product_images_staff_all" ON public.product_images;
CREATE POLICY "product_images_staff_all" ON public.product_images
  FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'staff'))
  WITH CHECK (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'staff'));

CREATE TABLE IF NOT EXISTS public.product_options (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  values TEXT[] NOT NULL DEFAULT '{}',
  position INT NOT NULL DEFAULT 0
);
GRANT SELECT ON public.product_options TO anon, authenticated;
GRANT INSERT, UPDATE, DELETE ON public.product_options TO authenticated;
GRANT ALL ON public.product_options TO service_role;
ALTER TABLE public.product_options ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "product_options_public_read" ON public.product_options;
CREATE POLICY "product_options_public_read" ON public.product_options FOR SELECT USING (TRUE);
DROP POLICY IF EXISTS "product_options_staff_all" ON public.product_options;
CREATE POLICY "product_options_staff_all" ON public.product_options
  FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'staff'))
  WITH CHECK (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'staff'));

CREATE TABLE IF NOT EXISTS public.product_variants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  sku TEXT UNIQUE,
  barcode TEXT,
  option_values JSONB NOT NULL DEFAULT '{}'::jsonb,
  price NUMERIC(12,2),
  compare_at_price NUMERIC(12,2),
  stock INT NOT NULL DEFAULT 0,
  low_stock_threshold INT NOT NULL DEFAULT 5,
  weight_grams INT,
  image_url TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_variants_product ON public.product_variants(product_id);
GRANT SELECT ON public.product_variants TO anon, authenticated;
GRANT INSERT, UPDATE, DELETE ON public.product_variants TO authenticated;
GRANT ALL ON public.product_variants TO service_role;
ALTER TABLE public.product_variants ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "product_variants_public_read" ON public.product_variants;
CREATE POLICY "product_variants_public_read" ON public.product_variants FOR SELECT USING (is_active = TRUE);
DROP POLICY IF EXISTS "product_variants_staff_all" ON public.product_variants;
CREATE POLICY "product_variants_staff_all" ON public.product_variants
  FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'staff'))
  WITH CHECK (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'staff'));

DROP TRIGGER IF EXISTS trg_variants_updated ON public.product_variants;
CREATE TRIGGER trg_variants_updated
  BEFORE UPDATE ON public.product_variants
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE TABLE IF NOT EXISTS public.product_collections (
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  collection_id UUID NOT NULL REFERENCES public.collections(id) ON DELETE CASCADE,
  sort_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (product_id, collection_id)
);
CREATE INDEX IF NOT EXISTS product_collections_collection_idx ON public.product_collections(collection_id);
GRANT SELECT ON public.product_collections TO anon, authenticated;
GRANT INSERT, UPDATE, DELETE ON public.product_collections TO authenticated;
GRANT ALL ON public.product_collections TO service_role;
ALTER TABLE public.product_collections ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "product_collections_public_read" ON public.product_collections;
CREATE POLICY "product_collections_public_read" ON public.product_collections FOR SELECT USING (TRUE);
DROP POLICY IF EXISTS "product_collections_staff_all" ON public.product_collections;
CREATE POLICY "product_collections_staff_all" ON public.product_collections
  FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'staff'))
  WITH CHECK (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'staff'));

CREATE TABLE IF NOT EXISTS public.product_faqs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  question TEXT NOT NULL,
  answer TEXT NOT NULL,
  sort_order INT NOT NULL DEFAULT 0
);
GRANT SELECT ON public.product_faqs TO anon, authenticated;
GRANT INSERT, UPDATE, DELETE ON public.product_faqs TO authenticated;
GRANT ALL ON public.product_faqs TO service_role;
ALTER TABLE public.product_faqs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "product_faqs_public_read" ON public.product_faqs;
CREATE POLICY "product_faqs_public_read" ON public.product_faqs FOR SELECT USING (TRUE);
DROP POLICY IF EXISTS "product_faqs_staff_all" ON public.product_faqs;
CREATE POLICY "product_faqs_staff_all" ON public.product_faqs
  FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'staff'))
  WITH CHECK (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'staff'));

-- ============ BATCH RUNS (TWICE-DAILY DEQX AUTOMATION) ============
CREATE TABLE IF NOT EXISTS public.batch_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  trigger_type TEXT NOT NULL CHECK (trigger_type IN ('cron', 'internal_scheduler', 'manual', 'webhook')),
  slot_key TEXT,
  dry_run BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'completed', 'partial', 'failed', 'skipped')),
  found_new INT NOT NULL DEFAULT 0,
  skipped_duplicate INT NOT NULL DEFAULT 0,
  skipped_no_images INT NOT NULL DEFAULT 0,
  processed INT NOT NULL DEFAULT 0,
  succeeded INT NOT NULL DEFAULT 0,
  failed INT NOT NULL DEFAULT 0,
  items_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  summary TEXT,
  error TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS batch_runs_started_idx ON public.batch_runs (started_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS batch_runs_slot_key_uidx
  ON public.batch_runs (slot_key) WHERE slot_key IS NOT NULL;
GRANT ALL ON public.batch_runs TO service_role;
GRANT SELECT, INSERT, UPDATE ON public.batch_runs TO authenticated;
ALTER TABLE public.batch_runs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "batch_runs_staff_all" ON public.batch_runs;
CREATE POLICY "batch_runs_staff_all" ON public.batch_runs
  FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'staff'))
  WITH CHECK (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'staff'));

-- ============ PENDING PRODUCTS (AI QUEUE — 1:1 shiftnstyle + source_type) ============
CREATE TABLE IF NOT EXISTS public.pending_products (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id TEXT NOT NULL UNIQUE,
  source_type TEXT NOT NULL DEFAULT 'deqx' CHECK (source_type IN ('deqx', 'manual', 'webhook', 'batch_cron')),
  batch_run_id UUID REFERENCES public.batch_runs(id) ON DELETE SET NULL,
  deqx_ticket_uuid TEXT,
  deqx_ticket_status TEXT NOT NULL DEFAULT 'new',
  internal_note TEXT NOT NULL DEFAULT '',
  title TEXT,
  product_category TEXT NOT NULL,
  resolved_profile_key TEXT,
  scene_style TEXT NOT NULL DEFAULT 'auto' CHECK (scene_style IN ('auto', 'kerala_heritage', 'neutral_studio')),
  resolved_scene_style TEXT NOT NULL DEFAULT 'neutral_studio' CHECK (resolved_scene_style IN ('kerala_heritage', 'neutral_studio')),
  second_shot_mode TEXT NOT NULL DEFAULT 'midshot_detail' CHECK (second_shot_mode IN ('midshot_detail', 'back_view')),
  status TEXT NOT NULL DEFAULT 'QUEUED' CHECK (
    status IN (
      'QUEUED',
      'PROCESSING_AI',
      'READY_FOR_REVIEW',
      'ERROR_AI_GENERATION',
      'APPROVED',
      'REJECTED'
    )
  ),
  needs_manual_attention BOOLEAN NOT NULL DEFAULT FALSE,
  raw_image_urls JSONB NOT NULL DEFAULT '[]'::jsonb,
  ai_generated_urls JSONB NOT NULL DEFAULT '[]'::jsonb,
  comparison_pairs JSONB NOT NULL DEFAULT '[]'::jsonb,
  garment_attributes JSONB NOT NULL DEFAULT '[]'::jsonb,
  source_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  product_draft JSONB,
  ai_validation_summary JSONB,
  retry_count INT NOT NULL DEFAULT 0,
  last_error TEXT,
  error_details JSONB,
  deqx_note_status TEXT NOT NULL DEFAULT 'skipped' CHECK (deqx_note_status IN ('skipped', 'synced', 'failed')),
  deqx_note_error TEXT,
  deqx_noted_at TIMESTAMPTZ,
  review_notes TEXT,
  published_product_id UUID REFERENCES public.products(id) ON DELETE SET NULL,
  published_slug TEXT,
  publish_mode TEXT CHECK (publish_mode IN ('live', 'draft')),
  reviewed_by UUID,
  reviewed_at TIMESTAMPTZ,
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS pending_products_deqx_uuid_uidx
  ON public.pending_products (deqx_ticket_uuid)
  WHERE deqx_ticket_uuid IS NOT NULL;
CREATE INDEX IF NOT EXISTS pending_products_status_updated_idx
  ON public.pending_products (status, updated_at DESC);
CREATE INDEX IF NOT EXISTS pending_products_attention_idx
  ON public.pending_products (needs_manual_attention)
  WHERE needs_manual_attention = TRUE;

GRANT ALL ON public.pending_products TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.pending_products TO authenticated;
ALTER TABLE public.pending_products ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "pending_products_staff_all" ON public.pending_products;
CREATE POLICY "pending_products_staff_all" ON public.pending_products
  FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'staff'))
  WITH CHECK (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'staff'));

DROP TRIGGER IF EXISTS trg_pending_products_updated ON public.pending_products;
CREATE TRIGGER trg_pending_products_updated
  BEFORE UPDATE ON public.pending_products
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- ============ STUDIO SETTINGS (SINGLETON, ENCRYPTED SECRETS) ============
CREATE TABLE IF NOT EXISTS public.studio_settings (
  id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id = TRUE),
  config JSONB NOT NULL DEFAULT '{}'::jsonb,
  encrypted_secrets JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_by UUID,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

GRANT ALL ON public.studio_settings TO service_role;
ALTER TABLE public.studio_settings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "studio_settings_admin_all" ON public.studio_settings;
CREATE POLICY "studio_settings_admin_all" ON public.studio_settings
  FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));

-- ============ INBOUND API KEYS (SHA-256 HASHED) ============
CREATE TABLE IF NOT EXISTS public.api_keys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  key_prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  scopes TEXT[] NOT NULL DEFAULT ARRAY['ai:process', 'webhook:deqx', 'cron:batch'],
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  last_used_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

GRANT ALL ON public.api_keys TO service_role;
ALTER TABLE public.api_keys ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "api_keys_admin_all" ON public.api_keys;
CREATE POLICY "api_keys_admin_all" ON public.api_keys
  FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));

-- ============ OUTBOUND WEBHOOK DELIVERIES ============
CREATE TABLE IF NOT EXISTS public.webhook_deliveries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_type TEXT NOT NULL,
  target_url TEXT NOT NULL,
  http_status INT,
  ok BOOLEAN NOT NULL DEFAULT FALSE,
  duration_ms INT,
  payload_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  response_snippet TEXT,
  error TEXT,
  delivered_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS webhook_deliveries_time_idx
  ON public.webhook_deliveries (delivered_at DESC);
GRANT ALL ON public.webhook_deliveries TO service_role;
GRANT SELECT, INSERT ON public.webhook_deliveries TO authenticated;
ALTER TABLE public.webhook_deliveries ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "webhook_deliveries_staff_read" ON public.webhook_deliveries;
CREATE POLICY "webhook_deliveries_staff_read" ON public.webhook_deliveries
  FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'staff'));

-- ============ DEFAULT APPAREL CATEGORIES & COLLECTIONS ============
INSERT INTO public.categories (slug, name, description, sort_order, is_active, meta_title, meta_description)
VALUES
  ('kanjivaram-saree', 'Kanjivaram Silk Saree', 'Authentic pure and blended Kanjivaram silk sarees with classic zari borders.', 10, TRUE, 'Kanjivaram Silk Sarees | StepNStyle', 'Shop Kanjivaram silk sarees at StepNStyle.'),
  ('semi-tussar-saree', 'Semi Tussar Saree', 'Lightweight textured semi-tussar sarees for festive and office elegance.', 20, TRUE, 'Semi Tussar Sarees | StepNStyle', 'Shop semi-tussar sarees at StepNStyle.'),
  ('set-saree', 'Set Saree', 'Traditional Kerala kasavu and tissue set sarees with refined borders.', 30, TRUE, 'Kerala Set Sarees | StepNStyle', 'Shop Kerala kasavu set sarees at StepNStyle.'),
  ('fancy-saree', 'Fancy Saree', 'Contemporary festive and designer sarees curated for celebrations.', 40, TRUE, 'Fancy Sarees | StepNStyle', 'Shop fancy sarees at StepNStyle.'),
  ('cotton-saree', 'Cotton Saree', 'Breathable handloom and daily cotton sarees with timeless weaves.', 50, TRUE, 'Cotton Sarees | StepNStyle', 'Shop cotton sarees at StepNStyle.'),
  ('daily-wear-saree', 'Daily Wear Saree', 'Effortless everyday sarees in soft, comfortable drapes.', 60, TRUE, 'Daily Wear Sarees | StepNStyle', 'Shop daily wear sarees at StepNStyle.'),
  ('kurti', 'Kurti', 'Everyday and festive kurtis crafted in cotton, linen, and chanderi.', 70, TRUE, 'Kurtis | StepNStyle', 'Shop women''s kurtis at StepNStyle.'),
  ('churidar', 'Churidar', 'Tailored ethnic churidar sets with coordinated dupattas.', 80, TRUE, 'Churidar Sets | StepNStyle', 'Shop churidar sets at StepNStyle.'),
  ('unstitched-salwar', 'Unstitched Salwar', 'Unstitched salwar fabric sets with matching bottom and dupatta.', 85, TRUE, 'Unstitched Salwar Materials | StepNStyle', 'Shop unstitched salwar sets at StepNStyle.'),
  ('formal-suits', 'Formal Suits', 'Tailored two-piece and three-piece men''s formal suits, blazers, and occasion suiting.', 90, TRUE, 'Men''s Formal Suits & Blazers | StepNStyle', 'Shop tailored men''s formal suits at StepNStyle.'),
  ('mens-kurta', 'Men''s Kurta', 'Classic and festive men''s kurtas in cotton, linen, and silk blends.', 91, TRUE, 'Men''s Kurtas | StepNStyle', 'Shop men''s kurtas at StepNStyle.'),
  ('dhoti-mundu', 'Dhoti & Mundu', 'Traditional South Indian cotton dhotis, kasavu mundus, kara borders, and combos.', 92, TRUE, 'Dhoti & Mundu | StepNStyle', 'Shop dhotis, mundus, and combos at StepNStyle.')
ON CONFLICT (slug) DO NOTHING;

INSERT INTO public.collections (slug, name, description, is_active)
VALUES
  ('new-arrivals', 'New Arrivals', 'Freshly curated AI-processed studio arrivals.', TRUE),
  ('festive-edit', 'Festive Edit', 'Heritage weaves and celebration silhouettes.', TRUE),
  ('wedding-bridal', 'Wedding & Bridal', 'Occasion silks, kasavu, and tailored suiting.', TRUE),
  ('formal-tailoring', 'Formal Tailoring', 'Sharp business and evening menswear.', TRUE)
ON CONFLICT (slug) DO NOTHING;

-- ============ PUBLIC STORAGE BUCKET (FALLBACK WHEN DIRECT S3 UNSET) ============
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'ai-queue-media',
  'ai-queue-media',
  TRUE,
  20971520,
  ARRAY['image/jpeg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO NOTHING;

DO $$
BEGIN
  DROP POLICY IF EXISTS "ai_queue_media_public_read" ON storage.objects;
  CREATE POLICY "ai_queue_media_public_read" ON storage.objects
    FOR SELECT USING (bucket_id = 'ai-queue-media');

  DROP POLICY IF EXISTS "ai_queue_media_staff_write" ON storage.objects;
  CREATE POLICY "ai_queue_media_staff_write" ON storage.objects
    FOR INSERT TO authenticated
    WITH CHECK (
      bucket_id = 'ai-queue-media'
      AND (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'staff'))
    );

  DROP POLICY IF EXISTS "ai_queue_media_staff_update" ON storage.objects;
  CREATE POLICY "ai_queue_media_staff_update" ON storage.objects
    FOR UPDATE TO authenticated
    USING (
      bucket_id = 'ai-queue-media'
      AND (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'staff'))
    );

  DROP POLICY IF EXISTS "ai_queue_media_staff_delete" ON storage.objects;
  CREATE POLICY "ai_queue_media_staff_delete" ON storage.objects
    FOR DELETE TO authenticated
    USING (
      bucket_id = 'ai-queue-media'
      AND (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'staff'))
    );
EXCEPTION
  WHEN insufficient_privilege THEN
    RAISE NOTICE 'Skipped storage.objects policies due to table ownership; service_role uploads and public bucket reads still work.';
END $$;

-- Backfill profiles for any auth user created before this migration ran
INSERT INTO public.profiles (id, email, full_name)
SELECT
  id,
  email,
  COALESCE(raw_user_meta_data->>'full_name', raw_user_meta_data->>'name')
FROM auth.users
ON CONFLICT (id) DO NOTHING;

-- Refresh PostgREST schema cache immediately
NOTIFY pgrst, 'reload schema';
