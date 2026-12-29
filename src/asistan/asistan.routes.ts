import type { Request, Response, NextFunction } from 'express'
import { Router } from 'express'
import { z } from 'zod'
import { requireAuth } from '../middleware/requireAuth.js'
import { asistanYapilandirildiMi } from './asistanClaude.js'
import { asistanAyarla, asistanDurum, asistanOnizle, asistanUygula } from './asistan.service.js'
import { asistanKrediOzet, createAsistanPaketTalebi, listAsistanPaketTalepleri } from './asistanKredi.service.js'
import { gonderimListesi } from './asistanGonderim.service.js'
import { AppError } from '../middleware/errorHandler.js'

export const asistanRouter = Router()

function asyncHandler(fn: (req: Request, res: Response, next: NextFunction) => Promise<void>) {
  return (req: Request, res: Response, next: NextFunction) => {
    void fn(req, res, next).catch(next)
  }
}

asistanRouter.get(
  '/durum',
  requireAuth,
  asyncHandler(async (req, res) => {
    const d = await asistanDurum(req.auth!.tenantId)
    res.json({ ok: true, ...d, yapilandirildi: asistanYapilandirildiMi(), ayarlayabilir: req.auth!.role === 'BURO_SAHIBI' })
  })
)

asistanRouter.post(
  '/ayar',
  requireAuth,
  asyncHandler(async (req, res) => {
    const { aktif } = z.object({ aktif: z.boolean() }).parse(req.body)
    await asistanAyarla(req.auth!.tenantId, req.auth!.sub, req.auth!.role, aktif, req)
    res.json({ ok: true, aktif })
  })
)

const onizleSchema = z.object({
  mesaj: z.string().trim().min(1, 'Bir şey yazın veya söyleyin.').max(2000),
  gecmis: z
    .array(z.object({ rol: z.enum(['kullanici', 'asistan']), metin: z.string().max(4000) }))
    .max(20)
    .default([]),
  kaynak: z.enum(['web', 'mobil']).default('web'),
  sesli: z.boolean().default(false),
  /** Tek belge: JPEG/PNG/WEBP fotoğraf veya PDF, base64 (en fazla ~6 MB). Saklanmaz. */
  ek: z
    .object({
      mediaType: z.enum(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']),
      veri: z.string().min(16).max(8_000_000).regex(/^[A-Za-z0-9+/=]+$/, 'Geçersiz belge verisi.')
    })
    .nullish(),
  /** Kullanıcı "yalnızca ofis gideri, müvekkil verisi yok" kutusunu işaretledi. */
  belgeOnay: z.boolean().default(false)
})

asistanRouter.post(
  '/onizle',
  requireAuth,
  asyncHandler(async (req, res) => {
    const body = onizleSchema.parse(req.body)
    const r = await asistanOnizle({
      tenantId: req.auth!.tenantId,
      userId: req.auth!.sub,
      role: req.auth!.role,
      ...body
    })
    res.json({ ok: true, ...r })
  })
)

asistanRouter.post(
  '/uygula',
  requireAuth,
  asyncHandler(async (req, res) => {
    const { planId } = z.object({ planId: z.string().uuid() }).parse(req.body)
    const r = await asistanUygula({ tenantId: req.auth!.tenantId, userId: req.auth!.sub, role: req.auth!.role, planId, req })
    res.json({ ok: true, ...r })
  })
)

/** Yapay zekâya gönderilenler: büro sahibi hepsini, diğer roller yalnız kendisininkini görür. */
asistanRouter.get(
  '/gonderilenler',
  requireAuth,
  asyncHandler(async (req, res) => {
    const limit = Math.min(100, Math.max(1, Math.trunc(Number(req.query.limit)) || 25))
    const offset = Math.max(0, Math.trunc(Number(req.query.offset)) || 0)
    const { tenantId, sub, role } = req.auth!
    res.json({ ok: true, hepsi: role === 'BURO_SAHIBI', ...(await gonderimListesi({ tenantId, userId: sub, role, limit, offset })) })
  })
)

// ---------------------------------------------------------------- kredi

asistanRouter.get(
  '/kredi',
  requireAuth,
  asyncHandler(async (req, res) => {
    const ozet = await asistanKrediOzet(req.auth!.tenantId)
    const r = req.auth!.role
    res.json({ ok: true, ...ozet, satinAlabilir: r === 'BURO_SAHIBI' || r === 'AVUKAT_YONETICI' })
  })
)

asistanRouter.get(
  '/kredi/talepler',
  requireAuth,
  asyncHandler(async (req, res) => {
    res.json({ ok: true, items: await listAsistanPaketTalepleri(req.auth!.tenantId) })
  })
)

asistanRouter.post(
  '/kredi/talepler',
  requireAuth,
  asyncHandler(async (req, res) => {
    const r = req.auth!.role
    if (r !== 'BURO_SAHIBI' && r !== 'AVUKAT_YONETICI') {
      throw new AppError(403, 'Kredi paketini büro sahibi veya yönetici avukat alabilir.', 'FORBIDDEN')
    }
    const { packageId } = z.object({ packageId: z.string().trim().min(1).max(64) }).strict().parse(req.body ?? {})
    const { talep, alreadyExists } = await createAsistanPaketTalebi({ tenantId: req.auth!.tenantId, userId: req.auth!.sub, packageId })
    res.status(alreadyExists ? 200 : 201).json({
      ok: true,
      talep,
      alreadyExists,
      message: alreadyExists
        ? 'Bu paket için bekleyen talebiniz zaten var.'
        : 'Satın alma talebiniz oluşturuldu. Ödemeniz onaylanınca krediler hesabınıza eklenecek.'
    })
  })
)
