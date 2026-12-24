/**
 * Platform Admin — Kasa Asistanı kullanım özeti (büro bazında).
 * Kaynaklar: audit_log (asistan açma/kapama + komutlar), asistan kredi cüzdanı/hareketleri, paket talepleri.
 * Yalnız okuma; hiçbir şey değiştirmez.
 */
import { prisma } from '../lib/prisma.js'

export type AdminAsistanKullanimSatiri = {
  tenantId: string
  buroAdi: string
  musteriNo: string | null
  demoMu: boolean
  durum: 'ACIK' | 'KAPALI' | 'HIC_ACILMADI'
  durumTarihi: string | null
  toplamKomut: number
  buAyKomut: number
  son30GunKomut: number
  mobilKomut: number
  sesliKomut: number
  belgeKomut: number
  kullananKisi: number
  sonKullanim: string | null
  kalanKredi: number | null
  kullanilanKredi: number
  satinAlinanKredi: number
  satinAlinanTL: number
}

type KomutRow = {
  tenant_id: string
  toplam: bigint
  bu_ay: bigint
  son30: bigint
  mobil: bigint
  sesli: bigint
  belge: bigint
  kisi: bigint
  son: Date | null
}

export async function adminAsistanKullanimOzeti(): Promise<{
  ozet: {
    acikBuro: number
    buAyKullananBuro: number
    buAyKomut: number
    toplamKomut: number
    satinAlinanTL: number
    bekleyenTalep: number
  }
  items: AdminAsistanKullanimSatiri[]
}> {
  const simdi = new Date()
  const UC_SAAT = 3 * 60 * 60 * 1000
  const ist = new Date(simdi.getTime() + UC_SAAT)
  const ayBasi = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), 1) - UC_SAAT) // İstanbul ay başı
  const otuzGun = new Date(simdi.getTime() - 30 * 24 * 60 * 60 * 1000)

  const [tenants, durumlar, komutlar, cuzdanlar, kullanim, satinAlim, bekleyenTalep] = await Promise.all([
    prisma.tenant.findMany({ select: { id: true, buroAdi: true, musteriNo: true, demoMu: true }, orderBy: { buroAdi: 'asc' } }),
    prisma.auditLog.findMany({
      where: { action: { in: ['ASISTAN_ETKINLESTIRILDI', 'ASISTAN_KAPATILDI'] }, tenantId: { not: null } },
      orderBy: { createdAt: 'desc' },
      distinct: ['tenantId'],
      select: { tenantId: true, action: true, createdAt: true }
    }),
    prisma.$queryRaw<KomutRow[]>`
      SELECT tenant_id,
             COUNT(*) AS toplam,
             COUNT(*) FILTER (WHERE created_at >= ${ayBasi}) AS bu_ay,
             COUNT(*) FILTER (WHERE created_at >= ${otuzGun}) AS son30,
             COUNT(*) FILTER (WHERE meta->>'kaynak' = 'mobil') AS mobil,
             COUNT(*) FILTER (WHERE meta->>'sesli' = 'true') AS sesli,
             COUNT(*) FILTER (WHERE meta->>'belge' IS NOT NULL) AS belge,
             COUNT(DISTINCT user_id) AS kisi,
             MAX(created_at) AS son
      FROM audit_log
      WHERE action = 'ASISTAN_KOMUT' AND tenant_id IS NOT NULL
      GROUP BY tenant_id
    `,
    prisma.asistanKredisi.findMany({ select: { tenantId: true, bakiye: true } }),
    prisma.asistanKrediHareketi.groupBy({ by: ['tenantId'], where: { tip: 'KULLANIM' }, _sum: { miktar: true } }),
    prisma.asistanPaketTalebi.groupBy({ by: ['tenantId'], where: { durum: 'ONAYLANDI' }, _sum: { krediAdedi: true, fiyatTL: true } }),
    prisma.asistanPaketTalebi.count({ where: { durum: 'BEKLIYOR' } })
  ])

  const durumMap = new Map(durumlar.map((d) => [d.tenantId!, d]))
  const komutMap = new Map(komutlar.map((k) => [k.tenant_id, k]))
  const cuzdanMap = new Map(cuzdanlar.map((c) => [c.tenantId, c.bakiye]))
  const kullanimMap = new Map(kullanim.map((k) => [k.tenantId, Math.abs(k._sum.miktar ?? 0)]))
  const satinMap = new Map(satinAlim.map((s) => [s.tenantId, s._sum]))

  const items: AdminAsistanKullanimSatiri[] = tenants.map((t) => {
    const d = durumMap.get(t.id)
    const k = komutMap.get(t.id)
    const s = satinMap.get(t.id)
    return {
      tenantId: t.id,
      buroAdi: t.buroAdi,
      musteriNo: t.musteriNo,
      demoMu: t.demoMu,
      durum: !d ? 'HIC_ACILMADI' : d.action === 'ASISTAN_ETKINLESTIRILDI' ? 'ACIK' : 'KAPALI',
      durumTarihi: d?.createdAt.toISOString() ?? null,
      toplamKomut: Number(k?.toplam ?? 0),
      buAyKomut: Number(k?.bu_ay ?? 0),
      son30GunKomut: Number(k?.son30 ?? 0),
      mobilKomut: Number(k?.mobil ?? 0),
      sesliKomut: Number(k?.sesli ?? 0),
      belgeKomut: Number(k?.belge ?? 0),
      kullananKisi: Number(k?.kisi ?? 0),
      sonKullanim: k?.son ? new Date(k.son).toISOString() : null,
      kalanKredi: cuzdanMap.get(t.id) ?? null,
      kullanilanKredi: kullanimMap.get(t.id) ?? 0,
      satinAlinanKredi: s?.krediAdedi ?? 0,
      satinAlinanTL: s?.fiyatTL ?? 0
    }
  })

  // En çok kullanan üstte; kullanmayanlar ada göre.
  items.sort((a, b) => b.son30GunKomut - a.son30GunKomut || b.toplamKomut - a.toplamKomut || a.buroAdi.localeCompare(b.buroAdi, 'tr'))

  return {
    ozet: {
      acikBuro: items.filter((i) => i.durum === 'ACIK').length,
      buAyKullananBuro: items.filter((i) => i.buAyKomut > 0).length,
      buAyKomut: items.reduce((t, i) => t + i.buAyKomut, 0),
      toplamKomut: items.reduce((t, i) => t + i.toplamKomut, 0),
      satinAlinanTL: items.reduce((t, i) => t + i.satinAlinanTL, 0),
      bekleyenTalep
    },
    items
  }
}
