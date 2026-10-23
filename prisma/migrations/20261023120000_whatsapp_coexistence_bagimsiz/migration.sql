-- WhatsApp Coexistence (Müvekkil Kasa bağımsız Meta uygulaması) — yalnızca ekleme.
-- Mevcut satırlar, tokenlar ve bağlantılar değişmez; yeni kolonların hepsi NULL kabul eder.

ALTER TABLE "whatsapp_baglanti"
  ADD COLUMN IF NOT EXISTS "meta_app_id" TEXT,
  ADD COLUMN IF NOT EXISTS "connection_mode" TEXT,
  ADD COLUMN IF NOT EXISTS "coexistence_onboarded_at" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "coexistence_disconnected_at" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "coexistence_disconnect_reason" TEXT,
  ADD COLUMN IF NOT EXISTS "platform_type" TEXT,
  ADD COLUMN IF NOT EXISTS "is_on_biz_app" BOOLEAN,
  ADD COLUMN IF NOT EXISTS "phone_status" TEXT,
  ADD COLUMN IF NOT EXISTS "meta_status_checked_at" TIMESTAMP(3);

CREATE TABLE IF NOT EXISTS "whatsapp_coexistence_sync" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "baglanti_id" TEXT NOT NULL,
  "onboarding_key" TEXT NOT NULL,
  "sync_type" TEXT NOT NULL,
  "durum" TEXT NOT NULL,
  "request_id" TEXT,
  "requested_at" TIMESTAMP(3),
  "progress" INTEGER,
  "items_received" INTEGER NOT NULL DEFAULT 0,
  "last_webhook_at" TIMESTAMP(3),
  "hata_ozeti" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "whatsapp_coexistence_sync_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "whatsapp_coexistence_sync_baglanti_id_onboarding_key_sync_type_key"
  ON "whatsapp_coexistence_sync"("baglanti_id", "onboarding_key", "sync_type");

CREATE INDEX IF NOT EXISTS "whatsapp_coexistence_sync_tenant_id_idx"
  ON "whatsapp_coexistence_sync"("tenant_id");

DO $$ BEGIN
  ALTER TABLE "whatsapp_coexistence_sync"
    ADD CONSTRAINT "whatsapp_coexistence_sync_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "whatsapp_coexistence_sync"
    ADD CONSTRAINT "whatsapp_coexistence_sync_baglanti_id_fkey"
    FOREIGN KEY ("baglanti_id") REFERENCES "whatsapp_baglanti"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
