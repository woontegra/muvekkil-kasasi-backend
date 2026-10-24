import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'node:test'

process.env.DATABASE_URL = 'postgresql://invalid:invalid@127.0.0.1:1/invalid'
process.env.JWT_SECRET = 'test-jwt-secret-1234567890'
process.env.NODE_ENV = 'test'
process.env.WHATSAPP_APP_ID = 'mk-app-111'
process.env.WHATSAPP_APP_SECRET = 'mk-app-secret-test'
process.env.WHATSAPP_TOKEN_ENCRYPTION_KEY = 'test-encryption-key-32chars-min!!'
process.env.WHATSAPP_ACCESS_TOKEN = 'fake-platform-token'
process.env.WHATSAPP_CLOUD_API_ENABLED = 'true'
process.env.WHATSAPP_GRAPH_API_VERSION = 'v25.0'
process.env.WHATSAPP_WEBHOOK_PUBLIC_URL = 'https://mk.example/api/webhooks/whatsapp'

type Row = Record<string, unknown>

const TENANT = '11111111-1111-4111-8111-111111111111'
const PHONE = 'phone-525'
const MK_URL = 'https://mk.example/api/webhooks/whatsapp'
const OTHER_URL = 'https://mailcenter.example/webhooks/whatsapp'
const TO = '05325158507'

let baglantilar: Row[] = []
let isler: Row[] = []
let denemeler: Row[] = []
let adminAudits: Row[] = []
let idSeq = 0

function nextId(prefix: string): string {
  idSeq += 1
  return `${prefix}-${idSeq}`
}

function matches(row: Row, where: Row | undefined): boolean {
  if (!where) return true
  return Object.entries(where).every(([k, v]) => row[k] === v)
}

function applyData(row: Row, data: Row): Row {
  for (const [k, v] of Object.entries(data)) {
    if (v && typeof v === 'object' && !(v instanceof Date) && 'increment' in (v as Row)) {
      row[k] = Number(row[k] ?? 0) + Number((v as { increment: number }).increment)
    } else {
      row[k] = v
    }
  }
  return row
}

function withDenemeler(row: Row): Row {
  return { ...row, denemeler: denemeler.filter((d) => d.isId === row.id) }
}

const delegates: Record<string, Record<string, (...a: never[]) => unknown>> = {
  whatsAppBaglanti: {
    findUnique: async (q: { where: Row }) => {
      const row = baglantilar.find((r) => matches(r, q.where))
      return row ? { ...row } : null
    }
  },
  tahsilatBildirimIsi: {
    findUnique: async (q: { where: Row }) => {
      const row = isler.find((r) => matches(r, q.where))
      return row ? withDenemeler(row) : null
    },
    create: async (q: { data: Row }) => {
      const row: Row = { id: nextId('is'), denemeSayisi: 0, providerMessageId: null, ...q.data }
      isler.push(row)
      return withDenemeler(row)
    },
    update: async (q: { where: Row; data: Row }) => {
      const row = isler.find((r) => matches(r, q.where))
      if (!row) throw new Error('Kayıt yok')
      return { ...applyData(row, q.data) }
    }
  },
  tahsilatBildirimDeneme: {
    create: async (q: { data: Row }) => {
      const row = { id: nextId('den'), ...q.data }
      denemeler.push(row)
      return row
    },
    count: async (q: { where: Row }) => denemeler.filter((d) => matches(d, q.where)).length
  },
  muvekkil: {
    findMany: async () => [{ id: 'muv-1', telefon: TO, yetkiliTelefon: null }]
  },
  vekaletTaksiti: {
    findFirst: async () => ({
      id: 'taksit-1',
      muvekkilId: 'muv-1',
      dosyaId: 'dosya-1',
      tutar: 625,
      odemeler: []
    })
  },
  adminAuditLog: {
    create: async (q: { data: Row }) => {
      adminAudits.push(q.data)
      return q.data
    }
  }
}

const fakePrisma: Record<string, unknown> = new Proxy(
  {
    $transaction: async (ops: unknown) =>
      Array.isArray(ops) ? Promise.all(ops) : (ops as (tx: unknown) => Promise<unknown>)(fakePrisma)
  } as Record<string, unknown>,
  {
    get(target, prop: string) {
      if (prop in target) return target[prop]
      if (prop in delegates) return delegates[prop]
      if (prop === 'then') return undefined
      throw new Error(`Beklenmeyen prisma erişimi: ${String(prop)}`)
    }
  }
)

;(globalThis as unknown as { prisma: unknown }).prisma = fakePrisma

const { encryptSecret } = await import('../lib/secretCrypto.js')
const { sendControlledSessionCloudTextTest, CONTROLLED_SESSION_TEST_TEXT } = await import(
  './connection.controlledSessionTest.js'
)

type FetchCall = { url: string; method: string; body: Row | null }
let fetchCalls: FetchCall[] = []
let webhookConfig: Row | null = null
let webhookReadStatus = 200

const realFetch = globalThis.fetch
const fetchMock = (async (input: string | URL, init?: RequestInit) => {
  const url = String(input)
  const method = init?.method ?? 'GET'
  const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Row) : null
  fetchCalls.push({ url, method, body })
  const json = (status: number, payload: unknown) =>
    new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } })
  if (method === 'GET' && url.includes(`/${PHONE}?`) && url.includes('fields=webhook_configuration')) {
    if (webhookReadStatus !== 200) {
      return json(webhookReadStatus, { error: { message: 'Permissions error', code: 200 } })
    }
    return json(200, { id: PHONE, webhook_configuration: webhookConfig ?? {} })
  }
  if (method === 'POST' && url.endsWith(`/${PHONE}/messages`)) {
    return json(200, { messages: [{ id: `wamid.${fetchCalls.length}` }] })
  }
  throw new Error(`Beklenmeyen ağ çağrısı: ${method} ${url}`)
}) as typeof fetch

const req = { headers: {}, socket: { remoteAddress: '127.0.0.1' } } as never

function seedBaglanti(webhookOverrideActive: boolean): void {
  baglantilar.push({
    id: 'bag-1',
    tenantId: TENANT,
    durum: 'BAGLI',
    phoneNumberId: PHONE,
    wabaId: 'waba-420',
    accessTokenEncrypted: encryptSecret('tenant-token'),
    webhookOverrideActive
  })
}

function sendCalls(): FetchCall[] {
  return fetchCalls.filter((c) => c.method === 'POST' && c.url.endsWith('/messages'))
}

function run(to = TO) {
  return sendControlledSessionCloudTextTest('admin-1', { tenantId: TENANT, to, confirm: true }, req)
}

async function rejectsWith(code: string, status: number): Promise<void> {
  await assert.rejects(run(), (e: { code?: string; statusCode?: number; status?: number }) => {
    assert.equal(e.code, code)
    assert.equal(e.statusCode ?? e.status, status)
    return true
  })
}

beforeEach(() => {
  baglantilar = []
  isler = []
  denemeler = []
  adminAudits = []
  fetchCalls = []
  webhookConfig = null
  webhookReadStatus = 200
  globalThis.fetch = fetchMock
})

afterEach(() => {
  globalThis.fetch = realFetch
})

describe('kontrollü session testi — webhook hedefi koruması', () => {
  it('override aktif ve etkin hedef Müvekkil Kasa (uygulama callback) ise tek mesaj gönderir', async () => {
    seedBaglanti(true)
    webhookConfig = { application: MK_URL }
    const res = await run()
    assert.equal(res.ok, true)
    assert.equal(res.idempotent, false)
    assert.equal(res.webhookOverrideActive, true)
    assert.equal(res.webhookRoutingSource, 'APP_CALLBACK')
    const sends = sendCalls()
    assert.equal(sends.length, 1)
    assert.equal(sends[0].body?.to, '905325158507')
    assert.equal(sends[0].body?.type, 'text')
    assert.equal((sends[0].body?.text as Row).body, CONTROLLED_SESSION_TEST_TEXT)
    assert.equal(sends[0].body?.template, undefined)
    assert.equal(baglantilar[0].webhookOverrideActive, true)
    assert.equal(adminAudits.at(-1)?.action, 'WHATSAPP_CONTROLLED_SESSION_TEST_SENT')
  })

  it('telefon override Müvekkil Kasa ise (sondaki / farkı dahil) izin verir', async () => {
    seedBaglanti(true)
    webhookConfig = { application: OTHER_URL, phone_number: `${MK_URL}/` }
    const res = await run()
    assert.equal(res.ok, true)
    assert.equal(res.webhookRoutingSource, 'PHONE_OVERRIDE')
    assert.equal(sendCalls().length, 1)
  })

  it('override aktif ve etkin hedef başka adres ise engeller, mesaj göndermez', async () => {
    seedBaglanti(true)
    webhookConfig = { application: OTHER_URL }
    await rejectsWith('OVERRIDE_ACTIVE_NOT_ALLOWED', 409)
    assert.equal(sendCalls().length, 0)
    assert.equal(isler.length, 0)
  })

  it('uygulama callback Müvekkil olsa da WABA override başka adresteyse engeller', async () => {
    seedBaglanti(true)
    webhookConfig = { application: MK_URL, whatsapp_business_account: OTHER_URL }
    await rejectsWith('OVERRIDE_ACTIVE_NOT_ALLOWED', 409)
    assert.equal(sendCalls().length, 0)
  })

  it('webhook hedefi Meta üzerinden okunamazsa engeller', async () => {
    seedBaglanti(true)
    webhookReadStatus = 403
    await rejectsWith('OVERRIDE_ACTIVE_NOT_ALLOWED', 409)
    assert.equal(sendCalls().length, 0)
  })

  it('webhook hedefi boş dönerse engeller', async () => {
    seedBaglanti(true)
    webhookConfig = {}
    await rejectsWith('OVERRIDE_ACTIVE_NOT_ALLOWED', 409)
    assert.equal(sendCalls().length, 0)
  })

  it('doğrulama yalnızca GET yapar; Meta yazma çağrısı yok', async () => {
    seedBaglanti(true)
    webhookConfig = { application: OTHER_URL }
    await rejectsWith('OVERRIDE_ACTIVE_NOT_ALLOWED', 409)
    assert.ok(fetchCalls.length >= 1)
    assert.ok(fetchCalls.every((c) => c.method === 'GET'))
  })

  it('aynı gün aynı alıcıya ikinci çağrı yeniden göndermez', async () => {
    seedBaglanti(true)
    webhookConfig = { application: MK_URL }
    const first = await run()
    const second = await run()
    assert.equal(first.idempotent, false)
    assert.equal(second.idempotent, true)
    assert.equal(second.providerMessageId, first.providerMessageId)
    assert.equal(sendCalls().length, 1)
  })

  it('override pasif bağlantıda önceki davranış korunur (webhook okuması yapılmaz)', async () => {
    seedBaglanti(false)
    const res = await run()
    assert.equal(res.ok, true)
    assert.equal(res.webhookOverrideActive, false)
    assert.equal(fetchCalls.filter((c) => c.method === 'GET').length, 0)
    assert.equal(sendCalls().length, 1)
  })

  it('bağlantı aktif değilse engeller', async () => {
    seedBaglanti(true)
    baglantilar[0].durum = 'BAGLI_DEGIL'
    webhookConfig = { application: MK_URL }
    await rejectsWith('WHATSAPP_NOT_CONNECTED', 400)
    assert.equal(fetchCalls.length, 0)
  })

  it('confirm olmadan gönderim yapılmaz', async () => {
    seedBaglanti(true)
    webhookConfig = { application: MK_URL }
    await assert.rejects(
      sendControlledSessionCloudTextTest(
        'admin-1',
        { tenantId: TENANT, to: TO, confirm: false as unknown as true },
        req
      ),
      (e: { code?: string }) => e.code === 'CONFIRM_REQUIRED'
    )
    assert.equal(fetchCalls.length, 0)
  })
})
