/**
 * Global salt-okunur WhatsApp hazır şablon kataloğu.
 * Tenant DB’ye önceden kopyalanmaz; yalnızca Meta’ya submit + sync ile WhatsAppMetaSablon oluşur.
 */
import type { BildirimKuralTuru } from '@prisma/client'
import type { MesajParaBirimi } from './mesajParaBirimi.js'
import type { TemplateVars } from './templates.js'

/** Uygulama değişkeni → Meta named parameter (lowercase + underscore). */
export const APP_VAR_TO_META_PARAM: Record<keyof TemplateVars, string> = {
  muvekkilAdi: 'muvekkil_adi',
  buroAdi: 'buro_adi',
  dosyaBilgisi: 'dosya_bilgisi',
  taksitTutari: 'taksit_tutari',
  odenenTutar: 'odenen_tutar',
  kalanTutar: 'kalan_tutar',
  vadeTarihi: 'vade_tarihi',
  gecikmeGunu: 'gecikme_gunu',
  randevuTarihi: 'randevu_tarihi',
  randevuSaati: 'randevu_saati'
}

export type TahsilatTemplateFamilyKey =
  | 'TAHSILAT_VADE_ONCESI'
  | 'TAHSILAT_VADE_GUNU'
  | 'TAHSILAT_GECIKMIS'
  | 'TAHSILAT_KISMI_ODEME'
  | 'TAHSILAT_GENEL_HATIRLATMA'
  | 'TAHSILAT_ODEME_ALINDI'

export type TemplateLibraryKey =
  | TahsilatTemplateFamilyKey
  | `${TahsilatTemplateFamilyKey}_${'USD' | 'EUR'}`
  | 'RANDEVU_HATIRLATMA'

export type TemplateLibraryGroup = 'TAHSILAT' | 'RANDEVU'

export type TemplateLibraryEntry = {
  libraryKey: TemplateLibraryKey
  /** Aynı mesajın para birimi sürümlerini birleştiren anahtar (TL sürümünün libraryKey’i). */
  familyKey: TemplateLibraryKey
  /** Şablon metnindeki sabit tutar para birimi; null = tutar içermez (randevu). */
  paraBirimi: MesajParaBirimi | null
  displayName: string
  shortDescription: string
  suggestedUse: string
  category: 'UTILITY'
  language: 'tr'
  /** Meta template name — WABA içinde deterministik. */
  metaTemplateName: string
  /** Kullanıcıya gösterilen uygulama değişkenli metin. */
  bodyAppText: string
  /** Meta BODY text — positional {{1}}…{{n}} placeholders. */
  bodyMetaText: string
  /** Gönderim/create sırasında değişken sırası (deterministik). */
  variables: Array<keyof TemplateVars>
  exampleValues: Partial<Record<keyof TemplateVars, string>>
  /** Otomasyon kuralı önerisi; null = yalnızca manuel eşleme. */
  suggestedKuralTuru: BildirimKuralTuru | null
  /** UI gruplama */
  templateGroup: TemplateLibraryGroup
  parameterFormat: 'positional'
}

function metaBodyFromApp(appText: string, vars: Array<keyof TemplateVars>): string {
  let out = appText
  vars.forEach((v, idx) => {
    out = out.split(`{${v}}`).join(`{{${idx + 1}}}`)
  })
  return out
}

const SAMPLE: Required<TemplateVars> = {
  muvekkilAdi: 'Ahmet Yılmaz',
  buroAdi: 'Örnek Hukuk Bürosu',
  dosyaBilgisi: 'Vekalet ücreti (2024/12)',
  taksitTutari: '15000.00',
  odenenTutar: '5000.00',
  kalanTutar: '10000.00',
  vadeTarihi: '15.09.2026',
  gecikmeGunu: '3',
  randevuTarihi: '14.08.2026',
  randevuSaati: '15:00'
}

/** Meta inceleme örnekleri: döviz şablonlarında tutar, gönderimdeki biçimle aynı (fmtMesajTutar). */
const DOVIZ_ORNEK_TUTAR: Record<'USD' | 'EUR', Pick<TemplateVars, 'taksitTutari' | 'odenenTutar' | 'kalanTutar'>> = {
  USD: { taksitTutari: '$1.500,00', odenenTutar: '$500,00', kalanTutar: '$1.000,00' },
  EUR: { taksitTutari: '€1.500,00', odenenTutar: '€500,00', kalanTutar: '€1.000,00' }
}

type EntryInput = Omit<
  TemplateLibraryEntry,
  'bodyMetaText' | 'category' | 'language' | 'parameterFormat' | 'exampleValues' | 'templateGroup' | 'familyKey' | 'paraBirimi'
> & {
  exampleValues?: Partial<Record<keyof TemplateVars, string>>
  templateGroup?: TemplateLibraryGroup
  familyKey?: TemplateLibraryKey
  paraBirimi?: MesajParaBirimi | null
}

function entry(partial: EntryInput): TemplateLibraryEntry {
  const templateGroup = partial.templateGroup ?? 'TAHSILAT'
  return {
    category: 'UTILITY',
    language: 'tr',
    parameterFormat: 'positional',
    ...partial,
    templateGroup,
    familyKey: partial.familyKey ?? partial.libraryKey,
    paraBirimi: partial.paraBirimi !== undefined ? partial.paraBirimi : templateGroup === 'TAHSILAT' ? 'TRY' : null,
    bodyMetaText: metaBodyFromApp(partial.bodyAppText, partial.variables),
    exampleValues: Object.fromEntries(
      partial.variables.map((v) => [v, partial.exampleValues?.[v] ?? SAMPLE[v]])
    ) as Partial<Record<keyof TemplateVars, string>>
  }
}

const DOVIZ_ADI: Record<'USD' | 'EUR', string> = { USD: 'ABD Doları', EUR: 'Euro' }

/**
 * TL şablonunun döviz kopyası: aynı değişkenler ve sıra, "TL" yerine tutarın yanında para birimi adı.
 * Tutar değişkeni gönderimde sembollü gelir ("$1.000,00"); metin "(ABD Doları)" ile netleştirir.
 */
function dovizKopyasi(
  base: TemplateLibraryEntry,
  pb: 'USD' | 'EUR',
  bodyAppText: string
): TemplateLibraryEntry {
  return entry({
    libraryKey: `${base.libraryKey as TahsilatTemplateFamilyKey}_${pb}`,
    familyKey: base.libraryKey,
    paraBirimi: pb,
    displayName: `${base.displayName} (${pb})`,
    shortDescription: `${base.shortDescription} ${DOVIZ_ADI[pb]} taksitler için.`,
    suggestedUse: `${base.suggestedUse} — yalnızca ${pb} taksitler`,
    metaTemplateName: base.metaTemplateName.replace(/_v1$/, `_${pb.toLowerCase()}_v1`),
    bodyAppText,
    variables: base.variables,
    exampleValues: DOVIZ_ORNEK_TUTAR[pb],
    suggestedKuralTuru: base.suggestedKuralTuru
  })
}

const TL_TAHSILAT: readonly TemplateLibraryEntry[] = [
  entry({
    libraryKey: 'TAHSILAT_VADE_ONCESI',
    displayName: 'Vadeden Önce Hatırlatma',
    shortDescription: 'Vadesi yaklaşan taksit için sade bilgilendirme.',
    suggestedUse: 'Otomatik “vadeden önce” hatırlatmaları',
    metaTemplateName: 'mk_tahsilat_vade_oncesi_v1',
    bodyAppText:
      'Sayın {muvekkilAdi}, {dosyaBilgisi} kapsamındaki {vadeTarihi} vadeli taksidinizden {kalanTutar} TL kalan tutar bulunmaktadır. Bilginize sunarız. Bu mesaj {buroAdi} tarafından gönderilmiştir.',
    variables: ['muvekkilAdi', 'dosyaBilgisi', 'vadeTarihi', 'kalanTutar', 'buroAdi'],
    suggestedKuralTuru: 'VADEDEN_ONCE'
  }),
  entry({
    libraryKey: 'TAHSILAT_VADE_GUNU',
    displayName: 'Vade Günü Hatırlatma',
    shortDescription: 'Vade günü kalan tutar bilgilendirmesi.',
    suggestedUse: 'Otomatik “vade günü” hatırlatmaları',
    metaTemplateName: 'mk_tahsilat_vade_gunu_v1',
    bodyAppText:
      'Sayın {muvekkilAdi}, {dosyaBilgisi} kapsamındaki taksidinizin vade tarihi bugündür. Kalan tutar {kalanTutar} TL’dir. Bilginize sunarız. Bu mesaj {buroAdi} tarafından gönderilmiştir.',
    variables: ['muvekkilAdi', 'dosyaBilgisi', 'kalanTutar', 'buroAdi'],
    suggestedKuralTuru: 'VADE_GUNU'
  }),
  entry({
    libraryKey: 'TAHSILAT_GECIKMIS',
    displayName: 'Gecikmiş Ödeme Hatırlatma',
    shortDescription: 'Vadesi geçmiş taksit için bilgilendirme (tehdit yok).',
    suggestedUse: 'Otomatik “vade sonrası” hatırlatmaları',
    metaTemplateName: 'mk_tahsilat_gecikmis_v1',
    bodyAppText:
      'Sayın {muvekkilAdi}, {dosyaBilgisi} kapsamındaki {vadeTarihi} vadeli taksidiniz için {kalanTutar} TL kalan tutar bulunmaktadır. Ödeme {gecikmeGunu} gündür vadesini geçmiştir. Bilginize sunarız. Bu mesaj {buroAdi} tarafından gönderilmiştir.',
    variables: ['muvekkilAdi', 'dosyaBilgisi', 'vadeTarihi', 'kalanTutar', 'gecikmeGunu', 'buroAdi'],
    suggestedKuralTuru: 'VADE_SONRASI'
  }),
  entry({
    libraryKey: 'TAHSILAT_KISMI_ODEME',
    displayName: 'Kısmi Ödeme Sonrası Kalan Tutar',
    shortDescription: 'Kısmi ödeme sonrası kalan bakiye bilgilendirmesi.',
    suggestedUse: 'Manuel veya ileride kısmi ödeme tetikleri',
    metaTemplateName: 'mk_tahsilat_kismi_odeme_v1',
    bodyAppText:
      'Sayın {muvekkilAdi}, ödemeniz alınmıştır. {dosyaBilgisi} kapsamındaki taksidinizden kalan tutar {kalanTutar} TL’dir. Bilginize sunarız. Bu mesaj {buroAdi} tarafından gönderilmiştir.',
    variables: ['muvekkilAdi', 'dosyaBilgisi', 'kalanTutar', 'buroAdi'],
    suggestedKuralTuru: null
  }),
  entry({
    libraryKey: 'TAHSILAT_GENEL_HATIRLATMA',
    displayName: 'Genel Taksit Hatırlatma',
    shortDescription: 'Genel taksit ve vade bilgilendirmesi.',
    suggestedUse: 'Manuel hatırlatma veya esnek otomasyon',
    metaTemplateName: 'mk_tahsilat_genel_hatirlatma_v1',
    bodyAppText:
      'Sayın {muvekkilAdi}, {dosyaBilgisi} kapsamındaki taksidinizden {kalanTutar} TL kalan tutar bulunmaktadır. Vade tarihi {vadeTarihi}’dir. Bilginize sunarız. Bu mesaj {buroAdi} tarafından gönderilmiştir.',
    variables: ['muvekkilAdi', 'dosyaBilgisi', 'kalanTutar', 'vadeTarihi', 'buroAdi'],
    suggestedKuralTuru: null
  }),
  entry({
    libraryKey: 'TAHSILAT_ODEME_ALINDI',
    displayName: 'Ödeme Alındı Bilgilendirmesi',
    shortDescription: 'Alınan ödeme ve kalan tutar bilgilendirmesi.',
    suggestedUse: 'Ödeme alındı bildirimleri',
    metaTemplateName: 'mk_tahsilat_odeme_alindi_v1',
    bodyAppText:
      'Sayın {muvekkilAdi}, {odenenTutar} TL tutarındaki ödemeniz alınmıştır. {dosyaBilgisi} için kalan tutar {kalanTutar} TL’dir. Bilginize sunarız. Bu mesaj {buroAdi} tarafından gönderilmiştir.',
    variables: ['muvekkilAdi', 'odenenTutar', 'dosyaBilgisi', 'kalanTutar', 'buroAdi'],
    suggestedKuralTuru: null
  })
]

const tl = (key: TahsilatTemplateFamilyKey): TemplateLibraryEntry =>
  TL_TAHSILAT.find((e) => e.libraryKey === key)!

/** Değişken adları ve sırası TL sürümüyle aynıdır; yalnız tutarın para birimi ifadesi değişir. */
const DOVIZ_METINLERI: Record<TahsilatTemplateFamilyKey, (adi: string) => string> = {
  TAHSILAT_VADE_ONCESI: (adi) =>
    `Sayın {muvekkilAdi}, {dosyaBilgisi} kapsamındaki {vadeTarihi} vadeli taksidinizden {kalanTutar} (${adi}) kalan tutar bulunmaktadır. Bilginize sunarız. Bu mesaj {buroAdi} tarafından gönderilmiştir.`,
  TAHSILAT_VADE_GUNU: (adi) =>
    `Sayın {muvekkilAdi}, {dosyaBilgisi} kapsamındaki taksidinizin vade tarihi bugündür. Kalan tutar: {kalanTutar} (${adi}). Bilginize sunarız. Bu mesaj {buroAdi} tarafından gönderilmiştir.`,
  TAHSILAT_GECIKMIS: (adi) =>
    `Sayın {muvekkilAdi}, {dosyaBilgisi} kapsamındaki {vadeTarihi} vadeli taksidiniz için {kalanTutar} (${adi}) kalan tutar bulunmaktadır. Ödeme {gecikmeGunu} gündür vadesini geçmiştir. Bilginize sunarız. Bu mesaj {buroAdi} tarafından gönderilmiştir.`,
  TAHSILAT_KISMI_ODEME: (adi) =>
    `Sayın {muvekkilAdi}, ödemeniz alınmıştır. {dosyaBilgisi} kapsamındaki taksidinizden kalan tutar: {kalanTutar} (${adi}). Bilginize sunarız. Bu mesaj {buroAdi} tarafından gönderilmiştir.`,
  TAHSILAT_GENEL_HATIRLATMA: (adi) =>
    `Sayın {muvekkilAdi}, {dosyaBilgisi} kapsamındaki taksidinizden {kalanTutar} (${adi}) kalan tutar bulunmaktadır. Vade tarihi {vadeTarihi}’dir. Bilginize sunarız. Bu mesaj {buroAdi} tarafından gönderilmiştir.`,
  TAHSILAT_ODEME_ALINDI: (adi) =>
    `Sayın {muvekkilAdi}, {odenenTutar} (${adi}) tutarındaki ödemeniz alınmıştır. {dosyaBilgisi} için kalan tutar: {kalanTutar} (${adi}). Bilginize sunarız. Bu mesaj {buroAdi} tarafından gönderilmiştir.`
}

const DOVIZ_TAHSILAT: readonly TemplateLibraryEntry[] = (['USD', 'EUR'] as const).flatMap((pb) =>
  (Object.keys(DOVIZ_METINLERI) as TahsilatTemplateFamilyKey[]).map((key) =>
    dovizKopyasi(tl(key), pb, DOVIZ_METINLERI[key](DOVIZ_ADI[pb]))
  )
)

export const TEMPLATE_LIBRARY: readonly TemplateLibraryEntry[] = [
  ...TL_TAHSILAT,
  ...DOVIZ_TAHSILAT,
  entry({
    libraryKey: 'RANDEVU_HATIRLATMA',
    displayName: 'Randevu Hatırlatma',
    shortDescription: 'Planlanan randevu için bilgilendirme.',
    suggestedUse: 'Randevu otomatik hatırlatmaları',
    metaTemplateName: 'mk_randevu_hatirlatma_v1',
    bodyAppText:
      'Sayın {muvekkilAdi}, {randevuTarihi} tarihinde saat {randevuSaati} için planlanan randevunuzu hatırlatmak isteriz. Bu mesaj {buroAdi} tarafından gönderilmiştir.',
    variables: ['muvekkilAdi', 'randevuTarihi', 'randevuSaati', 'buroAdi'],
    suggestedKuralTuru: null,
    templateGroup: 'RANDEVU'
  })
] as const

export function getLibraryEntry(libraryKey: string): TemplateLibraryEntry | undefined {
  return TEMPLATE_LIBRARY.find((e) => e.libraryKey === libraryKey)
}

export function getLibraryEntryByMetaName(metaName: string): TemplateLibraryEntry | undefined {
  return TEMPLATE_LIBRARY.find((e) => e.metaTemplateName === metaName)
}

export function suggestedLibraryKeyForKural(
  kuralTuru: BildirimKuralTuru
): TemplateLibraryKey | null {
  const hit = TEMPLATE_LIBRARY.find((e) => e.suggestedKuralTuru === kuralTuru && e.paraBirimi === 'TRY')
  return hit?.libraryKey ?? null
}

/** Aynı ailenin istenen para birimli sürümü (ör. TAHSILAT_VADE_GUNU + USD → TAHSILAT_VADE_GUNU_USD). */
export function getLibraryCurrencyVariant(
  base: TemplateLibraryEntry,
  paraBirimi: MesajParaBirimi
): TemplateLibraryEntry | undefined {
  return TEMPLATE_LIBRARY.find((e) => e.familyKey === base.familyKey && e.paraBirimi === paraBirimi)
}

/** Kullanıcı dostu Meta durum etiketi (teknik enum gösterme). */
export function libraryStatusLabel(statusNormalized: string | null | undefined): {
  code: string
  label: string
} {
  if (!statusNormalized) return { code: 'NOT_CREATED', label: 'Henüz gönderilmedi' }
  const s = statusNormalized.toUpperCase()
  if (s === 'GONDERILIYOR' || s === 'SUBMITTING') {
    return { code: 'SUBMITTING', label: 'Meta’ya gönderiliyor' }
  }
  if (s === 'BEKLIYOR' || s === 'PENDING' || s === 'IN_APPEAL') {
    return { code: 'PENDING', label: 'İnceleniyor' }
  }
  if (s === 'ONAYLANDI' || s === 'APPROVED') {
    return { code: 'APPROVED', label: 'Onaylandı' }
  }
  if (s === 'REDDEDILDI' || s === 'REJECTED') {
    return { code: 'REJECTED', label: 'Reddedildi' }
  }
  if (s === 'DURAKLATILDI' || s === 'PAUSED') {
    return { code: 'PAUSED', label: 'Duraklatıldı' }
  }
  if (s === 'DEVRE_DISI' || s === 'DISABLED' || s === 'DELETED') {
    return { code: 'DISABLED', label: 'Devre dışı' }
  }
  return { code: 'UNKNOWN', label: 'İnceleniyor' }
}
