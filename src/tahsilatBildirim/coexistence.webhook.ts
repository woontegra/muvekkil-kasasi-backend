import { createHash } from 'node:crypto'
import { WhatsAppBaglantiDurumu, type WhatsAppBaglanti } from '@prisma/client'
import { prisma } from '../lib/prisma.js'

/** Coexistence onboarding'inde Meta'nın gönderdiği ek webhook alanları. */
export const COEXISTENCE_WEBHOOK_FIELDS: ReadonlySet<string> = new Set([
  'account_update',
  'history',
  'smb_app_state_sync',
  'smb_message_echoes'
])

export const COEXISTENCE_MODE = 'COEXISTENCE'

const OFFBOARD_EVENTS = new Set(['PARTNER_REMOVED', 'ACCOUNT_OFFBOARDED'])

export type CoexistenceChangeOutcome = 'processed' | 'skipped' | 'errors'

type CoexistenceValue = {
  metadata?: { phone_number_id?: string; display_phone_number?: string }
  event?: string
  phone_number?: string
  disconnection_info?: { reason?: string; initiated_by?: string }
  history?: Array<{
    metadata?: { phase?: number | string; chunk_order?: number | string; progress?: number | string }
    threads?: Array<{ messages?: unknown[] }>
    errors?: Array<{ code?: number; title?: string }>
  }>
  errors?: Array<{ code?: number; title?: string }>
  state_sync?: unknown[]
  message_echoes?: unknown[]
}

function digits(v: string | null | undefined): string {
  return (v ?? '').replace(/\D/g, '')
}

function clip(v: string, max: number): string {
  return v.length > max ? v.slice(0, max) : v
}

export function coexistenceEventId(field: string, wabaId: string | null, value: unknown): string {
  const hash = createHash('sha256')
    .update(`${field}|${wabaId ?? ''}|${JSON.stringify(value ?? null)}`)
    .digest('hex')
  return `coex|${field}|${hash}`
}

export function onboardingKeyOf(onboardedAt: Date | null | undefined): string | null {
  return onboardedAt ? onboardedAt.toISOString() : null
}

/**
 * phone_number_id varsa yalnızca o numaraya bağlı tenant. Yoksa (account_update) WABA'daki
 * tek bağlantı; birden fazlaysa görünen numara ile tam eşleşme. Belirsizlikte rota yok.
 */
async function resolveBaglanti(
  wabaId: string | null,
  value: CoexistenceValue
): Promise<WhatsAppBaglanti | null> {
  const phoneNumberId = value.metadata?.phone_number_id?.trim()
  if (phoneNumberId) {
    const row = await prisma.whatsAppBaglanti.findUnique({ where: { phoneNumberId } })
    if (!row) return null
    if (wabaId && row.wabaId && row.wabaId !== wabaId) return null
    return row
  }
  if (!wabaId) return null
  const rows = await prisma.whatsAppBaglanti.findMany({ where: { wabaId } })
  if (rows.length === 1) return rows[0]!
  const phone = digits(value.phone_number ?? value.metadata?.display_phone_number)
  if (!phone) return null
  const matches = rows.filter((r) => digits(r.displayPhoneNumber) === phone)
  return matches.length === 1 ? matches[0]! : null
}

function isUniqueViolation(e: unknown): boolean {
  return typeof e === 'object' && e !== null && (e as { code?: string }).code === 'P2002'
}

async function handleAccountUpdate(
  row: WhatsAppBaglanti,
  value: CoexistenceValue,
  now: Date
): Promise<string> {
  const event = value.event?.trim().toUpperCase() || 'UNKNOWN'
  if (OFFBOARD_EVENTS.has(event)) {
    const reason = value.disconnection_info?.reason?.trim()
    const initiatedBy = value.disconnection_info?.initiated_by?.trim()
    const summary = clip([reason || event, initiatedBy].filter(Boolean).join(' / '), 200)
    const isCoexistence = row.connectionMode === COEXISTENCE_MODE
    await prisma.whatsAppBaglanti.update({
      where: { id: row.id },
      data: {
        coexistenceDisconnectedAt: now,
        coexistenceDisconnectReason: summary,
        ...(isCoexistence ? { durum: WhatsAppBaglantiDurumu.BAGLANTI_KESILDI } : {}),
        sonHataOzeti: clip(`Meta hesap olayı: ${event} (${summary})`, 500),
        lastWebhookAt: now
      }
    })
    return event
  }
  if (event === 'ACCOUNT_RECONNECTED') {
    const canRestore =
      row.coexistenceDisconnectedAt != null &&
      Boolean(row.accessTokenEncrypted && row.phoneNumberId && row.wabaId)
    await prisma.whatsAppBaglanti.update({
      where: { id: row.id },
      data: {
        ...(canRestore
          ? {
              durum: WhatsAppBaglantiDurumu.BAGLI,
              coexistenceDisconnectedAt: null,
              coexistenceDisconnectReason: null,
              sonHataOzeti: null
            }
          : {}),
        lastWebhookAt: now
      }
    })
    return event
  }
  await prisma.whatsAppBaglanti.update({ where: { id: row.id }, data: { lastWebhookAt: now } })
  return event
}

function toInt(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN
  return Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : null
}

async function handleHistory(row: WhatsAppBaglanti, value: CoexistenceValue, now: Date): Promise<string> {
  let messageCount = 0
  let progress: number | null = null
  const errorParts: string[] = []
  for (const err of value.errors ?? []) {
    errorParts.push(`${err.code ?? '?'}:${err.title ?? ''}`)
  }
  for (const h of value.history ?? []) {
    const p = toInt(h.metadata?.progress)
    if (p != null) progress = Math.max(progress ?? 0, p)
    for (const t of h.threads ?? []) {
      messageCount += Array.isArray(t.messages) ? t.messages.length : 0
    }
    for (const err of h.errors ?? []) {
      errorParts.push(`${err.code ?? '?'}:${err.title ?? ''}`)
    }
  }
  const key = onboardingKeyOf(row.coexistenceOnboardedAt)
  if (key) {
    const durum = errorParts.length > 0 ? 'REDDEDILDI' : progress === 100 ? 'TAMAMLANDI' : undefined
    await prisma.whatsAppCoexistenceSync.updateMany({
      where: { baglantiId: row.id, onboardingKey: key, syncType: 'GECMIS' },
      data: {
        ...(progress != null ? { progress } : {}),
        ...(durum ? { durum } : {}),
        ...(errorParts.length > 0 ? { hataOzeti: clip(errorParts.join('; '), 500) } : {}),
        itemsReceived: { increment: messageCount },
        lastWebhookAt: now
      }
    })
  }
  await prisma.whatsAppBaglanti.update({ where: { id: row.id }, data: { lastWebhookAt: now } })
  return errorParts.length > 0 ? 'history_error' : 'history'
}

async function handleCountOnly(
  row: WhatsAppBaglanti,
  syncType: 'KISILER' | null,
  count: number,
  now: Date
): Promise<void> {
  const key = onboardingKeyOf(row.coexistenceOnboardedAt)
  if (syncType && key) {
    await prisma.whatsAppCoexistenceSync.updateMany({
      where: { baglantiId: row.id, onboardingKey: key, syncType },
      data: { itemsReceived: { increment: count }, lastWebhookAt: now }
    })
  }
  await prisma.whatsAppBaglanti.update({ where: { id: row.id }, data: { lastWebhookAt: now } })
}

/**
 * account_update / history / smb_app_state_sync / smb_message_echoes.
 * Mesaj gövdesi, kişi adı veya telefon numarası saklanmaz; yalnızca sayaç ve durum.
 */
export async function processCoexistenceChange(input: {
  wabaId: string | null
  field: string
  value: unknown
  now?: Date
}): Promise<CoexistenceChangeOutcome> {
  const now = input.now ?? new Date()
  const value = (input.value ?? {}) as CoexistenceValue
  const metaEventId = coexistenceEventId(input.field, input.wabaId, input.value)

  const row = await resolveBaglanti(input.wabaId, value)

  let eventRowId: string
  try {
    const created = await prisma.whatsAppWebhookEvent.create({
      data: {
        tenantId: row?.tenantId ?? null,
        baglantiId: row?.id ?? null,
        metaEventId,
        phoneNumberId: row?.phoneNumberId ?? value.metadata?.phone_number_id?.trim() ?? null,
        wabaId: input.wabaId,
        eventType: input.field,
        processedOk: false,
        errorCode: row ? null : 'NO_ROUTE'
      }
    })
    eventRowId = created.id
  } catch (e) {
    if (isUniqueViolation(e)) return 'skipped'
    throw e
  }

  if (!row) return 'skipped'

  try {
    let statusRaw: string
    switch (input.field) {
      case 'account_update':
        statusRaw = await handleAccountUpdate(row, value, now)
        break
      case 'history':
        statusRaw = await handleHistory(row, value, now)
        break
      case 'smb_app_state_sync':
        await handleCountOnly(row, 'KISILER', value.state_sync?.length ?? 0, now)
        statusRaw = 'state_sync'
        break
      default:
        await handleCountOnly(row, null, value.message_echoes?.length ?? 0, now)
        statusRaw = 'message_echoes'
    }
    await prisma.whatsAppWebhookEvent.update({
      where: { id: eventRowId },
      data: { processedOk: true, statusRaw: clip(statusRaw, 80) }
    })
    return 'processed'
  } catch {
    await prisma.whatsAppWebhookEvent
      .update({ where: { id: eventRowId }, data: { errorCode: 'PROCESS_FAILED' } })
      .catch(() => undefined)
    return 'errors'
  }
}
