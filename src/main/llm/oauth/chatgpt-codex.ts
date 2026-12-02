import { homedir } from 'os'
import { existsSync, readFileSync } from 'fs'
import { join } from 'path'
import type { LLMProvider, ProviderTestResult, StreamChatParams } from '../provider'
import type { ChatMessage } from '@shared/types'
import type { ResponseInput } from 'openai/resources/responses/responses'

/**
 * ChatGPT через Codex OAuth («Sign in with ChatGPT»).
 *
 * Режим codex-cli: переиспользуем готовый логин Codex CLI из ~/.codex/auth.json
 * и обращаемся к бэкенду Codex (https://chatgpt.com/backend-api/codex/responses),
 * который списывается с подписки ChatGPT.
 *
 * ВАЖНО: путь неофициальный для сторонних приложений. Запрос имитирует форму
 * Codex CLI (заголовки/instructions); OpenAI может изменить проверку в любой момент,
 * и тогда этот файл нужно будет обновить. Только личный аккаунт, без пула токенов.
 */

const CODEX_BASE_URL = 'https://chatgpt.com/backend-api/codex'

/** Рекомендуемая по умолчанию модель для ChatGPT-аккаунта (GPT-5.6 Sol, GA июль 2026). */
export const DEFAULT_CODEX_MODEL = 'gpt-5.6-sol'

/** Модели Codex, которые бэкенд ChatGPT-аккаунта уже не принимает (свёрнуты в пользу GPT-5.6). */
const DEPRECATED_CODEX_MODELS = new Set([
  'gpt-5-codex',
  'gpt-5',
  'gpt-5.1-codex',
  'gpt-5.2-codex',
  'gpt-5.3-codex',
  'gpt-5.3-codex-spark',
  'gpt-5.4',
  'gpt-5.4-mini',
  'gpt-5.5',
  // Голый алиас gpt-5.6 Codex-бэкенд отклоняет (400) — нужен явный -sol.
  'gpt-5.6'
])

/** Заменяет пустую/устаревшую модель на поддерживаемую, иначе оставляет как есть. */
export function normalizeCodexModel(model?: string): string {
  const m = (model ?? '').trim()
  if (!m || DEPRECATED_CODEX_MODELS.has(m)) return DEFAULT_CODEX_MODEL
  return m
}

interface CodexAuth {
  access_token: string
  account_id?: string
}

function codexAuthPath(): string {
  return join(homedir(), '.codex', 'auth.json')
}

/** Читает токен из ~/.codex/auth.json (структура зависит от версии Codex CLI). */
export function readCodexAuth(): CodexAuth | null {
  const p = codexAuthPath()
  if (!existsSync(p)) return null
  try {
    const raw = JSON.parse(readFileSync(p, 'utf-8'))
    const access =
      raw?.tokens?.access_token ?? raw?.access_token ?? raw?.OPENAI_API_KEY ?? null
    if (!access) return null
    const accountId =
      raw?.tokens?.account_id ??
      raw?.account_id ??
      accountIdFromJwt(raw?.tokens?.id_token ?? raw?.id_token)
    return { access_token: access, account_id: accountId ?? undefined }
  } catch {
    return null
  }
}

/** Достаёт chatgpt_account_id из claims id_token (JWT), если он там есть. */
function accountIdFromJwt(idToken?: string): string | null {
  if (!idToken) return null
  try {
    const payload = JSON.parse(Buffer.from(idToken.split('.')[1], 'base64').toString('utf-8'))
    return (
      payload?.['https://api.openai.com/auth']?.chatgpt_account_id ??
      payload?.chatgpt_account_id ??
      null
    )
  } catch {
    return null
  }
}

export function isCodexAvailable(): boolean {
  return readCodexAuth() !== null
}

export class ChatGptCodexProvider implements LLMProvider {
  readonly name = 'ChatGPT (Codex)'
  private defaultModel: string

  constructor(opts: { model: string }) {
    this.defaultModel = normalizeCodexModel(opts.model)
  }

  private buildInput(messages: ChatMessage[]): { instructions: string; input: ResponseInput } {
    // Склеиваем ВСЕ system-сообщения (базовый промпт + контекст базы знаний и т.п.).
    // Иначе второй system-месседж (материалы базы) терялся, и Codex отвечал без источников.
    const system = messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n\n')
    const rest = messages.filter((m) => m.role !== 'system')
    const input = rest.map((m): ResponseInput[number] => ({
      type: 'message',
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: m.images?.length && m.role === 'user'
        ? [
            { type: 'input_text', text: m.content },
            ...m.images.map((img) => ({ type: 'input_image' as const, image_url: img.dataUrl, detail: 'auto' as const }))
          ]
        : m.content
    }))
    return { instructions: system.trim() || 'Отвечай кратко и по существу.', input }
  }

  async streamChat(params: StreamChatParams): Promise<void> {
    const auth = readCodexAuth()
    if (!auth) {
      throw new Error(
        'Не найден логин Codex. Установите Codex CLI и выполните `codex login`, ' +
          'либо выберите другой провайдер в настройках.'
      )
    }
    const { instructions, input } = this.buildInput(params.messages)

    const res = await fetch(`${CODEX_BASE_URL}/responses`, {
      method: 'POST',
      signal: params.signal,
      headers: {
        Authorization: `Bearer ${auth.access_token}`,
        'Content-Type': 'application/json',
        ...(auth.account_id ? { 'chatgpt-account-id': auth.account_id } : {}),
        // Заголовки, которыми Codex CLI помечает себя. При изменениях со стороны
        // OpenAI их, возможно, придётся обновить.
        originator: 'codex_cli_rs',
        'OpenAI-Beta': 'responses=experimental',
        session_id: crypto.randomUUID(),
        accept: 'text/event-stream'
      },
      body: JSON.stringify({
        // Нормализуем и модель из настроек: устаревшие имена бэкенд отклонит.
        model: normalizeCodexModel(params.model || this.defaultModel),
        instructions,
        input,
        stream: true,
        store: false
      })
    })

    if (res.status === 401 || res.status === 403) {
      throw new Error(`Codex вернул HTTP ${res.status}. Выполните \`codex login\` и проверьте доступ к модели.`)
    }
    if (!res.ok || !res.body) {
      const detail = res.ok ? '' : await res.text().catch(() => '')
      throw new Error(`Codex backend вернул HTTP ${res.status}. ${detail.slice(0, 200)}`)
    }

    await parseResponsesSse(res.body, params.onDelta)
  }

  async test(): Promise<ProviderTestResult> {
    if (!isCodexAvailable()) {
      return { ok: false, message: 'Логин Codex не найден (~/.codex/auth.json).' }
    }
    const signal = AbortSignal.timeout(20_000)
    try {
      let out = ''
      await this.streamChat({
        model: this.defaultModel,
        signal,
        messages: [{ role: 'user', content: 'Ответь одним словом: ok' }],
        onDelta: (t) => (out += t)
      })
      if (!out.trim()) return { ok: false, message: 'Codex вернул пустой ответ. Проверьте выбранную модель.' }
      return { ok: true, message: `Ответ получен: ${out.trim().slice(0, 40)}` }
    } catch (err) {
      return {
        ok: false,
        message: signal.aborted ? 'Проверка Codex не завершилась за 20 секунд. Повторите попытку.' :
          err instanceof Error ? err.message : String(err)
      }
    }
  }
}

/** Разбирает SSE потока Responses API и вытаскивает текстовые дельты. */
async function parseResponsesSse(
  body: ReadableStream<Uint8Array>,
  onDelta: (t: string) => void
): Promise<void> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true })
      const events = buffer.split(/\r?\n\r?\n/)
      buffer = done ? '' : events.pop() ?? ''
      for (const event of events) {
        const data = event.split(/\r?\n/)
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trimStart()).join('\n')
        if (!data || data === '[DONE]') continue
        const json = JSON.parse(data)
        if (json.type === 'response.completed') return
        if (json.type === 'response.failed' || json.type === 'response.incomplete' || json.type === 'error') {
          const detail = json.response?.error?.message ?? json.message ?? json.response?.incomplete_details?.reason
          throw new Error(typeof detail === 'string' ? `Codex: ${detail.slice(0, 300)}` : 'Codex не завершил ответ.')
        }
        if (json.type === 'response.output_text.delta' && typeof json.delta === 'string') {
          onDelta(json.delta)
        }
      }
      if (done) throw new Error('Поток Codex прервался до завершения ответа. Повторите запрос.')
    }
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}
