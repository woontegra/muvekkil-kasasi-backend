import { Router } from 'express'

/**
 * Mobil uygulama sürüm bilgisi (herkese açık, oturum gerektirmez).
 *
 * - sonSurum: mağazadaki en güncel sürüm. Telefondaki sürüm bundan eskiyse
 *   uygulama "Yeni sürüm var — Güncelle" şeridi gösterir (kapatılabilir).
 * - minSurum: bu sürümden eski uygulamalar kullanılamaz; zorunlu güncelleme ekranı çıkar.
 *
 * Yeni bir mağaza sürümü YAYINLANDIKTAN sonra aşağıdaki değerleri güncelleyin
 * (veya Railway'de MOBIL_* ortam değişkenleriyle ezin).
 */
const VARSAYILAN = {
  android: { sonSurum: '1.0.1', minSurum: '1.0.0' },
  ios: { sonSurum: '1.0.0', minSurum: '1.0.0' }
} as const

const SURUM_RE = /^\d+\.\d+\.\d+$/

function oku(envAdi: string, varsayilan: string): string {
  const v = process.env[envAdi]?.trim()
  return v && SURUM_RE.test(v) ? v : varsayilan
}

export const mobilSurumRouter = Router()

mobilSurumRouter.get('/surum', (_req, res) => {
  res.set('Cache-Control', 'public, max-age=300')
  res.json({
    ok: true,
    android: {
      sonSurum: oku('MOBIL_ANDROID_SON_SURUM', VARSAYILAN.android.sonSurum),
      minSurum: oku('MOBIL_ANDROID_MIN_SURUM', VARSAYILAN.android.minSurum),
      magazaUrl: 'https://play.google.com/store/apps/details?id=com.muvekkilkasasi.mobile'
    },
    ios: {
      sonSurum: oku('MOBIL_IOS_SON_SURUM', VARSAYILAN.ios.sonSurum),
      minSurum: oku('MOBIL_IOS_MIN_SURUM', VARSAYILAN.ios.minSurum),
      magazaUrl: 'https://apps.apple.com/app/id6836071280'
    }
  })
})
