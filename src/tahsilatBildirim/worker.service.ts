/**
 * Planlama otomatik; gönderim MANUAL_WHATSAPP modunda kullanıcı aksiyonuna bırakılır.
 * Meta WhatsApp onayı sonrası WHATSAPP_CLOUD_API provider config ile otomatik gönderime geçilebilir.
 */
import {
  BildirimIsDurumu,
  BildirimKanali,
  BildirimKuralTuru,
  BildirimPlanKaynagi,
  BildirimProvider,
  Prisma
} from '@prisma/client'
import { env } from '../config/env.js'
import { prisma } from '../lib/prisma.js'
import { evaluateAutoBildirimEligibility } from './eligibility.service.js'
import { getTaksitOtomatikBildirimAktif } from './taksitBildirimColumn.js'
import { loadEffectiveTaksitRules } from './bildirimPlan.service.js'
import { maskPhone, normalizeTurkiyePhone } from './phone.js'
import { isWhatsAppCloudApiAllowed, resolveWhatsAppProvider } from './providers/whatsappProvider.js'
import { isWhatsAppBaglantiConnected } from './connection.public.js'
import { fmtMesajTutar, mesajParaBirimiHatasi, resolveMesajParaBirimi } from './mesajParaBirimi.js'
import { DEFAULT_TEMPLATES, renderTemplate, type TemplateVars } from './templates.js'
import { selectParaBirimiSablonu } from './sablonParaBirimiSecimi.js'
import { getLibraryEntry, getLibraryEntryByMetaName } from './templateLibrary.catalog.js'
import { buildSendBodyComponentsFromVars } from './templateLibrary.components.js'
import { ymdTr } from './time.js'
import {
  consumeForJob,
  refundForJob,
  WHATSAPP_KREDI_YETERSIZ
} from './whatsappMesajKredi.service.js'

function sumOdeme(tutarlar: { tutar: { toString: () => string } }[]): number {
  return tutarlar.reduce((s, o) => s + Number(o.tutar), 0)
}

/** Para birimi uyuşmazlığında gönderim yapılmaz, kredi düşülmez; iş nedeniyle ATLANDI olur. */
async function skipParaBirimi(
  id: string,
  hata: { kod: string; mesaj: string },
  telefonMaskeli?: string
): Promise<void> {
  await prisma.tahsilatBildirimIsi.update({
    where: { id },
    data: {
      durum: BildirimIsDurumu.ATLANDI,
      atlamaNedeni: hata.mesaj,
      sonProviderHataKodu: hata.kod,
      hataOzeti: null,
      ...(telefonMaskeli ? { telefonMaskeli } : {}),
      lockedAt: null,
      lockedBy: null
    }
  })
}

function fmtVadeTr(ymd: string): string {
  const [y, m, d] = ymd.split('-')
  return `${d}.${m}.${y}`
}

function resolvePhone(muvekkil: {
  telefon: string | null
  yetkiliTelefon: string
}): string | null {
  const candidates = [muvekkil.telefon ?? '', muvekkil.yetkiliTelefon ?? '']
  for (const c of candidates) {
    const n = c.trim() ? normalizeTurkiyePhone(c) : null
    if (n) return n
  }
  return null
}

function truncate(s: string, max: number): string {
  if (s.length <= max) return s
  return `${s.slice(0, max - 1)}…`
}

export type ProcessDueJobsOptions = {
  limit?: number
  workerId?: string
  simulateOnly?: boolean
  tenantId?: string
  /**
   * Yalnızca bu iş id’lerini işle (başka kuyruk satırına dokunma).
   * Manuel kural testi için — normal cron worker bunu kullanmaz.
   */
  onlyJobIds?: string[]
  /**
   * @deprecated Sabit gönderim penceresi kaldırıldı; bayrak yok sayılır (manuel test her saatte çalışır).
   */
  bypassSendWindow?: boolean
  /** Müvekkil/dosya/taksit eligibility atla (yalnızca onlyJobIds ile). */
  bypassEligibility?: boolean
  /** Tenant otomasyonAktif / WHATSAPP_AUTOMATION_ENABLED atla (yalnızca onlyJobIds ile). */
  bypassAutomationGates?: boolean
  /** Alıcı telefonunu override et (yalnızca onlyJobIds.length === 1). */
  overrideToE164?: string
}

export type ProcessDueJobsResult = {
  processed: number
  simulasyon: number
  atlananTelefon: number
  atlananIzin: number
  atlananDosya: number
  atlananTaksit: number
  atlananSablon: number
  basarisiz: number
  skippedAlreadyDone: number
  /** @deprecated Sabit pencere yok; her zaman 0. */
  deferredWindow: number
  skippedManual: number
  /** Otomatik Cloud: onaylı Meta utility + components mapping yok → ATLANDI (text fallback yok). */
  skippedTemplateRequired: number
  skippedSmsDeprecated: number
  /** Otomatik Cloud: bakiye yok → Meta çağrılmaz, iş PLANLANDI bırakılır. */
  skippedKrediYetersiz: number
}

/** Kullanıcıya gösterilen atlama kodu — teknik BASARISIZ değil. */
export const ATLAMA_UYGUN_TEMPLATE_YOK = 'UYGUN_TEMPLATE_YOK'
export const ATLAMA_TEMPLATE_GEREKLI =
  'TEMPLATE_GEREKLI: Onaylı Meta utility şablonu ve değişken eşlemesi olmadan otomatik Cloud gönderim yapılmaz.'
export const ATLAMA_TEMPLATE_DEGISKEN_EKSIK = 'TEMPLATE_DEGISKEN_EKSIK'

type LockedRow = { id: string }

async function claimDueJobs(opts: {
  limit: number
  workerId: string
  tenantId?: string
  now: Date
}): Promise<string[]> {
  const lockStaleBefore = new Date(opts.now.getTime() - 15 * 60 * 1000)

  return prisma.$transaction(async (tx) => {
    const rows =
      opts.tenantId != null
        ? await tx.$queryRaw<LockedRow[]>`
          SELECT id FROM tahsilat_bildirim_isi
          WHERE tenant_id = ${opts.tenantId}::uuid
            AND durum IN ('PLANLANDI'::"BildirimIsDurumu", 'KUYRUKTA'::"BildirimIsDurumu")
            AND planlanan_at <= ${opts.now}
            AND (locked_at IS NULL OR locked_at < ${lockStaleBefore})
          ORDER BY planlanan_at ASC
          LIMIT ${opts.limit}
          FOR UPDATE SKIP LOCKED
        `
        : await tx.$queryRaw<LockedRow[]>`
          SELECT id FROM tahsilat_bildirim_isi
          WHERE durum IN ('PLANLANDI'::"BildirimIsDurumu", 'KUYRUKTA'::"BildirimIsDurumu")
            AND planlanan_at <= ${opts.now}
            AND (locked_at IS NULL OR locked_at < ${lockStaleBefore})
          ORDER BY planlanan_at ASC
          LIMIT ${opts.limit}
          FOR UPDATE SKIP LOCKED
        `

    if (rows.length === 0) return []

    const ids = rows.map((r) => r.id)
    await tx.tahsilatBildirimIsi.updateMany({
      where: { id: { in: ids } },
      data: {
        durum: BildirimIsDurumu.KUYRUKTA,
        lockedAt: opts.now,
        lockedBy: opts.workerId
      }
    })
    return ids
  })
}

async function claimSpecificJobs(opts: {
  jobIds: string[]
  workerId: string
  tenantId?: string
  now: Date
}): Promise<string[]> {
  const claimed: string[] = []
  for (const id of opts.jobIds) {
    const updated = await prisma.tahsilatBildirimIsi.updateMany({
      where: {
        id,
        ...(opts.tenantId ? { tenantId: opts.tenantId } : {}),
        durum: { in: [BildirimIsDurumu.PLANLANDI, BildirimIsDurumu.KUYRUKTA] }
      },
      data: {
        durum: BildirimIsDurumu.KUYRUKTA,
        lockedAt: opts.now,
        lockedBy: opts.workerId
      }
    })
    if (updated.count > 0) claimed.push(id)
  }
  return claimed
}

export async function processDueJobs(
  options: ProcessDueJobsOptions = {}
): Promise<ProcessDueJobsResult> {
  const emptyResult = (): ProcessDueJobsResult => ({
    processed: 0,
    simulasyon: 0,
    atlananTelefon: 0,
    atlananIzin: 0,
    atlananDosya: 0,
    atlananTaksit: 0,
    atlananSablon: 0,
    basarisiz: 0,
    skippedAlreadyDone: 0,
    deferredWindow: 0,
    skippedManual: 0,
    skippedTemplateRequired: 0,
    skippedSmsDeprecated: 0,
    skippedKrediYetersiz: 0
  })

  if (!env.WHATSAPP_AUTOMATION_ENABLED && !options.bypassAutomationGates) {
    return emptyResult()
  }

  if (options.bypassSendWindow || options.bypassEligibility || options.bypassAutomationGates || options.overrideToE164) {
    if (!options.onlyJobIds?.length) {
      throw new Error('bypass/override flags require onlyJobIds')
    }
  }
  if (options.overrideToE164 && options.onlyJobIds?.length !== 1) {
    throw new Error('overrideToE164 requires exactly one onlyJobIds entry')
  }

  const limit = Math.max(1, Math.min(options.limit ?? 50, 200))
  const workerId = options.workerId ?? `worker-${process.pid}`
  const now = new Date()
  const todayYmd = ymdTr(now)

  const result: ProcessDueJobsResult = {
    processed: 0,
    simulasyon: 0,
    atlananTelefon: 0,
    atlananIzin: 0,
    atlananDosya: 0,
    atlananTaksit: 0,
    atlananSablon: 0,
    basarisiz: 0,
    skippedAlreadyDone: 0,
    deferredWindow: 0,
    skippedManual: 0,
    skippedTemplateRequired: 0,
    skippedSmsDeprecated: 0,
    skippedKrediYetersiz: 0
  }

  const ids =
    options.onlyJobIds && options.onlyJobIds.length > 0
      ? await claimSpecificJobs({
          jobIds: options.onlyJobIds,
          workerId,
          tenantId: options.tenantId,
          now
        })
      : await claimDueJobs({
          limit,
          workerId,
          tenantId: options.tenantId,
          now
        })

  for (const id of ids) {
    result.processed += 1

    const job = await prisma.tahsilatBildirimIsi.findUnique({
      where: { id },
      include: {
        muvekkil: true,
        dosya: true,
        taksit: { include: { odemeler: { select: { tutar: true } } } },
        tenant: { select: { buroAdi: true } }
      }
    })

    if (!job) continue

    if (
      job.durum === BildirimIsDurumu.SIMULASYON_TAMAMLANDI ||
      job.durum === BildirimIsDurumu.GONDERILDI ||
      job.durum === BildirimIsDurumu.TESLIM_EDILDI ||
      job.durum === BildirimIsDurumu.OKUNDU
    ) {
      result.skippedAlreadyDone += 1
      await prisma.tahsilatBildirimIsi.update({
        where: { id },
        data: { lockedAt: null, lockedBy: null }
      })
      continue
    }

    // Eski SMS işleri: yeni otomatik üretim yok; geçmiş kayıtlar korunur, worker göndermez.
    if (job.kanal === BildirimKanali.SMS) {
      result.skippedSmsDeprecated += 1
      await prisma.tahsilatBildirimIsi.update({
        where: { id },
        data: {
          durum: BildirimIsDurumu.ATLANDI,
          atlamaNedeni: 'SMS kanalı kullanımdan kaldırıldı',
          lockedAt: null,
          lockedBy: null
        }
      })
      continue
    }

    const ayar = await prisma.tahsilatBildirimAyar.findUnique({
      where: { tenantId: job.tenantId }
    })
    if (!ayar?.otomasyonAktif && !options.simulateOnly && !options.bypassAutomationGates) {
      await prisma.tahsilatBildirimIsi.update({
        where: { id },
        data: {
          durum: BildirimIsDurumu.PLANLANDI,
          lockedAt: null,
          lockedBy: null
        }
      })
      continue
    }

    if (!options.bypassEligibility) {
      const taksitAktif = await getTaksitOtomatikBildirimAktif(job.taksitId)
      const elig = evaluateAutoBildirimEligibility({
        tenantOtomasyonAktif: true,
        muvekkilIzni: job.muvekkil.otomatikBildirimIzni,
        dosyaAktif: job.dosya.otomatikBildirimAktif,
        taksitAktif
      })
      if (!elig.eligible) {
        if (elig.blockingLevel === 'MUVEKKIL') result.atlananIzin += 1
        else if (elig.blockingLevel === 'DOSYA') result.atlananDosya += 1
        else if (elig.blockingLevel === 'TAKSIT') result.atlananTaksit += 1
        await prisma.tahsilatBildirimIsi.update({
          where: { id },
          data: {
            durum: BildirimIsDurumu.ATLANDI,
            atlamaNedeni: elig.kullaniciMesaji,
            lockedAt: null,
            lockedBy: null
          }
        })
        continue
      }
    }

    const phoneE164 = options.overrideToE164?.trim() || resolvePhone(job.muvekkil)
    if (!phoneE164) {
      result.atlananTelefon += 1
      await prisma.tahsilatBildirimIsi.update({
        where: { id },
        data: {
          durum: BildirimIsDurumu.ATLANDI,
          atlamaNedeni: 'Telefon bulunamadı',
          lockedAt: null,
          lockedBy: null
        }
      })
      continue
    }

    const odenen = sumOdeme(job.taksit.odemeler)
    const taksitTutari = Number(job.taksit.tutar)
    const kalan = Math.max(0, taksitTutari - odenen)
    if (kalan <= 0.001) {
      await prisma.tahsilatBildirimIsi.update({
        where: { id },
        data: {
          durum: BildirimIsDurumu.IPTAL_EDILDI,
          iptalNedeni: 'Borç kapandı',
          lockedAt: null,
          lockedBy: null
        }
      })
      continue
    }

    const sablon = await prisma.tahsilatBildirimSablonu.findUnique({
      where: {
        tenantId_kuralTuru_kanal: {
          tenantId: job.tenantId,
          kuralTuru: job.kuralTuru,
          kanal: BildirimKanali.WHATSAPP
        }
      }
    })

    const vadeYmd = ymdTr(job.taksit.vadeTarihi)
    const gecikme =
      job.kuralTuru === BildirimKuralTuru.VADE_SONRASI
        ? Math.max(
            0,
            Math.round(
              (new Date(`${todayYmd}T12:00:00+03:00`).getTime() -
                new Date(`${vadeYmd}T12:00:00+03:00`).getTime()) /
                86_400_000
            )
          )
        : 0

    const dosyaBilgisi = job.dosya.dosyaNo
      ? `${job.dosya.konuBasligi} (${job.dosya.dosyaNo})`
      : job.dosya.konuBasligi

    const templateText = sablon?.metin ?? DEFAULT_TEMPLATES[job.kuralTuru]
    const paraBirimi = resolveMesajParaBirimi(job.taksit.paraBirimi)
    const textPbHata = mesajParaBirimiHatasi(templateText, job.taksit.paraBirimi)
    if (!paraBirimi || (options.simulateOnly && textPbHata)) {
      result.atlananSablon += 1
      await skipParaBirimi(id, textPbHata!)
      continue
    }

    const vars: TemplateVars = {
      muvekkilAdi: job.muvekkil.gorunenAd,
      buroAdi: job.tenant.buroAdi,
      dosyaBilgisi,
      taksitTutari: fmtMesajTutar(taksitTutari, paraBirimi),
      odenenTutar: fmtMesajTutar(odenen, paraBirimi),
      kalanTutar: fmtMesajTutar(kalan, paraBirimi),
      vadeTarihi: fmtVadeTr(vadeYmd),
      gecikmeGunu: String(gecikme || (job.kuralTuru === BildirimKuralTuru.VADE_SONRASI ? 1 : 0))
    }

    const rendered = renderTemplate(templateText, vars)
    if (!rendered.ok) {
      result.atlananSablon += 1
      await prisma.tahsilatBildirimIsi.update({
        where: { id },
        data: {
          durum: BildirimIsDurumu.ATLANDI,
          atlamaNedeni: `Şablon değişkenleri eksik: ${rendered.missing.join(', ')}`,
          lockedAt: null,
          lockedBy: null
        }
      })
      continue
    }

    const preferred =
      job.provider === BildirimProvider.WHATSAPP_CLOUD_API
        ? 'WHATSAPP_CLOUD_API'
        : 'MANUAL_WHATSAPP'

    /**
     * Cloud hazır: feature flag + baglanti BAGLI|ACTIVE.
     * Otomatik Cloud: serbest text YOK (24s customer service window kuralı).
     * Onaylı Meta utility + components mapping yoksa ATLANDI (TEMPLATE_GEREKLI) —
     * BASARISIZ / GONDERILDI değil. Paylaşılan import bağlantısında rastgele Meta şablon seçilmez.
     * Manuel: kullanıcı wa.me veya kontrollü session Cloud testi.
     */
    const baglanti = await prisma.whatsAppBaglanti.findUnique({
      where: { tenantId: job.tenantId }
    })
    const cloudReady =
      isWhatsAppCloudApiAllowed() && isWhatsAppBaglantiConnected(baglanti?.durum)

    if (!options.simulateOnly && !cloudReady) {
      result.skippedManual += 1
      await prisma.tahsilatBildirimIsi.update({
        where: { id },
        data: {
          durum: BildirimIsDurumu.PLANLANDI,
          provider: BildirimProvider.MANUAL_WHATSAPP,
          providerAdi: 'MANUAL_WHATSAPP',
          telefonMaskeli: maskPhone(phoneE164),
          atlamaNedeni: null,
          lockedAt: null,
          lockedBy: null
        }
      })
      continue
    }

    if (!options.simulateOnly && preferred === 'WHATSAPP_CLOUD_API' && !env.WHATSAPP_CLOUD_API_ENABLED) {
      result.basarisiz += 1
      await prisma.tahsilatBildirimIsi.update({
        where: { id },
        data: {
          durum: BildirimIsDurumu.BASARISIZ,
          hataOzeti: 'WhatsApp Cloud API feature flag kapalı',
          sonProviderHataKodu: 'FEATURE_DISABLED',
          providerAdi: 'WHATSAPP_CLOUD_API',
          lockedAt: null,
          lockedBy: null
        }
      })
      continue
    }

    // Gerçek otomatik Cloud gönderimi: serbest text YOK.
    // Yalnızca kurala atanmış ONAYLANDI Meta template + components.
    if (!options.simulateOnly && cloudReady) {
      const sharedImportConn = Boolean(baglanti && !baglanti.webhookOverrideActive)

      let metaSablon: {
        libraryKey: string | null
        metaName: string
        language: string
        statusNormalized: string
      } | null = null
      let fallbackLibraryKey: string | null = null

      if (job.planKaynagi === BildirimPlanKaynagi.OZEL) {
        const rules = await loadEffectiveTaksitRules(job.tenantId, job.taksitId)
        const rule = rules?.find((r) => r.kuralTuru === job.kuralTuru && r.aktifMi)
        if (rule?.metaSablonId) {
          metaSablon = await prisma.whatsAppMetaSablon.findFirst({
            where: { id: rule.metaSablonId, tenantId: job.tenantId }
          })
        }
      } else {
        const kural = await prisma.tahsilatBildirimKurali.findUnique({
          where: {
            tenantId_kuralTuru_kanal: {
              tenantId: job.tenantId,
              kuralTuru: job.kuralTuru,
              kanal: BildirimKanali.WHATSAPP
            }
          },
          include: { metaSablon: true }
        })
        metaSablon = kural?.metaSablon ?? null
        fallbackLibraryKey = kural?.libraryKey ?? null
      }

      const libraryKey =
        metaSablon?.libraryKey ||
        (metaSablon ? getLibraryEntryByMetaName(metaSablon.metaName)?.libraryKey : null) ||
        fallbackLibraryKey ||
        null
      let entry = libraryKey ? getLibraryEntry(libraryKey) : null

      if (metaSablon && entry) {
        const secim = await selectParaBirimiSablonu({
          tenantId: job.tenantId,
          metaSablon,
          entry,
          paraBirimi,
          wabaId: baglanti?.wabaId
        })
        if (!secim.ok) {
          result.atlananSablon += 1
          await skipParaBirimi(id, secim, maskPhone(phoneE164))
          continue
        }
        metaSablon = secim.metaSablon
        entry = secim.entry
      }

      if (
        !metaSablon ||
        metaSablon.statusNormalized !== 'ONAYLANDI' ||
        !entry ||
        // Paylaşılan import: rastgele/eşleşmeyen şablon yok; library mapping zorunlu
        (sharedImportConn && !metaSablon.libraryKey && !entry)
      ) {
        result.skippedTemplateRequired += 1
        await prisma.tahsilatBildirimIsi.update({
          where: { id },
          data: {
            durum: BildirimIsDurumu.ATLANDI,
            provider: BildirimProvider.WHATSAPP_CLOUD_API,
            providerAdi: 'WHATSAPP_CLOUD_API',
            telefonMaskeli: maskPhone(phoneE164),
            atlamaNedeni: sharedImportConn
              ? `${ATLAMA_UYGUN_TEMPLATE_YOK}: ${ATLAMA_TEMPLATE_GEREKLI} (paylaşılan/import bağlantı)`
              : `${ATLAMA_UYGUN_TEMPLATE_YOK}: ${ATLAMA_TEMPLATE_GEREKLI}`,
            sonProviderHataKodu: ATLAMA_UYGUN_TEMPLATE_YOK,
            hataOzeti: null,
            lockedAt: null,
            lockedBy: null
          }
        })
        continue
      }

      const cloudPbHata = mesajParaBirimiHatasi(entry.bodyAppText, paraBirimi)
      if (cloudPbHata) {
        result.atlananSablon += 1
        await skipParaBirimi(id, cloudPbHata, maskPhone(phoneE164))
        continue
      }

      const built = buildSendBodyComponentsFromVars(entry, vars)
      if (!built.ok) {
        result.atlananSablon += 1
        await prisma.tahsilatBildirimIsi.update({
          where: { id },
          data: {
            durum: BildirimIsDurumu.ATLANDI,
            provider: BildirimProvider.WHATSAPP_CLOUD_API,
            providerAdi: 'WHATSAPP_CLOUD_API',
            telefonMaskeli: maskPhone(phoneE164),
            atlamaNedeni: `${ATLAMA_TEMPLATE_DEGISKEN_EKSIK}: ${built.missing.join(', ')}`,
            sonProviderHataKodu: ATLAMA_TEMPLATE_DEGISKEN_EKSIK,
            hataOzeti: null,
            lockedAt: null,
            lockedBy: null
          }
        })
        continue
      }

      const provider = resolveWhatsAppProvider('WHATSAPP_CLOUD_API')
      const chargeCredit =
        !options.simulateOnly && !options.bypassAutomationGates && !job.manuelTetikleme

      if (chargeCredit) {
        const credit = await consumeForJob(job.tenantId, job.id)
        if (!credit.ok) {
          result.skippedKrediYetersiz += 1
          await prisma.tahsilatBildirimIsi.update({
            where: { id },
            data: {
              durum: BildirimIsDurumu.PLANLANDI,
              sonProviderHataKodu: WHATSAPP_KREDI_YETERSIZ,
              hataOzeti: 'WhatsApp mesaj kredisi yetersiz',
              lockedAt: null,
              lockedBy: null
            }
          })
          continue
        }
      }

      const sendResult = await provider.send({
        tenantId: job.tenantId,
        toE164: phoneE164,
        text: rendered.text,
        idempotencyKey: job.idempotencyKey,
        templateName: metaSablon.metaName,
        templateLanguage: metaSablon.language,
        templateComponents: built.components as unknown as Array<Record<string, unknown>>
      })

      const telefonMaskeli = maskPhone(phoneE164)
      const denemeAt = new Date()

      if (sendResult.ok) {
        result.simulasyon += 1
        await prisma.$transaction([
          prisma.tahsilatBildirimDeneme.create({
            data: {
              tenantId: job.tenantId,
              isId: job.id,
              provider: sendResult.provider,
              basariliMi: true,
              telefonMaskeli,
              sablonOzeti: truncate(
                job.manuelTetikleme ? `TEST:${metaSablon.metaName}` : metaSablon.metaName,
                200
              ),
              mesajOzeti: 'MASKED',
              sonucKodu: sendResult.code,
              sonucMesaji: sendResult.message
            }
          }),
          prisma.tahsilatBildirimIsi.update({
            where: { id },
            data: {
              durum: BildirimIsDurumu.GONDERILDI,
              kalanTutarSnapshot: new Prisma.Decimal(kalan.toFixed(2)),
              denemeSayisi: { increment: 1 },
              sonDenemeAt: denemeAt,
              telefonMaskeli,
              provider: BildirimProvider.WHATSAPP_CLOUD_API,
              providerAdi: sendResult.provider,
              providerMessageId: sendResult.providerMessageId ?? null,
              sonProviderHataKodu: null,
              lockedAt: null,
              lockedBy: null,
              hataOzeti: null,
              atlamaNedeni: null
            }
          })
        ])
        continue
      }

      if (chargeCredit) {
        await refundForJob(job.tenantId, job.id, 'Meta senkron gönderim hatası — kredi iadesi')
      }

      result.basarisiz += 1
      await prisma.$transaction([
        prisma.tahsilatBildirimDeneme.create({
          data: {
            tenantId: job.tenantId,
            isId: job.id,
            provider: sendResult.provider,
            basariliMi: false,
            telefonMaskeli,
            sablonOzeti: truncate(
              job.manuelTetikleme ? `TEST:${metaSablon.metaName}` : metaSablon.metaName,
              200
            ),
            // Token/telefon yok; SafeMetaGraphError JSON (httpStatus, code, details, fbtrace_id…).
            mesajOzeti: truncate(sendResult.metaErrorSummary || 'MASKED', 500),
            sonucKodu: sendResult.code || 'FAILED',
            sonucMesaji: truncate(sendResult.message, 500)
          }
        }),
        prisma.tahsilatBildirimIsi.update({
          where: { id },
          data: {
            durum: BildirimIsDurumu.BASARISIZ,
            hataOzeti: truncate(sendResult.message, 500),
            sonProviderHataKodu: sendResult.code || null,
            providerAdi: sendResult.provider,
            telefonMaskeli,
            denemeSayisi: { increment: 1 },
            sonDenemeAt: denemeAt,
            lockedAt: null,
            lockedBy: null
          }
        })
      ])
      continue
    }

    // simulateOnly: Meta’ya gitmeden yerel metin simülasyonu.
    const provider = resolveWhatsAppProvider('MANUAL_WHATSAPP')
    const sendResult = await provider.send({
      tenantId: job.tenantId,
      toE164: phoneE164,
      text: rendered.text,
      idempotencyKey: job.idempotencyKey,
      templateName: null,
      templateLanguage: null
    })

    const telefonMaskeli = maskPhone(phoneE164)
    const denemeAt = new Date()

    if (sendResult.ok || options.simulateOnly) {
      result.simulasyon += 1
      await prisma.$transaction([
        prisma.tahsilatBildirimDeneme.create({
          data: {
            tenantId: job.tenantId,
            isId: job.id,
            provider: sendResult.provider,
            basariliMi: true,
            telefonMaskeli,
            sablonOzeti: truncate(templateText, 200),
            mesajOzeti: 'MASKED',
            sonucKodu: options.simulateOnly ? 'SIMULATED' : sendResult.code,
            sonucMesaji: sendResult.message
          }
        }),
        prisma.tahsilatBildirimIsi.update({
          where: { id },
          data: {
            durum: BildirimIsDurumu.SIMULASYON_TAMAMLANDI,
            kalanTutarSnapshot: new Prisma.Decimal(kalan.toFixed(2)),
            denemeSayisi: { increment: 1 },
            sonDenemeAt: denemeAt,
            telefonMaskeli,
            provider: BildirimProvider.MANUAL_WHATSAPP,
            providerAdi: sendResult.provider,
            providerMessageId: null,
            sonProviderHataKodu: null,
            lockedAt: null,
            lockedBy: null,
            hataOzeti: null,
            atlamaNedeni: null
          }
        })
      ])
      continue
    }

    result.basarisiz += 1
    await prisma.$transaction([
      prisma.tahsilatBildirimDeneme.create({
        data: {
          tenantId: job.tenantId,
          isId: job.id,
          provider: sendResult.provider,
          basariliMi: false,
          telefonMaskeli,
          sablonOzeti: truncate(templateText, 200),
          mesajOzeti: 'MASKED',
          sonucKodu: sendResult.code || 'FAILED',
          sonucMesaji: sendResult.message
        }
      }),
      prisma.tahsilatBildirimIsi.update({
        where: { id },
        data: {
          durum: BildirimIsDurumu.BASARISIZ,
          hataOzeti: sendResult.message,
          sonProviderHataKodu: sendResult.code || null,
          providerAdi: sendResult.provider,
          telefonMaskeli,
          denemeSayisi: { increment: 1 },
          sonDenemeAt: denemeAt,
          lockedAt: null,
          lockedBy: null
        }
      })
    ])
  }

  return result
}
