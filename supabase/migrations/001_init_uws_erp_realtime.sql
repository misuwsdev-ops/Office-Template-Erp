-- ============================================================================
-- Ultra Wiring Connectivity System Limited (UWS ERP)
-- Production Supabase Database, Storage & Multi-Device Realtime Migration
-- Idempotent: safe to run in Supabase SQL Editor or via `supabase db push`
-- ============================================================================

-- 1. Key-Value Operational Store (Wiper, Rubber, Fuse, Purchase, Store, WMS, Users)
CREATE TABLE IF NOT EXISTS public.kv (
  key        TEXT PRIMARY KEY CHECK (length(trim(key)) > 0 AND length(key) <= 200),
  value      JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_kv_value_gin ON public.kv USING gin (value);
CREATE INDEX IF NOT EXISTS idx_kv_updated_at ON public.kv (updated_at DESC);

CREATE OR REPLACE FUNCTION public.uws_set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_kv_updated_at ON public.kv;
CREATE TRIGGER trg_kv_updated_at
  BEFORE UPDATE ON public.kv
  FOR EACH ROW
  EXECUTE FUNCTION public.uws_set_updated_at();

-- 2. Relational Material Master
CREATE TABLE IF NOT EXISTS public.mst_materials (
  id                    TEXT PRIMARY KEY,
  code                  TEXT NOT NULL UNIQUE,
  name                  TEXT NOT NULL,
  description           TEXT NOT NULL DEFAULT '',
  category              TEXT NOT NULL DEFAULT 'Raw Material',
  subcategory           TEXT NOT NULL DEFAULT '',
  material_type         TEXT NOT NULL DEFAULT 'RAW_MATERIAL',
  specification         TEXT NOT NULL DEFAULT '',
  drawing_part_no       TEXT NOT NULL DEFAULT '',
  uom                   TEXT NOT NULL DEFAULT 'NOS',
  hsn_code              TEXT NOT NULL DEFAULT '',
  gst_rate              NUMERIC(5,2) NOT NULL DEFAULT 18.00 CHECK (gst_rate >= 0),
  standard_cost         NUMERIC(14,4) NOT NULL DEFAULT 0 CHECK (standard_cost >= 0),
  preferred_supplier_id TEXT,
  min_stock             NUMERIC(14,4) NOT NULL DEFAULT 0 CHECK (min_stock >= 0),
  reorder_level         NUMERIC(14,4) NOT NULL DEFAULT 0 CHECK (reorder_level >= 0),
  safety_stock          NUMERIC(14,4) NOT NULL DEFAULT 0 CHECK (safety_stock >= 0),
  max_stock             NUMERIC(14,4) NOT NULL DEFAULT 0 CHECK (max_stock >= 0),
  default_warehouse_id  TEXT,
  default_location_id   TEXT,
  valuation_method      TEXT NOT NULL DEFAULT 'FIFO' CHECK (valuation_method IN ('FIFO', 'FEFO')),
  is_active             BOOLEAN NOT NULL DEFAULT TRUE,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_mst_materials_code ON public.mst_materials (code);
CREATE INDEX IF NOT EXISTS idx_mst_materials_active ON public.mst_materials (is_active);

DROP TRIGGER IF EXISTS trg_mst_materials_updated_at ON public.mst_materials;
CREATE TRIGGER trg_mst_materials_updated_at
  BEFORE UPDATE ON public.mst_materials
  FOR EACH ROW
  EXECUTE FUNCTION public.uws_set_updated_at();

-- 3. Enable Multi-Device Supabase Realtime (REPLICA IDENTITY FULL + Publication)
ALTER TABLE public.kv REPLICA IDENTITY FULL;
ALTER TABLE public.mst_materials REPLICA IDENTITY FULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'kv'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.kv;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'mst_materials'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.mst_materials;
  END IF;
END
$$;

-- 4. Storage Bucket for Alert PDFs
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'alerts',
  'alerts',
  TRUE,
  10485760,
  ARRAY['application/pdf']
)
ON CONFLICT (id) DO UPDATE
SET public = EXCLUDED.public,
    file_size_limit = EXCLUDED.file_size_limit,
    allowed_mime_types = EXCLUDED.allowed_mime_types;

-- 5. Row-Level Security (RLS)
ALTER TABLE public.kv ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mst_materials ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "uws_kv_select_scoped" ON public.kv;
DROP POLICY IF EXISTS "uws_kv_insert_scoped" ON public.kv;
DROP POLICY IF EXISTS "uws_kv_update_scoped" ON public.kv;
DROP POLICY IF EXISTS "uws_kv_delete_scoped" ON public.kv;

CREATE POLICY "uws_kv_select_scoped" ON public.kv
  FOR SELECT
  USING (
    key IN ('data', 'users', 'uws_global_ui_layout_v1')
    OR key LIKE 'spms_%'
    OR key LIKE 'uws_%'
    OR key LIKE 'preupgrade-%'
    OR key LIKE 'rescue-%'
  );

CREATE POLICY "uws_kv_insert_scoped" ON public.kv
  FOR INSERT
  WITH CHECK (
    key IN ('data', 'users', 'uws_global_ui_layout_v1')
    OR key LIKE 'spms_%'
    OR key LIKE 'uws_%'
    OR key LIKE 'preupgrade-%'
    OR key LIKE 'rescue-%'
  );

CREATE POLICY "uws_kv_update_scoped" ON public.kv
  FOR UPDATE
  USING (
    key IN ('data', 'users', 'uws_global_ui_layout_v1')
    OR key LIKE 'spms_%'
    OR key LIKE 'uws_%'
    OR key LIKE 'preupgrade-%'
    OR key LIKE 'rescue-%'
  )
  WITH CHECK (
    key IN ('data', 'users', 'uws_global_ui_layout_v1')
    OR key LIKE 'spms_%'
    OR key LIKE 'uws_%'
    OR key LIKE 'preupgrade-%'
    OR key LIKE 'rescue-%'
  );

CREATE POLICY "uws_kv_delete_scoped" ON public.kv
  FOR DELETE
  USING (
    key LIKE 'spms_%'
    OR key LIKE 'uws_%'
    OR key LIKE 'preupgrade-%'
    OR key LIKE 'rescue-%'
  );

DROP POLICY IF EXISTS "uws_mst_materials_select" ON public.mst_materials;
DROP POLICY IF EXISTS "uws_mst_materials_write" ON public.mst_materials;

CREATE POLICY "uws_mst_materials_select" ON public.mst_materials
  FOR SELECT
  USING (TRUE);

CREATE POLICY "uws_mst_materials_write" ON public.mst_materials
  FOR ALL
  USING (auth.role() IN ('anon', 'authenticated'))
  WITH CHECK (auth.role() IN ('anon', 'authenticated'));

DROP POLICY IF EXISTS "uws_alerts_public_read" ON storage.objects;
DROP POLICY IF EXISTS "uws_alerts_pdf_upload" ON storage.objects;

CREATE POLICY "uws_alerts_public_read" ON storage.objects
  FOR SELECT
  USING (bucket_id = 'alerts');

CREATE POLICY "uws_alerts_pdf_upload" ON storage.objects
  FOR INSERT
  WITH CHECK (
    bucket_id = 'alerts'
    AND lower(right(name, 4)) = '.pdf'
  );
