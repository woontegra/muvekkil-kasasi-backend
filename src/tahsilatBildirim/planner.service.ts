import {
  BildirimIsDurumu,
  BildirimKanali,
  BildirimKuralTuru,
  Prisma,
  VekaletTaksitOdemeDurumu
} from '@prisma/client'
import { prisma } from '../lib/prisma.js'
import { env } from '../config/env.js'
import { ensureTenantBildirimDefaults } from './settings.service.js'
import { evaluateAutoBildirimEligibility } from './eligibility.service.js'
import { mapTaksitOtomatikBildirimAktif } from './taksitBildirimColumn.js'
import { addDaysYmd, planAtFromYmdAndMinutes, ymdTr } from './time.js'
import { isWhatsAppBaglantiConnected } from './connection.public.js'
import { BildirimPlanModu } from '@prisma/client'
import { loadEffectiveTaksitRules, resolveTaksitPlanMode } from './bildirimPlan.service.js'
import type { EffectiveTaksitRule } from './bildirimPlan.service.js'

function sumOdeme(tutarlar: { tutar: { toString: () => string } }[]): number {
  return tutarlar.reduce((s, o) => s + Number(o.tutar), 0)
}

function targetYmdForRule(
  vadeYmd: string,
  kuralTuru: BildirimKuralTuru,
  gunOffset: number
): string {
  switch (kuralTuru) {
    case BildirimKuralTuru.VADEDEN_ONCE:
      return addDaysYmd(vadeYmd, -gunOffset)
    case BildirimKuralTuru.VADE_GUNU:
      return vadeYmd
    case BildirimKuralTuru.VADE_SONRASI:
      return addDaysYmd(vadeYmd, gunOffset)
    default:
      return vadeYmd
  }
}

function idempotencyKey(
  tenantId: string,
  taksitId: string,
  kuralTuru: BildirimKuralTuru,
  kanal: BildirimKanali,
  planYmd: string,
  planKaynagi: string,
  planVersion: number
): string {
  return `${tenantId}|${taksitId}|${kuralTuru}|${kanal}|${planYmd}|${planKaynagi}|v${planVersion}`
}

/** Açık (borcu kalan) taksitte bu çalıştırmada yeni iş oluşmamasının ana nedeni — taksit başına bir. */
export type PlanAtlamaNedeni =
  | 'PLAN_KAPALI'
  | 'MUVEKKIL_IZNI_KAPALI'
  | 'DOSYA_OTOMASYONU_KAPALI'
  | 'TAKSIT_SESSIZDE'
  | 'AKTIF_KURAL_YOK'
  | 'HATIRLATMA_GUNU_GELMEDI'
  | 'HATIRLATMA_GUNU_GECTI'
  | 'ZATEN_PLANLANDI'
  | 'BUGUN_ZATEN_ISLENDI'

export type PlanOzeti = {
  acikTaksit: number
  yeniPlanlananTaksit: number
  /** Yeni işlerden gönderim saati bugün daha sonra olanlar. */
  saatiBekleyenYeniIs: number
  nedenler: Partial<Record<PlanAtlamaNedeni, number>>
  /** HATIRLATMA_GUNU_GELMEDI taksitleri içinde en yakın plan günü (YYYY-MM-DD, TR). */
  enYakinPlanYmd: string | null
}

export type PlanJobsResult = {
  tenantId: string
  skipped: boolean
  reason?: string
  created: number
  cancelled: number
  ozet?: PlanOzeti
}

type KuralSonucu =
  | 'OLUSTURULDU'
  | 'HATIRLATMA_GUNU_GELMEDI'
  | 'HATIRLATMA_GUNU_GECTI'
  | 'ZATEN_PLANLANDI'
  | 'BUGUN_ZATEN_ISLENDI'

const KURAL_SONUCU_ONCELIK: Exclude<KuralSonucu, 'OLUSTURULDU'>[] = [
  'ZATEN_PLANLANDI',
  'BUGUN_ZATEN_ISLENDI',
  'HATIRLATMA_GUNU_GELMEDI',
  'HATIRLATMA_GUNU_GECTI'
]

const ELIGIBILITY_NEDENI: Record<string, PlanAtlamaNedeni> = {
  MUVEKKIL: 'MUVEKKIL_IZNI_KAPALI',
  DOSYA: 'DOSYA_OTOMASYONU_KAPALI',
  TAKSIT: 'TAKSIT_SESSIZDE'
}

async function cancelObsoleteJobsForTenant(tenantId: string): Promise<number> {
  const pending = await prisma.tahsilatBildirimIsi.findMany({
    where: {
      tenantId,
      durum: { in: [BildirimIsDurumu.PLANLANDI, BildirimIsDurumu.KUYRUKTA] }
    },
    select: {
      id: true,
      taksitId: true,
      taksit: {
        select: {
          odemeDurumu: true,
          tutar: true,
          odemeler: { select: { tutar: true } }
        }
      }
    }
  })

  let cancelled = 0
  for (const job of pending) {
    const iptal = job.taksit.odemeDurumu === VekaletTaksitOdemeDurumu.IPTAL
    const kalan = Math.max(0, Number(job.taksit.tutar) - sumOdeme(job.taksit.odemeler))
    const kapandi = kalan <= 0.001
    if (!iptal && !kapandi) continue

    await prisma.tahsilatBildirimIsi.update({
      where: { id: job.id },
      data: {
        durum: BildirimIsDurumu.IPTAL_EDILDI,
        iptalNedeni: iptal ? 'Taksit iptal edildi' : 'Borç kapandı',
        lockedAt: null,
        lockedBy: null
      }
    })
    cancelled += 1
  }
  return cancelled
}

export async function planJobsForTenant(tenantId: string): Promise<PlanJobsResult> {
  if (!env.WHATSAPP_AUTOMATION_ENABLED) {
    return { tenantId, skipped: true, reason: 'whatsapp_automation_disabled', created: 0, cancelled: 0 }
  }

  await ensureTenantBildirimDefaults(tenantId)

  const ayar = await prisma.tahsilatBildirimAyar.findUnique({ where: { tenantId } })
  const cancelled = await cancelObsoleteJobsForTenant(tenantId)

  if (!ayar?.otomasyonAktif) {
    return { tenantId, skipped: true, reason: 'otomasyon_kapali', created: 0, cancelled }
  }

  const todayYmd = ymdTr(new Date())

  const baglanti = await prisma.whatsAppBaglanti.findUnique({
    where: { tenantId },
    select: { durum: true }
  })
  const useCloud =
    env.WHATSAPP_CLOUD_API_ENABLED && isWhatsAppBaglantiConnected(baglanti?.durum)
  const providerValue = useCloud ? 'WHATSAPP_CLOUD_API' : 'MANUAL_WHATSAPP'

  const taksitler = await prisma.vekaletTaksiti.findMany({
    where: {
      tenantId,
      odemeDurumu: { not: VekaletTaksitOdemeDurumu.IPTAL },
      dosya: { aktifMi: true },
      muvekkil: { aktifMi: true }
    },
    include: {
      odemeler: { select: { tutar: true } },
      dosya: { select: { id: true, otomatikBildirimAktif: true } },
      muvekkil: { select: { id: true, otomatikBildirimIzni: true } }
    }
  })

  let created = 0
  const taksitAktifMap = await mapTaksitOtomatikBildirimAktif(taksitler.map((t) => t.id))
  const now = new Date()
  const ozet: PlanOzeti = {
    acikTaksit: 0,
    yeniPlanlananTaksit: 0,
    saatiBekleyenYeniIs: 0,
    nedenler: {},
    enYakinPlanYmd: null
  }
  const say = (neden: PlanAtlamaNedeni): void => {
    ozet.nedenler[neden] = (ozet.nedenler[neden] ?? 0) + 1
  }

  for (const taksit of taksitler) {
    // Borcu kapanmış taksit hiçbir koşulda iş üretmez; özet yalnızca açık taksitleri sayar.
    const kalan = Math.max(0, Number(taksit.tutar) - sumOdeme(taksit.odemeler))
    if (kalan <= 0.001) continue
    ozet.acikTaksit += 1

    const planMode = await resolveTaksitPlanMode(tenantId, taksit.id)
    if (planMode.mode === BildirimPlanModu.KAPALI) {
      say('PLAN_KAPALI')
      continue
    }

    const elig = evaluateAutoBildirimEligibility({
      tenantOtomasyonAktif: true,
      muvekkilIzni: taksit.muvekkil.otomatikBildirimIzni,
      dosyaAktif: taksit.dosya.otomatikBildirimAktif,
      taksitAktif: taksitAktifMap.get(taksit.id) ?? true
    })
    if (!elig.eligible) {
      say(ELIGIBILITY_NEDENI[elig.blockingLevel] ?? 'TAKSIT_SESSIZDE')
      continue
    }

    const effectiveRules = await loadEffectiveTaksitRules(tenantId, taksit.id)
    const aktifKurallar = (effectiveRules ?? []).filter((r) => r.aktifMi)
    if (!aktifKurallar.length) {
      say('AKTIF_KURAL_YOK')
      continue
    }

    const vadeYmd = ymdTr(taksit.vadeTarihi)
    const sonuclar = new Set<KuralSonucu>()

    for (const rule of aktifKurallar) {
      const sonuc = await createTaksitJobFromRule({
        tenantId,
        taksit,
        rule,
        vadeYmd,
        todayYmd,
        kalan,
        providerValue,
        onCreated: (planlananAt) => {
          created += 1
          if (planlananAt.getTime() > now.getTime()) ozet.saatiBekleyenYeniIs += 1
        }
      })
      sonuclar.add(sonuc.durum)
      if (
        sonuc.durum === 'HATIRLATMA_GUNU_GELMEDI' &&
        (!ozet.enYakinPlanYmd || sonuc.planYmd < ozet.enYakinPlanYmd)
      ) {
        ozet.enYakinPlanYmd = sonuc.planYmd
      }
    }

    if (sonuclar.has('OLUSTURULDU')) {
      ozet.yeniPlanlananTaksit += 1
    } else {
      const neden = KURAL_SONUCU_ONCELIK.find((s) => sonuclar.has(s))
      if (neden) say(neden)
    }
  }

  return { tenantId, skipped: false, created, cancelled, ozet }
}

async function createTaksitJobFromRule(input: {
  tenantId: string
  taksit: {
    id: string
    muvekkilId: string
    dosyaId: string
  }
  rule: EffectiveTaksitRule
  vadeYmd: string
  todayYmd: string
  kalan: number
  providerValue: string
  onCreated: (planlananAt: Date) => void
}): Promise<{ durum: KuralSonucu; planYmd: string }> {
  const planYmd = targetYmdForRule(input.vadeYmd, input.rule.kuralTuru, input.rule.gunOffset)
  if (planYmd !== input.todayYmd) {
    return {
      durum: planYmd > input.todayYmd ? 'HATIRLATMA_GUNU_GELMEDI' : 'HATIRLATMA_GUNU_GECTI',
      planYmd
    }
  }

  const key = idempotencyKey(
    input.tenantId,
    input.taksit.id,
    input.rule.kuralTuru,
    BildirimKanali.WHATSAPP,
    planYmd,
    input.rule.planKaynagi,
    input.rule.planVersion
  )
  const planlananAt = planAtFromYmdAndMinutes(planYmd, input.rule.gonderimSaatiDk)

  try {
    await prisma.tahsilatBildirimIsi.create({
      data: {
        tenantId: input.tenantId,
        muvekkilId: input.taksit.muvekkilId,
        dosyaId: input.taksit.dosyaId,
        taksitId: input.taksit.id,
        kanal: BildirimKanali.WHATSAPP,
        provider: input.providerValue as 'WHATSAPP_CLOUD_API' | 'MANUAL_WHATSAPP',
        kuralTuru: input.rule.kuralTuru,
        planlananAt,
        kalanTutarSnapshot: new Prisma.Decimal(input.kalan.toFixed(2)),
        durum: BildirimIsDurumu.PLANLANDI,
        idempotencyKey: key,
        planKaynagi: input.rule.planKaynagi,
        planVersion: input.rule.planVersion,
        providerAdi: input.providerValue
      }
    })
    input.onCreated(planlananAt)
    return { durum: 'OLUSTURULDU', planYmd }
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      // Aynı idempotency: bekleyen işin saatini güncelle, ikinci mesaj oluşturma.
      const guncellenen = await prisma.tahsilatBildirimIsi.updateMany({
        where: {
          idempotencyKey: key,
          durum: { in: [BildirimIsDurumu.PLANLANDI, BildirimIsDurumu.KUYRUKTA] }
        },
        data: {
          planlananAt,
          lockedAt: null,
          lockedBy: null
        }
      })
      return {
        durum: guncellenen.count > 0 ? 'ZATEN_PLANLANDI' : 'BUGUN_ZATEN_ISLENDI',
        planYmd
      }
    }
    throw e
  }
}

export async function planJobsForAllTenants(): Promise<{
  tenants: number
  created: number
  cancelled: number
  results: PlanJobsResult[]
}> {
  const tenants = await prisma.tenant.findMany({
    where: { aktifMi: true },
    select: { id: true }
  })

  const results: PlanJobsResult[] = []
  let created = 0
  let cancelled = 0

  for (const t of tenants) {
    const r = await planJobsForTenant(t.id)
    results.push(r)
    created += r.created
    cancelled += r.cancelled
  }

  return { tenants: tenants.length, created, cancelled, results }
}
