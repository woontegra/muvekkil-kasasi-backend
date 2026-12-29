/**
 * Kasa Asistanı — kişisel veri maskeleme.
 * Yapay zekâya giden her metin buradan geçer: kayıtlı müvekkil adları, telefon, TC kimlik no, IBAN, e-posta,
 * adres, dosya no ve dosya konusu gerçek değer yerine geçici kodla ([MUVEKKIL_1] gibi) gönderilir.
 * Kod–gerçek değer eşlemesi yalnız bu istek süresince sunucu belleğinde durur; dışarı verilmez, saklanmaz.
 */

export type MaskeMuvekkil = { id: string; adlar: (string | null | undefined)[]; gorunen: string; telefonlar: (string | null | undefined)[] }
export type MaskeDosya = { id: string; konu: string; dosyaNo: string | null }

type Tur = 'MUVEKKIL' | 'DOSYA' | 'TAKSIT' | 'ODEME' | 'KISI' | 'DOSYANO' | 'TEL' | 'TC' | 'IBAN' | 'EPOSTA' | 'ADRES' | 'NO'
type Kayit = { tur: Tur; id?: string; goster: string }

export type MaskeSonuc =
  | { durum: 'TAMAM'; metin: string }
  | { durum: 'BELIRSIZ'; yazilan: string; adaylar: string[] }
  | { durum: 'TANINMADI'; yazilan: string }

const KOD = /\[?\b(MUVEKKIL|DOSYA|TAKSIT|ODEME|KISI|DOSYANO|TEL|TC|IBAN|EPOSTA|ADRES|NO)_(\d+)\b\]?/g

export function sade(s: string): string {
  return s
    .toLocaleLowerCase('tr-TR')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ı/g, 'i')
}

const kume = (s: string): Set<string> => new Set(sade(s).split(/\s+/).filter(Boolean))

/** Şirket türü / sektör sözcükleri: tek başına bir müvekkili göstermez. */
const SIRKET = kume(
  'ltd sti as a s san tic ve limited sirketi sirket anonim ticaret sanayi insaat lojistik gida tekstil otomotiv turizm yapi enerji nakliyat hizmetleri hizmet pazarlama danismanlik muhendislik mimarlik teknoloji bilisim yazilim grup holding ithalat ihracat medya saglik egitim emlak gayrimenkul mobilya makina makine elektrik elektronik tarim hayvancilik kooperatifi yonetimi sitesi apartmani dernegi vakfi firma firmasi'
)

/** Ünvanın sonundaki şirket türü: adla birlikte kapatılır, eşleşmede aranmaz. */
const SIRKET_TURU = /^(?:ltd|sti|as|a|s|san|tic|ve|limited|sirketi|anonim|ticaret|sanayi)$/

/** Asistan komutlarında geçen sıradan sözcükler: ad sayılmaz. */
const SOZLUK = kume(
  'muvekkil dosya masraf avans tahsilat taksit vekalet ucret ucreti makbuz smm randevu dava icra danismanlik borc bakiye kalan odeme odendi odedi tutar tarih vade ekle ac gir kaydet yap sil bul goster soyle listele hesap kasa ofis buro market mutfak kirtasiye kira elektrik su dogalgaz internet telefon yemek yol yakit benzin taksi kargo posta tebligat harc bilirkisi kesif gider gelir fatura fis dekont belge yeni eski bir iki uc dort bes alti yedi sekiz dokuz on yirmi otuz kirk elli altmis yetmis seksen doksan yuz bin milyon tl lira kurus dolar euro usd eur bugun yarin dun sabah aksam ogle saat gun hafta ay yil ocak subat mart nisan mayis haziran temmuz agustos eylul ekim kasim aralik pazartesi sali carsamba persembe cuma cumartesi pazar nakit banka kart kredi karti havale eft bey hanim icin ile adina olan olarak bana ne kadar var yok mi mu ve veya da de bu su o ilk son ikinci ucuncu evet hayir tamam lutfen toplam aylik esit mahkeme mahkemesi asliye hukuk ceza is aile sulh tuketici fikri sinai idare vergi agir ticaret icra dairesi mudurlugu adliye adliyesi baro barosu istinaf yargitay danistay noter noterligi genel cari diger kidem ihbar tazminat tazminati alacak alacagi bosanma nafaka velayet miras ortaklik tapu tahliye itiraz iptal takip takibi ihtiyati haciz fazla mesai yillik izin trafik kaza kazasi maddi manevi sozlesme isim uyarlama tespit tespiti'
)

const ILLER = kume(
  'adana adiyaman afyon afyonkarahisar agri aksaray amasya ankara antalya ardahan artvin aydin balikesir bartin batman bayburt bilecik bingol bitlis bolu burdur bursa canakkale cankiri corum denizli diyarbakir duzce edirne elazig erzincan erzurum eskisehir gaziantep giresun gumushane hakkari hatay igdir isparta istanbul izmir kahramanmaras karabuk karaman kars kastamonu kayseri kilis kirikkale kirklareli kirsehir kocaeli konya kutahya malatya manisa mardin mersin mugla mus nevsehir nigde ordu osmaniye rize sakarya samsun sanliurfa siirt sinop sirnak sivas tekirdag tokat trabzon tunceli usak van yalova yozgat zonguldak datca marmaris bodrum fethiye anadolu bakirkoy kadikoy cankaya turkiye'
)

/** Sık kullanılan ön adlar (aynı zamanda sıradan sözcük olanlar hariç): kayıtlı olmayan kişileri yakalamak için. */
const ON_ADLAR = kume(
  'ahmet mehmet mustafa ali huseyin hasan ibrahim ismail osman yusuf murat omer ramazan halil suleyman abdullah mahmut recep salih fatih kadir emre hakan adem kemal yasar bekir musa metin orhan serkan burak furkan gokhan cemal enes yunus ilhan sinan selim ayhan ugur ercan erkan erdal ferhat levent tolga volkan onur okan oguz oguzhan cengiz cem cihan engin ersin ertugrul faruk fikret hamza haydar ilker ilyas kenan koray mesut mert muhammed muhammet muharrem mucahit nihat nuri necati necmettin nurettin ridvan riza sabri sadik sami sedat selcuk semih serdar serhat sezgin sukru taner tarik tayfun turgut tuncay veli veysel vedat yakup yavuz zafer zeki ziya fatma ayse emine hatice zeynep elif meryem serife zehra sultan hanife merve havva zeliha esra ozlem yasemin hulya sevim rukiye busra kubra gulsen gulay aysel songul filiz hacer melek nurcan sibel leyla nuray pinar tugba betul rabia sevgi tulay dilek semra ebru aynur hilal nesrin nurten sevda derya selma asli aysun aylin berna burcu canan ceren cigdem demet didem duygu ece eda ezgi feride figen funda gamze gonul gizem gulcan hande irem kader lale meltem mine muge nalan necla nermin nese nihal nilgun nilufer nur oya perihan saniye seda selin serap sevil sevinc sinem suna sule tuba ulku vildan zuhal'
)

const EK = /^(?:n?in|n?un|y?i|y?u|y?a|y?e|n[ae]|da|de|ta|te|dan|den|tan|ten|ndan|nden|yla|yle|la|le|lar|ler|lari|leri|larin|lerin|gil|gile|gilin|dir|tir)$/

/** Sıradan sözcüğün ekli hâli: "masraflarını", "dosyasına", "tahsilatı". */
const COK_EK = /^(?:lar|ler|s?i|s?u|y?a|y?e|n?in|n?un|n|nda|nde|ndan|nden|da|de|dan|den|ta|te|tan|ten|na|ne|ni|nu|yi|yu|si|su|im|um|m|la|le|yla|yle|ki|li|lu|lik|luk)+$/

type Parca = { ham: string; s: string; bas: number; son: number }

function parcala(metin: string): Parca[] {
  const out: Parca[] = []
  for (const m of metin.matchAll(/[\p{L}\p{M}\d]+/gu)) out.push({ ham: m[0], s: sade(m[0]), bas: m.index!, son: m.index! + m[0].length })
  return out
}

const esit = (yazilan: string, ad: string): boolean =>
  yazilan === ad || (ad.length >= 3 && yazilan.startsWith(ad) && EK.test(yazilan.slice(ad.length)))

const rakam = (s: string): string => s.replace(/\D/g, '')
const telSon10 = (s: string): string => rakam(s).slice(-10)
const siradan = (s: string): boolean =>
  /^\d+$/.test(s) || SOZLUK.has(s) || ILLER.has(s) || SIRKET.has(s) || [...SOZLUK].some((k) => k.length >= 4 && s.length > k.length && s.startsWith(k) && COK_EK.test(s.slice(k.length)))

export class Maske {
  private kodlar = new Map<string, Kayit>()
  private ters = new Map<string, string>()
  private sayac = new Map<Tur, number>()
  private adlar: { id: string; parcalar: string[] }[] = []
  private konular: { d: MaskeDosya; parcalar: string[] }[] = []
  private muvekkiller = new Map<string, MaskeMuvekkil>()
  private dosyalar = new Map<string, MaskeDosya>()

  constructor(muvekkiller: MaskeMuvekkil[], dosyalar: MaskeDosya[]) {
    for (const m of muvekkiller) {
      this.muvekkiller.set(m.id, m)
      const gorulen = new Set<string>()
      for (const ad of m.adlar) {
        const p = parcala(ad ?? '').map((x) => x.s)
        while (p.length > 1 && SIRKET_TURU.test(p[p.length - 1]!)) p.pop()
        const k = p.join(' ')
        if (!k || gorulen.has(k)) continue
        gorulen.add(k)
        this.adlar.push({ id: m.id, parcalar: p })
      }
    }
    this.adlar.sort((a, b) => b.parcalar.length - a.parcalar.length)
    for (const d of dosyalar) {
      this.dosyalar.set(d.id, d)
      const p = parcala(d.konu).map((x) => x.s)
      if (p.length && !p.every(siradan)) this.konular.push({ d, parcalar: p })
    }
    this.konular.sort((a, b) => b.parcalar.length - a.parcalar.length)
  }

  private kod(tur: Tur, anahtar: string, goster: string, id?: string): string {
    const k = `${tur}:${anahtar}`
    const var_ = this.ters.get(k)
    if (var_) return `[${var_}]`
    const n = (this.sayac.get(tur) ?? 0) + 1
    this.sayac.set(tur, n)
    const ad = `${tur}_${n}`
    this.ters.set(k, ad)
    this.kodlar.set(ad, { tur, id, goster })
    return `[${ad}]`
  }

  muvekkilKodu(id: string): string {
    return this.kod('MUVEKKIL', id, this.muvekkiller.get(id)?.gorunen ?? 'Müvekkil', id)
  }
  dosyaKodu(d: MaskeDosya): string {
    return this.kod('DOSYA', d.id, d.dosyaNo ? `${d.konu} (${d.dosyaNo})` : d.konu, d.id)
  }
  taksitKodu(id: string, no: number): string {
    return this.kod('TAKSIT', id, `${no}. taksit`, id)
  }
  odemeKodu(id: string): string {
    return this.kod('ODEME', id, 'ödeme', id)
  }

  /** Konudan yalnız genel hukuk sözcükleri ("kıdem alacağı"); kişi/şirket adı olabilecek hiçbir sözcük verilmez. */
  konuOzeti(konu: string): string {
    return parcala(konu)
      .filter((p) => SOZLUK.has(p.s) && !/^\d+$/.test(p.s))
      .map((p) => p.s)
      .join(' ')
  }

  /** Koddan gerçek kayıt id'si. Tanınmayan veya yanlış türde kod için boş döner. */
  idCoz(tur: 'MUVEKKIL' | 'DOSYA' | 'TAKSIT' | 'ODEME', v: unknown): string {
    const k = this.kodlar.get(String(v ?? '').replace(/[[\]\s]/g, ''))
    return k?.tur === tur ? (k.id ?? '') : ''
  }

  /** Yapay zekâdan dönen metindeki kodları ekranda gösterilecek gerçek değerlere çevirir. */
  ac(metin: string): string {
    return metin.replace(KOD, (_t, tur: string, n: string) => this.kodlar.get(`${tur}_${n}`)?.goster ?? '…')
  }

  /** Kullanıcının son mesajı: belirsiz veya tanınmayan müvekkil varsa gönderilmez. */
  mesaj(metin: string): MaskeSonuc {
    return this.isle(metin, true)
  }

  /** Geçmiş mesajlar, hata metinleri, kalem adları: durdurmaz; emin olunmayan adı da kapatır. */
  gevsek(metin: string): string {
    const r = this.isle(metin, false)
    return r.durum === 'TAMAM' ? r.metin : ''
  }

  private isle(ham: string, siki: boolean): MaskeSonuc {
    // Dışarıdan yazılmış sahte kodlar gerçek koda karışmasın.
    let m = ham.normalize('NFC').replace(KOD, '(kod)')
    const telIdleri = new Set<string>()
    m = m
      .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, (x) => this.kod('EPOSTA', x.toLowerCase(), x))
      .replace(/\bTR\s*\d{2}(?:\s*\d){20,22}\b/gi, (x) => this.kod('IBAN', rakam(x), x))
      .replace(/(?<![\d.,/])(?:\+?90[\s-]*|0[\s-]*)?\(?5\d{2}\)?[\s-]*\d{3}[\s-]*\d{2}[\s-]*\d{2}(?![\d/])/g, (x) => this.telefon(x, telIdleri))
      .replace(/(?<![\d.,/])(?:\+?90[\s-]*|0[\s-]*)\(?[234]\d{2}\)?[\s-]*\d{3}[\s-]*\d{2}[\s-]*\d{2}(?![\d/])/g, (x) => this.telefon(x, telIdleri))
      .replace(/(?<![\d_])[1-9]\d{10}(?!\d)/g, (x) => this.kod('TC', x, x))
      .replace(/(?<![\d_])\d{8,}(?!\d)/g, (x) => this.kod('NO', x, x))
      .replace(/(?<![\d/.])(?:19|20)\d{2}\s*\/\s*\d{1,7}(?![\d/])/g, (x) => this.dosyaNo(x))
      .replace(
        /(?:[\p{L}\d.]+\s+){1,3}(?:mahallesi|mah\.?|caddesi|cad\.|sokağı|sokak|sok\.|bulvarı|bulv\.)(?=[\s,./]|$)(?:[\s,./]*(?:(?:[\p{L}\d.]+\s+){1,3}(?:caddesi|cad\.|sokağı|sokak|sok\.|bulvarı|bulv\.)|(?:no|daire|d|kat|k|iç kapı no|kapı no)\s*[:.]?\s*\d+[\p{L}]?(?:\/\d+)?))*/giu,
        (x) => (/MUVEKKIL_|DOSYA_/.test(x) ? x : this.kod('ADRES', sade(x), x))
      )

    const p = parcala(m)
    const dolu = new Array<boolean>(p.length).fill(false)
    const yerler: { bas: number; son: number; kod: string }[] = []
    // Kodların kendi parçaları ada karışmasın.
    for (const k of m.matchAll(KOD)) p.forEach((x, i) => { if (x.bas >= k.index! && x.son <= k.index! + k[0].length) dolu[i] = true })
    const yaz = (i: number, j: number, kod: string): void => {
      const son = p[j]!
      // "Yılmazın" gibi kesmesiz ek alan sözcük tümüyle kapatılır.
      yerler.push({ bas: p[i]!.bas, son: son.son, kod })
      for (let k = i; k <= j; k++) dolu[k] = true
    }

    // 1) Dosya konusu birebir geçiyorsa (asistanın önceki cevaplarında olur)
    for (const { d, parcalar } of this.konular) {
      for (let i = 0; i + parcalar.length <= p.length; i++) {
        if (parcalar.every((x, k) => !dolu[i + k] && p[i + k]!.s === x)) {
          const ayni = this.konular.filter((z) => z.parcalar.join(' ') === parcalar.join(' '))
          yaz(i, i + parcalar.length - 1, ayni.length === 1 ? this.dosyaKodu(d) : this.kod('KISI', parcalar.join(' '), d.konu))
        }
      }
    }

    // 2) Tam ad
    for (let i = 0; i < p.length; i++) {
      if (dolu[i]) continue
      let boy = 0
      const idler = new Set<string>()
      for (const a of this.adlar) {
        const n = a.parcalar.length
        if (n < boy || i + n > p.length || (n === 1 && siradan(p[i]!.s))) continue
        if (!a.parcalar.every((x, k) => !dolu[i + k] && (k === n - 1 ? esit(p[i + k]!.s, x) : p[i + k]!.s === x))) continue
        boy = n
        idler.add(a.id)
      }
      if (!boy) continue
      let j = i + boy - 1
      while (j + 1 < p.length && !dolu[j + 1] && SIRKET_TURU.test(p[j + 1]!.s)) j++
      const r = this.sec(idler, m, telIdleri, siki, m.slice(p[i]!.bas, p[j]!.son))
      if (typeof r !== 'string') return r
      yaz(i, j, r)
    }

    // 3) Yalnız ad, yalnız soyad veya şirket adının bir parçası
    for (let i = 0; i < p.length; i++) {
      if (dolu[i]) continue
      let idler = this.parcaIdleri(p[i]!.s)
      if (!idler.size) continue
      let j = i
      while (j + 1 < p.length && !dolu[j + 1]) {
        const sonraki = this.parcaIdleri(p[j + 1]!.s)
        const kesisim = new Set([...idler].filter((x) => sonraki.has(x)))
        if (!kesisim.size) break
        idler = kesisim
        j++
      }
      // "Ahmet Kara" yazılmış ama kayıtlı olan "Ahmet Yılmaz": yanındaki tanınmayan soyad başka birini gösterir.
      const yan = p[j + 1]
      const yanAd = yan && !dolu[j + 1] && /^\s$/.test(m.slice(p[j]!.son, yan.bas)) && /^\p{Lu}/u.test(yan.ham) && !siradan(yan.s)
      if (yanAd && /^\p{Lu}/u.test(p[i]!.ham)) {
        const yazilan = m.slice(p[i]!.bas, yan.son)
        if (siki && this.muvekkilBaglami(p, j + 1, m)) return { durum: 'TANINMADI', yazilan }
        yaz(i, j + 1, this.kod('KISI', sade(yazilan), yazilan))
        continue
      }
      const r = this.sec(idler, m, telIdleri, siki, m.slice(p[i]!.bas, p[j]!.son))
      if (typeof r !== 'string') return r
      yaz(i, j, r)
    }

    // 4) Kayıtlı olmayan kişi adları
    for (let i = 0; i < p.length; i++) {
      if (dolu[i] || siradan(p[i]!.s)) continue
      const x = p[i]!
      const onAd = [...ON_ADLAR].some((a) => esit(x.s, a))
      const sonra = m.slice(x.son, x.son + 5)
      const kesmeli = /^['’](?:n?[ıiuü]n|y?[ae]|y?[ıiuü])(?![\p{L}])/u.test(sonra) && !/^\p{Lu}{2,}$/u.test(x.ham)
      if (!onAd && !kesmeli) continue
      let i0 = i
      let j = i
      if (onAd) {
        while (j + 1 < p.length && j - i < 2 && !dolu[j + 1] && !siradan(p[j + 1]!.s) && /^\s$/.test(m.slice(p[j]!.son, p[j + 1]!.bas)) && (/^\p{Lu}/u.test(p[j + 1]!.ham) || /^\p{Ll}/u.test(x.ham))) j++
      } else {
        while (i0 > 0 && i - i0 < 2 && !dolu[i0 - 1] && !siradan(p[i0 - 1]!.s) && /^\s$/.test(m.slice(p[i0 - 1]!.son, p[i0]!.bas))) i0--
      }
      const yazilan = m.slice(p[i0]!.bas, p[j]!.son)
      if (siki && this.muvekkilBaglami(p, j, m)) return { durum: 'TANINMADI', yazilan }
      yaz(i0, j, this.kod('KISI', sade(yazilan), yazilan))
    }

    yerler.sort((a, b) => b.bas - a.bas)
    for (const y of yerler) m = m.slice(0, y.bas) + y.kod + m.slice(y.son)
    return { durum: 'TAMAM', metin: m }
  }

  /** Adın hemen ardından dosya / müvekkil / adına geliyorsa komut o kişiye bağlanacaktır. */
  private muvekkilBaglami(p: Parca[], j: number, m: string): boolean {
    let k = j + 1
    if (p[k] && /^['’]$/.test(m.slice(p[j]!.son, p[k]!.bas))) k++
    return p.slice(k, k + 3).some((x) => /^(dosya|muvekkil|adina|vekalet|borc|taksit|avans|tahsilat|bakiye|hesab)/.test(x.s))
  }

  private parcaIdleri(s: string): Set<string> {
    const out = new Set<string>()
    if (s.length < 3 || siradan(s)) return out
    for (const a of this.adlar) if (a.parcalar.some((x) => x.length >= 3 && !siradan(x) && esit(s, x))) out.add(a.id)
    return out
  }

  private sec(idler: Set<string>, m: string, telIdleri: Set<string>, siki: boolean, yazilan: string): string | MaskeSonuc {
    let aday = [...idler]
    if (aday.length > 1) {
      const tel = aday.filter((x) => telIdleri.has(x))
      const son4 = aday.filter((x) => this.muvekkiller.get(x)!.telefonlar.some((t) => t && m.includes(`(${rakam(t).slice(-4)})`)))
      if (tel.length === 1) aday = tel
      else if (son4.length === 1) aday = son4
    }
    if (aday.length === 1) return this.muvekkilKodu(aday[0]!)
    if (!siki) return this.kod('KISI', sade(yazilan), yazilan)
    return {
      durum: 'BELIRSIZ',
      yazilan,
      adaylar: aday.slice(0, 8).map((x) => {
        const k = this.muvekkiller.get(x)!
        const t = k.telefonlar.find((y) => y && rakam(y).length >= 4)
        return t ? `${k.gorunen} (${rakam(t).slice(-4)})` : k.gorunen
      })
    }
  }

  private telefon(x: string, idler: Set<string>): string {
    const t = telSon10(x)
    const sahip = [...this.muvekkiller.values()].filter((k) => k.telefonlar.some((y) => y && telSon10(y) === t))
    for (const s of sahip) idler.add(s.id)
    return this.kod('TEL', t, x.trim())
  }

  private dosyaNo(x: string): string {
    const no = x.replace(/\s+/g, '')
    const d = [...this.dosyalar.values()].filter((y) => (y.dosyaNo ?? '').replace(/\s+/g, '').match(/(?:19|20)\d{2}\/\d+/)?.[0] === no)
    return d.length === 1 ? this.dosyaKodu(d[0]!) : this.kod('DOSYANO', no, no)
  }
}

/**
 * "X diye müvekkil oluştur", "yeni müvekkil: X" gibi istekler. Ad henüz kayıtlı olmadığı için maskelenemez;
 * bu komutlar yapay zekâya hiç gönderilmez, kullanıcı Müvekkiller ekranına yönlendirilir.
 */
export function yeniMuvekkilIstegiMi(metin: string): boolean {
  const s = metin
    .toLocaleLowerCase('tr-TR')
    .replace(/[üûıîşçöğâ]/g, (h) => ({ ü: 'u', û: 'u', ı: 'i', î: 'i', ş: 's', ç: 'c', ö: 'o', ğ: 'g', â: 'a' })[h] ?? h)
    .replace(/[^a-z0-9]+/g, ' ')
  const kisi = '(?:muvekkil|musteri)[a-z]*'
  const eylem = '(?:ekle|olustur|kaydet|kayd|yarat|tanimla|yap\\b|(?:ac|gir)(?:in|ar|er|alim|elim|sana|sene|ar misin|er misin)?\\b)'
  return new RegExp(`\\byeni (?:bir )?${kisi}|\\b${kisi} (?:olarak |listesine |listeme |kaydi )?${eylem}|\\b(?:olustur|yarat|tanimla)[a-z]* (?:bir )?${kisi}|\\b(?:ekle|kaydet)[a-z]* bir ${kisi}`).test(s)
}
