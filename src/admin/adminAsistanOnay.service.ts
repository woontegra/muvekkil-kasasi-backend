/**
 * Platform Admin — Yapay zekâ (Kasa Asistanı) bilgilendirme onayları.
 * Kaynak: audit_log (ASISTAN_ETKINLESTIRILDI / ASISTAN_KAPATILDI). Yalnız okuma; kayıt değiştirilemez, silinemez.
 */
import type { Prisma } from '@prisma/client'
import { prisma } from '../lib/prisma.js'
import { ASISTAN_METIN_SURUM } from '../asistan/asistan.service.js'

export type AdminAsistanOnaySatiri = {
  id: string
  islem: 'ONAY' | 'KAPATMA'
  tarih: string
  tenantId: string | null
  buroAdi: string | null
  musteriNo: string | null
  adSoyad: string | null
  kullaniciAdi: string | null
  eposta: string | null
  metinSurum: number | null
  metin: string | null
  ipAdresi: string | null
  cihaz: string | null
}

const yazi = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null)

export async function adminAsistanOnaylari(input: {
  islem?: 'ONAY' | 'KAPATMA'
  arama?: string
  limit: number
  offset: number
}): Promise<{ toplam: number; guncelSurum: number; items: AdminAsistanOnaySatiri[] }> {
  const aksiyonlar =
    input.islem === 'ONAY'
      ? ['ASISTAN_ETKINLESTIRILDI']
      : input.islem === 'KAPATMA'
        ? ['ASISTAN_KAPATILDI']
        : ['ASISTAN_ETKINLESTIRILDI', 'ASISTAN_KAPATILDI']
  const where: Prisma.AuditLogWhereInput = { action: { in: aksiyonlar } }
  const a = input.arama?.trim()
  if (a) {
    where.OR = [
      { tenant: { is: { buroAdi: { contains: a, mode: 'insensitive' } } } },
      { user: { is: { adSoyad: { contains: a, mode: 'insensitive' } } } },
      { user: { is: { eposta: { contains: a, mode: 'insensitive' } } } },
      // Büro/kullanıcı silinmişse yalnız kaydın içindeki bilgi kalır.
      { meta: { path: ['buroAdi'], string_contains: a } },
      { meta: { path: ['adSoyad'], string_contains: a } },
      { meta: { path: ['eposta'], string_contains: a } }
    ]
  }
  const [toplam, rows] = await Promise.all([
    prisma.auditLog.count({ where }),
    prisma.auditLog.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: input.limit,
      skip: input.offset,
      select: {
        id: true,
        action: true,
        createdAt: true,
        tenantId: true,
        meta: true,
        ipAddress: true,
        userAgent: true,
        tenant: { select: { buroAdi: true, musteriNo: true } },
        user: { select: { adSoyad: true, kullaniciAdi: true, eposta: true } }
      }
    })
  ])
  return {
    toplam,
    guncelSurum: ASISTAN_METIN_SURUM,
    items: rows.map((r) => {
      const m = (r.meta ?? {}) as Record<string, unknown>
      const onay = r.action === 'ASISTAN_ETKINLESTIRILDI'
      return {
        id: r.id,
        islem: onay ? 'ONAY' : 'KAPATMA',
        tarih: r.createdAt.toISOString(),
        tenantId: r.tenantId,
        // Önce onay anındaki bilgi; eski kayıtlarda yoksa bugünkü bilgi.
        buroAdi: yazi(m.buroAdi) ?? r.tenant?.buroAdi ?? null,
        musteriNo: yazi(m.musteriNo) ?? r.tenant?.musteriNo ?? null,
        adSoyad: yazi(m.adSoyad) ?? r.user?.adSoyad ?? null,
        kullaniciAdi: yazi(m.kullaniciAdi) ?? r.user?.kullaniciAdi ?? null,
        eposta: yazi(m.eposta) ?? r.user?.eposta ?? null,
        // Sürüm numarası eklenmeden önceki onaylar 1. sürümdür.
        metinSurum: onay ? Number(m.metinSurum ?? 1) : null,
        metin: onay ? yazi(m.kvkkMetni) : null,
        ipAdresi: r.ipAddress,
        cihaz: r.userAgent
      }
    })
  }
}
