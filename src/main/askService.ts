import { randomUUID } from 'crypto'
import type { AskOptions, ChatImage, ChatMessage, StreamEvent } from '@shared/types'
import { settingsStore } from './settingsStore'
import { buildProvider } from './llm/router'
import { transcriptBuffer } from './transcriptBuffer'
import { describeError } from './llm/openai-compatible'
import { buildKnowledgeContext } from './knowledge/retrieve'
import { interviewStore } from './interviewStore'
import type { LLMProvider } from './llm/provider'

/** Инструкция модели, как использовать материалы базы знаний. */
const KB_INSTRUCTION =
  'Ниже — материалы из личной базы знаний пользователя. Если в них есть ответ на вопрос — ' +
  'отвечай СТРОГО по этим материалам и в конце добавь отдельной строкой «📚 Источник: <названия>». ' +
  'Если ответа в материалах нет — ответь как обычно, на основе своих знаний, и НЕ добавляй строку про источник.'

type Emit = (event: StreamEvent) => void

/** Фиксированная инструкция по формату, добавляется к системному промпту всегда. */
const FORMAT_GUIDE =
  'Формат ответа: Markdown. Всю математику оформляй в LaTeX внутри $ … $ (в строке) или ' +
  '$$ … $$ (отдельным блоком) — НЕ используй \\[ \\] и \\( \\). Итоговый ответ выделяй, ' +
  'например $\\boxed{…}$. Код — в ограждённых блоках с указанием языка. Отвечай по существу. ' +
  'Используй предыдущие вопросы и ответы этого собеседования, чтобы понимать уточнения и ссылки. ' +
  'Отвечай на последний вопрос. При явной смене темы следуй новой теме.'

/** Управляет запросами к LLM: сборка сообщений, стриминг, отмена. */
class AskService {
  private active = new Map<string, AbortController>()
  private queue: Promise<void> = Promise.resolve()

  async ask(opts: AskOptions, emit: Emit): Promise<string> {
    const requestId = randomUUID()
    const interviewId = interviewStore.currentId
    const settings = settingsStore.get()
    const images = opts.images ?? []
    const transcript = opts.includeTranscript ? transcriptBuffer.recentText() : ''
    const question =
      opts.prompt?.trim() || (opts.includeTranscript ? transcriptBuffer.lastQuestion()?.text : '')
    const initialQuestion = question || (images.length ? 'Вопрос с экрана' : '')
    const controller = new AbortController()
    const { signal } = controller
    this.active.set(requestId, controller)
    emit({ type: 'start', requestId, title: initialQuestion })

    const task = this.queue.then(async () => {
      try {
        signal.throwIfAborted()
        if (!initialQuestion) throw new Error('В разговоре пока нет вопроса. Включите слушание или введите вопрос.')
        const provider = buildProvider(settings.provider)
        const messages: ChatMessage[] = [
          { role: 'system', content: `${settings.behavior.systemPrompt}\n\n${FORMAT_GUIDE}` }
        ]
        let extractedQuestion = ''
        if (!question && images.length > 0) {
          extractedQuestion = await this.extractQuestionFromImage(
            provider,
            settings.provider.model,
            images,
            AbortSignal.any([signal, AbortSignal.timeout(8_000)])
          ).catch(() => '')
          signal.throwIfAborted()
        }
        const savedQuestion = extractedQuestion || initialQuestion
        if (extractedQuestion) emit({ type: 'question', requestId, text: extractedQuestion })

        if (settings.knowledgeBase.enabled) {
          const query = [question || extractedQuestion, transcript].filter(Boolean).join('\n')
          const kb = await buildKnowledgeContext(query, settings)
          signal.throwIfAborted()
          if (kb) messages.push({ role: 'system', content: `${KB_INSTRUCTION}\n\n${kb.text}` })
        }

        const currentQuestion = question || extractedQuestion ||
          'На изображении — вопрос или задача. Реши/ответь кратко и по делу.'
        const userText = transcript
          ? `Недавний разговор:\n${transcript}\n\nТекущий вопрос:\n${currentQuestion}`
          : currentQuestion
        messages.push(...interviewStore.context(), { role: 'user', content: userText, images })

        let answer = ''
        await provider.streamChat({
          model: settings.provider.model,
          maxTokens: 1600,
          messages,
          signal,
          onDelta: (text) => {
            if (signal.aborted) return
            answer += text
            emit({ type: 'delta', requestId, text })
          }
        })
        if (!signal.aborted) {
          if (!answer.trim()) throw new Error('Провайдер вернул пустой ответ. Повторите запрос или выберите другую модель.')
          interviewStore.append(interviewId, { id: requestId, question: savedQuestion, answer })
        }
        emit({ type: 'done', requestId })
      } catch (error) {
        if (signal.aborted) emit({ type: 'done', requestId })
        else emit({ type: 'error', requestId, message: describeError(error) })
      } finally {
        this.active.delete(requestId)
      }
    })
    this.queue = task.catch((error) => console.error('[interview] request failed:', error))
    await task
    return requestId
  }

  startInterview(): void {
    interviewStore.start()
    this.cancelAll()
    this.queue = Promise.resolve()
    transcriptBuffer.clear()
  }

  private async extractQuestionFromImage(
    provider: LLMProvider, model: string, images: ChatImage[], signal: AbortSignal
  ): Promise<string> {
    let out = ''
    await provider.streamChat({
      model,
      maxTokens: 192,
      signal,
      messages: [
        {
          role: 'system',
          content: 'Ты извлекаешь формулировку вопроса или задачи с изображения.'
        },
        {
          role: 'user',
          content:
            'Верни ТОЛЬКО формулировку вопроса с изображения, сохранив язык и термины, ' +
            'без решения и пояснений.',
          images
        }
      ],
      onDelta: (t) => {
        out += t
      }
    })
    return out.trim().slice(0, 500)
  }

  cancel(requestId: string): void {
    this.active.get(requestId)?.abort()
    this.active.delete(requestId)
  }

  cancelAll(): void {
    for (const c of this.active.values()) c.abort()
    this.active.clear()
  }
}

export const askService = new AskService()
