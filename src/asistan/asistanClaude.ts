/**
 * Claude (Anthropic) Messages API — bağımlılıksız, fetch ile.
 * Anahtar: ortam değişkeni ANTHROPIC_API_KEY (Coolify). Model: ASISTAN_MODEL (varsayılan aşağıda).
 */
import { AppError } from '../middleware/errorHandler.js'

export type ClaudeContent =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'tool_result'; tool_use_id: string; content: string; is_error?: boolean }
  | { type: 'image'; source: { type: 'base64'; media_type: string; data: string } }
  | { type: 'document'; source: { type: 'base64'; media_type: 'application/pdf'; data: string } }

export type ClaudeMessage = { role: 'user' | 'assistant'; content: string | ClaudeContent[] }

export type ClaudeTool = { name: string; description: string; input_schema: Record<string, unknown> }

export type ClaudeResponse = {
  content: ClaudeContent[]
  stop_reason: string | null
  usage?: { input_tokens: number; output_tokens: number }
}

const VARSAYILAN_MODEL = 'claude-sonnet-5-5'

export function asistanYapilandirildiMi(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY?.trim())
}

export async function claudeCagir(args: {
  system: string
  messages: ClaudeMessage[]
  tools: ClaudeTool[]
  maxTokens?: number
}): Promise<ClaudeResponse> {
  const key = process.env.ANTHROPIC_API_KEY?.trim()
  if (!key) {
    throw new AppError(503, 'Asistan şu an kullanılamıyor (yapılandırılmamış).', 'ASISTAN_NOT_CONFIGURED')
  }
  const model = process.env.ASISTAN_MODEL?.trim() || VARSAYILAN_MODEL
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 60_000)
  let res: Response
  try {
    res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      signal: ctrl.signal,
      headers: {
        'content-type': 'application/json',
        'x-api-key': key,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify({
        model,
        max_tokens: args.maxTokens ?? 2048,
        system: args.system,
        tools: args.tools,
        messages: args.messages
      })
    })
  } catch (e) {
    console.error('[asistan] Claude bağlantı hatası', e instanceof Error ? e.message : e)
    throw new AppError(503, 'Asistan şu an yanıt veremiyor. Lütfen biraz sonra tekrar deneyin.', 'ASISTAN_UNAVAILABLE')
  } finally {
    clearTimeout(timer)
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    // Anahtar/limit sorunlarını sunucu loguna net yaz (anahtar değeri asla yazılmaz).
    console.error(`[asistan] Claude HTTP ${res.status}: ${body.slice(0, 500)}`)
    if (res.status === 401 || res.status === 403) {
      throw new AppError(503, 'Asistan şu an kullanılamıyor (API anahtarı geçersiz veya süresi dolmuş).', 'ASISTAN_KEY_INVALID')
    }
    throw new AppError(503, 'Asistan şu an yanıt veremiyor. Lütfen biraz sonra tekrar deneyin.', 'ASISTAN_UNAVAILABLE')
  }
  return (await res.json()) as ClaudeResponse
}
