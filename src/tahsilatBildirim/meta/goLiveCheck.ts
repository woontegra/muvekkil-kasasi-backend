import { graphFetch } from './graphClient.js'
import { isMailCenterMetaAppId } from './metaAppConfig.js'
import {
  normalizeCallbackUrl,
  resolveWebhookRouting,
  subscribedAppIds,
  type WebhookConfiguration
} from './webhookDelivery.js'

export type GoLiveCheck = { key: string; ok: boolean; detail: string }

export type GoLiveInput = {
  expectedAppId: string | null
  muvekkilWebhookUrl: string | null
  phone: {
    status?: string | null
    platform_type?: string | null
    is_on_biz_app?: boolean | null
    last_onboarded_time?: string | null
  } | null
  subscribedAppIds: string[] | null
  webhookConfiguration: WebhookConfiguration | null
}

/** Coexistence canlı ölçütleri. Mesaj testleri ayrıca /mesaj-durumu ile ölçülür. */
export function evaluateGoLive(input: GoLiveInput): {
  ready: boolean
  checks: GoLiveCheck[]
  info: Record<string, unknown>
} {
  const checks: GoLiveCheck[] = []
  const appId = input.expectedAppId
  checks.push({ key: 'metaUygulamaTanimli', ok: Boolean(appId), detail: appId ? 'App ID tanımlı' : 'App ID yok' })
  const p = input.phone
  checks.push({ key: 'phoneConnected', ok: p?.status === 'CONNECTED', detail: `status=${p?.status ?? '?'}` })
  checks.push({
    key: 'platformCloudApi',
    ok: p?.platform_type === 'CLOUD_API',
    detail: `platform_type=${p?.platform_type ?? '?'}`
  })
  checks.push({
    key: 'businessAppKorunuyor',
    ok: p?.is_on_biz_app === true,
    detail: `is_on_biz_app=${String(p?.is_on_biz_app ?? '?')}`
  })
  const subs = input.subscribedAppIds
  const subscribed = Boolean(appId && subs?.includes(appId))
  checks.push({
    key: 'uygulamaWabayaAbone',
    ok: subscribed,
    detail: subs == null ? 'subscribed_apps okunamadı' : subscribed ? 'Uygulama abone' : 'Uygulama abone değil'
  })
  const routing = input.webhookConfiguration
    ? resolveWebhookRouting(input.webhookConfiguration, input.muvekkilWebhookUrl)
    : null
  checks.push({
    key: 'webhookMuvekkileYonlu',
    ok: Boolean(routing?.routedToMuvekkil),
    detail: !routing
      ? 'webhook_configuration okunamadı'
      : routing.routedToMuvekkil
        ? `Mesaj webhook'ları Müvekkil Kasa'ya (${routing.source})`
        : `Mesaj webhook'ları başka adrese (${routing.source ?? 'yok'})`
  })
  return {
    ready: checks.every((c) => c.ok),
    checks,
    info: {
      ortakMetaUygulamasi: isMailCenterMetaAppId(appId),
      teslimKaynagi: routing?.source ?? null,
      etkinCallback: normalizeCallbackUrl(routing?.effectiveUrl),
      uygulamaCallback: normalizeCallbackUrl(input.webhookConfiguration?.application),
      hesapVeSablonOlaylariMuvekkile: Boolean(routing?.accountEventsToMuvekkil),
      wabaOverrideVar: Boolean(input.webhookConfiguration?.whatsappBusinessAccount),
      aboneUygulamaSayisi: subs?.length ?? null,
      lastOnboardedTimeVar: Boolean(p?.last_onboarded_time)
    }
  }
}

/** Yalnızca GET. Token çıktıya yazılmaz. webhook_configuration token'ın uygulamasına göre döner. */
export async function runGoLiveCheck(opts: {
  wabaId: string
  phoneNumberId: string
  accessToken: string
  expectedAppId: string | null
  muvekkilWebhookUrl: string | null
  fetchImpl?: typeof fetch
}): Promise<ReturnType<typeof evaluateGoLive>> {
  const phone = await graphFetch<Record<string, unknown>>(encodeURIComponent(opts.phoneNumberId), {
    method: 'GET',
    accessToken: opts.accessToken,
    query: { fields: 'status,platform_type,is_on_biz_app,last_onboarded_time,webhook_configuration' },
    fetchImpl: opts.fetchImpl
  })
  const subs = await graphFetch(`${encodeURIComponent(opts.wabaId)}/subscribed_apps`, {
    method: 'GET',
    accessToken: opts.accessToken,
    fetchImpl: opts.fetchImpl
  })
  const w = phone.ok ? (phone.data?.webhook_configuration as Record<string, unknown> | undefined) : undefined
  const s = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null)
  return evaluateGoLive({
    expectedAppId: opts.expectedAppId,
    muvekkilWebhookUrl: opts.muvekkilWebhookUrl,
    phone: phone.ok ? (phone.data as GoLiveInput['phone']) : null,
    subscribedAppIds: subs.ok ? subscribedAppIds(subs.data) : null,
    webhookConfiguration: phone.ok
      ? {
          phoneNumber: s(w?.phone_number),
          whatsappBusinessAccount: s(w?.whatsapp_business_account),
          application: s(w?.application)
        }
      : null
  })
}
