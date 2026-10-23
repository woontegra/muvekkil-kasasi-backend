import {
  BildirimIsDurumu,
  BildirimKanali,
  Prisma,
  WhatsAppBaglantiDurumu
} from '@prisma/client'
import type { Request } from 'express'
import { writeAuditLog } from '../audit/auditService.js'
import { getRequestMeta } from '../auth/requestMeta.js'
import { env, resolveWhatsAppGraphVersion } from '../config/env.js'
import { describeMetaAppIssues, getMetaAppConfig } from './meta/metaAppConfig.js'
import { fetchPhoneCoexistenceStatus, listWabaPhoneNumbers } from './meta/coexistence.js'
import { ensurePhoneWebhookDelivery } from './meta/webhookDelivery.js'
import { decryptSecret, encryptSecret, resolveTokenEncryptionKey } from '../lib/secretCrypto.js'
import { prisma } from '../lib/prisma.js'
import { AppError } from '../middleware/errorHandler.js'
import {
  exchangeEmbeddedSignupCode,
  fetchPhoneNumberDetails,
  fetchWabaDetails,
  fetchWabaMessageTemplates,
  normalizeMetaTemplateStatus,
  registerPhoneNumberBestEffort
} from './meta/embeddedSignup.js'
import { graphFetch } from './meta/graphClient.js'
import { ensureTenantBildirimDefaults, ensureWhatsAppBaglantiRow } from './settings.service.js'
import {
  getPublicConnectionStatus,
  isWhatsAppBaglantiConnected,
  maskMetaId
} from './connection.public.js'
import { getLibraryEntryByMetaName } from './templateLibrary.catalog.js'
import { componentsSnapshotForEntry } from './templateLibrary.components.js'
import { parseCustomTemplateSnapshot } from './customTemplate.service.js'

export {
  getPublicConnectionStatus,
  isWhatsAppBaglantiConnected,
  maskMetaId
} from './connection.public.js'

export async function getConnectionDurum(tenantId: string): Promise<Record<string, unknown>> {
  // Bağlantı durumu tahsilat ayar kolonlarına bağımlı olmamalı.
  await ensureWhatsAppBaglantiRow(tenantId)
  try {
    await ensureTenantBildirimDefaults(tenantId)
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error('[getConnectionDurum] ensureTenantBildirimDefaults failed (non-fatal)', e)
  }
  const baglanti = await prisma.whatsAppBaglanti.findUnique({ where: { tenantId } })
  if (!baglanti) {
    return {
      durum: WhatsAppBaglantiDurumu.DISABLED,
      provider: 'META_CLOUD',
      connected: false,
      aktifProvider: 'MANUAL_WHATSAPP',
      cloudApiEnabled: env.WHATSAPP_CLOUD_API_ENABLED,
      gercekGonderimAktif: false,
      sharedWebhookTestConnection: false
    }
  }
  return getPublicConnectionStatus(baglanti)
}

export function getEmbeddedSignupPublicConfig(): Record<string, unknown> {
  const app = getMetaAppConfig()
  return {
    appId: app.ok ? app.appId : null,
    configId: app.ok ? app.configId : null,
    graphVersion: resolveWhatsAppGraphVersion(),
    configured: app.ok,
    metaUygulamaEksikleri: app.issues,
    coexistenceEnabled: app.ok && env.WHATSAPP_CLOUD_API_ENABLED && env.WHATSAPP_COEXISTENCE_ENABLED
  }
}

function assertMetaAppConfigured(): string {
  const app = getMetaAppConfig()
  if (!app.ok || !app.appId) {
    throw new AppError(
      503,
      `Meta uygulaması yapılandırması eksik: ${describeMetaAppIssues(app.issues)}.`,
      'META_APP_NOT_CONFIGURED',
      { issues: app.issues }
    )
  }
  return app.appId
}

export type ConnectEmbeddedSignupInput = {
  code: string
  wabaId: string
  phoneNumberId: string
}

function identityMismatch(message: string): AppError {
  return new AppError(409, `${message} İşlem durduruldu; hiçbir değişiklik yapılmadı.`, 'IDENTITY_MISMATCH')
}

const REGISTRATION_PENDING_NOTE =
  'Numara Cloud API’ye kayıtlı değil. Gönderim için yöneticinin 6 haneli PIN ile telefon kaydını tamamlaması gerekir.'

/**
 * Standart Embedded Signup (WhatsApp Business uygulamasında OLMAYAN numara).
 * code exchange → WABA/telefon kimliği → is_on_biz_app=false → telefon düzeyi webhook
 * override (doğrulamalı) → transaction içinde kayıt. Otomatik register yoktur; doğrulama
 * başarısızsa mevcut kayıt ve token değişmez. Kayıt gerekiyorsa durum ONAY_BEKLIYOR olur ve
 * register yalnızca completePhoneRegistration ile, PIN ve yeniden doğrulamayla yapılır.
 */
export async function connectEmbeddedSignup(
  tenantId: string,
  userId: string,
  input: ConnectEmbeddedSignupInput,
  req: Request,
  deps?: { fetchImpl?: typeof fetch }
): Promise<Record<string, unknown>> {
  if (!env.WHATSAPP_CLOUD_API_ENABLED) {
    throw new AppError(503, 'WhatsApp Cloud API özelliği kapalı.', 'FEATURE_DISABLED')
  }

  const code = input.code.trim()
  const wabaId = input.wabaId.trim()
  const phoneNumberId = input.phoneNumberId.trim()
  if (!code || !wabaId || !phoneNumberId) {
    throw new AppError(400, 'code, wabaId ve phoneNumberId zorunludur.', 'INVALID_INPUT')
  }

  const appId = assertMetaAppConfigured()
  const fetchImpl = deps?.fetchImpl

  // Production’da açık encryption key zorunlu
  resolveTokenEncryptionKey({ requireExplicit: env.NODE_ENV === 'production' })

  const existing = await prisma.whatsAppBaglanti.findUnique({ where: { tenantId } })
  if (
    existing?.phoneNumberId &&
    existing.phoneNumberId !== phoneNumberId &&
    isWhatsAppBaglantiConnected(existing.durum)
  ) {
    throw new AppError(
      409,
      'Bu büroya bağlı başka bir WhatsApp numarası var. Önce mevcut bağlantıyı kaldırın.',
      'DIFFERENT_NUMBER_CONNECTED'
    )
  }

  const conflict = await prisma.whatsAppBaglanti.findFirst({
    where: { phoneNumberId, NOT: { tenantId } },
    select: { id: true }
  })
  if (conflict) {
    throw new AppError(409, 'Bu WhatsApp numarası başka bir büroya bağlı.', 'PHONE_NUMBER_CONFLICT')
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
  if (!phones.data.some((p) => p.id === phoneNumberId)) {
    throw identityMismatch('Telefon numarası bu WhatsApp Business hesabına ait değil.')
  }

  const status = await fetchPhoneCoexistenceStatus(phoneNumberId, accessToken, fetchImpl)
  if (!status.ok || !status.data) {
    throw new AppError(502, 'Telefon numarasının Meta durumu okunamadı.', 'PHONE_STATUS_FAILED')
  }
  if (status.data.id !== phoneNumberId) {
    throw identityMismatch('Meta telefon kimliği beklenen numarayla eşleşmedi.')
  }
  if (status.data.isOnBizApp !== false) {
    throw new AppError(
      409,
      'Bu numara WhatsApp Business uygulamasında kullanılıyor. Coexistence bağlantı akışını kullanın; standart akış durduruldu ve hiçbir değişiklik yapılmadı.',
      'USE_COEXISTENCE_FLOW'
    )
  }

  const delivery = await ensurePhoneWebhookDelivery({
    wabaId,
    phoneNumberId,
    accessToken,
    appId,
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
  const needsRegistration = status.data.platformType !== 'CLOUD_API'
  const encrypted = encryptSecret(accessToken)
  const now = new Date()
  const tokenExpiresAt =
    exchange.expiresIn != null ? new Date(now.getTime() + exchange.expiresIn * 1000) : null

  await ensureTenantBildirimDefaults(tenantId)

  const baglanti = await prisma.$transaction(async (tx) => {
    const raced = await tx.whatsAppBaglanti.findFirst({
      where: { phoneNumberId, NOT: { tenantId } },
      select: { id: true }
    })
    if (raced) {
      throw new AppError(409, 'Bu WhatsApp numarası başka bir büroya bağlı.', 'PHONE_NUMBER_CONFLICT')
    }
    return tx.whatsAppBaglanti.update({
      where: { tenantId },
      data: {
        durum: needsRegistration ? WhatsAppBaglantiDurumu.ONAY_BEKLIYOR : WhatsAppBaglantiDurumu.BAGLI,
        provider: 'META_CLOUD',
        accessTokenEncrypted: encrypted,
        wabaId,
        phoneNumberId,
        wabaIdMasked: maskMetaId(wabaId),
        phoneNumberIdMasked: maskMetaId(phoneNumberId),
        displayPhoneNumber: status.data!.displayPhoneNumber,
        verifiedName: status.data!.verifiedName,
        businessAccountName: wabaInfo.data?.name ?? null,
        tokenExpiresAt,
        webhookOverrideActive: true,
        webhookOverrideCallback: delivery.callbackUri,
        metaAppId: appId,
        connectionMode: 'CLOUD_API',
        isOnBizApp: false,
        platformType: status.data!.platformType,
        phoneStatus: status.data!.status,
        metaStatusCheckedAt: now,
        coexistenceOnboardedAt: null,
        coexistenceDisconnectedAt: null,
        coexistenceDisconnectReason: null,
        connectedAt: needsRegistration ? null : now,
        disconnectedAt: null,
        sonHataOzeti: needsRegistration ? REGISTRATION_PENDING_NOTE : null
      }
    })
  })

  if (!needsRegistration) {
    try {
      await syncTemplates(tenantId, { fetchImpl })
    } catch {
      // bağlanmayı bozma
    }
  }

  const meta = getRequestMeta(req)
  await writeAuditLog({
    tenantId,
    userId,
    action: 'WHATSAPP_BAGLANTI_CONNECTED',
    entityType: 'WhatsAppBaglanti',
    entityId: baglanti.id,
    oldValue: existing ? { durum: existing.durum, metaAppIdMasked: maskMetaId(existing.metaAppId) } : null,
    newValue: {
      durum: baglanti.durum,
      wabaIdMasked: baglanti.wabaIdMasked,
      phoneNumberIdMasked: baglanti.phoneNumberIdMasked,
      platformType: baglanti.platformType,
      kayitGerekli: needsRegistration
    },
    ipAddress: meta.ipAddress,
    userAgent: meta.userAgent
  })

  return { ...getPublicConnectionStatus(baglanti), kayitGerekli: needsRegistration }
}

/**
 * Yalnızca standart akışla bağlanmış, Business uygulamasında OLMAYAN ve Cloud API'ye henüz
 * kayıtlı olmayan numara için. Her çağrıda kimlik ve is_on_biz_app canlı yeniden doğrulanır.
 */
export async function completePhoneRegistration(
  tenantId: string,
  userId: string,
  pin: string,
  req: Request,
  deps?: { fetchImpl?: typeof fetch }
): Promise<Record<string, unknown>> {
  if (!env.WHATSAPP_CLOUD_API_ENABLED) {
    throw new AppError(503, 'WhatsApp Cloud API özelliği kapalı.', 'FEATURE_DISABLED')
  }
  if (!/^\d{6}$/.test(pin)) {
    throw new AppError(400, 'PIN 6 haneli olmalıdır.', 'INVALID_PIN')
  }
  const app = getMetaAppConfig()
  const fetchImpl = deps?.fetchImpl
  const baglanti = await prisma.whatsAppBaglanti.findUnique({ where: { tenantId } })
  if (
    !baglanti?.accessTokenEncrypted ||
    !baglanti.wabaId ||
    !baglanti.phoneNumberId ||
    baglanti.durum !== WhatsAppBaglantiDurumu.ONAY_BEKLIYOR ||
    baglanti.connectionMode !== 'CLOUD_API'
  ) {
    throw new AppError(409, 'Telefon kaydı bekleyen bir bağlantı yok.', 'REGISTRATION_NOT_PENDING')
  }
  if (!app.appId || baglanti.metaAppId !== app.appId) {
    throw new AppError(
      409,
      'Bağlantı tokenı yapılandırılmış Meta uygulamasından alınmamış.',
      'TOKEN_APP_MISMATCH'
    )
  }

  let token: string
  try {
    token = decryptSecret(baglanti.accessTokenEncrypted)
  } catch {
    throw new AppError(500, 'Token çözülemedi.', 'TOKEN_DECRYPT_FAILED')
  }

  const phones = await listWabaPhoneNumbers(baglanti.wabaId, token, fetchImpl)
  if (!phones.ok) {
    throw new AppError(502, 'WhatsApp Business hesabı okunamadı.', 'WABA_ACCESS_FAILED')
  }
  if (!phones.data.some((p) => p.id === baglanti.phoneNumberId)) {
    throw identityMismatch('Telefon numarası artık bu WhatsApp Business hesabında değil.')
  }
  const before = await fetchPhoneCoexistenceStatus(baglanti.phoneNumberId, token, fetchImpl)
  if (!before.ok || !before.data || before.data.id !== baglanti.phoneNumberId) {
    throw new AppError(502, 'Telefon numarasının Meta durumu okunamadı.', 'PHONE_STATUS_FAILED')
  }
  if (before.data.isOnBizApp !== false) {
    throw new AppError(
      409,
      'Numara WhatsApp Business uygulamasında; kayıt yapılmadı. Coexistence bağlantı akışını kullanın.',
      'USE_COEXISTENCE_FLOW'
    )
  }

  let registerError: string | null = null
  if (before.data.platformType !== 'CLOUD_API') {
    const result = await registerPhoneNumberBestEffort({
      phoneNumberId: baglanti.phoneNumberId,
      accessToken: token,
      pin,
      fetchImpl
    })
    if (!result.ok) registerError = result.errorSummary
  }

  const after =
    before.data.platformType === 'CLOUD_API'
      ? before
      : await fetchPhoneCoexistenceStatus(baglanti.phoneNumberId, token, fetchImpl)
  const registered = after.ok && after.data?.platformType === 'CLOUD_API'
  const now = new Date()
  const updated = await prisma.whatsAppBaglanti.update({
    where: { id: baglanti.id },
    data: registered
      ? {
          durum: WhatsAppBaglantiDurumu.BAGLI,
          connectedAt: now,
          platformType: after.data!.platformType,
          phoneStatus: after.data!.status,
          metaStatusCheckedAt: now,
          sonHataOzeti: null
        }
      : {
          metaStatusCheckedAt: now,
          sonHataOzeti: `Telefon kaydı tamamlanamadı: ${(registerError ?? 'platform CLOUD_API değil').slice(0, 300)}`
        }
  })

  const meta = getRequestMeta(req)
  await writeAuditLog({
    tenantId,
    userId,
    action: registered ? 'WHATSAPP_PHONE_REGISTERED' : 'WHATSAPP_PHONE_REGISTER_FAILED',
    entityType: 'WhatsAppBaglanti',
    entityId: updated.id,
    oldValue: null,
    newValue: { phoneNumberIdMasked: updated.phoneNumberIdMasked, durum: updated.durum },
    ipAddress: meta.ipAddress,
    userAgent: meta.userAgent
  })

  if (!registered) {
    throw new AppError(502, 'Telefon kaydı Meta tarafından tamamlanmadı.', 'PHONE_REGISTER_FAILED')
  }
  if (updated.durum === WhatsAppBaglantiDurumu.BAGLI) {
    try {
      await syncTemplates(tenantId, { fetchImpl })
    } catch {
      // kaydı bozma
    }
  }
  return getPublicConnectionStatus(updated)
}

export async function verifyConnection(
  tenantId: string,
  userId: string,
  req: Request,
  deps?: { fetchImpl?: typeof fetch }
): Promise<Record<string, unknown>> {
  const baglanti = await prisma.whatsAppBaglanti.findUnique({ where: { tenantId } })
  if (!baglanti?.accessTokenEncrypted || !baglanti.phoneNumberId) {
    throw new AppError(400, 'WhatsApp bağlantısı bulunamadı.', 'WHATSAPP_NOT_CONNECTED')
  }

  let token: string
  try {
    token = decryptSecret(baglanti.accessTokenEncrypted)
  } catch {
    throw new AppError(500, 'Token çözülemedi.', 'TOKEN_DECRYPT_FAILED')
  }

  const phone = await fetchPhoneCoexistenceStatus(baglanti.phoneNumberId, token, deps?.fetchImpl)

  // Geçici Graph hatası çalışan bağlantıyı HATA'ya düşürüp gönderimi durdurmasın.
  if (!phone.ok || !phone.data) {
    await prisma.whatsAppBaglanti.update({
      where: { tenantId },
      data: {
        sonHataOzeti: `Doğrulama başarısız: ${(phone.errorSummary ?? 'Meta yanıtı yok').slice(0, 400)}`
      }
    })
    throw new AppError(502, 'WhatsApp bağlantı doğrulaması başarısız.', 'VERIFY_FAILED')
  }

  const now = new Date()
  const cloudReady =
    phone.data.platformType === 'CLOUD_API' &&
    (phone.data.status == null || phone.data.status === 'CONNECTED')
  const updated = await prisma.whatsAppBaglanti.update({
    where: { tenantId },
    data: {
      ...(cloudReady ? { durum: WhatsAppBaglantiDurumu.BAGLI } : {}),
      displayPhoneNumber: phone.data.displayPhoneNumber ?? baglanti.displayPhoneNumber,
      verifiedName: phone.data.verifiedName ?? baglanti.verifiedName,
      platformType: phone.data.platformType,
      isOnBizApp: phone.data.isOnBizApp,
      phoneStatus: phone.data.status,
      metaStatusCheckedAt: now,
      sonHataOzeti: cloudReady
        ? null
        : `Numara Cloud API’de gönderime hazır değil (platform_type=${phone.data.platformType ?? '?'}, status=${phone.data.status ?? '?'}).`
    }
  })

  const meta = getRequestMeta(req)
  await writeAuditLog({
    tenantId,
    userId,
    action: 'WHATSAPP_BAGLANTI_VERIFIED',
    entityType: 'WhatsAppBaglanti',
    entityId: updated.id,
    oldValue: null,
    newValue: { durum: updated.durum, platformType: updated.platformType, phoneStatus: updated.phoneStatus },
    ipAddress: meta.ipAddress,
    userAgent: meta.userAgent
  })

  return { ...getPublicConnectionStatus(updated), cloudApiHazir: cloudReady }
}

export async function syncTemplates(
  tenantId: string,
  deps?: { fetchImpl?: typeof fetch }
): Promise<{
  synced: number
  reconciledGhosts: number
  paginationComplete: boolean
  templates: Array<Record<string, unknown>>
}> {
  const baglanti = await prisma.whatsAppBaglanti.findUnique({ where: { tenantId } })
  if (!baglanti?.accessTokenEncrypted || !baglanti.wabaId) {
    throw new AppError(400, 'WhatsApp bağlantısı bulunamadı.', 'WHATSAPP_NOT_CONNECTED')
  }

  let token: string
  try {
    token = decryptSecret(baglanti.accessTokenEncrypted)
  } catch {
    throw new AppError(500, 'Token çözülemedi.', 'TOKEN_DECRYPT_FAILED')
  }

  const fetched = await fetchWabaMessageTemplates(baglanti.wabaId, token, deps?.fetchImpl)
  if (!fetched.ok) {
    throw new AppError(502, 'Meta şablonları alınamadı.', 'TEMPLATE_SYNC_FAILED')
  }

  const now = new Date()
  let synced = 0
  const out: Array<Record<string, unknown>> = []
  const remoteIds = new Set(
    fetched.templates.map((t) => t.id).filter((id): id is string => Boolean(id && id.trim()))
  )
  const remoteNameLang = new Set(fetched.templates.map((t) => `${t.name}::${t.language}`))

  for (const t of fetched.templates) {
    const statusNormalized = normalizeMetaTemplateStatus(t.status)
    const libraryHit = getLibraryEntryByMetaName(t.name)
    const existing = await prisma.whatsAppMetaSablon.findUnique({
      where: {
        tenantId_metaName_language: {
          tenantId,
          metaName: t.name,
          language: t.language
        }
      }
    })
    const isCustomTemplate = Boolean(parseCustomTemplateSnapshot(existing?.componentsSnapshot ?? null))
    const snapshotForUpdate: Prisma.InputJsonValue | undefined = isCustomTemplate
      ? (existing!.componentsSnapshot as Prisma.InputJsonValue)
      : libraryHit
        ? (componentsSnapshotForEntry(libraryHit) as Prisma.InputJsonValue)
        : undefined
    const row = await prisma.whatsAppMetaSablon.upsert({
      where: {
        tenantId_metaName_language: {
          tenantId,
          metaName: t.name,
          language: t.language
        }
      },
      create: {
        tenantId,
        baglantiId: baglanti.id,
        metaName: t.name,
        language: t.language,
        statusNormalized,
        category: t.category,
        libraryKey: libraryHit?.libraryKey ?? null,
        providerWabaId: baglanti.wabaId,
        metaTemplateId: t.id,
        rejectionReason: t.rejectedReason,
        componentsSnapshot: snapshotForUpdate,
        parameterFormat: isCustomTemplate ? 'positional' : libraryHit?.parameterFormat ?? null,
        approvedAt: statusNormalized === 'ONAYLANDI' ? now : null,
        lastSyncedAt: now
      },
      update: {
        baglantiId: baglanti.id,
        statusNormalized,
        category: t.category,
        libraryKey: isCustomTemplate ? undefined : libraryHit?.libraryKey ?? undefined,
        providerWabaId: baglanti.wabaId,
        metaTemplateId: t.id,
        rejectionReason: t.rejectedReason,
        componentsSnapshot: snapshotForUpdate,
        parameterFormat: isCustomTemplate ? undefined : libraryHit?.parameterFormat ?? undefined,
        approvedAt: statusNormalized === 'ONAYLANDI' ? now : undefined,
        lastSyncedAt: now
      }
    })
    synced += 1
    out.push({
      id: row.id,
      metaName: row.metaName,
      language: row.language,
      statusNormalized: row.statusNormalized,
      category: row.category,
      libraryKey: row.libraryKey,
      rejectionReason: row.rejectionReason,
      lastSyncedAt: row.lastSyncedAt.toISOString()
    })
  }

  let reconciledGhosts = 0
  // Yalnızca tam ve başarılı pagination sonrası hayalet pending sıfırlanır.
  if (fetched.paginationComplete) {
    const pendingLocals = await prisma.whatsAppMetaSablon.findMany({
      where: {
        tenantId,
        statusNormalized: { in: ['BEKLIYOR', 'GONDERILIYOR'] }
      }
    })

    for (const row of pendingLocals) {
      const foundById =
        Boolean(row.metaTemplateId) && remoteIds.has(row.metaTemplateId as string)
      const foundByName = remoteNameLang.has(`${row.metaName}::${row.language}`)
      if (foundById || foundByName) continue

      const isCustom = Boolean(parseCustomTemplateSnapshot(row.componentsSnapshot))
      if (isCustom) {
        await prisma.whatsAppMetaSablon.update({
          where: { id: row.id },
          data: {
            statusNormalized: 'TASLAK',
            metaTemplateId: null,
            submittedAt: null,
            approvedAt: null,
            lastSyncedAt: now
          }
        })
        reconciledGhosts += 1
        continue
      }

      const isLibrary =
        Boolean(row.libraryKey) || Boolean(getLibraryEntryByMetaName(row.metaName))
      if (!isLibrary) continue

      // Hazır şablon hayaleti → kaydı sil = “Henüz gönderilmedi”
      await prisma.whatsAppMetaSablon.delete({ where: { id: row.id } })
      reconciledGhosts += 1
    }
  }

  return {
    synced,
    reconciledGhosts,
    paginationComplete: fetched.paginationComplete,
    templates: out
  }
}

/**
 * Bağlantıyı kaldır: BAGLANTI_KESILDI, token temizle, PLANLANDI WhatsApp işlerini iptal et.
 */
export async function disconnectConnection(
  tenantId: string,
  userId: string,
  req: Request
): Promise<Record<string, unknown>> {
  await ensureTenantBildirimDefaults(tenantId)
  const now = new Date()

  const baglanti = await prisma.whatsAppBaglanti.update({
    where: { tenantId },
    data: {
      durum: WhatsAppBaglantiDurumu.BAGLANTI_KESILDI,
      accessTokenEncrypted: null,
      wabaId: null,
      phoneNumberId: null,
      wabaIdMasked: null,
      phoneNumberIdMasked: null,
      displayPhoneNumber: null,
      verifiedName: null,
      businessAccountName: null,
      tokenExpiresAt: null,
      webhookOverrideActive: false,
      webhookOverrideCallback: null,
      metaAppId: null,
      connectionMode: null,
      coexistenceOnboardedAt: null,
      coexistenceDisconnectedAt: null,
      coexistenceDisconnectReason: null,
      platformType: null,
      isOnBizApp: null,
      phoneStatus: null,
      metaStatusCheckedAt: null,
      disconnectedAt: now,
      sonHataOzeti: null
    }
  })

  await prisma.tahsilatBildirimIsi.updateMany({
    where: {
      tenantId,
      kanal: BildirimKanali.WHATSAPP,
      durum: { in: [BildirimIsDurumu.PLANLANDI, BildirimIsDurumu.KUYRUKTA] }
    },
    data: {
      durum: BildirimIsDurumu.IPTAL_EDILDI,
      iptalNedeni: 'WhatsApp bağlantısı kaldırıldı',
      lockedAt: null,
      lockedBy: null
    }
  })

  const meta = getRequestMeta(req)
  await writeAuditLog({
    tenantId,
    userId,
    action: 'WHATSAPP_BAGLANTI_DISCONNECTED',
    entityType: 'WhatsAppBaglanti',
    entityId: baglanti.id,
    oldValue: null,
    newValue: { durum: baglanti.durum },
    ipAddress: meta.ipAddress,
    userAgent: meta.userAgent
  })

  return getPublicConnectionStatus(baglanti)
}

/** Tenant send için çözülmüş Cloud kimlik bilgileri (token loglanmaz). */
export async function loadTenantCloudCredentials(tenantId: string): Promise<{
  ok: true
  phoneNumberId: string
  accessToken: string
  baglantiId: string
} | {
  ok: false
  code: string
  message: string
}> {
  const baglanti = await prisma.whatsAppBaglanti.findUnique({ where: { tenantId } })
  if (!baglanti || !isWhatsAppBaglantiConnected(baglanti.durum)) {
    return {
      ok: false,
      code: 'WHATSAPP_NOT_CONNECTED',
      message: 'WhatsApp Cloud API bağlantısı yok veya aktif değil.'
    }
  }
  if (!baglanti.accessTokenEncrypted || !baglanti.phoneNumberId) {
    return {
      ok: false,
      code: 'WHATSAPP_NOT_CONNECTED',
      message: 'WhatsApp Cloud API kimlik bilgileri eksik.'
    }
  }
  try {
    const accessToken = decryptSecret(baglanti.accessTokenEncrypted)
    return {
      ok: true,
      phoneNumberId: baglanti.phoneNumberId,
      accessToken,
      baglantiId: baglanti.id
    }
  } catch {
    return {
      ok: false,
      code: 'TOKEN_DECRYPT_FAILED',
      message: 'WhatsApp token çözülemedi.'
    }
  }
}

/** Tenant’ın onaylı Meta şablonu var mı? */
export async function hasApprovedMetaTemplate(
  tenantId: string,
  metaName?: string | null
): Promise<boolean> {
  const where: Prisma.WhatsAppMetaSablonWhereInput = {
    tenantId,
    statusNormalized: 'ONAYLANDI',
    ...(metaName?.trim() ? { metaName: metaName.trim() } : {})
  }
  const count = await prisma.whatsAppMetaSablon.count({ where })
  return count > 0
}

/** Platform smoke test — yalnızca global env (tenant send değil). */
export async function platformSmokeSend(opts: {
  toE164: string
  text?: string
  templateName?: string
  templateLanguage?: string
  fetchImpl?: typeof fetch
}): Promise<{ ok: boolean; code: string; message: string; providerMessageId?: string | null }> {
  const phoneNumberId = env.WHATSAPP_PHONE_NUMBER_ID
  const token = env.WHATSAPP_ACCESS_TOKEN
  if (!phoneNumberId || !token) {
    return {
      ok: false,
      code: 'NOT_CONFIGURED',
      message: 'Platform smoke credential eksik.'
    }
  }

  const to = opts.toE164.replace(/\D/g, '')
  const useTemplate = Boolean(opts.templateName?.trim())
  const body: Record<string, unknown> = useTemplate
    ? {
        messaging_product: 'whatsapp',
        to,
        type: 'template',
        template: {
          name: opts.templateName!.trim(),
          language: { code: (opts.templateLanguage || 'en_US').slice(0, 16) }
        }
      }
    : {
        messaging_product: 'whatsapp',
        to,
        type: 'text',
        text: { preview_url: false, body: (opts.text || 'smoke').slice(0, 4096) }
      }

  const result = await graphFetch<{ messages?: Array<{ id?: string }> }>(
    `${encodeURIComponent(phoneNumberId)}/messages`,
    {
      method: 'POST',
      accessToken: token,
      body,
      fetchImpl: opts.fetchImpl
    }
  )

  if (!result.ok) {
    return {
      ok: false,
      code: result.errorCode != null ? `META_${result.errorCode}` : 'SEND_FAILED',
      message: 'Platform smoke gönderimi başarısız.'
    }
  }

  return {
    ok: true,
    code: 'SENT',
    message: 'Platform smoke gönderildi.',
    providerMessageId: result.data?.messages?.[0]?.id ?? null
  }
}
