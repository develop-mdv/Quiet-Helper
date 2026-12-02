import { useEffect, useState } from 'react'
import type { InterviewHistory as History } from '@shared/types'
import { Markdown } from './Markdown'

export function InterviewHistory({ onClose }: { onClose: () => void }): JSX.Element {
  const [history, setHistory] = useState<History>()
  const [selectedId, setSelectedId] = useState('')
  const [error, setError] = useState('')
  const [starting, setStarting] = useState(false)

  useEffect(() => {
    let active = true
    const refresh = (): void => {
      void window.api.getInterviewHistory().then(
        (snapshot) => { if (active) setHistory(snapshot) },
        () => { if (active) setError('Не удалось загрузить историю собеседований.') }
      )
    }
    const offStream = window.api.onStream((event) => {
      if (event.type === 'done') refresh()
    })
    refresh()
    return () => {
      active = false
      offStream()
    }
  }, [])

  const start = async (): Promise<void> => {
    setStarting(true)
    setError('')
    try {
      await window.api.startInterview()
      onClose()
    } catch {
      setError('Не удалось начать новое собеседование.')
      setStarting(false)
    }
  }

  const selected = history?.archived.find(({ id }) => id === selectedId) ?? history?.current

  return (
    <>
      <div className="interview-toolbar">
        <select
          aria-label="Собеседование"
          value={selectedId}
          onChange={(event) => setSelectedId(event.target.value)}
        >
          <option value="">Текущее собеседование</option>
          {history?.archived.map(({ id, startedAt }) => (
            <option key={id} value={id}>{new Date(startedAt).toLocaleString('ru-RU')}</option>
          ))}
        </select>
        <button className="btn" disabled={starting || !history} onClick={() => void start()}>
          Новое собеседование
        </button>
      </div>
      {error && <div className="error-banner" role="alert">{error}</div>}
      {selected && selected.turns.length === 0 && <p className="placeholder">Пока нет ответов.</p>}
      <ol className="interview-questions">
        {selected?.turns.map(({ id, question, answer }) => (
          <li key={id}>
            <details>
              <summary>{question}</summary>
              <Markdown text={answer} />
            </details>
          </li>
        ))}
      </ol>
    </>
  )
}
