/**
 * Otomatik WhatsApp hatırlatmasında taksit para birimine göre Meta şablonu seçimi.
 * Gerçek DB, Meta veya kredi yok: Prisma, kredi cüzdanı ve Graph API bellek içi sahtedir.
 */
import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { Prisma } from '@prisma/client'

type Update = { where: { id: string }; data: Record<string, unknown> }
type MetaSatir = {
  id: string
  tenantId: string
  metaName: string
  language: string
  statusNormalized: string
  libraryKey: string | null
  providerWabaId: string | null
}
type Hareket = { jobId: string; tip: string; miktar: number; oncekiBakiye: number; sonrakiBakiye: number }

let updates: Update[] = []
let denemeler: Array<{ data: Record<string, unknown> }> = []
let job: Record<string, unknown>
let metaSablonlar: MetaSatir[] = []
let metaSablonSorgulari: Array<Record<string, unknown>> = []
let atananSablon: MetaSatir | null = null
let bakiye = 5
let hareketler: Hareket[] = []
let graphIstekleri: Array<{ url: string; body: Record<string, unknown> }> = []
let graphBasarili = true
let accessTokenEncrypted = ''

const TL_SABLON: MetaSatir = {
  id: 'ms-tl',
  tenantId: 't1',
  metaName: 'mk_tahsilat_vade_gunu_v1',
  language: 'tr',
  statusNormalized: 'ONAYLANDI',
  libraryKey: 'TAHSILAT_VADE_GUNU',
  providerWabaId: 'waba-A'
}

function varyant(pb: 'USD' | 'EUR', patch: Partial<MetaSatir> = {}): MetaSatir {
  return {
    id: `ms-${pb.toLowerCase()}`,
    tenantId: 't1',
    metaName: `mk_tahsilat_vade_gunu_${pb.toLowerCase()}_v1`,
    language: 'tr',
    statusNormalized: 'ONAYLANDI',
    libraryKey: `TAHSILAT_VADE_GUNU_${pb}`,
    providerWabaId: 'waba-A',
    ...patch
  }
}

function makeJob(paraBirimi: string, patch: Record<string, unknown> = {}): Record<string, unknown> {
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
    manuelTetikleme: false,
    muvekkil: { gorunenAd: 'Ayşe Güler', telefon: '05321234567', yetkiliTelefon: '', otomatikBildirimIzni: true },
    dosya: { konuBasligi: 'Alacak', dosyaNo: '2026/1', otomatikBildirimAktif: true },
    taksit: {
      tutar: new Prisma.Decimal('1000.00'),
      vadeTarihi: new Date('2026-10-12T09:00:00.000Z'),
      paraBirimi,
      odemeler: []
    },
    tenant: { buroAdi: 'Örnek Hukuk' },
    ...patch
  }
}

function sablonSorgusuEslesir(s: MetaSatir, where: Record<string, unknown>): boolean {
  if (where.tenantId !== s.tenantId) return false
  const lang = where.language as { in?: string[] } | undefined
  if (lang?.in && !lang.in.includes(s.language)) return false
  const or = where.OR as Array<{ libraryKey?: string; metaName?: string }> | undefined
  if (or && !or.some((c) => (c.libraryKey && c.libraryKey === s.libraryKey) || (c.metaName && c.metaName === s.metaName))) {
    return false
  }
  return true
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
  tahsilatBildirimSablonu: { findUnique: async () => null },
  whatsAppBaglanti: {
    findUnique: async () => ({
      id: 'b1',
      tenantId: 't1',
      durum: 'BAGLI',
      webhookOverrideActive: true,
      wabaId: 'waba-A',
      phoneNumberId: '1234567890',
      accessTokenEncrypted
    })
  },
  tahsilatBildirimKurali: {
    findUnique: async () => ({ libraryKey: atananSablon?.libraryKey ?? null, metaSablon: atananSablon })
  },
  whatsAppMetaSablon: {
    findMany: async (q: { where: Record<string, unknown> }) => {
      metaSablonSorgulari.push(q.where)
      return metaSablonlar.filter((s) => sablonSorgusuEslesir(s, q.where))
    }
  },
  tahsilatBildirimDeneme: {
    create: async (d: { data: Record<string, unknown> }) => {
      denemeler.push(d)
      return d
    }
  },
  whatsAppMesajKredisi: {
    upsert: async () => ({}),
    update: async (u: { data: { bakiye: number } }) => {
      bakiye = u.data.bakiye
      return { bakiye }
    }
  },
  whatsAppMesajKrediHareketi: {
    findUnique: async (q: { where: { jobId_tip: { jobId: string; tip: string } } }) =>
      hareketler.find((h) => h.jobId === q.where.jobId_tip.jobId && h.tip === q.where.jobId_tip.tip) ?? null,
    create: async (c: { data: Hareket }) => {
      hareketler.push(c.data)
      return c.data
    }
  }
}

const fakePrisma: Record<string, unknown> = new Proxy(
  {
    $transaction: async (ops: Promise<unknown>[] | ((tx: unknown) => unknown)) =>
      typeof ops === 'function' ? ops(fakePrisma) : Promise.all(ops),
    $queryRaw: async () => [{ id: 'w1', bakiye }]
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
const { env } = await import('../config/env.js')
const { encryptSecret } = await import('../lib/secretCrypto.js')
const { processDueJobs } = await import('./worker.service.js')

const realFetch = globalThis.fetch
const envSnapshot = { cloud: env.WHATSAPP_CLOUD_API_ENABLED, automation: env.WHATSAPP_AUTOMATION_ENABLED }

beforeEach(() => {
  updates = []
  denemeler = []
  metaSablonlar = [TL_SABLON]
  metaSablonSorgulari = []
  atananSablon = TL_SABLON
  bakiye = 5
  hareketler = []
  graphIstekleri = []
  graphBasarili = true
  accessTokenEncrypted = encryptSecret('test-only-token')
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url)
    if (!u.startsWith('https://graph.facebook.com/')) throw new Error(`Testte beklenmeyen ağ çağrısı: ${u}`)
    graphIstekleri.push({ url: u, body: JSON.parse(String(init?.body ?? '{}')) })
    return graphBasarili
      ? new Response(JSON.stringify({ messages: [{ id: 'wamid.SAHTE' }] }), { status: 200 })
      : new Response(JSON.stringify({ error: { code: 132001, message: 'Template does not exist' } }), { status: 400 })
  }) as typeof fetch
  ;(env as { WHATSAPP_CLOUD_API_ENABLED: boolean }).WHATSAPP_CLOUD_API_ENABLED = true
  ;(env as { WHATSAPP_AUTOMATION_ENABLED: boolean }).WHATSAPP_AUTOMATION_ENABLED = true
})

afterEach(() => {
  globalThis.fetch = realFetch
  ;(env as { WHATSAPP_CLOUD_API_ENABLED: boolean }).WHATSAPP_CLOUD_API_ENABLED = envSnapshot.cloud
  ;(env as { WHATSAPP_AUTOMATION_ENABLED: boolean }).WHATSAPP_AUTOMATION_ENABLED = envSnapshot.automation
})

const otomatik = () => processDueJobs({ onlyJobIds: ['job1'], bypassEligibility: true })
const lastData = () => updates.at(-1)?.data ?? {}

function gonderilenSablon(): { name: string; language: string; params: string[] } {
  assert.equal(graphIstekleri.length, 1, 'tek Meta isteği bekleniyordu')
  const t = graphIstekleri[0].body.template as {
    name: string
    language: { code: string }
    components: Array<{ parameters: Array<{ text: string }> }>
  }
  return { name: t.name, language: t.language.code, params: t.components[0].parameters.map((p) => p.text) }
}

function gonderilmediKrediDusulmedi(): void {
  assert.equal(graphIstekleri.length, 0, 'Meta isteği yapılmamalı')
  assert.equal(denemeler.length, 0)
  assert.equal(bakiye, 5, 'kredi düşülmemeli')
  assert.deepEqual(hareketler, [])
}

describe('processDueJobs — taksit para birimine uygun Meta şablonu', () => {
  it('TRY: mevcut TL şablonu aynen gönderilir, 1 kredi düşer, ek şablon sorgusu yapılmaz', async () => {
    job = makeJob('TRY')
    await otomatik()
    const s = gonderilenSablon()
    assert.equal(s.name, 'mk_tahsilat_vade_gunu_v1')
    assert.equal(s.language, 'tr')
    assert.deepEqual(s.params, ['Ayşe Güler', 'Alacak (2026/1)', '1000.00', 'Örnek Hukuk'])
    assert.equal(lastData().durum, 'GONDERILDI')
    assert.equal(bakiye, 4)
    assert.equal(hareketler.length, 1)
    assert.deepEqual(metaSablonSorgulari, [])
  })

  it('USD: onaylı USD sürümü seçilir, tutar "$1.000,00" gider, 1 kredi düşer', async () => {
    metaSablonlar = [TL_SABLON, varyant('USD'), varyant('EUR')]
    job = makeJob('USD')
    await otomatik()
    const s = gonderilenSablon()
    assert.equal(s.name, 'mk_tahsilat_vade_gunu_usd_v1')
    assert.deepEqual(s.params, ['Ayşe Güler', 'Alacak (2026/1)', '$1.000,00', 'Örnek Hukuk'])
    assert.ok(!s.params.some((p) => /TL|₺/.test(p)))
    assert.equal(lastData().durum, 'GONDERILDI')
    assert.equal(bakiye, 4)
    assert.equal(denemeler[0].data.sablonOzeti, 'mk_tahsilat_vade_gunu_usd_v1')
  })

  it('EUR: onaylı EUR sürümü seçilir, tutar "€1.000,00" gider', async () => {
    metaSablonlar = [TL_SABLON, varyant('USD'), varyant('EUR', { language: 'tr_TR' })]
    job = makeJob('EUR')
    await otomatik()
    const s = gonderilenSablon()
    assert.equal(s.name, 'mk_tahsilat_vade_gunu_eur_v1')
    assert.equal(s.language, 'tr_TR')
    assert.equal(s.params[2], '€1.000,00')
    assert.equal(bakiye, 4)
  })

  it('USD sürümü hiç yoksa TL şablonu gönderilmez: ATLANDI, kredi yok, açık gerekçe', async () => {
    job = makeJob('USD')
    const r = await otomatik()
    gonderilmediKrediDusulmedi()
    assert.equal(lastData().durum, 'ATLANDI')
    assert.equal(lastData().sonProviderHataKodu, 'PARA_BIRIMI_SABLON_YOK')
    const neden = String(lastData().atlamaNedeni)
    assert.match(neden, /USD taksit için onaylı WhatsApp şablonu yok/)
    assert.match(neden, /mk_tahsilat_vade_gunu_usd_v1/)
    assert.match(neden, /henüz Meta onayına gönderilmedi/)
    assert.match(neden, /kredi düşülmedi/)
    assert.equal(r.atlananSablon, 1)
  })

  for (const [durum, beklenen] of [
    ['BEKLIYOR', /Meta incelemesinde/],
    ['GONDERILIYOR', /Meta incelemesinde/],
    ['REDDEDILDI', /reddedildi/],
    ['DURAKLATILDI', /duraklatıldı/],
    ['TASLAK', /taslak/]
  ] as const) {
    it(`onaysız (${durum}) EUR sürümü kullanılmaz`, async () => {
      metaSablonlar = [TL_SABLON, varyant('EUR', { statusNormalized: durum })]
      job = makeJob('EUR')
      await otomatik()
      gonderilmediKrediDusulmedi()
      assert.equal(lastData().sonProviderHataKodu, 'PARA_BIRIMI_SABLON_YOK')
      assert.match(String(lastData().atlamaNedeni), beklenen)
    })
  }

  it('başka WhatsApp hesabında (WABA) onaylı USD sürümü kullanılmaz', async () => {
    metaSablonlar = [TL_SABLON, varyant('USD', { providerWabaId: 'waba-ESKI' })]
    job = makeJob('USD')
    await otomatik()
    gonderilmediKrediDusulmedi()
    assert.match(String(lastData().atlamaNedeni), /farklı bir WhatsApp Business hesabında/)
  })

  it('büro izolasyonu: başka büronun onaylı USD şablonu kullanılmaz, sorgu tenant ile sınırlı', async () => {
    metaSablonlar = [TL_SABLON, varyant('USD', { tenantId: 't2' })]
    job = makeJob('USD')
    await otomatik()
    gonderilmediKrediDusulmedi()
    assert.ok(metaSablonSorgulari.length > 0)
    assert.ok(metaSablonSorgulari.every((w) => w.tenantId === 't1'))
  })

  it('kurala USD şablonu atanmış ama taksit TRY ise onaylı TL sürümü gönderilir', async () => {
    atananSablon = varyant('USD')
    metaSablonlar = [TL_SABLON, varyant('USD')]
    job = makeJob('TRY')
    await otomatik()
    const s = gonderilenSablon()
    assert.equal(s.name, 'mk_tahsilat_vade_gunu_v1')
    assert.equal(s.params[2], '1000.00')
  })

  it('kurala EUR şablonu atanmış, TL sürümü onaysızsa TRY taksite EUR metni gitmez', async () => {
    atananSablon = varyant('EUR')
    metaSablonlar = [{ ...TL_SABLON, statusNormalized: 'REDDEDILDI' }, varyant('EUR')]
    job = makeJob('TRY')
    await otomatik()
    gonderilmediKrediDusulmedi()
    assert.equal(lastData().sonProviderHataKodu, 'PARA_BIRIMI_SABLON_YOK')
    assert.match(String(lastData().atlamaNedeni), /TRY taksit için/)
  })

  it('kredi yetersizse USD sürümü onaylı olsa da gönderilmez (mevcut davranış)', async () => {
    metaSablonlar = [TL_SABLON, varyant('USD')]
    bakiye = 0
    job = makeJob('USD')
    const r = await otomatik()
    assert.equal(graphIstekleri.length, 0)
    assert.equal(lastData().durum, 'PLANLANDI')
    assert.equal(lastData().sonProviderHataKodu, 'KREDI_YETERSIZ')
    assert.equal(r.skippedKrediYetersiz, 1)
    assert.equal(bakiye, 0)
  })

  it('Meta USD gönderimini reddederse düşülen kredi iade edilir', async () => {
    metaSablonlar = [TL_SABLON, varyant('USD')]
    graphBasarili = false
    job = makeJob('USD')
    await otomatik()
    assert.equal(graphIstekleri.length, 1)
    assert.equal(lastData().durum, 'BASARISIZ')
    assert.equal(bakiye, 5)
    assert.deepEqual(
      hareketler.map((h) => h.tip),
      ['MESAJ_GONDERIM', 'IADE']
    )
  })

  it('tekrar gönderim koruması: zaten GONDERILDI olan USD işi yeniden gönderilmez', async () => {
    metaSablonlar = [TL_SABLON, varyant('USD')]
    job = makeJob('USD', { durum: 'GONDERILDI' })
    const r = await otomatik()
    gonderilmediKrediDusulmedi()
    assert.equal(r.skippedAlreadyDone, 1)
  })

  it('aynı iş için kredi daha önce düşüldüyse ikinci kez düşülmez (idempotent)', async () => {
    metaSablonlar = [TL_SABLON, varyant('USD')]
    hareketler = [{ jobId: 'job1', tip: 'MESAJ_GONDERIM', miktar: -1, oncekiBakiye: 6, sonrakiBakiye: 5 }]
    job = makeJob('USD')
    await otomatik()
    assert.equal(gonderilenSablon().name, 'mk_tahsilat_vade_gunu_usd_v1')
    assert.equal(bakiye, 5)
    assert.equal(hareketler.length, 1)
  })

  it('manuel kural testi: USD sürümü seçilir, kredi düşülmez', async () => {
    metaSablonlar = [TL_SABLON, varyant('USD')]
    job = makeJob('USD', { manuelTetikleme: true })
    await processDueJobs({ onlyJobIds: ['job1'], bypassEligibility: true, bypassAutomationGates: true })
    assert.equal(gonderilenSablon().name, 'mk_tahsilat_vade_gunu_usd_v1')
    assert.equal(bakiye, 5)
    assert.deepEqual(hareketler, [])
    assert.equal(denemeler[0].data.sablonOzeti, 'TEST:mk_tahsilat_vade_gunu_usd_v1')
  })
})
