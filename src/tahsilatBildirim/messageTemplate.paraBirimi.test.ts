import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { DEFAULT_TEMPLATES } from './templates.js'
import { buildBildirimMesaji } from './messageTemplate.service.js'

const base = {
  tenantId: 't1',
  kuralTuru: 'VADE_GUNU' as const,
  muvekkilAdi: 'Ayşe Güler',
  buroAdi: 'Örnek Hukuk',
  dosyaBaslik: 'Alacak davası',
  dosyaNo: '2026/1',
  vadeTarihi: '2026-10-12',
  taksitTutari: 1500,
  odenenTutar: 500,
  kalanTutar: 1000
}

type Input = Parameters<typeof buildBildirimMesaji>[0]
const build = (over: Record<string, unknown>) => buildBildirimMesaji({ ...base, ...over } as Input)

describe('buildBildirimMesaji — para birimi', () => {
  it('USD taksitte tutarlar $ sembolü ve Türkçe biçimle yazılır', async () => {
    const r = await build({ paraBirimi: 'USD', sablonMetni: DEFAULT_TEMPLATES.VADE_GUNU })
    assert.equal(r.ok, true)
    if (!r.ok) return
    assert.match(r.text, /kalan \$1\.000,00/)
    assert.match(r.text, /taksit: \$1\.500,00/)
    assert.match(r.text, /ödenen: \$500,00/)
    assert.doesNotMatch(r.text, /TL|₺/)
  })

  it('EUR taksitte tutarlar € sembolü ile yazılır', async () => {
    const r = await build({ paraBirimi: 'EUR', sablonMetni: DEFAULT_TEMPLATES.VADEDEN_ONCE })
    assert.equal(r.ok, true)
    if (r.ok) {
      assert.match(r.text, /kalan €1\.000,00/)
      assert.doesNotMatch(r.text, /TL|₺/)
    }
  })

  it('tutarı USD sabit yazan şablon EUR taksit için reddedilir', async () => {
    await assert.rejects(
      build({ paraBirimi: 'EUR', sablonMetni: 'Sayın {muvekkilAdi}, kalan {kalanTutar} (ABD Doları). {buroAdi}' }),
      (e: { code?: string }) => {
        assert.equal(e.code, 'PARA_BIRIMI_SABLON_UYUMSUZ')
        return true
      }
    )
  })

  it('TRY taksitte mevcut metin değişmez', async () => {
    const r = await build({ paraBirimi: 'TRY', sablonMetni: DEFAULT_TEMPLATES.VADE_GUNU })
    assert.equal(r.ok, true)
    if (r.ok) {
      assert.match(r.text, /kalan 1000\.00 bulunmaktadır \(taksit: 1500\.00, ödenen: 500\.00\)/)
    }
  })

  it('tutarı TL sabit yazan şablon USD taksit için reddedilir', async () => {
    for (const metin of [
      'Sayın {muvekkilAdi}, kalan tutar {kalanTutar} TL’dir. {buroAdi}',
      'Sayın {muvekkilAdi}, {kalanTutar}₺ kalmıştır. {buroAdi}',
      'Sayın {muvekkilAdi}, {odenenTutar} TRY alındı. {buroAdi}'
    ]) {
      await assert.rejects(build({ paraBirimi: 'USD', sablonMetni: metin }), (e: { code?: string; statusCode?: number }) => {
        assert.equal(e.code, 'PARA_BIRIMI_SABLON_UYUMSUZ')
        assert.equal(e.statusCode, 422)
        return true
      })
    }
  })

  it('TL sabit şablon TRY taksitte kullanılmaya devam eder', async () => {
    const r = await build({ paraBirimi: 'TRY', sablonMetni: 'Sayın {muvekkilAdi}, kalan {kalanTutar} TL. {buroAdi}' })
    assert.equal(r.ok, true)
    if (r.ok) assert.equal(r.text, 'Sayın Ayşe Güler, kalan 1000.00 TL. Örnek Hukuk')
  })

  it('para birimi bilinmiyorsa TL varsayılmaz, mesaj üretilmez', async () => {
    for (const paraBirimi of [undefined, null, '', 'GBP']) {
      await assert.rejects(build({ paraBirimi, sablonMetni: DEFAULT_TEMPLATES.VADE_GUNU }), (e: { code?: string }) => {
        assert.equal(e.code, 'PARA_BIRIMI_BILINMIYOR')
        return true
      })
    }
  })
})
