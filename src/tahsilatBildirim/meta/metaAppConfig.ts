import { env, resolveWhatsAppAppId, resolveWhatsAppGraphVersion } from '../../config/env.js'

/**
 * Onaylı "MailCenter" Meta uygulaması (Woontegra işletmesinde). Aynı adlı MailCenter
 * programından (ayrı SaaS) farklıdır; Müvekkil Kasa bu uygulamayı ortak kullanır.
 * Uygulama başına tek App Dashboard callback'i olduğu için Müvekkil Kasa webhook'ları
 * telefon düzeyi override ile kendi URL'sine alır (bkz. webhookDelivery.ts).
 */
export const MAILCENTER_META_APP_ID = '2493992971050837'

export type MetaAppIssue =
  | 'APP_ID_MISSING'
  | 'APP_SECRET_MISSING'
  | 'CONFIG_ID_MISSING'
  | 'WEBHOOK_URL_MISSING'
  | 'WEBHOOK_VERIFY_TOKEN_MISSING'

export type MetaAppConfig = {
  ok: boolean
  appId: string | null
  configId: string | null
  graphVersion: string
  webhookCallbackUrl: string | null
  sharedMailCenterMetaApp: boolean
  issues: MetaAppIssue[]
}

export function isMailCenterMetaAppId(appId: string | null | undefined): boolean {
  return (appId ?? '').trim() === MAILCENTER_META_APP_ID
}

export function getMetaAppConfig(): MetaAppConfig {
  const appId = resolveWhatsAppAppId()?.trim() || null
  const configId = env.WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID?.trim() || null
  const webhookCallbackUrl = env.WHATSAPP_WEBHOOK_PUBLIC_URL?.trim() || null
  const issues: MetaAppIssue[] = []
  if (!appId) issues.push('APP_ID_MISSING')
  if (!env.WHATSAPP_APP_SECRET) issues.push('APP_SECRET_MISSING')
  if (!configId) issues.push('CONFIG_ID_MISSING')
  if (!webhookCallbackUrl) issues.push('WEBHOOK_URL_MISSING')
  if (!env.WHATSAPP_WEBHOOK_VERIFY_TOKEN?.trim()) issues.push('WEBHOOK_VERIFY_TOKEN_MISSING')
  return {
    ok: issues.length === 0,
    appId,
    configId,
    graphVersion: resolveWhatsAppGraphVersion(),
    webhookCallbackUrl,
    sharedMailCenterMetaApp: isMailCenterMetaAppId(appId),
    issues
  }
}

export function describeMetaAppIssues(issues: MetaAppIssue[]): string {
  const labels: Record<MetaAppIssue, string> = {
    APP_ID_MISSING: 'Meta App ID tanımlı değil',
    APP_SECRET_MISSING: 'Meta App Secret tanımlı değil',
    CONFIG_ID_MISSING: 'Embedded Signup config ID tanımlı değil',
    WEBHOOK_URL_MISSING: 'WHATSAPP_WEBHOOK_PUBLIC_URL tanımlı değil',
    WEBHOOK_VERIFY_TOKEN_MISSING: 'WHATSAPP_WEBHOOK_VERIFY_TOKEN tanımlı değil'
  }
  return issues.map((i) => labels[i]).join('; ')
}
