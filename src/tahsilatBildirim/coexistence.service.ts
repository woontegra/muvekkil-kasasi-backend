import { WhatsAppBaglantiDurumu, type WhatsAppBaglanti, type WhatsAppCoexistenceSync } from '@prisma/client'
import type { Request } from 'express'
import { writeAuditLog } from '../audit/auditService.js'
import { getRequestMeta } from '../auth/requestMeta.js'
import { env } from '../config/env.js'
import { decryptSecret, encryptSecret, resolveTokenEncryptionKey } from '../lib/secretCrypto.js'
import { prisma } from '../lib/prisma.js'
import { AppError } from '../middleware/errorHandler.js'
import { describeMetaAppIssues, getMetaAppConfig, type MetaAppConfig } from './meta/metaAppConfig.js'
import {
  fetchPhoneCoexistenceStatus,
  listWabaPhoneNumbers,
  requestSmbAppDataSync,
  type SmbAppDataSyncType
} from './meta/coexistence.js'
import { ensurePhoneWebhookDelivery, sameCallbackUrl } from './meta/webhookDelivery.js'
import { exchangeEmbeddedSignupCode, fetchWabaDetails } from './meta/embeddedSignup.js'
import { getPublicConnectionStatus, isWhatsAppBaglantiConnected, maskMetaId } from './connection.public.js'
import { COEXISTENCE_MODE, onboardingKeyOf } from './coexistence.webhook.js'
import { ensureWhatsAppBaglantiRow } from './settings.service.js'
import { pollConnectionMetaStatus } from './metaStatusPoll.service.js'

/** Meta: smb_app_data istekleri onboarding'den sonraki 24 saat içinde yapılmalı. */
export const COEXISTENCE_SYNC_WINDOW_MS = 24 * 60 * 60 * 1000

export type CoexistenceMode = 'ILK_BAGLANTI' | 'YENIDEN_BAGLANTI'
export type CoexistenceSyncTur = 'KISILER' | 'GECMIS'

const SYNC_TYPE_BY_TUR: Record<CoexistenceSyncTur, SmbAppDataSyncType> = {
  KISILER: 'smb_app_state_sync',
  GECMIS: 'history'
}

export type CoexistenceConnectInput = {
  mode: CoexistenceMode
  code: string
  wabaId: string
  phoneNumberId?: string | null
}

type Deps = { fetchImpl?: typeof fetch; now?: () => Date }

function assertCoexistenceAvailable(): MetaAppConfig & { appId: string } {
  if (!env.WHATSAPP_CLOUD_API_ENABLED) {
    throw new AppError(503, 'WhatsApp Cloud API özelliği kapalı.', 'FEATURE_DISABLED')
  }
  if (!env.WHATSAPP_COEXISTENCE_ENABLED) {
    throw new AppError(503, 'WhatsApp Coexistence özelliği kapalı.', 'COEXISTENCE_DISABLED')
  }
  const app = getMetaAppConfig()
  if (!app.ok || !app.appId) {
    throw new AppError(
      503,
      `Meta uygulaması yapılandırması eksik: ${describeMetaAppIssues(app.issues)}.`,
      'META_APP_NOT_CONFIGURED',
      { issues: app.issues }
    )
  }
  return { ...app, appId: app.appId }
}

function identityMismatch(message: string): AppError {
  return new AppError(409, `${message} İşlem durduruldu; hiçbir değişiklik yapılmadı.`, 'IDENTITY_MISMATCH')
}

function syncDeadline(onboardedAt: Date | null): Date | null {
  return onboardedAt ? new Date(onboardedAt.getTime() + COEXISTENCE_SYNC_WINDOW_MS) : null
}

function publicSync(row: WhatsAppCoexistenceSync | undefined): Record<string, unknown> | null {
  if (!row) return null
  return {
    durum: row.durum,
    requestedAt: row.requestedAt?.toISOString() ?? null,
    progress: row.progress,
    itemsReceived: row.itemsReceived,
    lastWebhookAt: row.lastWebhookAt?.toISOString() ?? null,
    hataOzeti: row.hataOzeti
  }
}

export function buildCoexistenceSummary(
  baglanti: WhatsAppBaglanti | null,
  syncs: WhatsAppCoexistenceSync[],
  now: Date
): Record<string, unknown> {
  const app = getMetaAppConfig()
  const onboardedAt = baglanti?.coexistenceOnboardedAt ?? null
  const deadline = syncDeadline(onboardedAt)
  const isCoexistence = baglanti?.connectionMode === COEXISTENCE_MODE
  const tokenAppMatches = Boolean(baglanti?.metaAppId) && baglanti?.metaAppId === app.appId
  return {
    ozellikAktif: env.WHATSAPP_CLOUD_API_ENABLED && env.WHATSAPP_COEXISTENCE_ENABLED,
    metaUygulamaHazir: app.ok,
    metaUygulamaEksikleri: app.issues,
    ortakMetaUygulamasi: app.sharedMailCenterMetaApp,
    connectionMode: baglanti?.connectionMode ?? null,
    tokenUygulamasiUyumlu: tokenAppMatches,
    webhookMuvekkileYonlu: Boolean(
      baglanti?.webhookOverrideActive &&
        sameCallbackUrl(baglanti.webhookOverrideCallback, app.webhookCallbackUrl)
    ),
    platformType: baglanti?.platformType ?? null,
    isOnBizApp: baglanti?.isOnBizApp ?? null,
    phoneStatus: baglanti?.phoneStatus ?? null,
    metaStatusCheckedAt: baglanti?.metaStatusCheckedAt?.toISOString() ?? null,
    onboardedAt: onboardedAt?.toISOString() ?? null,
    syncDeadline: deadline?.toISOString() ?? null,
    syncWindowOpen: Boolean(isCoexistence && deadline && now.getTime() <= deadline.getTime()),
    disconnectedAt: baglanti?.coexistenceDisconnectedAt?.toISOString() ?? null,
    disconnectReason: baglanti?.coexistenceDisconnectReason ?? null,
    yenidenBaglanabilir: Boolean(baglanti?.wabaId && baglanti?.phoneNumberId),
    eslestirme: {
      KISILER: publicSync(syncs.find((s) => s.syncType === 'KISILER')),
      GECMIS: publicSync(syncs.find((s) => s.syncType === 'GECMIS'))
    }
  }
}

async function loadSyncs(baglanti: WhatsAppBaglanti | null): Promise<WhatsAppCoexistenceSync[]> {
  const key = onboardingKeyOf(baglanti?.coexistenceOnboardedAt)
  if (!baglanti || !key) return []
  return prisma.whatsAppCoexistenceSync.findMany({
    where: { baglantiId: baglanti.id, onboardingKey: key }
  })
}

export async function getCoexistenceDurum(
  tenantId: string,
  deps?: Pick<Deps, 'now'>
): Promise<Record<string, unknown>> {
  const baglanti = await prisma.whatsAppBaglanti.findUnique({ where: { tenantId } })
  const syncs = await loadSyncs(baglanti)
  return buildCoexistenceSummary(baglanti, syncs, deps?.now?.() ?? new Date())
}

/**
 * Coexistence ilk bağlantı / yeniden bağlantı.
 * Sıra: kimlik ön kontrolü → code exchange → WABA/telefon doğrulaması → is_on_biz_app →
 * telefon düzeyi webhook override (doğrulamalı) → tek transaction içinde kimlik yeniden
 * kontrolü + token değişimi. Register, deregister, migrate ve DELETE bu akışta yoktur.
 * Herhangi bir doğrulama başarısızsa mevcut kayıt ve token olduğu gibi kalır.
 */
export async function connectCoexistence(
  tenantId: string,
  userId: string,
  input: CoexistenceConnectInput,
  req: Request,
  deps?: Deps
): Promise<Record<string, unknown>> {
  const app = assertCoexistenceAvailable()
  const fetchImpl = deps?.fetchImpl
  const now = deps?.now?.() ?? new Date()

  const code = input.code.trim()
  const wabaId = input.wabaId.trim()
  const requestedPhoneId = input.phoneNumberId?.trim() || null
  if (!code || !wabaId) {
    throw new AppError(400, 'code ve wabaId zorunludur.', 'INVALID_INPUT')
  }

  resolveTokenEncryptionKey({ requireExplicit: env.NODE_ENV === 'production' })

  const existing = await prisma.whatsAppBaglanti.findUnique({ where: { tenantId } })

  if (input.mode === 'YENIDEN_BAGLANTI') {
    if (!existing?.wabaId || !existing.phoneNumberId) {
      throw new AppError(
        409,
        'Yeniden bağlanacak kayıtlı WhatsApp numarası yok. İlk bağlantı akışını kullanın.',
        'RECONNECT_TARGET_MISSING'
      )
    }
    if (existing.wabaId !== wabaId) {
      throw identityMismatch('Meta’dan dönen WhatsApp Business hesabı kayıtlı hesapla aynı değil.')
    }
    if (requestedPhoneId && requestedPhoneId !== existing.phoneNumberId) {
      throw identityMismatch('Meta’dan dönen telefon numarası kayıtlı numarayla aynı değil.')
    }
  } else if (existing?.phoneNumberId && isWhatsAppBaglantiConnected(existing.durum)) {
    throw new AppError(
      409,
      'Bu büronun zaten bağlı bir WhatsApp numarası var. Yeniden bağlantı akışını kullanın.',
      'ALREADY_CONNECTED'
    )
  }

  const exchange = await exchangeEmbeddedSignupCode(code, { fetchImpl })
  if (!exchange.ok || !exchange.accessToken) {
    throw new AppError(502, 'Meta Embedded Signup kodu doğrulanamadı.', 'CODE_EXCHANGE_FAILED')
  }
  const accessToken = exchange.accessToken

  const phones = await listWabaPhoneNumbers(wabaId, accessToken, fetchImpl)
  if (!phones.ok) {
    throw new AppError(
      502,
      'WhatsApp Business hesabı yeni yetkiyle okunamadı; kimlik doğrulanamadı.',
      'WABA_ACCESS_FAILED'
    )
  }

  let phoneNumberId: string | null
  if (input.mode === 'YENIDEN_BAGLANTI') {
    phoneNumberId = existing!.phoneNumberId
  } else if (requestedPhoneId) {
    phoneNumberId = requestedPhoneId
  } else {
    phoneNumberId = phones.data.length === 1 ? phones.data[0]!.id : null
  }
  if (!phoneNumberId) {
    throw new AppError(
      409,
      'WhatsApp Business hesabında birden fazla numara var; Meta’dan telefon kimliği dönmedi.',
      'PHONE_AMBIGUOUS'
    )
  }
  if (!phones.data.some((p) => p.id === phoneNumberId)) {
    throw identityMismatch('Telefon numarası bu WhatsApp Business hesabına ait değil.')
  }

  const conflict = await prisma.whatsAppBaglanti.findFirst({
    where: { phoneNumberId, NOT: { tenantId } },
    select: { id: true }
  })
  if (conflict) {
    throw new AppError(409, 'Bu WhatsApp numarası başka bir büroya bağlı.', 'PHONE_NUMBER_CONFLICT')
  }

  const status = await fetchPhoneCoexistenceStatus(phoneNumberId, accessToken, fetchImpl)
  if (!status.ok || !status.data) {
    throw new AppError(502, 'Telefon numarasının Meta durumu okunamadı.', 'PHONE_STATUS_FAILED')
  }
  if (status.data.id !== phoneNumberId) {
    throw identityMismatch('Meta telefon kimliği beklenen numarayla eşleşmedi.')
  }
  if (status.data.isOnBizApp !== true) {
    throw new AppError(
      409,
      'Numara WhatsApp Business uygulamasıyla Coexistence modunda görünmüyor. İşlem durduruldu; hiçbir değişiklik yapılmadı.',
      'NOT_COEXISTENCE_NUMBER'
    )
  }

  const delivery = await ensurePhoneWebhookDelivery({
    wabaId,
    phoneNumberId,
    accessToken,
    appId: app.appId,
    fetchImpl
  })
  if (!delivery.ok) {
    throw new AppError(
      502,
      'Webhook teslimi Müvekkil Kasa adresine yönlendirilemedi; bağlantı kaydedilmedi.',
      'WEBHOOK_DELIVERY_FAILED',
      { failedStep: delivery.failedStep }
    )
  }

  const wabaInfo = await fetchWabaDetails(wabaId, accessToken, fetchImpl)

  const uyarilar: string[] = []
  if (status.data.platformType !== 'CLOUD_API') {
    uyarilar.push(`platform_type=${status.data.platformType ?? 'bilinmiyor'} (CLOUD_API bekleniyor)`)
  }
  if (status.data.status && status.data.status !== 'CONNECTED') {
    uyarilar.push(`status=${status.data.status}`)
  }

  const encrypted = encryptSecret(accessToken)
  const tokenExpiresAt =
    exchange.expiresIn != null ? new Date(now.getTime() + exchange.expiresIn * 1000) : null

  if (!existing) {
    await ensureWhatsAppBaglantiRow(tenantId)
  }

  const baglanti = await prisma.$transaction(async (tx) => {
    const current = await tx.whatsAppBaglanti.findUnique({ where: { tenantId } })
    if (!current) {
      throw new AppError(409, 'WhatsApp bağlantı kaydı bulunamadı.', 'BAGLANTI_MISSING')
    }
    if (
      input.mode === 'YENIDEN_BAGLANTI' &&
      (current.wabaId !== wabaId || current.phoneNumberId !== phoneNumberId)
    ) {
      throw identityMismatch('Kayıtlı bağlantı işlem sırasında değişti.')
    }
    const raced = await tx.whatsAppBaglanti.findFirst({
      where: { phoneNumberId, NOT: { tenantId } },
      select: { id: true }
    })
    if (raced) {
      throw new AppError(409, 'Bu WhatsApp numarası başka bir büroya bağlı.', 'PHONE_NUMBER_CONFLICT')
    }
    return tx.whatsAppBaglanti.update({
      where: { id: current.id },
      data: {
        durum: WhatsAppBaglantiDurumu.BAGLI,
        provider: 'META_CLOUD',
        accessTokenEncrypted: encrypted,
        metaAppId: app.appId,
        connectionMode: COEXISTENCE_MODE,
        wabaId,
        phoneNumberId,
        wabaIdMasked: maskMetaId(wabaId),
        phoneNumberIdMasked: maskMetaId(phoneNumberId),
        displayPhoneNumber: status.data!.displayPhoneNumber ?? current.displayPhoneNumber,
        verifiedName: status.data!.verifiedName ?? current.verifiedName,
        businessAccountName: wabaInfo.data?.name ?? current.businessAccountName,
        tokenExpiresAt,
        webhookOverrideActive: true,
        webhookOverrideCallback: delivery.callbackUri,
        coexistenceOnboardedAt: now,
        coexistenceDisconnectedAt: null,
        coexistenceDisconnectReason: null,
        platformType: status.data!.platformType,
        isOnBizApp: status.data!.isOnBizApp,
        phoneStatus: status.data!.status,
        metaStatusCheckedAt: now,
        connectedAt: now,
        disconnectedAt: null,
        sonHataOzeti: uyarilar.length > 0 ? `Coexistence uyarısı: ${uyarilar.join('; ')}`.slice(0, 500) : null
      }
    })
  })

  const meta = getRequestMeta(req)
  await writeAuditLog({
    tenantId,
    userId,
    action:
      input.mode === 'YENIDEN_BAGLANTI'
        ? 'WHATSAPP_COEXISTENCE_RECONNECTED'
        : 'WHATSAPP_COEXISTENCE_CONNECTED',
    entityType: 'WhatsAppBaglanti',
    entityId: baglanti.id,
    oldValue: existing
      ? {
          durum: existing.durum,
          connectionMode: existing.connectionMode,
          metaAppIdMasked: maskMetaId(existing.metaAppId)
        }
      : null,
    newValue: {
      durum: baglanti.durum,
      connectionMode: baglanti.connectionMode,
      wabaIdMasked: baglanti.wabaIdMasked,
      phoneNumberIdMasked: baglanti.phoneNumberIdMasked,
      metaAppIdMasked: maskMetaId(baglanti.metaAppId),
      platformType: baglanti.platformType,
      isOnBizApp: baglanti.isOnBizApp,
      webhookTeslimi: {
        kaynak: delivery.routing?.source ?? null,
        overrideGonderildi: delivery.overrideSent,
        aboneligeYazildi: delivery.subscribeSent
      },
      uyarilar
    },
    ipAddress: meta.ipAddress,
    userAgent: meta.userAgent
  })

  return {
    ...getPublicConnectionStatus(baglanti),
    coexistence: buildCoexistenceSummary(baglanti, [], now),
    uyarilar
  }
}

/**
 * Meta telefon durumunu ve webhook yönlendirmesini salt okunur GET ile tazeler;
 * bağlantı durumunu/tokenı değiştirmez.
 */
export async function refreshCoexistenceMetaStatus(
  tenantId: string,
  deps?: Deps
): Promise<Record<string, unknown>> {
  if (!env.WHATSAPP_CLOUD_API_ENABLED) {
    throw new AppError(503, 'WhatsApp Cloud API özelliği kapalı.', 'FEATURE_DISABLED')
  }
  const now = deps?.now?.() ?? new Date()
  const baglanti = await prisma.whatsAppBaglanti.findUnique({ where: { tenantId } })
  if (!baglanti?.accessTokenEncrypted || !baglanti.phoneNumberId) {
    throw new AppError(400, 'WhatsApp bağlantısı bulunamadı.', 'WHATSAPP_NOT_CONNECTED')
  }
  const poll = await pollConnectionMetaStatus(baglanti, { fetchImpl: deps?.fetchImpl, now: () => now })
  if (!poll.ok) {
    throw new AppError(502, 'Telefon numarasının Meta durumu okunamadı.', 'PHONE_STATUS_FAILED')
  }
  const updated = await prisma.whatsAppBaglanti.findUnique({ where: { tenantId } })
  return {
    ...buildCoexistenceSummary(updated, await loadSyncs(updated), now),
    yoklamaUyarilari: poll.uyarilar
  }
}

function isUniqueViolation(e: unknown): boolean {
  return typeof e === 'object' && e !== null && (e as { code?: string }).code === 'P2002'
}

/**
 * smb_app_data — tür başına onboarding başına tek istek. Ağ hatası / 5xx sonucu BELIRSIZ
 * kalır ve otomatik tekrar denenmez (Meta isteği almış olabilir).
 */
export async function requestCoexistenceSync(
  tenantId: string,
  userId: string,
  tur: CoexistenceSyncTur,
  req: Request,
  deps?: Deps
): Promise<Record<string, unknown>> {
  const app = assertCoexistenceAvailable()
  const now = deps?.now?.() ?? new Date()

  const baglanti = await prisma.whatsAppBaglanti.findUnique({ where: { tenantId } })
  if (
    !baglanti?.accessTokenEncrypted ||
    !baglanti.phoneNumberId ||
    baglanti.connectionMode !== COEXISTENCE_MODE ||
    !baglanti.coexistenceOnboardedAt ||
    !isWhatsAppBaglantiConnected(baglanti.durum)
  ) {
    throw new AppError(409, 'Aktif bir Coexistence bağlantısı yok.', 'COEXISTENCE_NOT_CONNECTED')
  }
  if (baglanti.metaAppId !== app.appId) {
    throw new AppError(
      409,
      'Kayıtlı token yapılandırılmış Meta uygulamasından alınmamış; önce Coexistence yeniden bağlantısı yapın.',
      'TOKEN_APP_MISMATCH'
    )
  }
  const deadline = syncDeadline(baglanti.coexistenceOnboardedAt)!
  if (now.getTime() > deadline.getTime()) {
    throw new AppError(
      422,
      'Meta’nın 24 saatlik eşitleme süresi doldu. İşletmenin WhatsApp Business uygulamasından bağlantıyı kesip Coexistence akışını yeniden tamamlaması gerekir.',
      'SYNC_WINDOW_EXPIRED'
    )
  }

  const onboardingKey = onboardingKeyOf(baglanti.coexistenceOnboardedAt)!
  const uniqueWhere = {
    baglantiId_onboardingKey_syncType: { baglantiId: baglanti.id, onboardingKey, syncType: tur }
  }
  const prior = await prisma.whatsAppCoexistenceSync.findUnique({ where: uniqueWhere })
  let syncId: string
  if (prior) {
    if (prior.durum !== 'BASARISIZ') {
      throw new AppError(409, 'Bu eşitleme bu bağlantı için zaten istendi.', 'SYNC_ALREADY_REQUESTED')
    }
    const claimed = await prisma.whatsAppCoexistenceSync.updateMany({
      where: { id: prior.id, durum: 'BASARISIZ' },
      data: { durum: 'ISTENIYOR', hataOzeti: null }
    })
    if (claimed.count !== 1) {
      throw new AppError(409, 'Bu eşitleme bu bağlantı için zaten istendi.', 'SYNC_ALREADY_REQUESTED')
    }
    syncId = prior.id
  } else {
    try {
      const created = await prisma.whatsAppCoexistenceSync.create({
        data: {
          tenantId,
          baglantiId: baglanti.id,
          onboardingKey,
          syncType: tur,
          durum: 'ISTENIYOR'
        }
      })
      syncId = created.id
    } catch (e) {
      if (isUniqueViolation(e)) {
        throw new AppError(409, 'Bu eşitleme bu bağlantı için zaten istendi.', 'SYNC_ALREADY_REQUESTED')
      }
      throw e
    }
  }

  let token: string
  try {
    token = decryptSecret(baglanti.accessTokenEncrypted)
  } catch {
    await prisma.whatsAppCoexistenceSync.update({
      where: { id: syncId },
      data: { durum: 'BASARISIZ', hataOzeti: 'TOKEN_DECRYPT_FAILED' }
    })
    throw new AppError(500, 'Token çözülemedi.', 'TOKEN_DECRYPT_FAILED')
  }

  const result = await requestSmbAppDataSync(
    baglanti.phoneNumberId,
    token,
    SYNC_TYPE_BY_TUR[tur],
    deps?.fetchImpl
  )
  const definiteFailure = !result.ok && result.httpStatus >= 400 && result.httpStatus < 500
  const durum = result.ok ? 'ISTENDI' : definiteFailure ? 'BASARISIZ' : 'BELIRSIZ'
  const errorText = result.errorDetails
    ? `${result.errorDetails.code ?? result.httpStatus}:${result.errorDetails.message ?? ''}`.slice(0, 500)
    : null
  const sync = await prisma.whatsAppCoexistenceSync.update({
    where: { id: syncId },
    data: {
      durum,
      requestId: result.data?.request_id ?? null,
      requestedAt: now,
      hataOzeti: result.ok ? null : errorText
    }
  })

  const meta = getRequestMeta(req)
  await writeAuditLog({
    tenantId,
    userId,
    action: 'WHATSAPP_COEXISTENCE_SYNC_REQUESTED',
    entityType: 'WhatsAppCoexistenceSync',
    entityId: sync.id,
    oldValue: null,
    newValue: { tur, durum, httpStatus: result.httpStatus },
    ipAddress: meta.ipAddress,
    userAgent: meta.userAgent
  })

  if (!result.ok) {
    throw new AppError(
      502,
      durum === 'BELIRSIZ'
        ? 'Eşitleme isteğinin sonucu belirsiz; Meta tekrar isteği reddedebileceği için otomatik yeniden denenmedi.'
        : 'Meta eşitleme isteğini reddetti.',
      durum === 'BELIRSIZ' ? 'SYNC_UNCERTAIN' : 'SYNC_REJECTED'
    )
  }
  return buildCoexistenceSummary(baglanti, await loadSyncs(baglanti), now)
}
