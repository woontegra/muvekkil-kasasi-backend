import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'

process.env.DATABASE_URL = 'postgresql://invalid:invalid@127.0.0.1:1/invalid'
process.env.JWT_SECRET = 'test-jwt-secret-1234567890'
process.env.NODE_ENV = 'test'
process.env.WHATSAPP_AUTOMATION_ENABLED = 'true'
process.env.WHATSAPP_CLOUD_API_ENABLED = 'true'

type Row = Record<string, unknown>

const TENANT = 'tenant-a'
const OTHER_TENANT = 'tenant-b'

let ayarlar: Row[] = []
let taksitler: Row[] = []
let kurallar: Row[] = []
let planEntities: Row[] = []
let isler: Row[] = []
let idSeq = 0

function nextId(prefix: string): string {
  idSeq += 1
  return `${prefix}-${idSeq}`
}

function matchValue(actual: unknown, cond: unknown): boolean {
  if (cond && typeof cond === 'object' && !(cond instanceof Date)) {
    const c = cond as Row
    if ('in' in c) return (c.in as unknown[]).includes(actual)
    if ('gte' in c || 'lt' in c) {
      const t = (actual as Date).getTime()
      if (c.gte && t < (c.gte as Date).getTime()) return false
      if (c.lt && t >= (c.lt as Date).getTime()) return false
      return true
    }
    return matches(actual as Row, c)
  }
  return actual === cond
}

function matches(row: Row, where: Row | undefined): boolean {
  if (!where) return true
  return Object.entries(where).every(([k, v]) => matchValue(row[k], v))
}

const { Prisma, BildirimIsDurumu } = await import('@prisma/client')

const delegates: Record<string, Record<string, (...a: never[]) => unknown>> = {
  tahsilatBildirimAyar: {
    findUnique: async (q: { where: Row }) => ayarlar.find((r) => matches(r, q.where)) ?? null
  },
  tahsilatBildirimIsi: {
    findMany: async (q: { where: Row }) =>
      isler
        .filter((r) => matches(r, q.where))
        .map((r) => ({ ...r, taksit: taksitler.find((t) => t.id === r.taksitId) })),
    create: async (q: { data: Row }) => {
      if (isler.some((r) => r.idempotencyKey === q.data.idempotencyKey)) {
        throw new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
          code: 'P2002',
          clientVersion: 'test'
        })
      }
      const row = { id: nextId('is'), ...q.data }
      isler.push(row)
      return row
    },
    updateMany: async (q: { where: Row; data: Row }) => {
      const rows = isler.filter((r) => matches(r, q.where))
      for (const r of rows) Object.assign(r, q.data)
      return { count: rows.length }
    },
    update: async (q: { where: Row; data: Row }) => {
      const row = isler.find((r) => matches(r, q.where))
      if (!row) throw new Error('Kayıt yok')
      return Object.assign(row, q.data)
    },
    count: async (q: { where: Row }) => isler.filter((r) => matches(r, q.where)).length
  },
  whatsAppBaglanti: {
    findUnique: async () => ({ durum: 'BAGLI' }),
    upsert: async () => ({})
  },
  vekaletTaksiti: {
    findMany: async (q: { where: { tenantId: string } }) =>
      taksitler.filter((t) => t.tenantId === q.where.tenantId)
  },
  bildirimPlanEntity: {
    findUnique: async (q: { where: { tenantId_entityType_entityId_kanal: Row } }) => {
      const k = q.where.tenantId_entityType_entityId_kanal
      return planEntities.find((p) => p.tenantId === k.tenantId && p.entityId === k.entityId) ?? null
    }
  },
  bildirimPlanKural: { findMany: async () => [] },
  tahsilatBildirimKurali: {
    findMany: async (q: { where: Row }) => kurallar.filter((r) => r.tenantId === q.where.tenantId),
    upsert: async () => ({})
  },
  tahsilatBildirimSablonu: { upsert: async () => ({}) }
}

const fakePrisma: Record<string, unknown> = new Proxy(
  {
    $queryRaw: async () => [{ exists: false }],
    $executeRaw: async () => 0
  } as Record<string, unknown>,
  {
    get(target, prop: string) {
      if (prop in target) return target[prop]
      if (prop in delegates) return delegates[prop]
      if (prop === 'then') return undefined
      throw new Error(`Beklenmeyen prisma erişimi: ${String(prop)}`)
    }
  }
)

;(globalThis as unknown as { prisma: unknown }).prisma = fakePrisma

const { planJobsForTenant } = await import('./planner.service.js')
const { bugunGonderimAtlamaOzeti } = await import('./gonderimAtlamaOzeti.service.js')
const { addDaysYmd, planAtFromYmdAndMinutes, ymdTr } = await import('./time.js')

const todayYmd = ymdTr(new Date())
const dayAt = (ymd: string) => planAtFromYmdAndMinutes(ymd, 720)

function taksit(id: string, opts: Partial<{
  tenantId: string
  vadeYmd: string
  tutar: number
  odenen: number
  izin: boolean
  dosyaAktif: boolean
}> = {}): Row {
  return {
    id,
    tenantId: opts.tenantId ?? TENANT,
    muvekkilId: `m-${id}`,
    dosyaId: `d-${id}`,
    tutar: opts.tutar ?? 1000,
    vadeTarihi: dayAt(opts.vadeYmd ?? todayYmd),
    odemeler: opts.odenen ? [{ tutar: opts.odenen }] : [],
    dosya: { id: `d-${id}`, otomatikBildirimAktif: opts.dosyaAktif ?? true },
    muvekkil: { id: `m-${id}`, otomatikBildirimIzni: opts.izin ?? true }
  }
}

function kural(gonderimSaatiDk = 0, aktifMi = true, tenantId = TENANT): Row {
  return {
    tenantId,
    kuralTuru: 'VADE_GUNU',
    aktifMi,
    gunOffset: 0,
    gonderimSaatiDk,
    metaSablonId: null
  }
}

beforeEach(() => {
  ayarlar = [{ tenantId: TENANT, otomasyonAktif: true }, { tenantId: OTHER_TENANT, otomasyonAktif: true }]
  taksitler = []
  kurallar = [kural()]
  planEntities = []
  isler = []
})

describe('planlayıcı sonuç özeti', () => {
  it('nedenleri açık taksit başına sayar; ödenmiş taksitleri özete katmaz', async () => {
    taksitler = [
      taksit('odenmis', { odenen: 1000 }),
      taksit('izinsiz', { izin: false }),
      taksit('dosya-kapali', { dosyaAktif: false }),
      taksit('gelecek', { vadeYmd: addDaysYmd(todayYmd, 10) }),
      taksit('daha-gelecek', { vadeYmd: addDaysYmd(todayYmd, 30) }),
      taksit('gecmis', { vadeYmd: addDaysYmd(todayYmd, -1) }),
      taksit('plan-kapali'),
      taksit('bugun')
    ]
    planEntities = [{ tenantId: TENANT, entityId: 'plan-kapali', mode: 'KAPALI', planVersion: 1, id: 'pe-1' }]

    const res = await planJobsForTenant(TENANT)
    assert.equal(res.skipped, false)
    assert.equal(res.created, 1)
    assert.deepEqual(res.ozet, {
      acikTaksit: 7,
      yeniPlanlananTaksit: 1,
      saatiBekleyenYeniIs: 0,
      nedenler: {
        MUVEKKIL_IZNI_KAPALI: 1,
        DOSYA_OTOMASYONU_KAPALI: 1,
        HATIRLATMA_GUNU_GELMEDI: 2,
        HATIRLATMA_GUNU_GECTI: 1,
        PLAN_KAPALI: 1
      },
      enYakinPlanYmd: addDaysYmd(todayYmd, 10)
    })
  })

  it('iş oluşturma davranışı korunur (durum, anahtar, saat)', async () => {
    taksitler = [taksit('bugun')]
    kurallar = [kural(540)]
    await planJobsForTenant(TENANT)
    assert.equal(isler.length, 1)
    const job = isler[0]
    assert.equal(job.durum, BildirimIsDurumu.PLANLANDI)
    assert.equal(job.tenantId, TENANT)
    assert.equal(job.idempotencyKey, `${TENANT}|bugun|VADE_GUNU|WHATSAPP|${todayYmd}|VARSAYILAN|v1`)
    assert.equal((job.planlananAt as Date).getTime(), planAtFromYmdAndMinutes(todayYmd, 540).getTime())
  })

  it('gönderim saati bugün daha sonra olan yeni işleri ayrıca sayar', async () => {
    taksitler = [taksit('bugun')]
    kurallar = [kural(1439)]
    const res = await planJobsForTenant(TENANT)
    const beklenen = planAtFromYmdAndMinutes(todayYmd, 1439).getTime() > Date.now() ? 1 : 0
    assert.equal(res.ozet?.saatiBekleyenYeniIs, beklenen)
  })

  it('ikinci çalıştırmada bekleyen iş ZATEN_PLANLANDI sayılır, yeni iş oluşmaz', async () => {
    taksitler = [taksit('bugun')]
    await planJobsForTenant(TENANT)
    const res = await planJobsForTenant(TENANT)
    assert.equal(res.created, 0)
    assert.equal(isler.length, 1)
    assert.deepEqual(res.ozet?.nedenler, { ZATEN_PLANLANDI: 1 })
    assert.equal(res.ozet?.yeniPlanlananTaksit, 0)
  })

  it('bugünkü iş artık bekleyen değilse BUGUN_ZATEN_ISLENDI sayılır ve dokunulmaz', async () => {
    taksitler = [taksit('bugun')]
    await planJobsForTenant(TENANT)
    isler[0].durum = BildirimIsDurumu.GONDERILDI
    const res = await planJobsForTenant(TENANT)
    assert.equal(res.created, 0)
    assert.deepEqual(res.ozet?.nedenler, { BUGUN_ZATEN_ISLENDI: 1 })
    assert.equal(isler[0].durum, BildirimIsDurumu.GONDERILDI)
  })

  it('aktif kural yoksa AKTIF_KURAL_YOK', async () => {
    taksitler = [taksit('bugun')]
    kurallar = [kural(0, false)]
    const res = await planJobsForTenant(TENANT)
    assert.equal(res.created, 0)
    assert.deepEqual(res.ozet?.nedenler, { AKTIF_KURAL_YOK: 1 })
  })

  it('büro otomasyonu kapalıysa atlanır ve özet üretilmez', async () => {
    ayarlar = [{ tenantId: TENANT, otomasyonAktif: false }]
    taksitler = [taksit('bugun')]
    const res = await planJobsForTenant(TENANT)
    assert.equal(res.skipped, true)
    assert.equal(res.reason, 'otomasyon_kapali')
    assert.equal(res.ozet, undefined)
    assert.equal(isler.length, 0)
  })

  it('özet yalnızca istenen tenantın taksitlerini sayar', async () => {
    taksitler = [taksit('a1'), taksit('b1', { tenantId: OTHER_TENANT }), taksit('b2', { tenantId: OTHER_TENANT })]
    const res = await planJobsForTenant(TENANT)
    assert.equal(res.ozet?.acikTaksit, 1)
    assert.ok(isler.every((j) => j.tenantId === TENANT))
  })
})

describe('gönderim aşaması atlama özeti', () => {
  it('bugünkü ATLANDI işlerini şablon / para birimi koduna göre yalnızca bu tenant için sayar', async () => {
    const bugun = planAtFromYmdAndMinutes(todayYmd, 600)
    const dun = planAtFromYmdAndMinutes(addDaysYmd(todayYmd, -1), 600)
    isler = [
      { tenantId: TENANT, durum: 'ATLANDI', planlananAt: bugun, sonProviderHataKodu: 'UYGUN_TEMPLATE_YOK' },
      { tenantId: TENANT, durum: 'ATLANDI', planlananAt: bugun, sonProviderHataKodu: 'PARA_BIRIMI_SABLON_YOK' },
      { tenantId: TENANT, durum: 'ATLANDI', planlananAt: bugun, sonProviderHataKodu: 'PARA_BIRIMI_SABLON_UYUMSUZ' },
      { tenantId: TENANT, durum: 'ATLANDI', planlananAt: dun, sonProviderHataKodu: 'UYGUN_TEMPLATE_YOK' },
      { tenantId: TENANT, durum: 'ATLANDI', planlananAt: bugun, sonProviderHataKodu: null },
      { tenantId: TENANT, durum: 'GONDERILDI', planlananAt: bugun, sonProviderHataKodu: 'UYGUN_TEMPLATE_YOK' },
      { tenantId: OTHER_TENANT, durum: 'ATLANDI', planlananAt: bugun, sonProviderHataKodu: 'UYGUN_TEMPLATE_YOK' }
    ]
    assert.deepEqual(await bugunGonderimAtlamaOzeti(TENANT), { sablonEksik: 1, paraBirimiUyumsuz: 2 })
  })
})
