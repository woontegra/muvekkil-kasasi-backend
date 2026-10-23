import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { afterEach, beforeEach, describe, it } from 'node:test'

process.env.DATABASE_URL = 'postgresql://invalid:invalid@127.0.0.1:1/invalid'
process.env.JWT_SECRET = 'test-jwt-secret-1234567890'
process.env.NODE_ENV = 'test'
process.env.WHATSAPP_APP_ID = 'mk-app-111'
process.env.WHATSAPP_APP_SECRET = 'mk-app-secret-test'
process.env.WHATSAPP_APP_SECRET_PREVIOUS = 'mk-app-secret-old'
process.env.WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID = 'mk-config-222'
process.env.WHATSAPP_TOKEN_ENCRYPTION_KEY = 'test-encryption-key-32chars-min!!'
process.env.WHATSAPP_ACCESS_TOKEN = 'fake-platform-token'
process.env.WHATSAPP_WOONTEGRA_SYSTEM_USER_TOKEN = 'fake-system-user-token'
process.env.WHATSAPP_CLOUD_API_ENABLED = 'true'
process.env.WHATSAPP_COEXISTENCE_ENABLED = 'true'
process.env.WHATSAPP_GRAPH_API_VERSION = 'v25.0'
process.env.WHATSAPP_WEBHOOK_PUBLIC_URL = 'https://mk.example/api/webhooks/whatsapp'
process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN = 'mk-verify-token'

type Row = Record<string, unknown>

const WABA = 'waba-420'
const PHONE = 'phone-525'
const OTHER_WABA = 'waba-999'
const OTHER_PHONE = 'phone-777'

let baglantilar: Row[] = []
let syncs: Row[] = []
let events: Row[] = []
let audits: Row[] = []
let gelenMesajlar: Row[] = []
let idSeq = 0

function nextId(prefix: string): string {
  idSeq += 1
  return `${prefix}-${idSeq}`
}

function matches(row: Row, where: Row | undefined): boolean {
  if (!where) return true
  for (const [k, v] of Object.entries(where)) {
    if (k === 'NOT') {
      if (matches(row, v as Row)) return false
      continue
    }
    if (v && typeof v === 'object' && !(v instanceof Date) && 'in' in (v as Row)) {
      if (!((v as { in: unknown[] }).in).includes(row[k])) return false
      continue
    }
    if (row[k] !== v) return false
  }
  return true
}

function applyData(row: Row, data: Row): Row {
  for (const [k, v] of Object.entries(data)) {
    if (v && typeof v === 'object' && !(v instanceof Date) && 'increment' in (v as Row)) {
      row[k] = Number(row[k] ?? 0) + Number((v as { increment: number }).increment)
    } else {
      row[k] = v
    }
  }
  row.updatedAt = new Date()
  return row
}

function uniqueError(): Error {
  return Object.assign(new Error('Unique constraint failed'), { code: 'P2002' })
}

function latest(rows: Row[], key: string): Row | null {
  const sorted = [...rows].sort((a, b) => (b[key] as Date).getTime() - (a[key] as Date).getTime())
  return sorted[0] ? { ...sorted[0] } : null
}

function copy(row: Row | undefined): Row | null {
  return row ? { ...row } : null
}

function syncWhere(where: Row): Row {
  const compound = where.baglantiId_onboardingKey_syncType as Row | undefined
  return compound ?? where
}

const delegates: Record<string, Record<string, (...a: never[]) => unknown>> = {
  whatsAppBaglanti: {
    findUnique: async (q: { where: Row }) => copy(baglantilar.find((r) => matches(r, q.where))),
    findFirst: async (q: { where: Row }) => copy(baglantilar.find((r) => matches(r, q.where))),
    findMany: async (q: { where: Row }) => baglantilar.filter((r) => matches(r, q.where)).map((r) => ({ ...r })),
    update: async (q: { where: Row; data: Row }) => {
      const row = baglantilar.find((r) => matches(r, q.where))
      if (!row) throw new Error('Kayıt yok')
      return { ...applyData(row, q.data) }
    },
    upsert: async (q: { where: Row; create: Row }) => {
      const row = baglantilar.find((r) => matches(r, q.where))
      if (row) return row
      const created = { id: nextId('bag'), ...q.create }
      baglantilar.push(created)
      return created
    }
  },
  whatsAppCoexistenceSync: {
    findUnique: async (q: { where: Row }) => copy(syncs.find((r) => matches(r, syncWhere(q.where)))),
    findMany: async (q: { where: Row }) => syncs.filter((r) => matches(r, q.where)).map((r) => ({ ...r })),
    create: async (q: { data: Row }) => {
      const d = q.data
      if (syncs.some((s) => s.baglantiId === d.baglantiId && s.onboardingKey === d.onboardingKey && s.syncType === d.syncType)) {
        throw uniqueError()
      }
      const row: Row = {
        id: nextId('sync'),
        requestId: null,
        requestedAt: null,
        progress: null,
        itemsReceived: 0,
        lastWebhookAt: null,
        hataOzeti: null,
        ...d
      }
      syncs.push(row)
      return { ...row }
    },
    update: async (q: { where: Row; data: Row }) => {
      const row = syncs.find((r) => matches(r, q.where))
      if (!row) throw new Error('Kayıt yok')
      return { ...applyData(row, q.data) }
    },
    updateMany: async (q: { where: Row; data: Row }) => {
      const rows = syncs.filter((r) => matches(r, q.where))
      for (const r of rows) applyData(r, q.data)
      return { count: rows.length }
    }
  },
  whatsAppWebhookEvent: {
    findUnique: async (q: { where: Row }) => events.find((r) => matches(r, q.where)) ?? null,
    findFirst: async (q: { where: Row }) => latest(events.filter((r) => matches(r, q.where)), 'createdAt'),
    create: async (q: { data: Row }) => {
      if (events.some((e) => e.metaEventId === q.data.metaEventId)) throw uniqueError()
      const row = { id: nextId('evt'), createdAt: new Date(), ...q.data }
      events.push(row)
      return row
    },
    update: async (q: { where: Row; data: Row }) => {
      const row = events.find((r) => matches(r, q.where))
      if (!row) throw new Error('Kayıt yok')
      return applyData(row, q.data)
    }
  },
  auditLog: {
    create: async (q: { data: Row }) => {
      audits.push(q.data)
      return q.data
    }
  },
  whatsAppGelenMesaj: {
    findFirst: async (q: { where: Row }) => latest(gelenMesajlar.filter((r) => matches(r, q.where)), 'receivedAt'),
    count: async (q: { where: Row & { receivedAt?: { gte: Date } } }) => {
      const { receivedAt, ...rest } = q.where
      return gelenMesajlar.filter(
        (r) => matches(r, rest) && (!receivedAt || (r.receivedAt as Date).getTime() >= receivedAt.gte.getTime())
      ).length
    }
  },
  whatsAppMetaSablon: { findMany: async () => [], upsert: async () => ({}), delete: async () => ({}) },
  tahsilatBildirimAyar: { upsert: async () => ({}) },
  tahsilatBildirimKurali: { upsert: async () => ({}) },
  tahsilatBildirimSablonu: { upsert: async () => ({}) }
}

const fakePrisma: Record<string, unknown> = new Proxy(
  {
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(fakePrisma),
    $queryRaw: async () => [{ exists: true }]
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

const { env } = await import('../config/env.js')
const { encryptSecret, decryptSecret } = await import('../lib/secretCrypto.js')
const { connectCoexistence, requestCoexistenceSync, getCoexistenceDurum, COEXISTENCE_SYNC_WINDOW_MS } =
  await import('./coexistence.service.js')
const { connectEmbeddedSignup, completePhoneRegistration, getEmbeddedSignupPublicConfig, verifyConnection } =
  await import('./connection.service.js')
const { getMessagingHealth } = await import('./messaging.health.js')
const { evaluateGoLive, runGoLiveCheck } = await import('./meta/goLiveCheck.js')
const { pollConnectionMetaStatus } = await import('./metaStatusPoll.service.js')
const { enableAdminWhatsAppWebhookOverride, disableAdminWhatsAppWebhookOverride } = await import(
  '../admin/adminWhatsAppWebhookOverride.service.js'
)
const { processWhatsAppWebhookPayload } = await import('./webhook.processor.js')
const { verifyMetaSignatureAny, webhookAppSecrets } = await import('./webhook.routes.js')

type Call = { method: string; path: string; body: unknown }
type Responder = (call: Call) => { status: number; body: unknown } | undefined

let calls: Call[] = []
let overrides: Responder | null = null
let phoneListing: Array<{ id: string; display_phone_number: string }> = []
let phoneIsOnBizApp: boolean | null = true
let phonePlatform = 'CLOUD_API'
let phoneStatusValue = 'CONNECTED'

const MK_URL = 'https://mk.example/api/webhooks/whatsapp'
const MAILCENTER_PROGRAM_URL = 'https://mailcenter-program.example/api/webhooks/whatsapp'
/** Ortak Meta uygulamasının WABA aboneliği (uygulama düzeyi) — Meta davranışının modeli. */
let wabaSubs: Record<string, Array<{ appId: string; override?: string }>> = {}
/** Telefon düzeyi override (token'ın uygulaması için). */
let phoneOverride: Record<string, string | undefined> = {}
let appCallback = MAILCENTER_PROGRAM_URL
let ignorePhoneOverrideWrites = false

const PHONE_WABA: Record<string, string> = { [PHONE]: WABA, [OTHER_PHONE]: OTHER_WABA }

function tokenApp(): string {
  return env.WHATSAPP_APP_ID ?? 'mk-app-111'
}

function defaultResponse(call: Call): { status: number; body: unknown } {
  if (call.path === '/oauth/access_token') return { status: 200, body: { access_token: 'NEW_TOKEN_SECRET', token_type: 'bearer' } }
  if (call.method === 'GET' && call.path.endsWith('/phone_numbers')) return { status: 200, body: { data: phoneListing } }
  if (call.path.endsWith('/subscribed_apps')) {
    const waba = call.path.split('/')[1]!
    const list = (wabaSubs[waba] ??= [])
    if (call.method === 'GET') {
      return {
        status: 200,
        body: {
          data: list.map((s) => ({
            whatsapp_business_api_data: { id: s.appId, name: 'MailCenter' },
            ...(s.override ? { override_callback_uri: s.override } : {})
          }))
        }
      }
    }
    if (call.method === 'POST') {
      const body = (call.body ?? {}) as { override_callback_uri?: string }
      let own = list.find((s) => s.appId === tokenApp())
      if (!own) list.push((own = { appId: tokenApp() }))
      own.override = body.override_callback_uri || undefined
      return { status: 200, body: { success: true } }
    }
  }
  if (call.method === 'POST' && call.path.endsWith('/smb_app_data')) return { status: 200, body: { messaging_product: 'whatsapp', request_id: 'req-1' } }
  if (call.method === 'POST' && (call.path === `/${PHONE}` || call.path === `/${OTHER_PHONE}`)) {
    const cfg = (call.body as { webhook_configuration?: { override_callback_uri?: string } })?.webhook_configuration
    if (!ignorePhoneOverrideWrites) phoneOverride[call.path.slice(1)] = cfg?.override_callback_uri || undefined
    return { status: 200, body: { success: true } }
  }
  if (call.method === 'GET' && (call.path === `/${PHONE}` || call.path === `/${OTHER_PHONE}`)) {
    const phoneId = call.path.slice(1)
    const wabaOverride = (wabaSubs[PHONE_WABA[phoneId]!] ?? []).find((s) => s.appId === tokenApp())?.override
    return {
      status: 200,
      body: {
        id: phoneId,
        display_phone_number: '+90 532 317 17 55',
        verified_name: 'Woontegra',
        status: phoneStatusValue,
        platform_type: phonePlatform,
        is_on_biz_app: phoneIsOnBizApp,
        webhook_configuration: {
          ...(phoneOverride[phoneId] ? { phone_number: phoneOverride[phoneId] } : {}),
          ...(wabaOverride ? { whatsapp_business_account: wabaOverride } : {}),
          application: appCallback
        }
      }
    }
  }
  if (call.method === 'GET' && (call.path === `/${WABA}` || call.path === `/${OTHER_WABA}`)) {
    return { status: 200, body: { id: call.path.slice(1), name: 'Woontegra WABA' } }
  }
  return { status: 404, body: { error: { message: 'unmocked', code: 100 } } }
}

const fetchMock = (async (input: string | URL, init?: RequestInit) => {
  const url = new URL(String(input))
  const path = url.pathname.replace(/^\/v\d+\.\d+/, '')
  const call: Call = {
    method: init?.method ?? 'GET',
    path,
    body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body
  }
  calls.push(call)
  const r = overrides?.(call) ?? defaultResponse(call)
  return { status: r.status, text: async () => JSON.stringify(r.body) } as Response
}) as typeof fetch

/**
 * DELETE, register/deregister/migrate yasak. Override yalnızca Müvekkil Kasa URL'sine ve yalnızca
 * telefon düzeyinde yapılabilir; ortak uygulama zaten aboneyken gövdesiz subscribed_apps atılmaz.
 */
function assertNoForbiddenMetaWrites(opts: { appAlreadySubscribed?: boolean } = {}): void {
  for (const c of calls) {
    assert.notEqual(c.method, 'DELETE', `DELETE yasak: ${c.path}`)
    assert.ok(!/\/(register|deregister|migrate)/.test(c.path), `Yasak uç: ${c.path}`)
    const body = (c.body ?? {}) as Record<string, unknown>
    if (c.path.endsWith('/subscribed_apps') && c.method === 'POST') {
      assert.ok(!('override_callback_uri' in body), 'Bağlantı akışında WABA override yazılmaz')
      assert.ok(!opts.appAlreadySubscribed, 'Uygulama zaten aboneyken gövdesiz subscribed_apps atılmaz')
    }
    const cfg = body.webhook_configuration as { override_callback_uri?: string } | undefined
    if (cfg) assert.equal(cfg.override_callback_uri, MK_URL, 'Override yalnızca Müvekkil Kasa URL’sine')
  }
}

function phoneOverrideWrites(): Call[] {
  return calls.filter((c) => c.method === 'POST' && c.path === `/${PHONE}`)
}

const req = { ip: '127.0.0.1', headers: {}, header: () => undefined, socket: {} } as never
const realFetch = globalThis.fetch
const envSnapshot = { ...env }

function seed(): void {
  baglantilar = [
    {
      id: 'bag-a',
      tenantId: 'tenant-a',
      durum: 'BAGLI',
      provider: 'META_CLOUD',
      accessTokenEncrypted: encryptSecret('OLD_TOKEN_A'),
      wabaId: WABA,
      phoneNumberId: PHONE,
      wabaIdMasked: '••••a420',
      phoneNumberIdMasked: '••••e525',
      displayPhoneNumber: '+90 532 317 17 55',
      verifiedName: 'Woontegra',
      businessAccountName: 'Woontegra',
      tokenExpiresAt: null,
      webhookOverrideActive: false,
      webhookOverrideCallback: null,
      connectedAt: new Date('2026-08-01T00:00:00Z'),
      disconnectedAt: null,
      lastWebhookAt: null,
      sonHataOzeti: null,
      metaAppId: null,
      connectionMode: null,
      coexistenceOnboardedAt: null,
      coexistenceDisconnectedAt: null,
      coexistenceDisconnectReason: null,
      platformType: null,
      isOnBizApp: null,
      phoneStatus: null,
      metaStatusCheckedAt: null
    },
    {
      id: 'bag-b',
      tenantId: 'tenant-b',
      durum: 'BAGLI',
      provider: 'META_CLOUD',
      accessTokenEncrypted: encryptSecret('TOKEN_B'),
      wabaId: OTHER_WABA,
      phoneNumberId: OTHER_PHONE,
      wabaIdMasked: '••••a999',
      phoneNumberIdMasked: '••••e777',
      displayPhoneNumber: '+90 555 000 00 00',
      verifiedName: 'Büro B',
      businessAccountName: 'Büro B',
      tokenExpiresAt: null,
      webhookOverrideActive: true,
      webhookOverrideCallback: 'https://example.invalid/hook',
      connectedAt: new Date('2026-08-01T00:00:00Z'),
      disconnectedAt: null,
      lastWebhookAt: null,
      sonHataOzeti: null,
      metaAppId: null,
      connectionMode: null,
      coexistenceOnboardedAt: null,
      coexistenceDisconnectedAt: null,
      coexistenceDisconnectReason: null,
      platformType: null,
      isOnBizApp: null,
      phoneStatus: null,
      metaStatusCheckedAt: null
    }
  ]
}

function snapshot(tenantId: string): Row {
  return structuredClone(baglantilar.find((r) => r.tenantId === tenantId)!)
}

function row(tenantId: string): Row {
  return baglantilar.find((r) => r.tenantId === tenantId)!
}

const NOW = new Date('2026-10-23T10:00:00.000Z')

async function reconnectA(): Promise<Record<string, unknown>> {
  return connectCoexistence(
    'tenant-a',
    'user-a',
    { mode: 'YENIDEN_BAGLANTI', code: 'es-code', wabaId: WABA },
    req,
    { fetchImpl: fetchMock, now: () => NOW }
  )
}

async function expectAppError(p: Promise<unknown>, code: string, status: number): Promise<void> {
  await assert.rejects(p, (e: unknown) => {
    const err = e as { code?: string; statusCode?: number }
    assert.equal(err.code, code)
    assert.equal(err.statusCode, status)
    return true
  })
}

beforeEach(() => {
  seed()
  syncs = []
  events = []
  audits = []
  calls = []
  overrides = null
  phoneIsOnBizApp = true
  phonePlatform = 'CLOUD_API'
  phoneStatusValue = 'CONNECTED'
  gelenMesajlar = []
  phoneListing = [{ id: PHONE, display_phone_number: '+90 532 317 17 55' }]
  wabaSubs = { [WABA]: [{ appId: 'mk-app-111' }], [OTHER_WABA]: [{ appId: 'mk-app-111' }] }
  phoneOverride = {}
  appCallback = MAILCENTER_PROGRAM_URL
  ignorePhoneOverrideWrites = false
  Object.assign(env, envSnapshot)
  globalThis.fetch = (async () => {
    throw new Error('Testte gerçek ağ isteği yasak')
  }) as typeof fetch
})

afterEach(() => {
  globalThis.fetch = realFetch
})

describe('Coexistence yeniden bağlantı', () => {
  it('kimlik doğrulanınca yalnızca bu tenantın tokenını değiştirir; register yok, teslim telefon override ile', async () => {
    const beforeB = snapshot('tenant-b')
    const result = await reconnectA()

    const a = row('tenant-a')
    assert.equal(decryptSecret(String(a.accessTokenEncrypted)), 'NEW_TOKEN_SECRET')
    assert.equal(a.connectionMode, 'COEXISTENCE')
    assert.equal(a.metaAppId, 'mk-app-111')
    assert.equal(a.durum, 'BAGLI')
    assert.equal(a.wabaId, WABA)
    assert.equal(a.phoneNumberId, PHONE)
    assert.equal(a.isOnBizApp, true)
    assert.equal(a.platformType, 'CLOUD_API')
    assert.equal((a.coexistenceOnboardedAt as Date).toISOString(), NOW.toISOString())
    assert.deepEqual(row('tenant-b'), beforeB)

    assert.equal(a.webhookOverrideActive, true)
    assert.equal(a.webhookOverrideCallback, MK_URL)
    assert.equal(phoneOverrideWrites().length, 1)
    assert.deepEqual(phoneOverrideWrites()[0]!.body, {
      webhook_configuration: { override_callback_uri: MK_URL, verify_token: 'mk-verify-token' }
    })
    assert.equal(phoneOverride[PHONE], MK_URL)
    assertNoForbiddenMetaWrites({ appAlreadySubscribed: true })
    assert.equal(appCallback, MAILCENTER_PROGRAM_URL)

    assert.equal(audits.length, 1)
    assert.equal(audits[0]!.action, 'WHATSAPP_COEXISTENCE_RECONNECTED')
    const serialized = JSON.stringify({ result, audits })
    assert.ok(!serialized.includes('NEW_TOKEN_SECRET'))
    assert.ok(!serialized.includes('OLD_TOKEN_A'))
    assert.ok(!serialized.includes('mk-verify-token'))
  })

  it('override zaten Müvekkil Kasa’ya yönlüyse tekrar yazmaz (idempotent)', async () => {
    phoneOverride[PHONE] = MK_URL
    await reconnectA()
    assert.equal(phoneOverrideWrites().length, 0)
    assert.equal(row('tenant-a').webhookOverrideActive, true)
    assertNoForbiddenMetaWrites({ appAlreadySubscribed: true })
  })

  it('uygulama WABA’ya abone değilse önce gövdesiz abone olur', async () => {
    wabaSubs[WABA] = []
    await reconnectA()
    const subscribe = calls.filter((c) => c.method === 'POST' && c.path === `/${WABA}/subscribed_apps`)
    assert.equal(subscribe.length, 1)
    assert.equal(subscribe[0]!.body, undefined)
    assert.equal(phoneOverride[PHONE], MK_URL)
    assertNoForbiddenMetaWrites()
  })

  it('MailCenter programının gövdesiz yeniden aboneliği telefon override’ını silmez', async () => {
    await reconnectA()
    await fetchMock(`https://graph.facebook.com/v25.0/${WABA}/subscribed_apps`, { method: 'POST' })
    assert.equal(phoneOverride[PHONE], MK_URL)
  })

  it('WABA uyuşmazlığında Meta çağrısı ve yazma yapmadan durur', async () => {
    const before = snapshot('tenant-a')
    await expectAppError(
      connectCoexistence('tenant-a', 'u', { mode: 'YENIDEN_BAGLANTI', code: 'c', wabaId: 'baska-waba' }, req, {
        fetchImpl: fetchMock
      }),
      'IDENTITY_MISMATCH',
      409
    )
    assert.equal(calls.length, 0)
    assert.deepEqual(row('tenant-a'), before)
  })

  it('telefon WABA listesinde yoksa abonelik ve token değişimi yapmaz', async () => {
    const before = snapshot('tenant-a')
    phoneListing = [{ id: 'baska-phone', display_phone_number: '+90 500 000 00 00' }]
    await expectAppError(reconnectA(), 'IDENTITY_MISMATCH', 409)
    assert.ok(!calls.some((c) => c.path.endsWith('/subscribed_apps')))
    assert.equal(phoneOverrideWrites().length, 0)
    assert.deepEqual(row('tenant-a'), before)
  })

  it('is_on_biz_app true değilse durur', async () => {
    const before = snapshot('tenant-a')
    phoneIsOnBizApp = false
    await expectAppError(reconnectA(), 'NOT_COEXISTENCE_NUMBER', 409)
    assert.ok(!calls.some((c) => c.path.endsWith('/subscribed_apps')))
    assert.equal(phoneOverrideWrites().length, 0)
    assert.deepEqual(row('tenant-a'), before)
  })

  it('telefon override yazılamazsa mevcut token korunur', async () => {
    const before = snapshot('tenant-a')
    overrides = (c) =>
      c.method === 'POST' && c.path === `/${PHONE}`
        ? { status: 400, body: { error: { message: 'no permission', code: 200 } } }
        : undefined
    await expectAppError(reconnectA(), 'WEBHOOK_DELIVERY_FAILED', 502)
    assert.deepEqual(row('tenant-a'), before)
    assert.equal(audits.length, 0)
  })

  it('override doğrulanamazsa (GET farklı) bağlantı kaydedilmez', async () => {
    const before = snapshot('tenant-a')
    ignorePhoneOverrideWrites = true
    await expectAppError(reconnectA(), 'WEBHOOK_DELIVERY_FAILED', 502)
    assert.deepEqual(row('tenant-a'), before)
  })

  it('webhook URL/verify token eksikse Meta çağrısı yapmadan durur', async () => {
    env.WHATSAPP_WEBHOOK_PUBLIC_URL = undefined
    await expectAppError(reconnectA(), 'META_APP_NOT_CONFIGURED', 503)
    assert.equal(calls.length, 0)
  })

  it('code exchange başarısızsa mevcut bağlantı durumunu bozmaz', async () => {
    const before = snapshot('tenant-a')
    overrides = (c) =>
      c.path === '/oauth/access_token' ? { status: 400, body: { error: { message: 'bad code', code: 100 } } } : undefined
    await expectAppError(reconnectA(), 'CODE_EXCHANGE_FAILED', 502)
    assert.deepEqual(row('tenant-a'), before)
  })
})

describe('Ortak MailCenter Meta uygulaması', () => {
  const MC_APP = '2493992971050837'
  const MC_CONFIG = '2160837464495443'

  function useMailCenterMetaApp(): void {
    env.WHATSAPP_APP_ID = MC_APP
    env.WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID = MC_CONFIG
    wabaSubs[WABA] = [{ appId: MC_APP }]
  }

  it('MailCenter Meta App ID + config ile Coexistence yeniden bağlantısı çalışır', async () => {
    useMailCenterMetaApp()
    await reconnectA()
    const a = row('tenant-a')
    assert.equal(a.metaAppId, MC_APP)
    assert.equal(a.durum, 'BAGLI')
    assert.equal(a.webhookOverrideActive, true)
    assert.equal(phoneOverride[PHONE], MK_URL)
    assert.deepEqual(wabaSubs[WABA], [{ appId: MC_APP }])
    assertNoForbiddenMetaWrites({ appAlreadySubscribed: true })
  })

  it('public config MailCenter Meta uygulaması kimliklerini verir', () => {
    useMailCenterMetaApp()
    const cfg = getEmbeddedSignupPublicConfig()
    assert.equal(cfg.appId, MC_APP)
    assert.equal(cfg.configId, MC_CONFIG)
    assert.equal(cfg.configured, true)
    assert.equal(cfg.coexistenceEnabled, true)
    assert.deepEqual(cfg.metaUygulamaEksikleri, [])
  })

  it('durum özeti ortak uygulamayı ve Müvekkil’e yönlü teslimi gösterir', async () => {
    useMailCenterMetaApp()
    await reconnectA()
    const d = await getCoexistenceDurum('tenant-a', { now: () => NOW })
    assert.equal(d.metaUygulamaHazir, true)
    assert.equal(d.ortakMetaUygulamasi, true)
    assert.equal(d.tokenUygulamasiUyumlu, true)
    assert.equal(d.webhookMuvekkileYonlu, true)
  })

  it('standart Embedded Signup MailCenter Meta App ID ile çalışır', async () => {
    useMailCenterMetaApp()
    baglantilar = baglantilar.filter((r) => r.tenantId !== 'tenant-a')
    phoneIsOnBizApp = false
    await connectEmbeddedSignup('tenant-c', 'u', { code: 'c', wabaId: WABA, phoneNumberId: PHONE }, req, {
      fetchImpl: fetchMock
    })
    assert.equal(row('tenant-c').metaAppId, MC_APP)
    assert.equal(row('tenant-c').webhookOverrideActive, true)
    assertNoForbiddenMetaWrites({ appAlreadySubscribed: true })
  })

  it('App ID eksikse Meta çağrısı yapmadan durur', async () => {
    env.WHATSAPP_APP_ID = undefined
    env.META_APP_ID = undefined
    await expectAppError(reconnectA(), 'META_APP_NOT_CONFIGURED', 503)
    assert.equal(calls.length, 0)
  })

  it('özellik bayrağı kapalıyken çalışmaz', async () => {
    env.WHATSAPP_COEXISTENCE_ENABLED = false
    await expectAppError(reconnectA(), 'COEXISTENCE_DISABLED', 503)
    assert.equal(calls.length, 0)
  })

  it('standart akış Business uygulamasındaki numarayı register etmeden durdurur', async () => {
    const before = snapshot('tenant-a')
    await expectAppError(
      connectEmbeddedSignup('tenant-a', 'u', { code: 'c', wabaId: WABA, phoneNumberId: PHONE }, req, {
        fetchImpl: fetchMock
      }),
      'USE_COEXISTENCE_FLOW',
      409
    )
    assert.ok(!calls.some((c) => c.path.endsWith('/subscribed_apps')))
    assertNoForbiddenMetaWrites()
    const a = row('tenant-a')
    assert.equal(a.durum, before.durum)
    assert.equal(a.accessTokenEncrypted, before.accessTokenEncrypted)
  })
})

describe('Coexistence ilk bağlantı', () => {
  it('başka tenanta ait numarayı bağlamaz', async () => {
    phoneListing = [{ id: OTHER_PHONE, display_phone_number: '+90 555 000 00 00' }]
    const beforeB = snapshot('tenant-b')
    await expectAppError(
      connectCoexistence('tenant-c', 'u', { mode: 'ILK_BAGLANTI', code: 'c', wabaId: OTHER_WABA }, req, {
        fetchImpl: fetchMock
      }),
      'PHONE_NUMBER_CONFLICT',
      409
    )
    assert.ok(!calls.some((c) => c.path.endsWith('/subscribed_apps')))
    assert.deepEqual(row('tenant-b'), beforeB)
  })

  it('bağlı tenant ilk bağlantıyı tekrar başlatamaz', async () => {
    await expectAppError(
      connectCoexistence('tenant-a', 'u', { mode: 'ILK_BAGLANTI', code: 'c', wabaId: WABA }, req, {
        fetchImpl: fetchMock
      }),
      'ALREADY_CONNECTED',
      409
    )
    assert.equal(calls.length, 0)
  })

  it('tek numaralı WABA için numarayı çözer ve yeni kayıt oluşturur', async () => {
    baglantilar = baglantilar.filter((r) => r.tenantId !== 'tenant-a')
    await connectCoexistence('tenant-c', 'u', { mode: 'ILK_BAGLANTI', code: 'c', wabaId: WABA }, req, {
      fetchImpl: fetchMock,
      now: () => NOW
    })
    const c = row('tenant-c')
    assert.equal(c.phoneNumberId, PHONE)
    assert.equal(c.connectionMode, 'COEXISTENCE')
    assert.equal(decryptSecret(String(c.accessTokenEncrypted)), 'NEW_TOKEN_SECRET')
    assertNoForbiddenMetaWrites()
  })

  it('çok numaralı WABA ve telefon kimliği yoksa durur', async () => {
    baglantilar = baglantilar.filter((r) => r.tenantId !== 'tenant-a')
    phoneListing = [
      { id: PHONE, display_phone_number: '1' },
      { id: 'phone-2', display_phone_number: '2' }
    ]
    await expectAppError(
      connectCoexistence('tenant-c', 'u', { mode: 'ILK_BAGLANTI', code: 'c', wabaId: WABA }, req, {
        fetchImpl: fetchMock
      }),
      'PHONE_AMBIGUOUS',
      409
    )
    assert.ok(!calls.some((c) => c.path.endsWith('/subscribed_apps')))
  })
})

describe('smb_app_data eşitleme', () => {
  it('24 saat içinde tür başına bir kez istek gönderir', async () => {
    await reconnectA()
    calls = []
    await requestCoexistenceSync('tenant-a', 'u', 'KISILER', req, {
      fetchImpl: fetchMock,
      now: () => new Date(NOW.getTime() + 60_000)
    })
    assert.equal(calls.length, 1)
    assert.equal(calls[0]!.path, `/${PHONE}/smb_app_data`)
    assert.deepEqual(calls[0]!.body, { messaging_product: 'whatsapp', sync_type: 'smb_app_state_sync' })

    await expectAppError(
      requestCoexistenceSync('tenant-a', 'u', 'KISILER', req, { fetchImpl: fetchMock, now: () => NOW }),
      'SYNC_ALREADY_REQUESTED',
      409
    )
    assert.equal(calls.length, 1)

    await requestCoexistenceSync('tenant-a', 'u', 'GECMIS', req, { fetchImpl: fetchMock, now: () => NOW })
    assert.deepEqual(calls[1]!.body, { messaging_product: 'whatsapp', sync_type: 'history' })

    const durum = await getCoexistenceDurum('tenant-a', { now: () => NOW })
    const eslestirme = durum.eslestirme as Record<string, { durum: string } | null>
    assert.equal(eslestirme.KISILER?.durum, 'ISTENDI')
    assert.equal(eslestirme.GECMIS?.durum, 'ISTENDI')
  })

  it('24 saat geçtiyse istek göndermez', async () => {
    await reconnectA()
    calls = []
    await expectAppError(
      requestCoexistenceSync('tenant-a', 'u', 'GECMIS', req, {
        fetchImpl: fetchMock,
        now: () => new Date(NOW.getTime() + COEXISTENCE_SYNC_WINDOW_MS + 1)
      }),
      'SYNC_WINDOW_EXPIRED',
      422
    )
    assert.equal(calls.length, 0)
  })

  it('belirsiz sonuç (5xx) otomatik tekrar denenmez', async () => {
    await reconnectA()
    overrides = (c) => (c.path.endsWith('/smb_app_data') ? { status: 500, body: { error: { message: 'x', code: 1 } } } : undefined)
    await expectAppError(
      requestCoexistenceSync('tenant-a', 'u', 'GECMIS', req, { fetchImpl: fetchMock, now: () => NOW }),
      'SYNC_UNCERTAIN',
      502
    )
    overrides = null
    await expectAppError(
      requestCoexistenceSync('tenant-a', 'u', 'GECMIS', req, { fetchImpl: fetchMock, now: () => NOW }),
      'SYNC_ALREADY_REQUESTED',
      409
    )
  })

  it('kesin red (4xx) sonrası yeniden denenebilir', async () => {
    await reconnectA()
    overrides = (c) => (c.path.endsWith('/smb_app_data') ? { status: 400, body: { error: { message: 'x', code: 100 } } } : undefined)
    await expectAppError(
      requestCoexistenceSync('tenant-a', 'u', 'KISILER', req, { fetchImpl: fetchMock, now: () => NOW }),
      'SYNC_REJECTED',
      502
    )
    overrides = null
    await requestCoexistenceSync('tenant-a', 'u', 'KISILER', req, { fetchImpl: fetchMock, now: () => NOW })
    assert.equal(syncs.filter((s) => s.syncType === 'KISILER').length, 1)
    assert.equal(syncs.find((s) => s.syncType === 'KISILER')!.durum, 'ISTENDI')
  })

  it('yapılandırılmış uygulamadan farklı uygulamanın tokenıyla eşitleme yapılmaz', async () => {
    Object.assign(row('tenant-a'), {
      connectionMode: 'COEXISTENCE',
      coexistenceOnboardedAt: NOW,
      metaAppId: 'baska-app-999'
    })
    await expectAppError(
      requestCoexistenceSync('tenant-a', 'u', 'KISILER', req, { fetchImpl: fetchMock, now: () => NOW }),
      'TOKEN_APP_MISMATCH',
      409
    )
    assert.equal(calls.length, 0)
  })
})

describe('Coexistence webhook olayları', () => {
  function payload(field: string, value: unknown, wabaId = WABA): Record<string, unknown> {
    return { object: 'whatsapp_business_account', entry: [{ id: wabaId, changes: [{ field, value }] }] }
  }

  it('PARTNER_REMOVED yalnızca ilgili tenantı keser, tekrar gelen olay idempotenttir', async () => {
    await reconnectA()
    const beforeB = snapshot('tenant-b')
    const p = payload('account_update', {
      phone_number: '905323171755',
      event: 'PARTNER_REMOVED',
      disconnection_info: { reason: 'PRIMARY_INACTIVITY', initiated_by: 'SYSTEM' }
    })
    const r1 = await processWhatsAppWebhookPayload(p)
    assert.equal(r1.processed, 1)
    const a = row('tenant-a')
    assert.equal(a.durum, 'BAGLANTI_KESILDI')
    assert.equal(a.coexistenceDisconnectReason, 'PRIMARY_INACTIVITY / SYSTEM')
    assert.equal(a.wabaId, WABA)
    assert.equal(a.phoneNumberId, PHONE)
    assert.ok(a.accessTokenEncrypted)
    assert.deepEqual(row('tenant-b'), beforeB)

    const r2 = await processWhatsAppWebhookPayload(p)
    assert.equal(r2.skipped, 1)
    assert.equal(r2.processed, 0)

    await processWhatsAppWebhookPayload(payload('account_update', { phone_number: '905323171755', event: 'ACCOUNT_RECONNECTED' }))
    assert.equal(row('tenant-a').durum, 'BAGLI')
    assert.equal(row('tenant-a').coexistenceDisconnectedAt, null)
  })

  it('aynı WABA birden fazla tenanta eşleşiyorsa ve numara belirsizse rota yok', async () => {
    row('tenant-b').wabaId = WABA
    const r = await processWhatsAppWebhookPayload(payload('account_update', { event: 'PARTNER_REMOVED' }))
    assert.equal(r.skipped, 1)
    assert.equal(row('tenant-a').durum, 'BAGLI')
    assert.equal(row('tenant-b').durum, 'BAGLI')
    assert.equal(events[0]!.errorCode, 'NO_ROUTE')
  })

  it('history ilerlemesini sayar, mesaj içeriği saklamaz', async () => {
    await reconnectA()
    await requestCoexistenceSync('tenant-a', 'u', 'GECMIS', req, { fetchImpl: fetchMock, now: () => NOW })
    const value = {
      messaging_product: 'whatsapp',
      metadata: { display_phone_number: '905323171755', phone_number_id: PHONE },
      history: [
        {
          metadata: { phase: 0, chunk_order: 1, progress: 55 },
          threads: [{ id: '905551112233', messages: [{ id: 'm1', text: { body: 'GIZLI_ICERIK' } }, { id: 'm2' }, { id: 'm3' }] }]
        }
      ]
    }
    const r = await processWhatsAppWebhookPayload(payload('history', value))
    assert.equal(r.processed, 1)
    const gecmis = syncs.find((s) => s.syncType === 'GECMIS')!
    assert.equal(gecmis.progress, 55)
    assert.equal(gecmis.itemsReceived, 3)
    assert.ok(!JSON.stringify({ events, syncs, baglantilar }).includes('GIZLI_ICERIK'))
  })

  it('history paylaşımı reddedilirse durum REDDEDILDI olur', async () => {
    await reconnectA()
    await requestCoexistenceSync('tenant-a', 'u', 'GECMIS', req, { fetchImpl: fetchMock, now: () => NOW })
    await processWhatsAppWebhookPayload(
      payload('history', {
        metadata: { phone_number_id: PHONE },
        history: [{ errors: [{ code: 2593109, title: 'History sharing is turned off' }] }]
      })
    )
    assert.equal(syncs.find((s) => s.syncType === 'GECMIS')!.durum, 'REDDEDILDI')
  })

  it('smb_app_state_sync ve smb_message_echoes kişi/mesaj verisi yazmadan işlenir', async () => {
    await reconnectA()
    await requestCoexistenceSync('tenant-a', 'u', 'KISILER', req, { fetchImpl: fetchMock, now: () => NOW })
    const r1 = await processWhatsAppWebhookPayload(
      payload('smb_app_state_sync', {
        metadata: { phone_number_id: PHONE },
        state_sync: [
          { type: 'contact', contact: { full_name: 'GIZLI_AD', phone_number: '905551112233' }, action: 'add' },
          { type: 'contact', contact: { full_name: 'X', phone_number: '905551112234' }, action: 'add' }
        ]
      })
    )
    const r2 = await processWhatsAppWebhookPayload(
      payload('smb_message_echoes', {
        metadata: { phone_number_id: PHONE },
        message_echoes: [{ from: '905323171755', to: '905551112233', id: 'wamid.1', type: 'text', text: { body: 'GIZLI_ICERIK' } }]
      })
    )
    assert.equal(r1.processed, 1)
    assert.equal(r2.processed, 1)
    assert.equal(syncs.find((s) => s.syncType === 'KISILER')!.itemsReceived, 2)
    const stored = JSON.stringify({ events, syncs, baglantilar })
    assert.ok(!stored.includes('GIZLI_AD'))
    assert.ok(!stored.includes('GIZLI_ICERIK'))
    assert.ok(!stored.includes('905551112233'))
  })

  it('farklı WABA ile gelen phone_number_id başka tenanta yönlendirilmez', async () => {
    const r = await processWhatsAppWebhookPayload(
      payload('smb_message_echoes', { metadata: { phone_number_id: PHONE }, message_echoes: [] }, OTHER_WABA)
    )
    assert.equal(r.skipped, 1)
    assert.equal(events[0]!.errorCode, 'NO_ROUTE')
  })
})

describe('Webhook imzası', () => {
  it('geçerli ve önceki App Secret kabul edilir, başka secret reddedilir', () => {
    const body = Buffer.from('{"object":"whatsapp_business_account"}')
    const sign = (s: string) => 'sha256=' + createHmac('sha256', s).update(body).digest('hex')
    const secrets = webhookAppSecrets()
    assert.equal(secrets.length, 2)
    assert.ok(verifyMetaSignatureAny(body, sign('mk-app-secret-test'), secrets))
    assert.ok(verifyMetaSignatureAny(body, sign('mk-app-secret-old'), secrets))
    assert.ok(!verifyMetaSignatureAny(body, sign('mailcenter-secret'), secrets))
  })
})

describe('Standart Bağlan akışı (Business uygulamasında olmayan numara)', () => {
  function connectC(phoneNumberId = PHONE): Promise<Record<string, unknown>> {
    return connectEmbeddedSignup('tenant-c', 'u', { code: 'c', wabaId: WABA, phoneNumberId }, req, {
      fetchImpl: fetchMock
    })
  }

  beforeEach(() => {
    baglantilar = baglantilar.filter((r) => r.tenantId !== 'tenant-a')
    phoneIsOnBizApp = false
  })

  it('Cloud API kayıtlı numarayı register olmadan bağlar; teslim telefon override ile', async () => {
    const result = await connectC()
    const c = row('tenant-c')
    assert.equal(c.durum, 'BAGLI')
    assert.equal(c.metaAppId, 'mk-app-111')
    assert.equal(c.connectionMode, 'CLOUD_API')
    assert.equal(c.webhookOverrideActive, true)
    assert.equal(c.webhookOverrideCallback, MK_URL)
    assert.equal(result.kayitGerekli, false)
    assert.equal(phoneOverrideWrites().length, 1)
    assertNoForbiddenMetaWrites({ appAlreadySubscribed: true })
  })

  it('webhook teslimi kurulamazsa bağlantı kaydedilmez', async () => {
    overrides = (c) =>
      c.method === 'GET' && c.path === `/${WABA}/subscribed_apps`
        ? { status: 403, body: { error: { message: 'denied', code: 200 } } }
        : undefined
    await expectAppError(connectC(), 'WEBHOOK_DELIVERY_FAILED', 502)
    assert.equal(baglantilar.find((r) => r.tenantId === 'tenant-c')?.accessTokenEncrypted ?? null, null)
    assert.equal(phoneOverrideWrites().length, 0)
  })

  it('kayıtsız numarada otomatik register yapmaz, ONAY_BEKLIYOR bırakır', async () => {
    phonePlatform = 'NOT_APPLICABLE'
    const result = await connectC()
    assert.equal(row('tenant-c').durum, 'ONAY_BEKLIYOR')
    assert.equal(result.kayitGerekli, true)
    assertNoForbiddenMetaWrites()
  })

  it('PIN ile açık telefon kaydı yeniden doğrulayarak yapılır', async () => {
    phonePlatform = 'NOT_APPLICABLE'
    await connectC()
    calls = []
    overrides = (c) => {
      if (c.method === 'POST' && c.path === `/${PHONE}/register`) {
        phonePlatform = 'CLOUD_API'
        return { status: 200, body: { success: true } }
      }
      return undefined
    }
    await completePhoneRegistration('tenant-c', 'u', '123456', req, { fetchImpl: fetchMock })
    const register = calls.filter((x) => x.path === `/${PHONE}/register`)
    assert.equal(register.length, 1)
    assert.deepEqual(register[0]!.body, { messaging_product: 'whatsapp', pin: '123456' })
    assert.equal(row('tenant-c').durum, 'BAGLI')
    assert.ok(calls.findIndex((x) => x.path === `/${WABA}/phone_numbers`) < calls.findIndex((x) => x.path.endsWith('/register')))
  })

  it('numara sonradan Business uygulamasına geçtiyse register yapmaz', async () => {
    phonePlatform = 'NOT_APPLICABLE'
    await connectC()
    calls = []
    phoneIsOnBizApp = true
    await expectAppError(
      completePhoneRegistration('tenant-c', 'u', '123456', req, { fetchImpl: fetchMock }),
      'USE_COEXISTENCE_FLOW',
      409
    )
    assertNoForbiddenMetaWrites()
    assert.equal(row('tenant-c').durum, 'ONAY_BEKLIYOR')
  })

  it('code exchange başarısızsa mevcut bağlı kaydı değiştirmez', async () => {
    seed()
    const before = snapshot('tenant-a')
    overrides = (c) =>
      c.path === '/oauth/access_token' ? { status: 400, body: { error: { message: 'bad', code: 100 } } } : undefined
    await expectAppError(
      connectEmbeddedSignup('tenant-a', 'u', { code: 'c', wabaId: WABA, phoneNumberId: PHONE }, req, {
        fetchImpl: fetchMock
      }),
      'CODE_EXCHANGE_FAILED',
      502
    )
    assert.deepEqual(row('tenant-a'), before)
  })

  it('başka numara bağlıyken yeni numarayı bağlamaz', async () => {
    seed()
    await expectAppError(
      connectEmbeddedSignup('tenant-a', 'u', { code: 'c', wabaId: WABA, phoneNumberId: 'yeni-phone' }, req, {
        fetchImpl: fetchMock
      }),
      'DIFFERENT_NUMBER_CONNECTED',
      409
    )
    assert.equal(calls.length, 0)
  })

  it('telefon WABA’ya ait değilse abonelik yapmaz', async () => {
    phoneListing = [{ id: 'baska', display_phone_number: '1' }]
    await expectAppError(connectC(), 'IDENTITY_MISMATCH', 409)
    assert.ok(!calls.some((c) => c.path.endsWith('/subscribed_apps')))
  })
})

describe('Bağlantıyı doğrula', () => {
  it('ON_PREMISE numarayı BAGLI’ya yükseltmez ve mevcut durumu bozmaz', async () => {
    phonePlatform = 'ON_PREMISE'
    const r = await verifyConnection('tenant-a', 'u', req, { fetchImpl: fetchMock })
    assert.equal(r.cloudApiHazir, false)
    assert.equal(row('tenant-a').durum, 'BAGLI')
    assert.match(String(row('tenant-a').sonHataOzeti), /platform_type=ON_PREMISE/)
  })

  it('Graph hatasında bağlantıyı HATA’ya düşürmez', async () => {
    overrides = (c) => (c.path === `/${PHONE}` ? { status: 500, body: { error: { message: 'x', code: 1 } } } : undefined)
    await expectAppError(verifyConnection('tenant-a', 'u', req, { fetchImpl: fetchMock }), 'VERIFY_FAILED', 502)
    assert.equal(row('tenant-a').durum, 'BAGLI')
  })

  it('CLOUD_API + CONNECTED ise BAGLI ve hata özeti temiz', async () => {
    row('tenant-a').durum = 'HATA'
    const r = await verifyConnection('tenant-a', 'u', req, { fetchImpl: fetchMock })
    assert.equal(r.cloudApiHazir, true)
    assert.equal(row('tenant-a').durum, 'BAGLI')
    assert.equal(row('tenant-a').sonHataOzeti, null)
  })
})

describe('Admin webhook override koruması', () => {
  it('yapılandırılmış uygulamadan farklı uygulamanın tokenıyla subscribed_apps yazılmaz', async () => {
    row('tenant-a').metaAppId = 'baska-app-999'
    await expectAppError(
      enableAdminWhatsAppWebhookOverride('admin', 'tenant-a', req, { fetchImpl: fetchMock }),
      'TOKEN_APP_MISMATCH',
      409
    )
    await expectAppError(
      disableAdminWhatsAppWebhookOverride('admin', 'tenant-a', req, { fetchImpl: fetchMock }),
      'TOKEN_APP_MISMATCH',
      409
    )
    assert.equal(calls.length, 0)
  })

  it('ortak MailCenter Meta uygulamasıyla alınmış token engellenmez', async () => {
    env.WHATSAPP_APP_ID = '2493992971050837'
    row('tenant-a').metaAppId = '2493992971050837'
    let code: string | undefined
    try {
      await enableAdminWhatsAppWebhookOverride('admin', 'tenant-a', req, { fetchImpl: fetchMock })
    } catch (e) {
      code = (e as { code?: string }).code
    }
    assert.notEqual(code, 'TOKEN_APP_MISMATCH')
    assert.ok(calls.length > 0)
  })
})

describe('Meta durum yoklaması', () => {
  it('yalnızca GET atar; teslim kaybını uyarı olarak yazar, durum/token değişmez', async () => {
    await reconnectA()
    const tokenBefore = row('tenant-a').accessTokenEncrypted
    phoneOverride[PHONE] = undefined
    calls = []
    const r = await pollConnectionMetaStatus(row('tenant-a') as never, { fetchImpl: fetchMock, now: () => NOW })
    assert.ok(calls.every((c) => c.method === 'GET'))
    assert.equal(r.routing?.routedToMuvekkil, false)
    assert.equal(r.routing?.source, 'APP_CALLBACK')
    const a = row('tenant-a')
    assert.equal(a.durum, 'BAGLI')
    assert.equal(a.accessTokenEncrypted, tokenBefore)
    assert.equal(a.webhookOverrideActive, false)
    assert.match(String(a.sonHataOzeti), /Müvekkil Kasa'ya yönlü değil/)
  })

  it('uygulama callback’i Müvekkil Kasa olduğunda override olmadan da yönlü sayılır', async () => {
    await reconnectA()
    phoneOverride[PHONE] = undefined
    appCallback = MK_URL
    const r = await pollConnectionMetaStatus(row('tenant-a') as never, { fetchImpl: fetchMock, now: () => NOW })
    assert.equal(r.routing?.routedToMuvekkil, true)
    assert.equal(r.routing?.accountEventsToMuvekkil, true)
    assert.deepEqual(r.uyarilar, [])
    assert.equal(row('tenant-a').sonHataOzeti, null)
  })

  it('token reddedilirse yalnızca uyarı yazar', async () => {
    await reconnectA()
    overrides = (c) => (c.method === 'GET' && c.path === `/${PHONE}` ? { status: 401, body: { error: { message: 'x', code: 190 } } } : undefined)
    const r = await pollConnectionMetaStatus(row('tenant-a') as never, { fetchImpl: fetchMock, now: () => NOW })
    assert.equal(r.tokenHatasi, true)
    assert.equal(row('tenant-a').durum, 'BAGLI')
    assert.match(String(row('tenant-a').sonHataOzeti), /yeniden bağlantı gerekebilir/)
  })
})

describe('Gelen/giden mesaj ölçümü', () => {
  it('yalnızca kendi tenantının olaylarını ve bağlantı sonrası mesajları sayar', async () => {
    await reconnectA()
    Object.assign(row('tenant-a'), { phoneStatus: 'CONNECTED', platformType: 'CLOUD_API' })
    const after = new Date(NOW.getTime() + 60_000)
    gelenMesajlar.push(
      { tenantId: 'tenant-a', baglantiId: 'bag-a', receivedAt: after },
      { tenantId: 'tenant-b', baglantiId: 'bag-b', receivedAt: after }
    )
    events.push(
      { id: 'e1', tenantId: 'tenant-a', eventType: 'status', statusRaw: 'delivered', createdAt: after },
      { id: 'e2', tenantId: 'tenant-b', eventType: 'status', statusRaw: 'read', createdAt: after }
    )
    const a = await getMessagingHealth('tenant-a', { now: () => after })
    const kritA = a.basariKriterleri as Record<string, boolean>
    assert.deepEqual(kritA, {
      bagli: true,
      metaConnectedCloudApi: true,
      gelenMesajAlindi: true,
      gidenMesajTeslimEdildi: true
    })
    assert.equal(a.son24SaatGelenMesaj, 1)
    assert.equal(a.sonOkunduAt, null)

    const b = await getMessagingHealth('tenant-b', { now: () => after })
    assert.equal((b.basariKriterleri as Record<string, boolean>).metaConnectedCloudApi, false)
  })

  it('bağlantı öncesi mesajlar başarı sayılmaz', async () => {
    await reconnectA()
    gelenMesajlar.push({ tenantId: 'tenant-a', baglantiId: 'bag-a', receivedAt: new Date(NOW.getTime() - 60_000) })
    const a = await getMessagingHealth('tenant-a', { now: () => NOW })
    assert.equal((a.basariKriterleri as Record<string, boolean>).gelenMesajAlindi, false)
  })
})

describe('Canlıya geçiş kontrolü', () => {
  const MC_APP = '2493992971050837'
  const live = {
    expectedAppId: MC_APP,
    muvekkilWebhookUrl: MK_URL,
    subscribedAppIds: [MC_APP]
  }

  it('bugünkü durum (ON_PREMISE, webhook MailCenter programında) hazır değil', () => {
    const r = evaluateGoLive({
      ...live,
      phone: { status: 'CONNECTED', platform_type: 'ON_PREMISE', is_on_biz_app: true },
      webhookConfiguration: { phoneNumber: null, whatsappBusinessAccount: null, application: MAILCENTER_PROGRAM_URL }
    })
    assert.equal(r.ready, false)
    assert.deepEqual(
      r.checks.filter((c) => !c.ok).map((c) => c.key),
      ['platformCloudApi', 'webhookMuvekkileYonlu']
    )
    assert.equal(r.info.ortakMetaUygulamasi, true)
    assert.equal(r.info.teslimKaynagi, 'APP_CALLBACK')
  })

  it('MailCenter Meta App ID ile telefon override Müvekkil’e yönlüyse hazır', () => {
    const r = evaluateGoLive({
      ...live,
      phone: { status: 'CONNECTED', platform_type: 'CLOUD_API', is_on_biz_app: true },
      webhookConfiguration: { phoneNumber: MK_URL, whatsappBusinessAccount: null, application: MAILCENTER_PROGRAM_URL }
    })
    assert.equal(r.ready, true)
    assert.equal(r.info.teslimKaynagi, 'PHONE_OVERRIDE')
    assert.equal(r.info.hesapVeSablonOlaylariMuvekkile, false)
  })

  it('WABA override başka adrese yönlüyse ve telefon override yoksa hazır değil', () => {
    const r = evaluateGoLive({
      ...live,
      phone: { status: 'CONNECTED', platform_type: 'CLOUD_API', is_on_biz_app: true },
      webhookConfiguration: { phoneNumber: null, whatsappBusinessAccount: MAILCENTER_PROGRAM_URL, application: MK_URL }
    })
    assert.equal(r.ready, false)
    assert.equal(r.info.teslimKaynagi, 'WABA_OVERRIDE')
  })

  it('kontrol yalnızca GET isteği yapar', async () => {
    phoneOverride[PHONE] = MK_URL
    const r = await runGoLiveCheck({
      wabaId: WABA,
      phoneNumberId: PHONE,
      accessToken: 'tok',
      expectedAppId: 'mk-app-111',
      muvekkilWebhookUrl: MK_URL,
      fetchImpl: fetchMock
    })
    assert.equal(r.ready, true)
    assert.ok(calls.every((c) => c.method === 'GET'))
  })
})
