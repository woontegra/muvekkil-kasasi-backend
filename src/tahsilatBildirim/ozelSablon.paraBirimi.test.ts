/**
 * Büroya özel (custom) ve hazır şablonların para birimi uyumu — sahte Prisma, DB/Meta yok.
 */
import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'

type Row = Record<string, unknown>
let rows: Row[] = []
let sorgular: Array<Record<string, unknown>> = []

function ozel(id: string, bodyText: string, variables: Array<{ index: number; systemField: string }>, status = 'ONAYLANDI'): Row {
  return {
    id,
    tenantId: 't1',
    metaName: `ozel_${id}`,
    language: 'tr',
    category: 'UTILITY',
    statusNormalized: status,
    libraryKey: null,
    rejectionReason: null,
    metaTemplateId: null,
    providerWabaId: 'waba-A',
    submittedAt: null,
    approvedAt: null,
    createdAt: new Date('2026-10-01T00:00:00Z'),
    lastSyncedAt: new Date('2026-10-01T00:00:00Z'),
    componentsSnapshot: {
      kind: 'CUSTOM_TEMPLATE',
      displayName: id,
      usageArea: 'VADE_GUNU',
      bodyText,
      footerText: null,
      variables: variables.map((v) => ({ ...v, exampleValue: 'x' })),
      metaParamNames: variables.map((_, i) => `p${i + 1}`),
      metaBodyText: bodyText,
      createComponents: []
    }
  }
}

const fakePrisma = new Proxy({} as Record<string, unknown>, {
  get(_t, prop: string) {
    if (prop === 'whatsAppMetaSablon') {
      return {
        findMany: async (q: { where: Record<string, unknown> }) => {
          sorgular.push(q.where)
          return rows.filter((r) => r.tenantId === q.where.tenantId)
        }
      }
    }
    if (prop === 'then') return undefined
    throw new Error(`Beklenmeyen prisma erişimi: ${prop}`)
  }
})
;(globalThis as unknown as { prisma: unknown }).prisma = fakePrisma

const { ozelSablonUygulamaMetni, paraBirimiUyumu } = await import('./sablonParaBirimiSecimi.js')
const { listCustomTemplatesForTenant } = await import('./customTemplate.service.js')
const { listApprovedTemplatesForAutomation } = await import('./templateLibrary.service.js')

const kalanVe = (sf: string) => [
  { index: 1, systemField: 'muvekkilAdi' },
  { index: 2, systemField: sf },
  { index: 3, systemField: 'buroAdi' }
]

beforeEach(() => {
  rows = []
  sorgular = []
})

describe('özel şablon para birimi uyumu', () => {
  it('{{n}} gövdesi sistem alanlarına çevrilir', () => {
    assert.equal(
      ozelSablonUygulamaMetni({ bodyText: 'Sayın {{1}}, kalan {{2}} TL. {{3}}', variables: kalanVe('kalanTutar') }),
      'Sayın {muvekkilAdi}, kalan {kalanTutar} TL. {buroAdi}'
    )
  })

  it('TL sabit özel şablon yalnız TRY ile uyumlu; nötr şablon hepsiyle; USD sabit yalnız USD', () => {
    const tl = ozelSablonUygulamaMetni({ bodyText: 'Sayın {{1}}, kalan {{2}} TL. {{3}}', variables: kalanVe('kalanTutar') })
    const notr = ozelSablonUygulamaMetni({ bodyText: 'Sayın {{1}}, kalan {{2}}. {{3}}', variables: kalanVe('kalanTutar') })
    const usd = ozelSablonUygulamaMetni({ bodyText: 'Sayın {{1}}, kalan {{2}} USD. {{3}}', variables: kalanVe('odenenTutar') })
    assert.deepEqual(paraBirimiUyumu(tl), { sabitParaBirimleri: ['TRY'], uyumluParaBirimleri: ['TRY'] })
    assert.deepEqual(paraBirimiUyumu(notr), { sabitParaBirimleri: [], uyumluParaBirimleri: ['TRY', 'USD', 'EUR'] })
    assert.deepEqual(paraBirimiUyumu(usd), { sabitParaBirimleri: ['USD'], uyumluParaBirimleri: ['USD'] })
  })

  it('"TL" tutar olmayan alanın yanındaysa para birimi sayılmaz', () => {
    const metin = ozelSablonUygulamaMetni({ bodyText: 'Sayın {{1}}, dosya {{2}} TL. {{3}}', variables: kalanVe('dosyaNumarasi') })
    assert.deepEqual(paraBirimiUyumu(metin).uyumluParaBirimleri, ['TRY', 'USD', 'EUR'])
  })

  it('özel şablon listesi her şablonun para birimi uyumunu döndürür ve büro ile sınırlıdır', async () => {
    rows = [
      ozel('a', 'Sayın {{1}}, kalan {{2}} TL’dir. {{3}}', kalanVe('kalanTutar'), 'TASLAK'),
      ozel('b', 'Sayın {{1}}, kalan {{2}}. {{3}}', kalanVe('kalanTutar')),
      { ...ozel('c', 'Sayın {{1}}, kalan {{2}} EUR. {{3}}', kalanVe('kalanTutar')), tenantId: 't2' }
    ]
    const list = (await listCustomTemplatesForTenant('t1')) as Array<{ id: string; paraBirimiUyumu: unknown }>
    assert.deepEqual(
      list.map((t) => [t.id, t.paraBirimiUyumu]),
      [
        ['a', { sabitParaBirimleri: ['TRY'], uyumluParaBirimleri: ['TRY'] }],
        ['b', { sabitParaBirimleri: [], uyumluParaBirimleri: ['TRY', 'USD', 'EUR'] }]
      ]
    )
    assert.ok(sorgular.every((w) => w.tenantId === 't1'))
  })

  it('otomasyona atanabilir onaylı şablon listesi hazır ve özel şablonlar için para birimini gösterir', async () => {
    const hazir = (libraryKey: string, metaName: string): Row => ({
      ...ozel(libraryKey, '', []),
      libraryKey,
      metaName,
      componentsSnapshot: null
    })
    rows = [
      hazir('TAHSILAT_VADE_GUNU', 'mk_tahsilat_vade_gunu_v1'),
      hazir('TAHSILAT_VADE_GUNU_USD', 'mk_tahsilat_vade_gunu_usd_v1'),
      ozel('tl-ozel', 'Sayın {{1}}, kalan {{2}} ₺. {{3}}', kalanVe('kalanTutar'))
    ]
    const list = (await listApprovedTemplatesForAutomation('t1')) as Array<{
      metaName: string
      paraBirimiUyumu: { uyumluParaBirimleri: string[] } | null
    }>
    const uyum = Object.fromEntries(list.map((t) => [t.metaName, t.paraBirimiUyumu?.uyumluParaBirimleri]))
    assert.deepEqual(uyum, {
      mk_tahsilat_vade_gunu_v1: ['TRY'],
      mk_tahsilat_vade_gunu_usd_v1: ['USD'],
      'ozel_tl-ozel': ['TRY']
    })
  })
})
