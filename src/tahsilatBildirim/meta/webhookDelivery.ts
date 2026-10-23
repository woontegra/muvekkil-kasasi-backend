import { env } from '../../config/env.js'
import { graphFetch } from './graphClient.js'

/**
 * Ortak Meta uygulamasında (MailCenter Meta app) Müvekkil Kasa webhook teslimi.
 *
 * - Uygulamanın tek bir App Dashboard callback'i vardır; WABA aboneliği (subscribed_apps)
 *   uygulama düzeyindedir. Aynı uygulamaya ikinci callback eklenemez.
 * - Teslim, telefon düzeyi override ile yapılır: POST /{PHONE} webhook_configuration.
 *   Meta önceliği: telefon override > WABA override > uygulama callback'i.
 *   Gövdesiz POST /{WABA}/subscribed_apps yalnızca WABA override'ını siler; telefon
 *   override'ı korunur. Bu yüzden uygulama zaten aboneyse gövdesiz POST atılmaz.
 * - Override yalnızca messages, smb_message_echoes, smb_app_state_sync, history gibi
 *   alanlarda geçerlidir. account_update ve şablon webhook'ları HER ZAMAN uygulama
 *   callback'ine gider; bunlar için durum yoklaması (metaStatusPoll) kullanılır.
 * - register, deregister, migrate, DELETE subscribed_apps veya numara silme yapılmaz.
 */

export type WebhookConfiguration = {
  phoneNumber: string | null
  whatsappBusinessAccount: string | null
  application: string | null
}

export type WebhookRouting = {
  effectiveUrl: string | null
  source: 'PHONE_OVERRIDE' | 'WABA_OVERRIDE' | 'APP_CALLBACK' | null
  routedToMuvekkil: boolean
  accountEventsToMuvekkil: boolean
}

export type WebhookDeliveryStep =
  | 'CONFIG'
  | 'READ_SUBSCRIPTIONS'
  | 'SUBSCRIBE'
  | 'READ_PHONE_CONFIG'
  | 'PHONE_OVERRIDE'
  | 'VERIFY'

export type WebhookDeliveryResult = {
  ok: boolean
  callbackUri: string | null
  appWasSubscribed: boolean
  subscribeSent: boolean
  overrideSent: boolean
  verified: boolean
  routing: WebhookRouting | null
  failedStep: WebhookDeliveryStep | null
  errorSummary: string | null
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null
}

export function normalizeCallbackUrl(url: string | null | undefined): string | null {
  const s = str(url)
  if (!s) return null
  try {
    const u = new URL(s)
    return `${u.origin}${u.pathname.replace(/\/+$/, '')}`
  } catch {
    return s.replace(/\/+$/, '')
  }
}

export function sameCallbackUrl(a: string | null | undefined, b: string | null | undefined): boolean {
  const na = normalizeCallbackUrl(a)
  return Boolean(na) && na === normalizeCallbackUrl(b)
}

export function resolveWebhookRouting(
  config: WebhookConfiguration | null,
  muvekkilUrl: string | null
): WebhookRouting {
  const phone = str(config?.phoneNumber)
  const waba = str(config?.whatsappBusinessAccount)
  const app = str(config?.application)
  const effectiveUrl = phone ?? waba ?? app
  const source = phone ? 'PHONE_OVERRIDE' : waba ? 'WABA_OVERRIDE' : app ? 'APP_CALLBACK' : null
  return {
    effectiveUrl,
    source,
    routedToMuvekkil: sameCallbackUrl(effectiveUrl, muvekkilUrl),
    accountEventsToMuvekkil: sameCallbackUrl(app, muvekkilUrl)
  }
}

/** GET /{PHONE}?fields=webhook_configuration — token'ın uygulamasına göre çözülür. */
export async function readPhoneWebhookConfiguration(
  phoneNumberId: string,
  accessToken: string,
  fetchImpl?: typeof fetch
): Promise<{ ok: boolean; data: WebhookConfiguration | null; errorSummary: string | null }> {
  const result = await graphFetch<{ webhook_configuration?: Record<string, unknown> }>(
    encodeURIComponent(phoneNumberId),
    { method: 'GET', accessToken, query: { fields: 'webhook_configuration' }, fetchImpl }
  )
  if (!result.ok) return { ok: false, data: null, errorSummary: result.errorSummary }
  const w = result.data?.webhook_configuration ?? {}
  return {
    ok: true,
    data: {
      phoneNumber: str(w.phone_number),
      whatsappBusinessAccount: str(w.whatsapp_business_account),
      application: str(w.application)
    },
    errorSummary: null
  }
}

/** GET /{WABA}/subscribed_apps yanıtındaki uygulama kimlikleri (whatsapp_business_api_data.id). */
export function subscribedAppIds(data: unknown): string[] {
  const rows = (data as { data?: Array<Record<string, unknown>> } | null)?.data
  if (!Array.isArray(rows)) return []
  const ids: string[] = []
  for (const r of rows) {
    const nested = r.whatsapp_business_api_data as Record<string, unknown> | undefined
    const id = str(nested?.id) ?? str(r.id)
    if (id) ids.push(id)
  }
  return ids
}

function fail(
  partial: Partial<WebhookDeliveryResult>,
  failedStep: WebhookDeliveryStep,
  errorSummary: string | null
): WebhookDeliveryResult {
  return {
    ok: false,
    callbackUri: null,
    appWasSubscribed: false,
    subscribeSent: false,
    overrideSent: false,
    verified: false,
    routing: null,
    ...partial,
    failedStep,
    errorSummary
  }
}

/**
 * Telefonun webhook'larını Müvekkil Kasa URL'sine yönlendirir ve GET ile doğrular.
 * Başarısızlıkta çağıran taraf veritabanına bağlantı yazmamalıdır.
 */
export async function ensurePhoneWebhookDelivery(opts: {
  wabaId: string
  phoneNumberId: string
  accessToken: string
  appId: string
  fetchImpl?: typeof fetch
}): Promise<WebhookDeliveryResult> {
  const callbackUri = str(env.WHATSAPP_WEBHOOK_PUBLIC_URL)
  const verifyToken = str(env.WHATSAPP_WEBHOOK_VERIFY_TOKEN)
  if (!callbackUri || !verifyToken) {
    return fail(
      { callbackUri },
      'CONFIG',
      JSON.stringify({
        code: 'WEBHOOK_DELIVERY_CONFIG_MISSING',
        message: 'WHATSAPP_WEBHOOK_PUBLIC_URL veya WHATSAPP_WEBHOOK_VERIFY_TOKEN eksik.'
      })
    )
  }
  const common = { accessToken: opts.accessToken, fetchImpl: opts.fetchImpl }
  const subsPath = `${encodeURIComponent(opts.wabaId)}/subscribed_apps`

  const subs = await graphFetch(subsPath, { ...common, method: 'GET' })
  if (!subs.ok) return fail({ callbackUri }, 'READ_SUBSCRIPTIONS', subs.errorSummary)
  const appWasSubscribed = subscribedAppIds(subs.data).includes(opts.appId)

  let subscribeSent = false
  if (!appWasSubscribed) {
    const sub = await graphFetch(subsPath, { ...common, method: 'POST', emptyBody: true })
    subscribeSent = true
    if (!sub.ok) return fail({ callbackUri, subscribeSent }, 'SUBSCRIBE', sub.errorSummary)
  }

  const before = await readPhoneWebhookConfiguration(opts.phoneNumberId, opts.accessToken, opts.fetchImpl)
  if (!before.ok) {
    return fail({ callbackUri, appWasSubscribed, subscribeSent }, 'READ_PHONE_CONFIG', before.errorSummary)
  }

  let overrideSent = false
  if (!sameCallbackUrl(before.data?.phoneNumber, callbackUri)) {
    const set = await graphFetch(encodeURIComponent(opts.phoneNumberId), {
      ...common,
      method: 'POST',
      body: { webhook_configuration: { override_callback_uri: callbackUri, verify_token: verifyToken } }
    })
    overrideSent = true
    if (!set.ok) {
      return fail({ callbackUri, appWasSubscribed, subscribeSent, overrideSent }, 'PHONE_OVERRIDE', set.errorSummary)
    }
  }

  const after = overrideSent
    ? await readPhoneWebhookConfiguration(opts.phoneNumberId, opts.accessToken, opts.fetchImpl)
    : before
  const routing = after.ok ? resolveWebhookRouting(after.data, callbackUri) : null
  if (!after.ok || !routing || routing.source !== 'PHONE_OVERRIDE' || !routing.routedToMuvekkil) {
    return fail(
      { callbackUri, appWasSubscribed, subscribeSent, overrideSent, routing },
      'VERIFY',
      after.errorSummary ??
        JSON.stringify({
          code: 'PHONE_OVERRIDE_NOT_VERIFIED',
          message: 'webhook_configuration.phone_number Müvekkil Kasa URL’si olarak doğrulanamadı.'
        })
    )
  }

  return {
    ok: true,
    callbackUri,
    appWasSubscribed,
    subscribeSent,
    overrideSent,
    verified: true,
    routing,
    failedStep: null,
    errorSummary: null
  }
}
