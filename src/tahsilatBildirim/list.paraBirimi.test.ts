import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { Prisma } from '@prisma/client'

let findManyArgs: { include?: { taksit?: { select?: Record<string, boolean> } } } | null = null

const row = (id: string, paraBirimi: string) => ({
  id,
  tenantId: 't1',
  muvekkilId: 'm1',
  dosyaId: 'd1',
  taksitId: `tk-${id}`,
  kanal: 'WHATSAPP',
  kuralTuru: 'VADE_GUNU',
  planlananAt: new Date('2026-10-12T09:00:00.000Z'),
  kalanTutarSnapshot: new Prisma.Decimal('1250.50'),
  durum: 'PLANLANDI',
  iptalNedeni: null,
  atlamaNedeni: null,
  hataOzeti: null,
  denemeSayisi: 0,
  sonDenemeAt: null,
  createdAt: new Date('2026-10-01T09:00:00.000Z'),
  updatedAt: new Date('2026-10-01T09:00:00.000Z'),
  muvekkil: { gorunenAd: 'Ayşe' },
  dosya: { konuBasligi: 'Alacak', dosyaNo: null },
  taksit: { taksitNo: 1, vadeTarihi: new Date('2026-10-12T09:00:00.000Z'), paraBirimi }
})

;(globalThis as unknown as { prisma: unknown }).prisma = {
  tahsilatBildirimIsi: {
    count: async () => 2,
    findMany: async (args: typeof findManyArgs) => {
      findManyArgs = args
      return [row('a', 'USD'), row('b', 'TRY')]
    }
  },
  tahsilatBildirimAyar: { findUnique: async () => null }
}
const { listBildirimIsleri } = await import('./list.service.js')

describe('listBildirimIsleri — para birimi', () => {
  it('taksit para birimini sorgular ve her işte döndürür; tutar değişmez', async () => {
    const r = await listBildirimIsleri('t1', { gorunum: 'PLANLANANLAR' })
    assert.equal(findManyArgs?.include?.taksit?.select?.paraBirimi, true)
    const [usd, tl] = r.items as Array<Record<string, unknown>>
    assert.equal(usd.paraBirimi, 'USD')
    assert.equal(usd.kalanTutarSnapshot, '1250.50')
    assert.equal(tl.paraBirimi, 'TRY')
  })
})
