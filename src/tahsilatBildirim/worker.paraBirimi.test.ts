import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { Prisma } from '@prisma/client'

type Update = { where: { id: string }; data: Record<string, unknown> }

let updates: Update[] = []
let denemeler: unknown[] = []
let job: Record<string, unknown>
let tenantSablonMetni: string | null = null
let fetchCalls = 0
let prismaErisimleri: string[] = []
let etkilesimliTransaction = 0

function makeJob(paraBirimi: unknown): Record<string, unknown> {
  return {
    id: 'job1',
    tenantId: 't1',
    taksitId: 'tk1',
    kanal: 'WHATSAPP',
    kuralTuru: 'VADE_GUNU',
    durum: 'KUYRUKTA',
    planKaynagi: 'VARSAYILAN',
    provider: 'WHATSAPP_CLOUD_API',
    idempotencyKey: 'idem-1',
    manuelTetikleme: true,
    muvekkil: { gorunenAd: 'Ayşe Güler', telefon: '05321234567', yetkiliTelefon: '', otomatikBildirimIzni: true },
    dosya: { konuBasligi: 'Alacak', dosyaNo: '2026/1', otomatikBildirimAktif: true },
    taksit: {
      tutar: new Prisma.Decimal('1000.00'),
      vadeTarihi: new Date('2026-10-12T09:00:00.000Z'),
      paraBirimi,
      odemeler: []
    },
    tenant: { buroAdi: 'Örnek Hukuk' }
  }
}

const delegates: Record<string, Record<string, (...a: never[]) => unknown>> = {
  tahsilatBildirimIsi: {
    updateMany: async () => ({ count: 1 }),
    findUnique: async () => job,
    update: async (u: Update) => {
      updates.push(u)
      return { ...job, ...u.data }
    }
  },
  tahsilatBildirimAyar: { findUnique: async () => ({ otomasyonAktif: true }) },
  tahsilatBildirimSablonu: {
    findUnique: async () => (tenantSablonMetni ? { metin: tenantSablonMetni } : null)
  },
  whatsAppBaglanti: { findUnique: async () => ({ durum: 'BAGLI', webhookOverrideActive: true }) },
  tahsilatBildirimKurali: {
    findUnique: async () => ({
      libraryKey: 'TAHSILAT_VADE_GUNU',
      metaSablon: {
        libraryKey: 'TAHSILAT_VADE_GUNU',
        metaName: 'mk_tahsilat_vade_gunu_v1',
        language: 'tr',
        statusNormalized: 'ONAYLANDI'
      }
    })
  },
  whatsAppMetaSablon: { findMany: async () => [] },
  tahsilatBildirimDeneme: {
    create: async (d: unknown) => {
      denemeler.push(d)
      return d
    }
  }
}

/** Beklenmeyen Prisma erişimi test hatasıdır (gerçek DB'ye gidilmez). */
const fakePrisma = new Proxy(
  {
    $transaction: async (ops: Promise<unknown>[] | (() => unknown)) => {
      if (typeof ops === 'function') {
        etkilesimliTransaction += 1
        throw new Error('Testte kredi transaction açılamaz')
      }
      return Promise.all(ops)
    }
  } as Record<string, unknown>,
  {
    get(target, prop: string) {
      if (typeof prop === 'string') prismaErisimleri.push(prop)
      if (prop in target) return target[prop]
      if (prop in delegates) return delegates[prop]
      if (prop === 'then') return undefined
      throw new Error(`Beklenmeyen prisma erişimi: ${prop}`)
    }
  }
)

;(globalThis as unknown as { prisma: unknown }).prisma = fakePrisma
const { env } = await import('../config/env.js')
const { processDueJobs } = await import('./worker.service.js')

const realFetch = globalThis.fetch
const envSnapshot = { cloud: env.WHATSAPP_CLOUD_API_ENABLED, automation: env.WHATSAPP_AUTOMATION_ENABLED }

beforeEach(() => {
  updates = []
  denemeler = []
  tenantSablonMetni = null
  fetchCalls = 0
  prismaErisimleri = []
  etkilesimliTransaction = 0
  globalThis.fetch = (async () => {
    fetchCalls += 1
    throw new Error('Testte ağ çağrısı yapılamaz')
  }) as typeof fetch
  ;(env as { WHATSAPP_CLOUD_API_ENABLED: boolean }).WHATSAPP_CLOUD_API_ENABLED = true
  ;(env as { WHATSAPP_AUTOMATION_ENABLED: boolean }).WHATSAPP_AUTOMATION_ENABLED = true
})

afterEach(() => {
  globalThis.fetch = realFetch
  ;(env as { WHATSAPP_CLOUD_API_ENABLED: boolean }).WHATSAPP_CLOUD_API_ENABLED = envSnapshot.cloud
  ;(env as { WHATSAPP_AUTOMATION_ENABLED: boolean }).WHATSAPP_AUTOMATION_ENABLED = envSnapshot.automation
})

const run = (simulateOnly = false) =>
  processDueJobs({
    onlyJobIds: ['job1'],
    bypassEligibility: true,
    bypassAutomationGates: true,
    simulateOnly
  })

const lastData = () => updates.at(-1)?.data ?? {}

describe('processDueJobs — taksit para birimi', () => {
  it('USD taksit, TL sabit onaylı Meta şablonuyla gönderilmez; USD sürümü yoksa iş ATLANDI olur', async () => {
    job = makeJob('USD')
    const r = await run()
    assert.equal(lastData().durum, 'ATLANDI')
    assert.equal(lastData().sonProviderHataKodu, 'PARA_BIRIMI_SABLON_YOK')
    assert.match(String(lastData().atlamaNedeni), /USD/)
    assert.equal(r.atlananSablon, 1)
    assert.equal(denemeler.length, 0)
    assert.equal(fetchCalls, 0)
  })

  it('para birimi bilinmeyen taksitte gönderim yapılmaz', async () => {
    job = makeJob(null)
    await run()
    assert.equal(lastData().durum, 'ATLANDI')
    assert.equal(lastData().sonProviderHataKodu, 'PARA_BIRIMI_BILINMIYOR')
    assert.equal(denemeler.length, 0)
    assert.equal(fetchCalls, 0)
  })

  it('simülasyonda USD taksit + "{kalanTutar} TL" büro şablonu reddedilir', async () => {
    job = makeJob('USD')
    tenantSablonMetni = 'Sayın {muvekkilAdi}, kalan {kalanTutar} TL. {buroAdi}'
    await run(true)
    assert.equal(lastData().durum, 'ATLANDI')
    assert.equal(lastData().sonProviderHataKodu, 'PARA_BIRIMI_SABLON_UYUMSUZ')
    assert.equal(denemeler.length, 0)
  })

  it('simülasyonda TRY taksit aynı şablonla eskisi gibi işlenir', async () => {
    job = makeJob('TRY')
    tenantSablonMetni = 'Sayın {muvekkilAdi}, kalan {kalanTutar} TL. {buroAdi}'
    await run(true)
    assert.equal(lastData().durum, 'SIMULASYON_TAMAMLANDI')
    assert.equal(denemeler.length, 1)
    assert.equal(fetchCalls, 0)
  })

  it('kredi düşülecek otomatik işte para birimi uyuşmazlığı krediye dokunmadan ATLANDI olur', async () => {
    job = { ...makeJob('USD'), manuelTetikleme: false }
    const r = await processDueJobs({ onlyJobIds: ['job1'], bypassEligibility: true })
    assert.equal(lastData().durum, 'ATLANDI')
    assert.equal(lastData().sonProviderHataKodu, 'PARA_BIRIMI_SABLON_YOK')
    assert.equal(r.skippedKrediYetersiz, 0)
    assert.equal(etkilesimliTransaction, 0)
    assert.deepEqual(
      prismaErisimleri.filter((p) => /kredi/i.test(p)),
      []
    )
    assert.equal(denemeler.length, 0)
    assert.equal(fetchCalls, 0)
  })

  it('kontrol: aynı otomatik iş TRY ise kredi yoluna ulaşılır (test krediye erişimi yakalayabiliyor)', async () => {
    job = { ...makeJob('TRY'), manuelTetikleme: false }
    await processDueJobs({ onlyJobIds: ['job1'], bypassEligibility: true }).catch(() => undefined)
    assert.ok(
      etkilesimliTransaction > 0 || prismaErisimleri.some((p) => /kredi/i.test(p)),
      `kredi erişimi bekleniyordu: ${prismaErisimleri.join(',')}`
    )
    assert.equal(denemeler.length, 0)
    assert.equal(fetchCalls, 0)
  })

  it('simülasyonda USD taksit varsayılan şablonla (TL içermez) işlenir', async () => {
    job = makeJob('USD')
    await run(true)
    assert.equal(lastData().durum, 'SIMULASYON_TAMAMLANDI')
  })
})
