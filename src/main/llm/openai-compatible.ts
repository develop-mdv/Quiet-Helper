import OpenAI from 'openai'
import type { LLMProvider, ProviderTestResult, StreamChatParams } from './provider'
import { toOpenAiMessages } from './provider'
import { apiErrorStatus, runApiRequest } from '../apiRequest'
import { cloudError, ensureCloudAccess, requireCloudToken } from '../quietCloud'

/** Клиент для OpenAI-совместимого /chat/completions. */
export class OpenAiCompatProvider implements LLMProvider {
  readonly name = 'OpenAI-совместимый API'
  private client: OpenAI
  private defaultModel: string
  private managedToken?: string

  constructor(opts: { baseUrl: string; apiKey?: string; model: string; managed?: boolean }) {
    this.defaultModel = opts.model.trim()
    this.managedToken = opts.managed ? opts.apiKey : undefined
    this.client = new OpenAI({
      apiKey: opts.apiKey ?? '',
      baseURL: opts.baseUrl,
      organization: null,
      project: null,
      defaultHeaders: opts.apiKey ? undefined : { Authorization: null },
      // Retries are coordinated process-wide so all API-key consumers share
      // the same concurrency limit and Retry-After pause.
      ...(opts.managed ? { fetch: ((input, init) => fetch(input, { ...init, redirect: 'error' })) as typeof fetch } : {}),
      maxRetries: 0,
      timeout: 60_000
    })
  }

  async streamChat(params: StreamChatParams): Promise<void> {
    let emitted = false
    const token = this.managedToken
    if (token) await ensureCloudAccess(token)
    try {
      await runApiRequest(
        async () => {
          if (token) requireCloudToken(token)
          const request = {
            model: token ? this.defaultModel : params.model.trim() || this.defaultModel,
            messages: toOpenAiMessages(params.messages) as never,
            stream: true as const
          }
          const options = { signal: params.signal }
          const tokenLimit = params.maxTokens ?? 1600
          const stream = await this.client.chat.completions.create({ ...request, max_tokens: tokenLimit }, options)
            .catch((error: unknown) => {
              if (!token && error instanceof OpenAI.BadRequestError &&
                  (error.param === 'max_tokens' || error.message.includes('max_completion_tokens'))) {
                return this.client.chat.completions.create({ ...request, max_completion_tokens: tokenLimit }, options)
              }
              throw error
            })

          let finished = false
          for await (const chunk of stream) {
            const choice = chunk.choices?.[0]
            if (choice?.finish_reason) finished = true
            const delta = choice?.delta?.content
            if (delta) {
              emitted = true
              params.onDelta(delta)
            }
          }
          if (!finished && !params.signal?.aborted) {
            throw new OpenAI.APIConnectionError({ message: 'Поток API прервался до конца ответа.' })
          }
        },
        { signal: params.signal, retryIf: () => !emitted, ...(token ? { maxAttempts: 1 } : {}) }
      )
    } catch (error) {
      if (token && !params.signal?.aborted) throw cloudError(apiErrorStatus(error))
      throw error
    }
  }

  async test(): Promise<ProviderTestResult> {
    const signal = AbortSignal.timeout(20_000)
    try {
      let received = ''
      await this.streamChat({
        model: this.defaultModel,
        maxTokens: 128,
        signal,
        messages: [{ role: 'user', content: 'Ответь одним словом: ok' }],
        onDelta: (t) => {
          received += t
        }
      })
      if (!received.trim()) return { ok: false, message: 'Модель вернула пустой ответ. Проверьте выбранную модель.' }
      return { ok: true, message: `Ответ получен: ${received.trim().slice(0, 40)}` }
    } catch (err) {
      return {
        ok: false,
        message: signal.aborted ? 'Проверка API не завершилась за 20 секунд. Повторите попытку.' : describeError(err)
      }
    }
  }
}

export function describeError(err: unknown): string {
  switch (apiErrorStatus(err)) {
    case 401:
      return 'HTTP 401. Проверьте API-ключ в настройках подключения.'
    case 402:
      return 'HTTP 402. На балансе API-провайдера недостаточно средств.'
    case 403:
      return 'HTTP 403. У API-ключа нет доступа к выбранной модели или эндпоинту.'
    case 404:
      return 'HTTP 404. Проверьте модель и адрес API в настройках.'
    case 429:
      return 'HTTP 429. API ограничил частоту запросов. Подождите немного и повторите запрос.'
  }
  if (err instanceof OpenAI.APIConnectionTimeoutError) return 'API не ответил вовремя. Повторите запрос.'
  if (err instanceof OpenAI.APIConnectionError) {
    return err.cause ? 'Связь с API прервалась. Проверьте сеть и адрес API.' : err.message
  }
  if (err instanceof OpenAI.APIError) {
    return `Ошибка API: ${err.message.slice(0, 500)}`
  }
  if (err instanceof Error) return err.message
  return String(err)
}
