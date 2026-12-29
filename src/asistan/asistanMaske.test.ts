import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Maske, yeniMuvekkilIstegiMi, type MaskeMuvekkil } from './asistanMaske.js'

const m = (id: string, ad: string, tel = '', diger: string[] = []): MaskeMuvekkil => ({ id, gorunen: ad, adlar: [ad, ...diger], telefonlar: [tel] })
const yeni = () =>
  new Maske(
    [
      m('1', 'Ahmet Yılmaz', '0532 111 22 33'),
      m('2', 'Ayşe Demir', '0533 444 55 66'),
      m('3', 'Ayşe Kaya', '0533 777 88 99'),
      m('4', 'Yıldız Lojistik Ltd. Şti.', '0212 555 44 33', ['Kemal Öztürk']),
      m('5', 'Veli Çınar', '0535 000 11 22'),
      m('6', 'Veli Çınar', '0535 000 33 44'),
      m('7', 'Şükrü Yenilmez')
    ],
    [
      { id: 'd1', konu: 'Ahmet Yılmaz - Zübeyir Kandaz kıdem alacağı', dosyaNo: '2026/412 E.' },
      { id: 'd2', konu: 'İcra takibi', dosyaNo: '2026/99' }
    ]
  )
const giden = (s: string): string => {
  const r = yeni().mesaj(s)
  assert.equal(r.durum, 'TAMAM', JSON.stringify(r))
  return (r as { metin: string }).metin
}

test('kayıtlı ad her yazımda maskelenir', () => {
  for (const s of [
    "Ahmet Yılmaz'ın dosyasına 5.000 TL masraf ekle",
    'ahmet yılmazın dosyasına 5.000 TL masraf ekle',
    'AHMET YILMAZ dosyasına 5.000 TL masraf ekle',
    'Ahmet Yilmaz’in dosyasına 5.000 TL masraf ekle',
    'Yılmaz dosyasına 5.000 TL masraf ekle',
    "Ahmet Bey'in dosyasına 5.000 TL masraf ekle"
  ]) {
    const g = giden(s)
    assert.match(g, /\[MUVEKKIL_1\]/, g)
    assert.doesNotMatch(g, /ahmet|y[ıi]lmaz/iu, g)
    assert.match(g, /5\.000 TL masraf ekle/)
  }
})

test('şirket, yetkili ve sözlük sözcüğüyle başlayan soyad maskelenir', () => {
  assert.match(giden('Yıldız Lojistik’in kalan vekalet borcu ne kadar?'), /^\[MUVEKKIL_1\]’in kalan vekalet borcu ne kadar\?$/)
  assert.doesNotMatch(giden('Yıldız Lojistik Ltd. Şti. için avans al'), /Yıldız|Lojistik|Şti/)
  assert.match(giden('Kemal Öztürk aradı, randevu ekle'), /^\[MUVEKKIL_1\] aradı/)
  assert.match(giden('Yenilmez dosyasına masraf ekle'), /^\[MUVEKKIL_1\]/)
})

test('birden fazla eşleşmede sorar, telefonun son 4 hanesiyle ayırır', () => {
  const r = yeni().mesaj("Ayşe'nin dosyasına 500 TL avans")
  assert.equal(r.durum, 'BELIRSIZ')
  assert.deepEqual((r as { adaylar: string[] }).adaylar, ['Ayşe Demir (5566)', 'Ayşe Kaya (8899)'])
  assert.equal(yeni().mesaj('Veli Çınar dosyasına masraf').durum, 'BELIRSIZ')
  assert.match(giden('Veli Çınar (3344) dosyasına masraf'), /^\[MUVEKKIL_1\]/)
  assert.match(giden('Ayşe Demir dosyasına 500 TL avans'), /^\[MUVEKKIL_1\]/)
})

test('kayıtlı olmayan kişi dosyaya bağlanacaksa gönderilmez', () => {
  for (const s of ["Zübeyir Kandaz'ın dosyasına 500 TL masraf ekle", 'mehmet şahin adına müvekkil aç', 'Ahmet Kara dosyasına masraf ekle', "Kandaz'ın dosyasına masraf"]) {
    assert.equal(yeni().mesaj(s).durum, 'TANINMADI', s)
  }
})

test('kayıtlı olmayan kişi başka yerde geçerse kapatılır', () => {
  const g = giden('Yarın 14:00 Mustafa Şahin ile toplantı randevusu ekle')
  assert.doesNotMatch(g, /Mustafa|Şahin/)
  assert.match(g, /\[KISI_1\]/)
})

test('numaralar, e-posta, adres ve dosya no kapatılır', () => {
  const g = giden('TC 12345678901, tel 0532 317 17 55, IBAN TR33 0006 1005 1978 6457 8413 26, a.b@x.com, 2026/777 esas, Atatürk Mahallesi Gül Sokak No: 5')
  assert.doesNotMatch(g, /12345678901|317|TR33|6457|x\.com|2026\/777|Atatürk|Gül Sokak/)
  assert.match(giden('2026/412 dosyasına 300 TL harç'), /^\[DOSYA_1\] dosyasına 300 TL harç$/)
})

test('sıradan komutlar bozulmaz', () => {
  for (const s of [
    'Market fişi 450 TL nakit, ofis gideri',
    '15 Ocak 2027 saat 10:30 duruşma randevusu ekle',
    'Ankara 5. Asliye Ticaret Mahkemesi dosyasına 1.250,50 TL bilirkişi ücreti gir',
    'Bugün 5000 TL kira ödedim, 5.000 TL elektrik faturası',
    'Masraflarını listele, tahsilatı göster'
  ]) assert.equal(giden(s), s)
})

test('dosya konusu yalnız genel sözcüklerle özetlenir; geçmişte konu ve no kapatılır', () => {
  const k = yeni()
  assert.equal(k.konuOzeti('Ahmet Yılmaz - Zübeyir Kandaz kıdem alacağı'), 'kidem alacagi')
  const g = k.gevsek('Hangi dosya?\n• Ahmet Yılmaz - Zübeyir Kandaz kıdem alacağı (2026/412 E.)\nVeli Çınar')
  assert.doesNotMatch(g, /Ahmet|Yılmaz|Zübeyir|Kandaz|2026\/412|Veli|Çınar/)
})

test('kodlar geri çevrilir, sahte ve yanlış türde kod çözülmez', () => {
  const k = yeni()
  k.mesaj("Ahmet Yılmaz'ın dosyası")
  assert.equal(k.ac('[MUVEKKIL_1] adlı müvekkil, MUVEKKIL_1'), 'Ahmet Yılmaz adlı müvekkil, Ahmet Yılmaz')
  assert.equal(k.idCoz('MUVEKKIL', '[MUVEKKIL_1]'), '1')
  assert.equal(k.idCoz('DOSYA', '[MUVEKKIL_1]'), '')
  assert.equal(k.idCoz('MUVEKKIL', '[MUVEKKIL_9]'), '')
  assert.doesNotMatch(giden('[MUVEKKIL_1] dosyasını göster'), /MUVEKKIL_1/)
})

test('yeni müvekkil isteği tanınır, olağan komutlar takılmaz', () => {
  for (const m of [
    'serdar topal diye müvekkil oluştur',
    'Zülküf Karabacak diye müvekkil oluştur',
    'yeni müvekkil: Topal İnşaat Ltd. Şti.',
    'müvekkil oluştur adı zülküf karabacak',
    'MÜVEKKİL EKLE zülküf',
    'zülküf karabacağı müvekkil olarak kaydet',
    'Zülküf Karabacak adında müvekkil açar mısın',
    'yeni müşteri ekle Topal İnşaat'
  ])
    assert.equal(yeniMuvekkilIstegiMi(m), true, m)
  for (const m of [
    'Hakan D. dosyasına 500 TL harç masrafı ekle',
    'müvekkil Hakan için dava dosyası aç',
    'müvekkilim Hakan 1000 TL ödedi, kaydet',
    'Hakan için yeni dosya oluştur',
    '500 TL masraf ekle müvekkil Hakan',
    'müvekkilin kalan borcu ne kadar',
    'müvekkil görüşmesi için yarın 10:00 randevu ekle'
  ])
    assert.equal(yeniMuvekkilIstegiMi(m), false, m)
})
