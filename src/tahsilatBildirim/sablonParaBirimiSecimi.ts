/**
 * Otomatik WhatsApp hatırlatmasında taksit para birimine uygun Meta şablonunun seçimi.
 * Kurala atanan şablon taksitle aynı para birimindeyse dokunulmaz (mevcut TL akışı);
 * değilse aynı ailenin ilgili para birimli, bu büroya ait ve Meta onaylı sürümü aranır.
 * Uygun sürüm yoksa gönderim yapılmamalı (kredi düşümünden önce çağrılır).
 */
import { prisma } from '../lib/prisma.js'
import {
  PARA_BIRIMI_SABLON_YOK,
  sablonSabitParaBirimleri,
  sablonUyumluParaBirimleri,
  type MesajParaBirimi
} from './mesajParaBirimi.js'
import { getLibraryCurrencyVariant, type TemplateLibraryEntry } from './templateLibrary.catalog.js'

export type ParaBirimiUyumu = {
  /** Tutar değişkeninin yanına sabit yazılmış para birimleri. */
  sabitParaBirimleri: MesajParaBirimi[]
  /** Yanlış tutar yazmadan kullanılabileceği taksit para birimleri. */
  uyumluParaBirimleri: MesajParaBirimi[]
}

export function paraBirimiUyumu(uygulamaMetni: string): ParaBirimiUyumu {
  return {
    sabitParaBirimleri: sablonSabitParaBirimleri(uygulamaMetni),
    uyumluParaBirimleri: sablonUyumluParaBirimleri(uygulamaMetni)
  }
}

/** Özel şablonun {{n}} gövdesini, para birimi tespiti için {systemField} biçimine çevirir. */
export function ozelSablonUygulamaMetni(input: {
  bodyText: string
  variables: Array<{ index: number; systemField: string }>
}): string {
  return input.bodyText.replace(/\{\{(\d+)\}\}/g, (tam, idx: string) => {
    const v = input.variables.find((x) => x.index === Number(idx))
    return v ? `{${v.systemField}}` : tam
  })
}

type SecilebilirSablon = {
  metaName: string
  language: string
  statusNormalized: string
  libraryKey: string | null
}

type VaryantSatiri = SecilebilirSablon & {
  id: string
  providerWabaId: string | null
}

export type ParaBirimiSablonSecimi<T> =
  | { ok: true; metaSablon: T | VaryantSatiri; entry: TemplateLibraryEntry; varyantKullanildi: boolean }
  | { ok: false; kod: string; mesaj: string }

function durumAciklamasi(satir: VaryantSatiri | undefined, wabaUyumsuz: boolean): string {
  if (wabaUyumsuz) return 'yalnızca farklı bir WhatsApp Business hesabında kayıtlı'
  if (!satir) return 'henüz Meta onayına gönderilmedi'
  switch (satir.statusNormalized) {
    case 'BEKLIYOR':
    case 'GONDERILIYOR':
      return 'Meta incelemesinde, henüz onaylanmadı'
    case 'REDDEDILDI':
      return 'Meta tarafından reddedildi'
    case 'DURAKLATILDI':
      return 'Meta tarafından duraklatıldı'
    case 'DEVRE_DISI':
      return 'Meta tarafından devre dışı bırakıldı'
    case 'TASLAK':
      return 'taslak durumunda, Meta onayına gönderilmedi'
    default:
      return 'onaylı değil'
  }
}

function wabaUyumlu(satir: VaryantSatiri, wabaId: string | null | undefined): boolean {
  return !wabaId || !satir.providerWabaId || satir.providerWabaId === wabaId
}

export async function selectParaBirimiSablonu<T extends SecilebilirSablon>(input: {
  tenantId: string
  metaSablon: T
  entry: TemplateLibraryEntry
  paraBirimi: MesajParaBirimi
  wabaId?: string | null
}): Promise<ParaBirimiSablonSecimi<T>> {
  const { entry, paraBirimi } = input
  if (entry.paraBirimi === null || entry.paraBirimi === paraBirimi) {
    return { ok: true, metaSablon: input.metaSablon, entry, varyantKullanildi: false }
  }

  const varyant = getLibraryCurrencyVariant(entry, paraBirimi)
  if (!varyant) {
    return {
      ok: false,
      kod: PARA_BIRIMI_SABLON_YOK,
      mesaj: `${paraBirimi} taksit için "${entry.displayName}" şablonunun ${paraBirimi} sürümü yok. Yanlış para birimli mesaj gönderilmedi, kredi düşülmedi.`
    }
  }

  const satirlar: VaryantSatiri[] = await prisma.whatsAppMetaSablon.findMany({
    where: {
      tenantId: input.tenantId,
      language: { in: ['tr', 'tr_TR'] },
      OR: [{ libraryKey: varyant.libraryKey }, { metaName: varyant.metaTemplateName }]
    },
    select: {
      id: true,
      metaName: true,
      language: true,
      statusNormalized: true,
      libraryKey: true,
      providerWabaId: true
    }
  })

  const kullanilabilir = satirlar.find(
    (s) => s.statusNormalized === 'ONAYLANDI' && wabaUyumlu(s, input.wabaId)
  )
  if (kullanilabilir) {
    return { ok: true, metaSablon: kullanilabilir, entry: varyant, varyantKullanildi: true }
  }

  const ayniHesap = satirlar.filter((s) => wabaUyumlu(s, input.wabaId))
  const gosterilecek =
    ayniHesap.find((s) => s.statusNormalized === 'BEKLIYOR' || s.statusNormalized === 'GONDERILIYOR') ??
    ayniHesap[0]
  const durum = durumAciklamasi(gosterilecek, !gosterilecek && satirlar.length > 0)

  return {
    ok: false,
    kod: PARA_BIRIMI_SABLON_YOK,
    mesaj:
      `${paraBirimi} taksit için onaylı WhatsApp şablonu yok: "${varyant.displayName}" (${varyant.metaTemplateName}) ${durum}. ` +
      'Yanlış para birimli mesaj gönderilmedi, kredi düşülmedi. ' +
      'Ayarlar > WhatsApp Şablonları’ndan şablonu Meta onayına gönderin; onaylandıktan sonra sonraki hatırlatmalar bu şablonla gönderilir.'
  }
}
