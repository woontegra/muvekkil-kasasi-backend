import { BildirimIsDurumu } from '@prisma/client'
import { prisma } from '../lib/prisma.js'
import {
  PARA_BIRIMI_BILINMIYOR,
  PARA_BIRIMI_SABLON_UYUMSUZ,
  PARA_BIRIMI_SABLON_YOK
} from './mesajParaBirimi.js'
import { addDaysYmd, planAtFromYmdAndMinutes, ymdTr } from './time.js'

/** worker.service ATLAMA_UYGUN_TEMPLATE_YOK ile aynı kod (worker import zinciri yüklenmesin diye sabit). */
const SABLON_EKSIK_KODLARI = ['UYGUN_TEMPLATE_YOK']
const PARA_BIRIMI_KODLARI = [PARA_BIRIMI_SABLON_UYUMSUZ, PARA_BIRIMI_BILINMIYOR, PARA_BIRIMI_SABLON_YOK]

export type GonderimAtlamaOzeti = {
  sablonEksik: number
  paraBirimiUyumsuz: number
}

/**
 * Tenant'ın bugünkü (TR) işlerinden gönderim aşamasında worker tarafından ATLANDI
 * yapılanları sayar. Planlama sonucu değildir; yalnızca kayıtlı atlama kodlarına dayanır.
 */
export async function bugunGonderimAtlamaOzeti(
  tenantId: string,
  now: Date = new Date()
): Promise<GonderimAtlamaOzeti> {
  const todayYmd = ymdTr(now)
  const planlananAt = {
    gte: planAtFromYmdAndMinutes(todayYmd, 0),
    lt: planAtFromYmdAndMinutes(addDaysYmd(todayYmd, 1), 0)
  }
  const base = { tenantId, durum: BildirimIsDurumu.ATLANDI, planlananAt }
  const [sablonEksik, paraBirimiUyumsuz] = await Promise.all([
    prisma.tahsilatBildirimIsi.count({
      where: { ...base, sonProviderHataKodu: { in: SABLON_EKSIK_KODLARI } }
    }),
    prisma.tahsilatBildirimIsi.count({
      where: { ...base, sonProviderHataKodu: { in: PARA_BIRIMI_KODLARI } }
    })
  ])
  return { sablonEksik, paraBirimiUyumsuz }
}
