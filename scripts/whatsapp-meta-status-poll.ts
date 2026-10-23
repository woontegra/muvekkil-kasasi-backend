/**
 * WhatsApp Meta durum yoklaması — telefon durumu, webhook yönlendirmesi ve şablon durumları.
 * Meta'ya yalnızca GET atar; bağlantı durumunu/tokenı değiştirmez. Cron ile periyodik çalıştırılır.
 * Çalıştır: npm run whatsapp:meta-status-poll
 */
import 'dotenv/config'
import { prisma } from '../src/lib/prisma.js'
import { pollAllConnectionsMetaStatus } from '../src/tahsilatBildirim/metaStatusPoll.service.js'

async function main(): Promise<void> {
  await prisma.$connect()
  const summary = await pollAllConnectionsMetaStatus({ syncTemplates: true })
  // eslint-disable-next-line no-console
  console.info(
    `[whatsapp:meta-status-poll] toplam=${summary.toplam} basarili=${summary.basarili} uyarili=${summary.uyarili} tokenHatasi=${summary.tokenHatasi}`
  )
}

main()
  .catch((e) => {
    // eslint-disable-next-line no-console
    console.error('[whatsapp:meta-status-poll]', e instanceof Error ? e.message : 'unknown')
    process.exitCode = 1
  })
  .finally(async () => {
    await prisma.$disconnect()
  })
