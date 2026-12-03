import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { ChatMessage, Interview, InterviewHistory, InterviewTurn } from '@shared/types'

const RECENT_CONTEXT_CHARS = 32_000
const EARLIER_QUESTIONS_CHARS = 8_000

function newInterview(): Interview {
  return { id: randomUUID(), startedAt: Date.now(), turns: [] }
}

function excerpt(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text
}

export class InterviewStore {
  private filePath = ''
  private state: InterviewHistory = { current: newInterview(), archived: [] }
  private loadError = false

  init(filePath: string): void {
    this.filePath = filePath
    this.loadError = false
    this.state = { current: newInterview(), archived: [] }
    try {
      const saved = JSON.parse(readFileSync(filePath, 'utf8')) as InterviewHistory
      if (!Array.isArray(saved?.current?.turns) || !Array.isArray(saved?.archived)) {
        this.loadError = true
        return
      }
      // A completed answer is saved immediately, even if the app later exits unexpectedly.
      this.state.archived = saved.current.turns.length
        ? [saved.current, ...saved.archived]
        : saved.archived
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.loadError = true
    }
  }

  get currentId(): string {
    return this.state.current.id
  }

  history(): InterviewHistory {
    if (this.loadError) throw new Error('Не удалось прочитать файл истории собеседований.')
    return this.state
  }

  context(): ChatMessage[] {
    const turns = this.state.current.turns
    const pairs: ChatMessage[] = []
    let remaining = RECENT_CONTEXT_CHARS
    let i = turns.length - 1
    for (; i >= 0; i--) {
      const { question, answer } = turns[i]
      const cost = Math.min(question.length, 4_000) + Math.min(answer.length, 8_000) + 32
      if (cost > remaining) break
      remaining -= cost
      pairs.push(
        { role: 'assistant', content: excerpt(answer, 8_000) },
        { role: 'user', content: excerpt(question, 4_000) }
      )
    }
    pairs.reverse()
    if (i < 0) return pairs

    // Keep the opening question and a short outline when the full dialogue exceeds the budget.
    const first = excerpt(turns[0].question, 400)
    const earlier: string[] = []
    let outlineRemaining = EARLIER_QUESTIONS_CHARS - first.length - 1
    for (let j = i; j > 0; j--) {
      const question = excerpt(turns[j].question, 400)
      if (question.length + 1 > outlineRemaining) break
      earlier.push(question)
      outlineRemaining -= question.length + 1
    }
    return [
      { role: 'user', content: `Темы из более ранней части этого собеседования:\n${[first, ...earlier.reverse()].join('\n')}` },
      ...pairs
    ]
  }

  append(interviewId: string, turn: InterviewTurn): void {
    if (interviewId !== this.currentId) return
    this.save({
      ...this.state,
      current: { ...this.state.current, turns: [...this.state.current.turns, turn] }
    })
  }

  start(): void {
    const { current, archived } = this.state
    this.save({
      current: newInterview(),
      archived: current.turns.length ? [current, ...archived] : archived
    })
  }

  private save(state: InterviewHistory): void {
    if (this.loadError) throw new Error('Не удалось прочитать файл истории собеседований.')
    try {
      mkdirSync(dirname(this.filePath), { recursive: true })
      const temporaryPath = `${this.filePath}.tmp`
      writeFileSync(temporaryPath, JSON.stringify(state), 'utf8')
      renameSync(temporaryPath, this.filePath)
      this.state = state
    } catch (error) {
      console.error('[interview] persist failed:', error)
      throw new Error('Не удалось сохранить историю собеседования.')
    }
  }
}

export const interviewStore = new InterviewStore()
