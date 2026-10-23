import type { WhatsAppBaglanti } from '@prisma/client'
import { decryptSecret } from '../lib/secretCrypto.js'
import { prisma } from '../lib/prisma.js'
import { isWhatsAppBaglantiConnected } from './connection.public.js'
import { syncTemplates } from './connection.service.js'
import { graphFetch } from './meta/graphClient.js'
import { getMetaAppConfig } from './meta/metaAppConfig.js'
import { resolveWebhookRouting, type WebhookRouting } from './meta/webhookDelivery.js'

/**
 * account_update (PARTNER_REMOVED vb.) ve şablon webhook'ları override edilemez; uygulama
 * callback'i Müvekkil Kasa değilse bu olaylar gelmez. Bu yoklama yalnızca GET ile telefon
 * durumunu, webhook yönlendirmesini ve şablon durumlarını tazeler. Bağlantı durumunu
 * (durum/token/kimlik) değiştirmez; sapmaları sonHataOzeti'ne uyarı olarak yazar.
 */

export type MetaStatusPollResult = {
  baglantiId: string
  ok: boolean
  phoneStatus: string | null
  platformType: string | null
  isOnBizApp: boolean | null
  routing: WebhookRouting | null
  uyarilar: string[]
  tokenHatasi: boolean
  sablonSenkron: boolean | null
}

type Deps = { fetchImpl?: typeof fetch; now?: () => Date; syncTemplates?: boolean }

const POLL_WARNING_PREFIX = 'Meta durum yoklaması:'

function str(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null
}

export async function pollConnectionMetaStatus(
  baglanti: WhatsAppBaglanti,
  deps?: Deps
): Promise<MetaStatusPollResult> {
  const now = deps?.now?.() ?? new Date()
  const base: MetaStatusPollResult = {
    baglantiId: baglanti.id,
    ok: false,
    phoneStatus: null,
    platformType: null,
    isOnBizApp: null,
    routing: null,
    uyarilar: [],
    tokenHatasi: false,
    sablonSenkron: null
  }
  if (!baglanti.accessTokenEncrypted || !baglanti.phoneNumberId) {
    return { ...base, uyarilar: ['token veya telefon kimliği yok'] }
  }
  let token: string
  try {
    token = decryptSecret(baglanti.accessTokenEncrypted)
  } catch {
    return { ...base, uyarilar: ['token çözülemedi'] }
  }

  const res = await graphFetch<Record<string, unknown>>(encodeURIComponent(baglanti.phoneNumberId), {
    method: 'GET',
    accessToken: token,
    query: { fields: 'id,status,platform_type,is_on_biz_app,webhook_configuration' },
    fetchImpl: deps?.fetchImpl
  })
  if (!res.ok || !res.data) {
    const tokenHatasi = res.errorCode === 190 || res.errorCode === 200 || res.httpStatus === 401
    const uyari = tokenHatasi
      ? 'Meta erişimi reddedildi (yetki kaldırılmış veya token geçersiz olabilir); yeniden bağlantı gerekebilir.'
      : 'Telefon durumu okunamadı.'
    await prisma.whatsAppBaglanti.update({
      where: { id: baglanti.id },
      data: { metaStatusCheckedAt: now, sonHataOzeti: `${POLL_WARNING_PREFIX} ${uyari}`.slice(0, 500) }
    })
    return { ...base, tokenHatasi, uyarilar: [uyari] }
  }

  const d = res.data
  const w = (d.webhook_configuration ?? {}) as Record<string, unknown>
  const app = getMetaAppConfig()
  const routing = resolveWebhookRouting(
    {
      phoneNumber: str(w.phone_number),
      whatsappBusinessAccount: str(w.whatsapp_business_account),
      application: str(w.application)
    },
    app.webhookCallbackUrl
  )
  const phoneStatus = str(d.status)
  const platformType = str(d.platform_type)
  const isOnBizApp = typeof d.is_on_biz_app === 'boolean' ? d.is_on_biz_app : null

  const uyarilar: string[] = []
  if (!routing.routedToMuvekkil) uyarilar.push(`mesaj webhook'ları Müvekkil Kasa'ya yönlü değil (${routing.source ?? 'yok'})`)
  if (isWhatsAppBaglantiConnected(baglanti.durum) && platformType !== 'CLOUD_API') {
    uyarilar.push(`platform_type=${platformType ?? 'bilinmiyor'}`)
  }
  if (phoneStatus && phoneStatus !== 'CONNECTED') uyarilar.push(`status=${phoneStatus}`)
  if (baglanti.connectionMode === 'COEXISTENCE' && isOnBizApp === false) {
    uyarilar.push('is_on_biz_app=false (Business uygulaması bağlantısı kalkmış olabilir)')
  }

  const keepOtherError =
    baglanti.sonHataOzeti && !baglanti.sonHataOzeti.startsWith(POLL_WARNING_PREFIX) ? baglanti.sonHataOzeti : null
  await prisma.whatsAppBaglanti.update({
    where: { id: baglanti.id },
    data: {
      phoneStatus,
      platformType,
      isOnBizApp,
      metaStatusCheckedAt: now,
      webhookOverrideActive: routing.routedToMuvekkil,
      webhookOverrideCallback: routing.routedToMuvekkil ? app.webhookCallbackUrl : null,
      sonHataOzeti:
        uyarilar.length > 0 ? `${POLL_WARNING_PREFIX} ${uyarilar.join('; ')}`.slice(0, 500) : keepOtherError
    }
  })

  let sablonSenkron: boolean | null = null
  if (deps?.syncTemplates && baglanti.wabaId && isWhatsAppBaglantiConnected(baglanti.durum)) {
    try {
      await syncTemplates(baglanti.tenantId, { fetchImpl: deps.fetchImpl })
      sablonSenkron = true
    } catch {
      sablonSenkron = false
    }
  }

  return { ...base, ok: true, phoneStatus, platformType, isOnBizApp, routing, uyarilar, sablonSenkron }
}

/** Cron: META_CLOUD bağlantılarını tek tek yoklar; bir bağlantının hatası diğerlerini durdurmaz. */
export async function pollAllConnectionsMetaStatus(
  deps?: Deps & { limit?: number }
): Promise<{ toplam: number; basarili: number; uyarili: number; tokenHatasi: number }> {
  const rows = await prisma.whatsAppBaglanti.findMany({
    where: { provider: 'META_CLOUD', phoneNumberId: { not: null }, accessTokenEncrypted: { not: null } },
    orderBy: { updatedAt: 'asc' },
    take: deps?.limit ?? 200
  })
  const summary = { toplam: rows.length, basarili: 0, uyarili: 0, tokenHatasi: 0 }
  for (const row of rows) {
    try {
      const r = await pollConnectionMetaStatus(row, deps)
      if (r.ok) summary.basarili += 1
      if (r.uyarilar.length > 0) summary.uyarili += 1
      if (r.tokenHatasi) summary.tokenHatasi += 1
    } catch {
      summary.uyarili += 1
    }
  }
  return summary
}
