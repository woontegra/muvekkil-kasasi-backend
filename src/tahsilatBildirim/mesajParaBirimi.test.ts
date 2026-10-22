import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { TEMPLATE_LIBRARY } from './templateLibrary.catalog.js'
import { buildSendBodyComponentsFromVars } from './templateLibrary.components.js'
import {
  fmtMesajTutar,
  mesajParaBirimiHatasi,
  PARA_BIRIMI_BILINMIYOR,
  PARA_BIRIMI_SABLON_UYUMSUZ,
  resolveMesajParaBirimi,
  sablonSabitParaBirimleri,
  sablonUyumluParaBirimleri
} from './mesajParaBirimi.js'

describe('mesajParaBirimi', () => {
  it('yalnız TRY/USD/EUR kabul edilir', () => {
    assert.equal(resolveMesajParaBirimi('TRY'), 'TRY')
    assert.equal(resolveMesajParaBirimi('USD'), 'USD')
    assert.equal(resolveMesajParaBirimi('EUR'), 'EUR')
    for (const raw of [undefined, null, '', 'GBP', 'TL', 'usd']) {
      assert.equal(resolveMesajParaBirimi(raw), null)
    }
  })

  it('TRY biçimi geriye uyumlu; USD/EUR Türkçe biçim ve sembolle yazılır', () => {
    assert.equal(fmtMesajTutar(1000, 'TRY'), '1000.00')
    assert.equal(fmtMesajTutar(1250.5, 'TRY'), '1250.50')
    assert.equal(fmtMesajTutar(1000.005, 'USD'), '$1.000,01')
    assert.equal(fmtMesajTutar(1250.5, 'USD'), '$1.250,50')
    assert.equal(fmtMesajTutar(12.3, 'EUR'), '€12,30')
    assert.equal(fmtMesajTutar(1234567.891, 'EUR'), '€1.234.567,89')
  })

  it('TL tahsilat şablonları USD/EUR taksitte reddedilir, TRY’de kullanılabilir', () => {
    const tl = TEMPLATE_LIBRARY.filter((e) => e.templateGroup === 'TAHSILAT' && e.paraBirimi === 'TRY')
    assert.equal(tl.length, 6)
    for (const e of tl) {
      assert.equal(mesajParaBirimiHatasi(e.bodyAppText, 'USD')?.kod, PARA_BIRIMI_SABLON_UYUMSUZ, e.libraryKey)
      assert.equal(mesajParaBirimiHatasi(e.bodyAppText, 'EUR')?.kod, PARA_BIRIMI_SABLON_UYUMSUZ, e.libraryKey)
      assert.equal(mesajParaBirimiHatasi(e.bodyAppText, 'TRY'), null, e.libraryKey)
    }
  })

  it('USD/EUR şablonları yalnız kendi para biriminde kullanılabilir', () => {
    for (const pb of ['USD', 'EUR'] as const) {
      const doviz = TEMPLATE_LIBRARY.filter((e) => e.paraBirimi === pb)
      assert.equal(doviz.length, 6)
      for (const e of doviz) {
        assert.deepEqual(sablonSabitParaBirimleri(e.bodyAppText), [pb], e.libraryKey)
        assert.equal(mesajParaBirimiHatasi(e.bodyAppText, pb), null, e.libraryKey)
        assert.equal(mesajParaBirimiHatasi(e.bodyAppText, 'TRY')?.kod, PARA_BIRIMI_SABLON_UYUMSUZ, e.libraryKey)
        assert.equal(
          mesajParaBirimiHatasi(e.bodyAppText, pb === 'USD' ? 'EUR' : 'USD')?.kod,
          PARA_BIRIMI_SABLON_UYUMSUZ,
          e.libraryKey
        )
      }
    }
  })

  it('tutar içermeyen randevu şablonu para biriminden etkilenmez', () => {
    const randevu = TEMPLATE_LIBRARY.find((e) => e.libraryKey === 'RANDEVU_HATIRLATMA')!
    assert.equal(mesajParaBirimiHatasi(randevu.bodyAppText, 'USD'), null)
  })

  it('bilinmeyen para birimi her şablonda hata verir', () => {
    assert.equal(mesajParaBirimiHatasi('Kalan {kalanTutar}', null)?.kod, PARA_BIRIMI_BILINMIYOR)
    assert.equal(mesajParaBirimiHatasi('Kalan {kalanTutar}', 'GBP')?.kod, PARA_BIRIMI_BILINMIYOR)
  })

  it('"TL" kelime içinde geçerse yanlış alarm vermez', () => {
    assert.equal(mesajParaBirimiHatasi('Kalan {kalanTutar} TLEP', 'USD'), null)
    assert.equal(mesajParaBirimiHatasi('Kalan {kalanTutar}. TL ödeme kabul edilmez', 'USD'), null)
  })

  it('sabit para birimi ifadeleri önek/sonek ve yazım çeşitleriyle tespit edilir', () => {
    const ornekler: Array<[string, string[]]> = [
      ['Kalan {kalanTutar} TL’dir', ['TRY']],
      ['Kalan ₺{kalanTutar}', ['TRY']],
      ['Kalan {kalanTutar} Türk Lirası', ['TRY']],
      ['Kalan {kalanTutar} USD', ['USD']],
      ['Kalan ${kalanTutar}', ['USD']],
      ['Kalan {kalanTutar} (ABD Doları)', ['USD']],
      ['Kalan {kalanTutar} dolar', ['USD']],
      ['Kalan {kalanTutar} tl', ['TRY']],
      ['Kalan {kalanTutar} euro', ['EUR']],
      ['Kalan {odenenTutar} Dolar', ['USD']],
      ['Kalan {taksitTutari} EUR', ['EUR']],
      ['Kalan €{kalanTutar}', ['EUR']],
      ['Kalan {kalanTutar} Euro', ['EUR']],
      ['Kalan {kalanTutar} Avro', ['EUR']],
      ['Ödenen {odenenTutar} TL, kalan {kalanTutar} USD', ['TRY', 'USD']],
      ['Kalan {kalanTutar} bulunmaktadır', []],
      ['Vade {vadeTarihi} TL', []]
    ]
    for (const [metin, beklenen] of ornekler) {
      assert.deepEqual(sablonSabitParaBirimleri(metin), beklenen, metin)
    }
  })

  it('uyumlu para birimleri: nötr metin hepsi, tek sabit o, karışık hiçbiri', () => {
    assert.deepEqual(sablonUyumluParaBirimleri('Kalan {kalanTutar}.'), ['TRY', 'USD', 'EUR'])
    assert.deepEqual(sablonUyumluParaBirimleri('Kalan {kalanTutar} TL.'), ['TRY'])
    assert.deepEqual(sablonUyumluParaBirimleri('Kalan {kalanTutar} TL, {odenenTutar} USD'), [])
  })

  it('USD Meta parametresi sembollü tutarı taşır, TL içermez', () => {
    const entry = TEMPLATE_LIBRARY.find((e) => e.libraryKey === 'TAHSILAT_VADE_GUNU_USD')!
    const built = buildSendBodyComponentsFromVars(entry, {
      muvekkilAdi: 'A',
      dosyaBilgisi: 'B',
      kalanTutar: fmtMesajTutar(1000, 'USD'),
      buroAdi: 'C'
    })
    assert.equal(built.ok, true)
    const json = JSON.stringify(built)
    assert.match(json, /\$1\.000,00/)
    assert.doesNotMatch(json, /TL/)
  })
})
