/**
 * Tahsilat bildirim mesajlarında taksit para birimi.
 * Para birimi yalnızca veri kaynağından (VekaletTaksiti.paraBirimi) gelir; bilinmiyorsa TL varsayılmaz.
 */
export type MesajParaBirimi = 'TRY' | 'USD' | 'EUR'

export const PARA_BIRIMI_SABLON_UYUMSUZ = 'PARA_BIRIMI_SABLON_UYUMSUZ'
export const PARA_BIRIMI_BILINMIYOR = 'PARA_BIRIMI_BILINMIYOR'
/** Taksitin para birimine uygun onaylı Meta şablonu yok (ör. USD şablonu henüz onaylanmadı). */
export const PARA_BIRIMI_SABLON_YOK = 'PARA_BIRIMI_SABLON_YOK'

export const DESTEKLENEN_PARA_BIRIMLERI: readonly MesajParaBirimi[] = ['TRY', 'USD', 'EUR']

const PARA_BIRIMI_ETIKET: Record<MesajParaBirimi, string> = {
  TRY: 'TL',
  USD: 'USD',
  EUR: 'EUR'
}

export function paraBirimiEtiketi(pb: MesajParaBirimi): string {
  return PARA_BIRIMI_ETIKET[pb]
}

const HARF = 'A-Za-zÇĞİÖŞÜçğıöşü'
const TUTAR_DEGISKENI = String.raw`\{(?:kalanTutar|taksitTutari|odenenTutar)\}`

/** Tutar değişkeninin hemen ardından (boşluk / açılan parantez sonrası) gelen sabit para birimi ifadeleri. */
const SONEK_IFADELERI: Record<MesajParaBirimi, string> = {
  TRY: String.raw`₺|(?:TL|TRY)(?![${HARF}])|Türk\s+Lira`,
  USD: String.raw`\$|USD(?![${HARF}])|(?:ABD\s+)?Dolar`,
  EUR: String.raw`€|EUR(?![${HARF}])|Euro|Avro`
}

/** Tutar değişkeninin hemen önündeki sabit sembol / kod (ör. "$ {kalanTutar}", "TL {kalanTutar}"). */
const ONEK_IFADELERI: Record<MesajParaBirimi, string> = {
  TRY: String.raw`₺|(?<![${HARF}])(?:TL|TRY)`,
  USD: String.raw`\$|(?<![${HARF}])USD`,
  EUR: String.raw`€|(?<![${HARF}])EUR`
}

const SABIT_IFADE_RE: Record<MesajParaBirimi, RegExp> = Object.fromEntries(
  DESTEKLENEN_PARA_BIRIMLERI.map((pb) => [
    pb,
    new RegExp(
      String.raw`${TUTAR_DEGISKENI}\s*\(?\s*(?:${SONEK_IFADELERI[pb]})|(?:${ONEK_IFADELERI[pb]})\s*${TUTAR_DEGISKENI}`,
      'i'
    )
  ])
) as Record<MesajParaBirimi, RegExp>

export function resolveMesajParaBirimi(raw: unknown): MesajParaBirimi | null {
  return typeof raw === 'string' && (DESTEKLENEN_PARA_BIRIMLERI as readonly string[]).includes(raw)
    ? (raw as MesajParaBirimi)
    : null
}

/**
 * TRY çıktısı mevcut onaylı TL şablonlarıyla aynıdır (yalnız sayı; "TL" şablon metnindedir).
 * USD/EUR Türkçe biçim ve sembolle yazılır: "$1.250,50", "€1.250,50".
 */
export function fmtMesajTutar(n: number, pb: MesajParaBirimi): string {
  const yuvarlanmis = Math.round(n * 100) / 100
  if (pb === 'TRY') return yuvarlanmis.toFixed(2)
  return new Intl.NumberFormat('tr-TR', {
    style: 'currency',
    currency: pb,
    currencyDisplay: 'symbol',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  }).format(yuvarlanmis)
}

/** Şablon metninde tutar değişkenine bitişik yazılmış sabit para birimleri (yoksa şablon para biriminden bağımsızdır). */
export function sablonSabitParaBirimleri(sablonMetni: string): MesajParaBirimi[] {
  return DESTEKLENEN_PARA_BIRIMLERI.filter((pb) => SABIT_IFADE_RE[pb].test(sablonMetni))
}

/** Şablonun hangi taksit para birimlerinde yanlış tutar yazmadan kullanılabileceği. */
export function sablonUyumluParaBirimleri(sablonMetni: string): MesajParaBirimi[] {
  const sabit = sablonSabitParaBirimleri(sablonMetni)
  if (sabit.length === 0) return [...DESTEKLENEN_PARA_BIRIMLERI]
  return sabit.length === 1 ? sabit : []
}

export function mesajParaBirimiHatasi(
  sablonMetni: string,
  rawParaBirimi: unknown
): { kod: string; mesaj: string } | null {
  const pb = resolveMesajParaBirimi(rawParaBirimi)
  if (!pb) {
    return {
      kod: PARA_BIRIMI_BILINMIYOR,
      mesaj: 'Taksitin para birimi belirlenemedi; yanlış tutar göndermemek için mesaj hazırlanmadı.'
    }
  }
  const yabanci = sablonSabitParaBirimleri(sablonMetni).filter((s) => s !== pb)
  if (yabanci.length > 0) {
    return {
      kod: PARA_BIRIMI_SABLON_UYUMSUZ,
      mesaj: `Şablon tutarı ${yabanci.map(paraBirimiEtiketi).join('/')} olarak yazıyor; ${pb} taksit için bu şablonla mesaj gönderilemez.`
    }
  }
  return null
}
