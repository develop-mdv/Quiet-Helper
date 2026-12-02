import OpenAI from 'openai'
import type { LLMProvider, ProviderTestResult, StreamChatParams } from './provider'
import { toOpenAiMessages } from './provider'
import { apiErrorStatus, runApiRequest } from '../apiRequest'

/**
 * OpenAI-совместимый клиент. По умолчанию указывает на AllTokens
 * (https://api.alltokens.ru/api/v1), но подходит для любого OpenAI-совместимого
 * эндпоинта (OpenAI, OpenRouter и т.п.).
 */
export class OpenAiCompatProvider implements LLMProvider {
  readonly name: string
  private client: OpenAI
  private defaultModel: string

  constructor(opts: { baseUrl: string; apiKey: string; model: string; name?: string }) {
    this.name = opts.name ?? 'AllTokens'
    this.defaultModel = opts.model.trim()
    this.client = new OpenAI({
      apiKey: opts.apiKey,
      baseURL: opts.baseUrl,
      // Retries are coordinated process-wide so all API-key consumers share
      // the same concurrency limit and Retry-After pause.
      maxRetries: 0,
      timeout: 60_000
    })
  }

  async streamChat(params: StreamChatParams): Promise<void> {
    let emitted = false
    await runApiRequest(
      async () => {
        const stream = await this.client.chat.completions.create(
          {
            model: params.model.trim() || this.defaultModel,
            messages: toOpenAiMessages(params.messages) as never,
            // Без явного лимита AllTokens может зарезервировать слишком большую
            // потенциальную стоимость и вернуть 429 даже для короткого ответа.
            max_tokens: params.maxTokens ?? 1600,
            stream: true
          },
          { signal: params.signal }
        )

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
      { signal: params.signal, retryIf: () => !emitted }
    )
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
