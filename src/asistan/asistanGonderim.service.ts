/**
 * Yapay zekâya gönderilenlerin kaydı (denetim/ispat için).
 * audit_log içinde ASISTAN_GONDERIM olarak durur; giden içerik ne ise (maskelenmiş haliyle) o yazılır.
 * Belge içeriği ve kodların gerçek karşılığı saklanmaz. Süresi dolan kayıtlar kendiliğinden silinir.
 */
import { Prisma, UserRole } from '@prisma/client'
import { prisma } from '../lib/prisma.js'
import { writeAuditLog } from '../audit/audit.service.js'
import type { ClaudeMessage } from './asistanClaude.js'

export const AKSIYON_GONDERIM = 'ASISTAN_GONDERIM'
/** Silme işleminin kaydı (ne zaman, kaç kayıt; içerik yok). Silinmez. */
export const AKSIYON_GONDERIM_SILINDI = 'ASISTAN_GONDERIM_SILINDI'
export const GONDERIM_SAKLAMA_GUN = 365

export type GizlenenSayilari = Record<string, number>

/** İstek gövdesindeki mesajların kopyası; belge verisi yerine açıklama konur. */
export function gonderilenKopya(messages: ClaudeMessage[]): unknown {
  return JSON.parse(
    JSON.stringify(messages, (k, v) => (k === 'source' ? { not: 'Ofis gideri belgesi gönderildi; içeriği saklanmaz.' } : v))
  )
}

/** Giden içerikteki farklı kodlar, türüne göre: { MUVEKKIL: 1, DOSYA: 2 }. */
export function gizlenenleriSay(icerik: unknown): GizlenenSayilari {
  const say: GizlenenSayilari = {}
  for (const k of new Set(JSON.stringify(icerik).match(/\[[A-Z]+_\d+\]/g) ?? [])) {
    const tur = k.slice(1, k.lastIndexOf('_'))
    say[tur] = (say[tur] ?? 0) + 1
  }
  return say
}

export async function gonderimKaydet(input: {
  tenantId: string
  userId: string
  adSoyad: string | null
  komut: string
  icerik: unknown
  kalemler: string[]
  belge: boolean
  kaynak: 'web' | 'mobil'
}): Promise<void> {
  await writeAuditLog({
    tenantId: input.tenantId,
    userId: input.userId,
    action: AKSIYON_GONDERIM,
    entityType: 'ASISTAN',
    meta: {
      adSoyad: input.adSoyad,
      komut: input.komut,
      icerik: input.icerik,
      kalemler: input.kalemler,
      gizlenen: gizlenenleriSay(input.icerik),
      belge: input.belge,
      kaynak: input.kaynak
    }
  })
}

type Satir = {
  id: string
  tarih: string
  adSoyad: string | null
  belge: boolean
  kaynak: string
  gizlenen: GizlenenSayilari
}
export type GonderimSatiri = Satir & { komut: string; icerik: unknown; kalemler: string[] }
export type AdminGonderimSatiri = Satir & { tenantId: string | null; buroAdi: string | null; musteriNo: string | null }

type Meta = Partial<{ adSoyad: string; komut: string; icerik: unknown; kalemler: string[]; gizlenen: GizlenenSayilari; belge: boolean; kaynak: string }>

function satir(r: { id: string; createdAt: Date; meta: unknown; user: { adSoyad: string } | null }): Satir {
  const m = (r.meta ?? {}) as Meta
  return {
    id: r.id,
    tarih: r.createdAt.toISOString(),
    adSoyad: m.adSoyad ?? r.user?.adSoyad ?? null,
    belge: m.belge === true,
    kaynak: m.kaynak ?? 'web',
    gizlenen: m.gizlenen ?? {}
  }
}

/** Büro içi liste: büro sahibi herkesin, diğer roller yalnız kendi gönderimlerini görür. */
export async function gonderimListesi(a: {
  tenantId: string
  userId: string
  role: UserRole
  limit: number
  offset: number
}): Promise<{ toplam: number; items: GonderimSatiri[] }> {
  const where: Prisma.AuditLogWhereInput = {
    tenantId: a.tenantId,
    action: AKSIYON_GONDERIM,
    ...(a.role === UserRole.BURO_SAHIBI ? {} : { userId: a.userId })
  }
  const [toplam, rows] = await Promise.all([
    prisma.auditLog.count({ where }),
    prisma.auditLog.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: a.limit,
      skip: a.offset,
      select: { id: true, createdAt: true, meta: true, user: { select: { adSoyad: true } } }
    })
  ])
  return {
    toplam,
    items: rows.map((r) => {
      const m = (r.meta ?? {}) as Meta
      return { ...satir(r), komut: m.komut ?? '', icerik: m.icerik ?? null, kalemler: m.kalemler ?? [] }
    })
  }
}

/** Platform admin: yalnız kim/ne zaman/kaç bilgi gizlendi. Büronun komut metni bilerek DÖNDÜRÜLMEZ. */
export async function adminGonderimListesi(a: {
  limit: number
  offset: number
}): Promise<{ toplam: number; items: AdminGonderimSatiri[]; silmeler: { tarih: string; adet: number }[] }> {
  const where: Prisma.AuditLogWhereInput = { action: AKSIYON_GONDERIM, tenantId: { not: null } }
  const [toplam, rows, silmeler] = await Promise.all([
    prisma.auditLog.count({ where }),
    prisma.auditLog.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: a.limit,
      skip: a.offset,
      select: {
        id: true,
        createdAt: true,
        meta: true,
        tenantId: true,
        user: { select: { adSoyad: true } },
        tenant: { select: { buroAdi: true, musteriNo: true } }
      }
    }),
    prisma.auditLog.findMany({
      where: { action: AKSIYON_GONDERIM_SILINDI },
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: { createdAt: true, meta: true }
    })
  ])
  return {
    toplam,
    silmeler: silmeler.map((r) => ({ tarih: r.createdAt.toISOString(), adet: Number((r.meta as { adet?: number } | null)?.adet ?? 0) })),
    items: rows.map((r) => ({
      ...satir(r),
      tenantId: r.tenantId,
      buroAdi: r.tenant?.buroAdi ?? null,
      musteriNo: r.tenant?.musteriNo ?? null
    }))
  }
}

/** Yalnız gönderim kayıtlarını siler: süresi dolanlar ve bürosu silinmiş olanlar. Onay kayıtlarına dokunmaz. */
export async function suresiDolanGonderimleriSil(simdi = new Date()): Promise<number> {
  const sinir = new Date(simdi.getTime() - GONDERIM_SAKLAMA_GUN * 24 * 60 * 60 * 1000)
  const r = await prisma.auditLog.deleteMany({
    where: { action: AKSIYON_GONDERIM, OR: [{ createdAt: { lt: sinir } }, { tenantId: null }] }
  })
  if (r.count > 0) {
    await writeAuditLog({ action: AKSIYON_GONDERIM_SILINDI, entityType: 'ASISTAN', meta: { adet: r.count, sinirTarihi: sinir.toISOString(), saklamaGun: GONDERIM_SAKLAMA_GUN } })
  }
  return r.count
}
