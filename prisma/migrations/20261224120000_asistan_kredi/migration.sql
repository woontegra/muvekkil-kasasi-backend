-- Kasa Asistanı kredi cüzdanı, hareket defteri ve paket satın alma talepleri.
-- Production-safe: additive only (yeni tablolar). Mevcut tablolara dokunmaz.

DO $$ BEGIN
  CREATE TYPE "AsistanKrediHareketTipi" AS ENUM (
    'YILLIK_UCRETSIZ',
    'PAKET_SATIN_ALMA',
    'KULLANIM',
    'MANUEL_DUZELTME'
  );
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "AsistanPaketTalepDurum" AS ENUM (
    'BEKLIYOR',
    'ONAYLANDI',
    'REDDEDILDI',
    'IPTAL'
  );
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "asistan_kredisi" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "bakiye" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "asistan_kredisi_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "asistan_kredisi_bakiye_nonneg" CHECK ("bakiye" >= 0)
);

CREATE UNIQUE INDEX IF NOT EXISTS "asistan_kredisi_tenant_id_key"
  ON "asistan_kredisi"("tenant_id");

DO $$ BEGIN
  ALTER TABLE "asistan_kredisi"
    ADD CONSTRAINT "asistan_kredisi_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "asistan_kredi_hareketi" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "tip" "AsistanKrediHareketTipi" NOT NULL,
  "miktar" INTEGER NOT NULL,
  "onceki_bakiye" INTEGER NOT NULL,
  "sonraki_bakiye" INTEGER NOT NULL,
  "payment_id" TEXT,
  "donem_key" TEXT,
  "user_id" TEXT,
  "aciklama" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "asistan_kredi_hareketi_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "asistan_kredi_hareketi_tenant_id_tip_donem_key_key"
  ON "asistan_kredi_hareketi"("tenant_id", "tip", "donem_key");

CREATE UNIQUE INDEX IF NOT EXISTS "asistan_kredi_hareketi_tenant_id_tip_payment_id_key"
  ON "asistan_kredi_hareketi"("tenant_id", "tip", "payment_id");

CREATE INDEX IF NOT EXISTS "asistan_kredi_hareketi_tenant_id_created_at_idx"
  ON "asistan_kredi_hareketi"("tenant_id", "created_at");

DO $$ BEGIN
  ALTER TABLE "asistan_kredi_hareketi"
    ADD CONSTRAINT "asistan_kredi_hareketi_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "asistan_paket_talebi" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "package_id" TEXT NOT NULL,
  "kredi_adedi" INTEGER NOT NULL,
  "fiyat_tl" INTEGER NOT NULL,
  "payment_reference" TEXT NOT NULL,
  "durum" "AsistanPaketTalepDurum" NOT NULL DEFAULT 'BEKLIYOR',
  "admin_notu" TEXT,
  "created_by_user_id" TEXT,
  "resolved_by_admin_id" TEXT,
  "resolved_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "asistan_paket_talebi_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "asistan_paket_talebi_kredi_adedi_pos" CHECK ("kredi_adedi" > 0),
  CONSTRAINT "asistan_paket_talebi_fiyat_tl_nonneg" CHECK ("fiyat_tl" >= 0)
);

CREATE UNIQUE INDEX IF NOT EXISTS "asistan_paket_talebi_payment_reference_key"
  ON "asistan_paket_talebi"("payment_reference");

CREATE INDEX IF NOT EXISTS "asistan_paket_talebi_tenant_id_durum_created_at_idx"
  ON "asistan_paket_talebi"("tenant_id", "durum", "created_at");

CREATE INDEX IF NOT EXISTS "asistan_paket_talebi_durum_created_at_idx"
  ON "asistan_paket_talebi"("durum", "created_at");

-- Aynı tenant + paket için yalnız bir bekleyen talep.
CREATE UNIQUE INDEX IF NOT EXISTS "asistan_paket_talebi_tenant_package_bekliyor_uidx"
  ON "asistan_paket_talebi"("tenant_id", "package_id")
  WHERE "durum" = 'BEKLIYOR';

DO $$ BEGIN
  ALTER TABLE "asistan_paket_talebi"
    ADD CONSTRAINT "asistan_paket_talebi_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;
