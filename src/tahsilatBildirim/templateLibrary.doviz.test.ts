import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  TEMPLATE_LIBRARY,
  getLibraryCurrencyVariant,
  getLibraryEntry,
  getLibraryEntryByMetaName,
  suggestedLibraryKeyForKural
} from './templateLibrary.catalog.js'
import { buildValidatedMetaCreateTemplatePayload } from './templateLibrary.components.js'

const TL_ANAHTARLARI = [
  'TAHSILAT_VADE_ONCESI',
  'TAHSILAT_VADE_GUNU',
  'TAHSILAT_GECIKMIS',
  'TAHSILAT_KISMI_ODEME',
  'TAHSILAT_GENEL_HATIRLATMA',
  'TAHSILAT_ODEME_ALINDI'
] as const

/** Onaylı canlı şablonlarla birebir aynı kalmalı (Meta’daki içerik değişirse onay bozulur). */
const ONAYLI_TL_METINLERI: Record<(typeof TL_ANAHTARLARI)[number], [string, string]> = {
  TAHSILAT_VADE_ONCESI: [
    'mk_tahsilat_vade_oncesi_v1',
    'Sayın {{1}}, {{2}} kapsamındaki {{3}} vadeli taksidinizden {{4}} TL kalan tutar bulunmaktadır. Bilginize sunarız. Bu mesaj {{5}} tarafından gönderilmiştir.'
  ],
  TAHSILAT_VADE_GUNU: [
    'mk_tahsilat_vade_gunu_v1',
    'Sayın {{1}}, {{2}} kapsamındaki taksidinizin vade tarihi bugündür. Kalan tutar {{3}} TL’dir. Bilginize sunarız. Bu mesaj {{4}} tarafından gönderilmiştir.'
  ],
  TAHSILAT_GECIKMIS: [
    'mk_tahsilat_gecikmis_v1',
    'Sayın {{1}}, {{2}} kapsamındaki {{3}} vadeli taksidiniz için {{4}} TL kalan tutar bulunmaktadır. Ödeme {{5}} gündür vadesini geçmiştir. Bilginize sunarız. Bu mesaj {{6}} tarafından gönderilmiştir.'
  ],
  TAHSILAT_KISMI_ODEME: [
    'mk_tahsilat_kismi_odeme_v1',
    'Sayın {{1}}, ödemeniz alınmıştır. {{2}} kapsamındaki taksidinizden kalan tutar {{3}} TL’dir. Bilginize sunarız. Bu mesaj {{4}} tarafından gönderilmiştir.'
  ],
  TAHSILAT_GENEL_HATIRLATMA: [
    'mk_tahsilat_genel_hatirlatma_v1',
    'Sayın {{1}}, {{2}} kapsamındaki taksidinizden {{3}} TL kalan tutar bulunmaktadır. Vade tarihi {{4}}’dir. Bilginize sunarız. Bu mesaj {{5}} tarafından gönderilmiştir.'
  ],
  TAHSILAT_ODEME_ALINDI: [
    'mk_tahsilat_odeme_alindi_v1',
    'Sayın {{1}}, {{2}} TL tutarındaki ödemeniz alınmıştır. {{3}} için kalan tutar {{4}} TL’dir. Bilginize sunarız. Bu mesaj {{5}} tarafından gönderilmiştir.'
  ]
}

describe('hazır şablon kataloğu — USD/EUR sürümleri', () => {
  it('mevcut TL şablonlarının adı, metni ve değişkenleri değişmedi', () => {
    for (const key of TL_ANAHTARLARI) {
      const e = getLibraryEntry(key)!
      const [metaName, body] = ONAYLI_TL_METINLERI[key]
      assert.equal(e.metaTemplateName, metaName)
      assert.equal(e.bodyMetaText, body)
      assert.equal(e.paraBirimi, 'TRY')
      assert.equal(e.familyKey, key)
      assert.equal(e.language, 'tr')
      assert.equal(e.category, 'UTILITY')
    }
  })

  it('her TL şablonunun USD ve EUR sürümü var; değişken adları ve sırası aynı', () => {
    for (const key of TL_ANAHTARLARI) {
      const tl = getLibraryEntry(key)!
      for (const pb of ['USD', 'EUR'] as const) {
        const v = getLibraryCurrencyVariant(tl, pb)
        assert.ok(v, `${key} ${pb}`)
        assert.equal(v.libraryKey, `${key}_${pb}`)
        assert.equal(v.familyKey, key)
        assert.equal(v.paraBirimi, pb)
        assert.deepEqual(v.variables, tl.variables)
        assert.equal(v.metaTemplateName, tl.metaTemplateName.replace(/_v1$/, `_${pb.toLowerCase()}_v1`))
        assert.equal(v.category, 'UTILITY')
        assert.equal(v.language, 'tr')
        assert.equal(v.templateGroup, 'TAHSILAT')
        assert.equal(getLibraryCurrencyVariant(v, 'TRY'), tl)
      }
    }
  })

  it('döviz sürümlerinde sabit TL ifadesi yok, para birimi adı tutarın yanında', () => {
    for (const e of TEMPLATE_LIBRARY.filter((x) => x.paraBirimi === 'USD' || x.paraBirimi === 'EUR')) {
      assert.doesNotMatch(e.bodyAppText, /\bTL\b|TL’|₺|Türk Lirası/, e.libraryKey)
      const adi = e.paraBirimi === 'USD' ? 'ABD Doları' : 'Euro'
      assert.match(e.bodyAppText, new RegExp(`\\{kalanTutar\\} \\(${adi}\\)`), e.libraryKey)
      for (const v of ['kalanTutar', 'odenenTutar', 'taksitTutari'] as const) {
        const ornek = e.exampleValues[v]
        if (ornek) assert.match(ornek, e.paraBirimi === 'USD' ? /^\$[\d.]+,\d{2}$/ : /^€[\d.]+,\d{2}$/)
      }
    }
  })

  it('tüm Meta şablon adları benzersiz ve Meta biçimine uygun; aranınca geri bulunur', () => {
    const adlar = TEMPLATE_LIBRARY.map((e) => e.metaTemplateName)
    assert.equal(new Set(adlar).size, adlar.length)
    assert.equal(new Set(TEMPLATE_LIBRARY.map((e) => e.libraryKey)).size, TEMPLATE_LIBRARY.length)
    for (const e of TEMPLATE_LIBRARY) {
      assert.match(e.metaTemplateName, /^[a-z0-9_]{1,512}$/)
      assert.equal(getLibraryEntryByMetaName(e.metaTemplateName), e)
    }
  })

  it('USD/EUR sürümleri için Meta oluşturma yükü geçerli (kenar kuralı, örnekler)', () => {
    for (const e of TEMPLATE_LIBRARY.filter((x) => x.paraBirimi === 'USD' || x.paraBirimi === 'EUR')) {
      const r = buildValidatedMetaCreateTemplatePayload(e)
      assert.equal(r.ok, true, `${e.libraryKey}: ${r.ok ? '' : r.message}`)
      if (!r.ok) continue
      assert.equal(r.payload.name, e.metaTemplateName)
      assert.equal(r.payload.category, 'UTILITY')
      assert.equal(r.payload.language, 'tr')
    }
  })

  it('kural için önerilen hazır şablon TL sürümü olarak kalır', () => {
    assert.equal(suggestedLibraryKeyForKural('VADEDEN_ONCE'), 'TAHSILAT_VADE_ONCESI')
    assert.equal(suggestedLibraryKeyForKural('VADE_GUNU'), 'TAHSILAT_VADE_GUNU')
    assert.equal(suggestedLibraryKeyForKural('VADE_SONRASI'), 'TAHSILAT_GECIKMIS')
  })

  it('randevu şablonunun para birimi yok ve döviz sürümü üretilmez', () => {
    const r = getLibraryEntry('RANDEVU_HATIRLATMA')!
    assert.equal(r.paraBirimi, null)
    assert.equal(getLibraryCurrencyVariant(r, 'USD'), undefined)
  })
})
