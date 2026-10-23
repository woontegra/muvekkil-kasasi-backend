import { prisma } from '../lib/prisma.js'
import { isWhatsAppBaglantiConnected } from './connection.public.js'

const DAY_MS = 24 * 60 * 60 * 1000

async function lastStatusAt(tenantId: string, statusRaw: string): Promise<Date | null> {
  const row = await prisma.whatsAppWebhookEvent.findFirst({
    where: { tenantId, eventType: 'status', statusRaw },
    orderBy: { createdAt: 'desc' },
    select: { createdAt: true }
  })
  return row?.createdAt ?? null
}

/**
 * Canlı başarı ölçütü: Meta CONNECTED + CLOUD_API, gelen mesaj webhook'u ve giden mesajın
 * teslim/okundu durumu. Yalnızca zaman damgası ve sayaç döner; içerik veya numara yoktur.
 */
export async function getMessagingHealth(
  tenantId: string,
  deps?: { now?: () => Date }
): Promise<Record<string, unknown>> {
  const now = deps?.now?.() ?? new Date()
  const baglanti = await prisma.whatsAppBaglanti.findUnique({ where: { tenantId } })
  if (!baglanti?.id) {
    return { baglantiVar: false }
  }

  const lastInbound = await prisma.whatsAppGelenMesaj.findFirst({
    where: { tenantId, baglantiId: baglanti.id },
    orderBy: { receivedAt: 'desc' },
    select: { receivedAt: true }
  })
  const inbound24h = await prisma.whatsAppGelenMesaj.count({
    where: { tenantId, baglantiId: baglanti.id, receivedAt: { gte: new Date(now.getTime() - DAY_MS) } }
  })
  const lastEcho = await prisma.whatsAppWebhookEvent.findFirst({
    where: { tenantId, eventType: 'smb_message_echoes', processedOk: true },
    orderBy: { createdAt: 'desc' },
    select: { createdAt: true }
  })
  const [sent, delivered, read, failed] = await Promise.all([
    lastStatusAt(tenantId, 'sent'),
    lastStatusAt(tenantId, 'delivered'),
    lastStatusAt(tenantId, 'read'),
    lastStatusAt(tenantId, 'failed')
  ])

  const connected = isWhatsAppBaglantiConnected(baglanti.durum)
  const metaConnected = baglanti.phoneStatus === 'CONNECTED' && baglanti.platformType === 'CLOUD_API'
  const since = baglanti.connectedAt ?? baglanti.coexistenceOnboardedAt ?? null
  const after = (d: Date | null) => Boolean(d && (!since || d.getTime() >= since.getTime()))
  const iso = (d: Date | null | undefined) => d?.toISOString() ?? null

  return {
    baglantiVar: true,
    connectionMode: baglanti.connectionMode,
    metaStatusCheckedAt: iso(baglanti.metaStatusCheckedAt),
    lastWebhookAt: iso(baglanti.lastWebhookAt),
    sonGelenMesajAt: iso(lastInbound?.receivedAt),
    son24SaatGelenMesaj: inbound24h,
    sonGonderildiAt: iso(sent),
    sonTeslimAt: iso(delivered),
    sonOkunduAt: iso(read),
    sonBasarisizAt: iso(failed),
    sonTelefondanGonderimAt: iso(lastEcho?.createdAt),
    basariKriterleri: {
      bagli: connected,
      metaConnectedCloudApi: metaConnected,
      gelenMesajAlindi: after(lastInbound?.receivedAt ?? null),
      gidenMesajTeslimEdildi: after(delivered) || after(read)
    }
  }
}
