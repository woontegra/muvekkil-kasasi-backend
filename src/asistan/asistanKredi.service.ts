/**
 * Kasa Asistanı kredi sistemi.
 *  - Her büroya lisans yılı başına 300 ücretsiz kredi (ilk kullanımda / yıl dönünce kendiliğinden eklenir).
 *  - 1 komut = 1 kredi, belge (fotoğraf/PDF) okutma = 2 kredi. Kredi, yapay zekâ cevap verdikten sonra düşer.
 *  - Ek kredi paketleri WhatsApp paketleri gibi satılır: talep → Havale/EFT → Platform Admin onayı.
 * Bakiye + hareket aynı transaction; dönem / ödeme idempotent.
 */
import { AsistanKrediHareketTipi, AsistanPaketTalepDurum, Prisma } from '@prisma/client'
import { randomInt, randomUUID } from 'node:crypto'
import { prisma } from '../lib/prisma.js'
import { AppError } from '../middleware/errorHandler.js'
import { sendAdminAsistanPaketTalepEmail } from '../mail/mail.service.js'

export const ASISTAN_YILLIK_UCRETSIZ_KREDI = 300 as const
export const ASISTAN_KOMUT_KREDI = 1 as const
export const ASISTAN_BELGE_KREDI = 2 as const
export const ASISTAN_KREDI_DUSUK_ESIK = 20 as const

/** Fiyatlar KDV dahil, TL. Fiyat/adet yalnız buradan; client gönderemez. */
export type AsistanKrediPaketi = { id: string; krediAdedi: number; label: string; fiyatTL: number; aktif: boolean }

export const ASISTAN_KREDI_PAKETLERI: readonly AsistanKrediPaketi[] = [
  { id: 'as_250', krediAdedi: 250, label: '250 kredi', fiyatTL: 300, aktif: true },
  { id: 'as_500', krediAdedi: 500, label: '500 kredi', fiyatTL: 550, aktif: true },
  { id: 'as_1000', krediAdedi: 1000, label: '1.000 kredi', fiyatTL: 1000, aktif: true },
  { id: 'as_2500', krediAdedi: 2500, label: '2.500 kredi', fiyatTL: 2250, aktif: true }
] as const

export function listAsistanKrediPaketleri(): AsistanKrediPaketi[] {
  return ASISTAN_KREDI_PAKETLERI.map((p) => ({ ...p }))
}

function paketBul(id: string): AsistanKrediPaketi | null {
  const hit = ASISTAN_KREDI_PAKETLERI.find((p) => p.id === id.trim())
  return hit ? { ...hit } : null
}

type Tx = Prisma.TransactionClient

async function cuzdanHazirla(tenantId: string): Promise<void> {
  await prisma.asistanKredisi.upsert({
    where: { tenantId },
    create: { id: randomUUID(), tenantId, bakiye: 0 },
    update: {}
  })
}

async function cuzdanKilitle(tx: Tx, tenantId: string): Promise<number> {
  const rows = await tx.$queryRaw<Array<{ bakiye: number }>>`
    SELECT bakiye FROM asistan_kredisi WHERE tenant_id = ${tenantId} FOR UPDATE
  `
  if (!rows[0]) throw new AppError(500, 'Asistan kredi cüzdanı kilitlenemedi.', 'ASISTAN_KREDI_LOCK')
  return rows[0].bakiye
}

async function hareketYaz(
  tx: Tx,
  input: {
    tenantId: string
    tip: AsistanKrediHareketTipi
    miktar: number
    paymentId?: string | null
    donemKey?: string | null
    userId?: string | null
    aciklama?: string | null
  }
): Promise<{ oncekiBakiye: number; sonrakiBakiye: number }> {
  const onceki = await cuzdanKilitle(tx, input.tenantId)
  const sonraki = Math.max(0, onceki + input.miktar)
  await tx.asistanKredisi.update({ where: { tenantId: input.tenantId }, data: { bakiye: sonraki } })
  await tx.asistanKrediHareketi.create({
    data: {
      id: randomUUID(),
      tenantId: input.tenantId,
      tip: input.tip,
      miktar: sonraki - onceki,
      oncekiBakiye: onceki,
      sonrakiBakiye: sonraki,
      paymentId: input.paymentId ?? null,
      donemKey: input.donemKey ?? null,
      userId: input.userId ?? null,
      aciklama: input.aciklama ?? null
    }
  })
  return { oncekiBakiye: onceki, sonrakiBakiye: sonraki }
}

const YIL_MS = 365.25 * 24 * 60 * 60 * 1000

/** Lisans başlangıcından itibaren kaçıncı lisans yılındayız → dönem anahtarı. */
async function donemAnahtari(tenantId: string): Promise<string> {
  const t = await prisma.tenant.findUnique({
    where: { id: tenantId },
    select: { lisansBaslangicTarihi: true, createdAt: true }
  })
  const bas = t?.lisansBaslangicTarihi ?? t?.createdAt ?? new Date()
  const yil = Math.max(0, Math.floor((Date.now() - bas.getTime()) / YIL_MS))
  return `${bas.toISOString().slice(0, 10)}#${yil}`
}

/**
 * Bu lisans yılının ücretsiz kredisini tamamlar (idempotent).
 * Miktar sonradan artırılırsa (ör. 200 → 300), o yıl daha az almış büroya fark bir kez eklenir.
 */
async function yillikUcretsizKrediVer(tenantId: string): Promise<void> {
  const donemKey = await donemAnahtari(tenantId)
  const hedef = ASISTAN_YILLIK_UCRETSIZ_KREDI
  const verilen = await prisma.asistanKrediHareketi.aggregate({
    where: { tenantId, tip: AsistanKrediHareketTipi.YILLIK_UCRETSIZ, donemKey: { startsWith: donemKey } },
    _sum: { miktar: true },
    _count: true
  })
  const toplam = verilen._sum.miktar ?? 0
  if (toplam >= hedef) return
  const ilkMi = verilen._count === 0
  try {
    await prisma.$transaction((tx) =>
      hareketYaz(tx, {
        tenantId,
        tip: AsistanKrediHareketTipi.YILLIK_UCRETSIZ,
        miktar: hedef - toplam,
        // İlk verişte dönem anahtarı; fark eklemesinde hedefe özel anahtar (aynı fark iki kez eklenmez).
        donemKey: ilkMi ? donemKey : `${donemKey}#tamamla${hedef}`,
        aciklama: ilkMi
          ? `Lisans yılı ücretsiz asistan kredisi (${hedef})`
          : `Ücretsiz asistan kredisi ${hedef}'e tamamlandı (+${hedef - toplam})`
      })
    )
  } catch (err) {
    // Aynı anda iki istek: unique ihlali → zaten verilmiş.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') return
    throw err
  }
}

export async function asistanKrediBakiye(tenantId: string): Promise<number> {
  await cuzdanHazirla(tenantId)
  await yillikUcretsizKrediVer(tenantId)
  const w = await prisma.asistanKredisi.findUniqueOrThrow({ where: { tenantId }, select: { bakiye: true } })
  return w.bakiye
}

export function asistanIslemKredisi(belgeVar: boolean): number {
  return belgeVar ? ASISTAN_BELGE_KREDI : ASISTAN_KOMUT_KREDI
}

/** Komut öncesi: yeterli kredi yoksa hata. */
export async function asistanKrediYeterliMi(tenantId: string, gereken: number): Promise<void> {
  const bakiye = await asistanKrediBakiye(tenantId)
  if (bakiye < gereken) {
    throw new AppError(
      402,
      gereken > 1 && bakiye > 0
        ? `Belge okutma ${gereken} kredi gerektirir; kalan krediniz ${bakiye}. Kredi paketi alarak devam edebilirsiniz.`
        : 'Asistan krediniz bitti. Kredi paketi alarak kullanmaya devam edebilirsiniz.',
      'ASISTAN_KREDI_YETERSIZ'
    )
  }
}

/** Yapay zekâ cevap verdikten sonra kredi düşer. Bakiye 0'ın altına inmez. */
export async function asistanKrediDus(input: { tenantId: string; userId: string; miktar: number; aciklama: string }): Promise<number> {
  await cuzdanHazirla(input.tenantId)
  const r = await prisma.$transaction((tx) =>
    hareketYaz(tx, {
      tenantId: input.tenantId,
      tip: AsistanKrediHareketTipi.KULLANIM,
      miktar: -Math.abs(input.miktar),
      userId: input.userId,
      aciklama: input.aciklama
    })
  )
  return r.sonrakiBakiye
}

// ---------------------------------------------------------------- paket talepleri

export type AsistanPaketTalepDto = {
  id: string
  tenantId: string
  packageId: string
  krediAdedi: number
  fiyatTL: number
  paymentReference: string
  durum: AsistanPaketTalepDurum
  adminNotu: string | null
  createdAt: string
  approvedAt: string | null
}

type TalepRow = Prisma.AsistanPaketTalebiGetPayload<Record<string, never>>

function toDto(r: TalepRow): AsistanPaketTalepDto {
  return {
    id: r.id,
    tenantId: r.tenantId,
    packageId: r.packageId,
    krediAdedi: r.krediAdedi,
    fiyatTL: r.fiyatTL,
    paymentReference: r.paymentReference,
    durum: r.durum,
    adminNotu: r.adminNotu,
    createdAt: r.createdAt.toISOString(),
    approvedAt: r.approvedAt?.toISOString() ?? null
  }
}

function odemeReferansi(): string {
  const d = new Date()
  const tarih = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`
  return `AS-${tarih}-${randomInt(1000, 10000)}`
}

export async function asistanKrediOzet(tenantId: string) {
  const bakiye = await asistanKrediBakiye(tenantId)
  const bekleyen = await prisma.asistanPaketTalebi.findMany({
    where: { tenantId, durum: AsistanPaketTalepDurum.BEKLIYOR },
    select: { packageId: true }
  })
  return {
    bakiye,
    dusukBakiye: bakiye <= ASISTAN_KREDI_DUSUK_ESIK,
    yillikUcretsizKredi: ASISTAN_YILLIK_UCRETSIZ_KREDI,
    komutKredi: ASISTAN_KOMUT_KREDI,
    belgeKredi: ASISTAN_BELGE_KREDI,
    paketler: listAsistanKrediPaketleri(),
    bekleyenPackageIds: bekleyen.map((b) => b.packageId)
  }
}

export async function listAsistanPaketTalepleri(tenantId: string): Promise<AsistanPaketTalepDto[]> {
  const rows = await prisma.asistanPaketTalebi.findMany({ where: { tenantId }, orderBy: { createdAt: 'desc' }, take: 50 })
  return rows.map(toDto)
}

export async function createAsistanPaketTalebi(input: {
  tenantId: string
  userId: string
  packageId: string
}): Promise<{ talep: AsistanPaketTalepDto; alreadyExists: boolean }> {
  const paket = paketBul(input.packageId)
  if (!paket) throw new AppError(404, 'Kredi paketi bulunamadı.', 'ASISTAN_PAKET_NOT_FOUND')
  if (!paket.aktif) throw new AppError(409, 'Bu kredi paketi şu an satışta değil.', 'ASISTAN_PAKET_INACTIVE')

  const bekleyenBul = () =>
    prisma.asistanPaketTalebi.findFirst({
      where: { tenantId: input.tenantId, packageId: paket.id, durum: AsistanPaketTalepDurum.BEKLIYOR }
    })
  const existing = await bekleyenBul()
  if (existing) return { talep: toDto(existing), alreadyExists: true }

  for (let deneme = 0; deneme < 12; deneme++) {
    try {
      const row = await prisma.asistanPaketTalebi.create({
        data: {
          id: randomUUID(),
          tenantId: input.tenantId,
          packageId: paket.id,
          krediAdedi: paket.krediAdedi,
          fiyatTL: paket.fiyatTL,
          paymentReference: odemeReferansi(),
          createdByUserId: input.userId
        }
      })
      const talep = toDto(row)
      void adminBilgilendir(talep)
      return { talep, alreadyExists: false }
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        const again = await bekleyenBul()
        if (again) return { talep: toDto(again), alreadyExists: true }
        continue // referans çakıştı, yeniden üret
      }
      throw err
    }
  }
  throw new AppError(500, 'Ödeme referansı üretilemedi. Lütfen tekrar deneyin.', 'ASISTAN_PAKET_REF_FAILED')
}

async function adminBilgilendir(talep: AsistanPaketTalepDto): Promise<void> {
  try {
    const t = await prisma.tenant.findUnique({ where: { id: talep.tenantId }, select: { buroAdi: true } })
    await sendAdminAsistanPaketTalepEmail({
      buroAdi: t?.buroAdi ?? talep.tenantId,
      krediAdedi: talep.krediAdedi,
      fiyatTL: talep.fiyatTL,
      paymentReference: talep.paymentReference,
      talepCreatedAt: talep.createdAt
    })
  } catch (err) {
    console.error('[asistanKredi] admin bildirimi gönderilemedi', err instanceof Error ? err.message : err)
  }
}

// ---------------------------------------------------------------- Platform Admin

export async function adminListAsistanPaketTalepleri(opts: { durum?: AsistanPaketTalepDurum; limit?: number; offset?: number }) {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 100)
  const offset = Math.max(opts.offset ?? 0, 0)
  const where: Prisma.AsistanPaketTalebiWhereInput = opts.durum ? { durum: opts.durum } : {}
  const [items, total] = await Promise.all([
    prisma.asistanPaketTalebi.findMany({
      where,
      orderBy: [{ durum: 'asc' }, { createdAt: 'desc' }],
      take: limit,
      skip: offset,
      include: { tenant: { select: { buroAdi: true, musteriNo: true } } }
    }),
    prisma.asistanPaketTalebi.count({ where })
  ])
  return {
    total,
    items: items.map((r) => ({ ...toDto(r), buroAdi: r.tenant.buroAdi, musteriNo: r.tenant.musteriNo }))
  }
}

/** Onay: kredi + talep durumu tek transaction; aynı talep ikinci kez kredi eklemez. */
export async function adminOnaylaAsistanPaketTalebi(input: { talepId: string; adminId: string; adminNotu?: string | null }) {
  const ilk = await prisma.asistanPaketTalebi.findUnique({ where: { id: input.talepId } })
  if (!ilk) throw new AppError(404, 'Satın alma talebi bulunamadı.', 'ASISTAN_PAKET_TALEP_NOT_FOUND')
  await cuzdanHazirla(ilk.tenantId)

  return prisma.$transaction(async (tx) => {
    const talep = await tx.asistanPaketTalebi.findUniqueOrThrow({ where: { id: input.talepId } })
    if (talep.durum === AsistanPaketTalepDurum.ONAYLANDI) {
      const w = await tx.asistanKredisi.findUnique({ where: { tenantId: talep.tenantId }, select: { bakiye: true } })
      return { talep: toDto(talep), credit: { oncekiBakiye: w?.bakiye ?? 0, sonrakiBakiye: w?.bakiye ?? 0, alreadyApplied: true } }
    }
    if (talep.durum !== AsistanPaketTalepDurum.BEKLIYOR) {
      throw new AppError(409, 'Yalnız bekleyen talepler onaylanabilir.', 'ASISTAN_PAKET_TALEP_NOT_PENDING')
    }
    const credit = await hareketYaz(tx, {
      tenantId: talep.tenantId,
      tip: AsistanKrediHareketTipi.PAKET_SATIN_ALMA,
      miktar: talep.krediAdedi,
      paymentId: talep.id,
      aciklama: input.adminNotu?.trim() || `Asistan kredi paketi onaylandı (${talep.krediAdedi} kredi, ${talep.fiyatTL} TL)`
    })
    const updated = await tx.asistanPaketTalebi.update({
      where: { id: talep.id },
      data: {
        durum: AsistanPaketTalepDurum.ONAYLANDI,
        adminNotu: input.adminNotu?.trim() || talep.adminNotu,
        approvedByAdminId: input.adminId,
        approvedAt: new Date()
      }
    })
    return { talep: toDto(updated), credit: { ...credit, alreadyApplied: false } }
  })
}

export async function adminReddetAsistanPaketTalebi(input: { talepId: string; adminId: string; adminNotu?: string | null }) {
  const talep = await prisma.asistanPaketTalebi.findUnique({ where: { id: input.talepId } })
  if (!talep) throw new AppError(404, 'Satın alma talebi bulunamadı.', 'ASISTAN_PAKET_TALEP_NOT_FOUND')
  if (talep.durum !== AsistanPaketTalepDurum.BEKLIYOR) {
    throw new AppError(409, 'Yalnız bekleyen talepler reddedilebilir.', 'ASISTAN_PAKET_TALEP_NOT_PENDING')
  }
  const updated = await prisma.asistanPaketTalebi.update({
    where: { id: talep.id },
    data: {
      durum: AsistanPaketTalepDurum.REDDEDILDI,
      adminNotu: input.adminNotu?.trim() || null,
      approvedByAdminId: input.adminId,
      approvedAt: new Date()
    }
  })
  return toDto(updated)
}
