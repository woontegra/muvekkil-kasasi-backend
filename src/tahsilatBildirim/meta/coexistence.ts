import { graphFetch, type GraphRequestResult } from './graphClient.js'

/**
 * Coexistence Graph çağrıları. Bu modül bilinçli olarak register, deregister, migrate veya
 * DELETE subscribed_apps içermez: telefondaki WhatsApp Business uygulaması kaydı Meta'nın
 * onboarding akışında kalır. Webhook aboneliği/teslimi webhookDelivery.ts'tedir.
 */

export type PhoneCoexistenceStatus = {
  id: string
  displayPhoneNumber: string | null
  verifiedName: string | null
  status: string | null
  platformType: string | null
  isOnBizApp: boolean | null
  codeVerificationStatus: string | null
}

export type WabaPhoneNumber = {
  id: string
  displayPhoneNumber: string | null
  verifiedName: string | null
}

export type SmbAppDataSyncType = 'smb_app_state_sync' | 'history'

function str(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null
}

export async function fetchPhoneCoexistenceStatus(
  phoneNumberId: string,
  accessToken: string,
  fetchImpl?: typeof fetch
): Promise<{ ok: boolean; data: PhoneCoexistenceStatus | null; errorSummary: string | null }> {
  const result = await graphFetch<Record<string, unknown>>(encodeURIComponent(phoneNumberId), {
    method: 'GET',
    accessToken,
    query: {
      fields:
        'id,display_phone_number,verified_name,status,platform_type,is_on_biz_app,code_verification_status'
    },
    fetchImpl
  })
  if (!result.ok || !result.data) {
    return { ok: false, data: null, errorSummary: result.errorSummary }
  }
  const d = result.data
  return {
    ok: true,
    data: {
      id: str(d.id) ?? phoneNumberId,
      displayPhoneNumber: str(d.display_phone_number),
      verifiedName: str(d.verified_name),
      status: str(d.status),
      platformType: str(d.platform_type),
      isOnBizApp: typeof d.is_on_biz_app === 'boolean' ? d.is_on_biz_app : null,
      codeVerificationStatus: str(d.code_verification_status)
    },
    errorSummary: null
  }
}

export async function listWabaPhoneNumbers(
  wabaId: string,
  accessToken: string,
  fetchImpl?: typeof fetch
): Promise<{ ok: boolean; data: WabaPhoneNumber[]; errorSummary: string | null }> {
  const result = await graphFetch<{ data?: Array<Record<string, unknown>> }>(
    `${encodeURIComponent(wabaId)}/phone_numbers`,
    {
      method: 'GET',
      accessToken,
      query: { fields: 'id,display_phone_number,verified_name', limit: '100' },
      fetchImpl
    }
  )
  if (!result.ok) {
    return { ok: false, data: [], errorSummary: result.errorSummary }
  }
  const rows = Array.isArray(result.data?.data) ? result.data!.data! : []
  const data: WabaPhoneNumber[] = []
  for (const r of rows) {
    const id = str(r.id)
    if (!id) continue
    data.push({
      id,
      displayPhoneNumber: str(r.display_phone_number),
      verifiedName: str(r.verified_name)
    })
  }
  return { ok: true, data, errorSummary: null }
}

/** POST /{PHONE}/smb_app_data — Meta, onboarding başına tür başına tek istek kabul eder. */
export async function requestSmbAppDataSync(
  phoneNumberId: string,
  accessToken: string,
  syncType: SmbAppDataSyncType,
  fetchImpl?: typeof fetch
): Promise<GraphRequestResult<{ messaging_product?: string; request_id?: string }>> {
  return graphFetch<{ messaging_product?: string; request_id?: string }>(
    `${encodeURIComponent(phoneNumberId)}/smb_app_data`,
    {
      method: 'POST',
      accessToken,
      body: { messaging_product: 'whatsapp', sync_type: syncType },
      fetchImpl
    }
  )
}
