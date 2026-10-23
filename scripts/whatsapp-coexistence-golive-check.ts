/**
 * Coexistence canlı geçiş kontrolü — yalnızca Graph GET; Meta'ya yazmaz, DB'ye bağlanmaz.
 * Kullanım: tsx scripts/whatsapp-coexistence-golive-check.ts --waba=<WABA_ID> --phone=<PHONE_ID>
 *   [--app=<META_APP_ID>] [--callback=<MUVEKKIL_WEBHOOK_URL>]
 * Token: WHATSAPP_GOLIVE_CHECK_TOKEN (yoksa WHATSAPP_WOONTEGRA_SYSTEM_USER_TOKEN). Token yazdırılmaz.
 */
import { env, resolveWhatsAppAppId } from '../src/config/env.js'
import { runGoLiveCheck } from '../src/tahsilatBildirim/meta/goLiveCheck.js'

function arg(name: string): string | undefined {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit?.slice(name.length + 3).trim() || undefined
}

async function main(): Promise<void> {
  const wabaId = arg('waba') ?? env.WHATSAPP_WABA_ID
  const phoneNumberId = arg('phone') ?? env.WHATSAPP_PHONE_NUMBER_ID
  const accessToken = process.env.WHATSAPP_GOLIVE_CHECK_TOKEN?.trim() || env.WHATSAPP_WOONTEGRA_SYSTEM_USER_TOKEN
  if (!wabaId || !phoneNumberId || !accessToken) {
    console.error('wabaId, phoneNumberId ve okuma tokenı gerekli.')
    process.exit(1)
  }
  const result = await runGoLiveCheck({
    wabaId,
    phoneNumberId,
    accessToken,
    expectedAppId: arg('app') ?? resolveWhatsAppAppId() ?? null,
    muvekkilWebhookUrl: arg('callback') ?? env.WHATSAPP_WEBHOOK_PUBLIC_URL ?? null
  })
  console.log(JSON.stringify({ checkedAt: new Date().toISOString(), ...result }, null, 1))
  process.exit(result.ready ? 0 : 2)
}

main().catch((e) => {
  console.error('ERROR:', e instanceof Error ? e.message : 'unknown')
  process.exit(1)
})
