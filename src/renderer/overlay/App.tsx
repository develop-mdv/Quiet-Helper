import { useCallback, useEffect, useReducer, useRef, useState } from 'react'
import type { StreamEvent, TranscriptSegment, InterviewTurn } from '@shared/types'
import { Markdown } from './Markdown'
import { InterviewHistory } from './InterviewHistory'
import { WelcomeGuide, type GuideStep } from '../WelcomeGuide'
import { AudioPipeline, type AudioSource } from './audio'

interface AnswerEntry {
  id: string
  title: string
  text: string
  status: 'streaming' | 'done' | 'error'
  error?: string
}
interface HistoryState {
  entries: AnswerEntry[]
  current: number
  /** «Следовать» за новыми ответами (мы на самом свежем). */
  following: boolean
}
type HistoryAction =
  | { t: 'start'; id: string; title: string }
  | { t: 'question'; id: string; text: string }
  | { t: 'restore'; turns: InterviewTurn[] }
  | { t: 'delta'; id: string; text: string }
  | { t: 'done'; id: string }
  | { t: 'error'; id: string; message: string }
  | { t: 'prev' }
  | { t: 'next' }
  | { t: 'clear' }

function pushEntry(s: HistoryState, entry: AnswerEntry): HistoryState {
  const entries = [...s.entries, entry]
  return { entries, current: s.following ? entries.length - 1 : s.current, following: s.following }
}

function historyReducer(s: HistoryState, a: HistoryAction): HistoryState {
  switch (a.t) {
    case 'start':
      return pushEntry(s, { id: a.id, title: a.title, text: '', status: 'streaming' })
    case 'question':
      return {
        ...s,
        entries: s.entries.map((entry) => entry.id === a.id ? { ...entry, title: a.text } : entry)
      }
    case 'restore': {
      const liveIds = new Set(s.entries.map(({ id }) => id))
      const restored = a.turns
        .filter(({ id }) => !liveIds.has(id))
        .map(({ id, question, answer }): AnswerEntry => ({
          id, title: question, text: answer, status: 'done'
        }))
      const entries = [...restored, ...s.entries]
      return {
        ...s,
        entries,
        current: s.following ? Math.max(0, entries.length - 1) : s.current + restored.length
      }
    }
    case 'delta':
      return {
        ...s,
        entries: s.entries.map((e) => (e.id === a.id ? { ...e, text: e.text + a.text } : e))
      }
    case 'done':
      return {
        ...s,
        entries: s.entries.map((e) =>
          e.id === a.id && e.status === 'streaming' ? { ...e, status: 'done' } : e
        )
      }
    case 'error': {
      if (s.entries.some((e) => e.id === a.id)) {
        return {
          ...s,
          entries: s.entries.map((e) =>
            e.id === a.id ? { ...e, status: 'error', error: a.message } : e
          )
        }
      }
      // Ошибка без предшествующего start (например, STT) — заводим отдельную запись.
      return pushEntry(s, { id: a.id, title: 'Ошибка', text: '', status: 'error', error: a.message })
    }
    case 'prev': {
      if (s.entries.length === 0) return s
      const current = Math.max(0, s.current - 1)
      return { ...s, current, following: current === s.entries.length - 1 }
    }
    case 'next': {
      if (s.entries.length === 0) return s
      const current = Math.min(s.entries.length - 1, s.current + 1)
      return { ...s, current, following: current === s.entries.length - 1 }
    }
    case 'clear':
      return { entries: [], current: 0, following: true }
    default:
      return s
  }
}

const initialHistory: HistoryState = { entries: [], current: 0, following: true }

export function OverlayApp(): JSX.Element {
  const [history, dispatch] = useReducer(historyReducer, initialHistory)
  const [transcript, setTranscript] = useState<TranscriptSegment[]>([])
  const [listening, setListening] = useState(false)
  const [interactive, setInteractive] = useState(true)
  const [clickShortcut, setClickShortcut] = useState('')
  const [showClickHint, setShowClickHint] = useState(false)
  const shortcutLabel = clickShortcut.replace(/ControlOrCommand|CommandOrControl|Control|Ctrl/g, 'Ctrl')
  useEffect(() => {
    if (!showClickHint) return
    const timer = window.setTimeout(() => setShowClickHint(false), 12000)
    return () => window.clearTimeout(timer)
  }, [showClickHint])
  const [input, setInput] = useState('')
  const [kbEnabled, setKbEnabled] = useState(false)
  const [kbCount, setKbCount] = useState(0)
  const [showHistory, setShowHistory] = useState(false)
  const [guide, setGuide] = useState(false)
  useEffect(() => window.api.onOpenOverlayGuide(() => setGuide(true)), [])

  const scrollRef = useRef<HTMLDivElement>(null)
  const followAnswer = useRef(true)
  const pipeline = useRef<AudioPipeline | null>(null)

  const cur = history.entries[history.current] as AnswerEntry | undefined
  const busy = cur?.status === 'streaming'
  const total = history.entries.length

  // Новый ответ снова следует за стримом; ручная прокрутка вверх приостанавливает это.
  useEffect(() => {
    followAnswer.current = true
  }, [cur?.id])

  useEffect(() => {
    const el = scrollRef.current
    if (el && !showHistory && followAnswer.current) el.scrollTop = el.scrollHeight
  }, [cur?.text, cur?.id, showHistory])

  const updateScrollFollowing = useCallback(() => {
    const el = scrollRef.current
    if (el) followAnswer.current = el.scrollHeight - el.clientHeight - el.scrollTop <= 8
  }, [])

  const scrollAnswer = useCallback(
    (direction: -1 | 1) => {
      const el = scrollRef.current
      if (!el) return
      // Без анимации: повторные нажатия работают сразу, стрим не сбивает прокрутку.
      el.scrollBy({ top: direction * 200, behavior: 'instant' })
      updateScrollFollowing()
    },
    [updateScrollFollowing]
  )

  const handleStream = useCallback((e: StreamEvent) => {
    if (e.type === 'start') dispatch({ t: 'start', id: e.requestId, title: e.title ?? 'Вопрос' })
    else if (e.type === 'question') dispatch({ t: 'question', id: e.requestId, text: e.text })
    else if (e.type === 'delta') dispatch({ t: 'delta', id: e.requestId, text: e.text })
    else if (e.type === 'done') dispatch({ t: 'done', id: e.requestId })
    else if (e.type === 'error') dispatch({ t: 'error', id: e.requestId, message: e.message })
  }, [])

  const startListening = useCallback(async () => {
    if (!pipeline.current) pipeline.current = new AudioPipeline()
    if (pipeline.current.isRunning()) return
    const settings = await window.api.getSettings()
    if (settings.provider.kind === 'quiet-cloud') {
      try {
        const access = await window.api.cloudAccess()
        if (!access.active) throw new Error(access.message || 'Активируйте Quiet Helper Cloud в настройках.')
      } catch (error) {
        dispatch({ t: 'error', id: 'audio', message: error instanceof Error ? error.message : 'Не удалось проверить подписку.' })
        window.api.openSettings()
        return
      }
    } else if (settings.stt.mode === 'unconfigured') {
      dispatch({ t: 'error', id: 'audio', message: 'Выберите движок распознавания в настройках и сохраните изменения.' })
      window.api.openSettings()
      return
    }
    await pipeline.current.start(
      { mic: settings.stt.captureMicrophone, system: settings.stt.captureSystemAudio },
      {
        onSegment: (source: AudioSource, wav) => window.api.sendAudioSegment({ source, wav }),
        onError: (msg) => dispatch({ t: 'error', id: 'audio', message: msg })
      }
    )
    const running = pipeline.current.isRunning()
    setListening(running)
    window.api.setListeningState(running)
  }, [])

  const stopListening = useCallback(() => {
    pipeline.current?.stop()
    setListening(false)
    window.api.setListeningState(false)
  }, [])

  const toggleListening = useCallback(() => {
    if (pipeline.current?.isRunning()) stopListening()
    else void startListening()
  }, [startListening, stopListening])

  // Подписки на IPC.
  useEffect(() => {
    const offStream = window.api.onStream(handleStream)
    let restore = true
    const offInterview = window.api.onInterviewChanged(() => {
      restore = false
      dispatch({ t: 'clear' })
      setTranscript([])
    })
    void window.api.getInterviewHistory().then(
      ({ current }) => { if (restore) dispatch({ t: 'restore', turns: current.turns }) },
      () => undefined
    )
    const offTranscript = window.api.onTranscript((seg) =>
      setTranscript((prev) => [...prev.slice(-40), seg])
    )
    let receivedMode = false
    const offClick = window.api.onSetClickThrough((enabled) => {
      receivedMode = true
      setInteractive(!enabled)
      if (!enabled) setShowClickHint(false)
    })
    const offClickHint = window.api.onClickThroughHint(() => setShowClickHint(true))
    void window.api.getClickThrough().then((enabled) => {
      if (!receivedMode) setInteractive(!enabled)
    })
    let providerKind: string | undefined
    void window.api.getSettings().then((s) => {
      providerKind = s.provider.kind
      setClickShortcut(s.hotkeys.toggleClickThrough)
      setKbEnabled(s.knowledgeBase.enabled)
    })
    void window.api.kbList().then((d) => setKbCount(d.length))
    const offKb = window.api.onKbChanged((d) => setKbCount(d.length))
    const offSettings = window.api.onSettingsChanged((s) => {
      if (providerKind && providerKind !== s.provider.kind) stopListening()
      providerKind = s.provider.kind
      setClickShortcut(s.hotkeys.toggleClickThrough)
      setKbEnabled(s.knowledgeBase.enabled)
    })
    const offCloud = window.api.onCloudChanged(stopListening)
    const offCmd = window.api.onCommand((cmd) => {
      if (cmd === 'toggle-listening') toggleListening()
      else if (cmd === 'prev-answer') dispatch({ t: 'prev' })
      else if (cmd === 'next-answer') dispatch({ t: 'next' })
      else if (cmd === 'scroll-up') scrollAnswer(-1)
      else if (cmd === 'scroll-down') scrollAnswer(1)
    })
    return () => {
      restore = false
      receivedMode = true
      offStream()
      offInterview()
      offTranscript()
      offClick()
      offClickHint()
      offKb()
      offSettings()
      offCloud()
      offCmd()
    }
  }, [handleStream, toggleListening, stopListening, scrollAnswer])

  const toggleKb = async (): Promise<void> => {
    const s = await window.api.getSettings()
    const next = !s.knowledgeBase.enabled
    setKbEnabled(next)
    await window.api.updateSettings({ knowledgeBase: { ...s.knowledgeBase, enabled: next } })
  }

  const send = useCallback(async () => {
    const text = input.trim()
    if (!text) return
    setInput('')
    await window.api.ask({ prompt: text })
  }, [input])

  const captureScreen = async (): Promise<void> => {
    try {
      const dataUrl = await window.api.captureScreen()
      await window.api.ask({ images: [{ dataUrl }] })
    } catch (e) {
      dispatch({ t: 'error', id: 'capture', message: e instanceof Error ? e.message : String(e) })
    }
  }

  // Ресайз окна за угловой грип (надёжно работает и на прозрачном окне).
  const startResize = (e: React.MouseEvent): void => {
    e.preventDefault()
    const startX = e.screenX
    const startY = e.screenY
    const startW = window.innerWidth
    const startH = window.innerHeight
    const onMove = (ev: MouseEvent): void => {
      window.api.resizeOverlay(startW + (ev.screenX - startX), startH + (ev.screenY - startY))
    }
    const onUp = (): void => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  const questions = transcript.filter((s) => s.isQuestion).length
  const steps: GuideStep[] = [
    { eyebrow: 'Рабочее окно · ввод', title: 'Попробуйте учебный вопрос', target: '[data-guide="ask-input"]',
      text: <p>Введите вопрос и нажмите Enter, чтобы отправить его выбранной модели. Ниже можно попробовать готовый ответ без подключения.</p>, demo: true },
    { eyebrow: 'Рабочее окно · слушание', title: 'Наушники: начать и остановить слушание', target: '[data-guide="listen-toggle"]',
      text: <><p>После выхода из тура нажмите 🎧, чтобы начать слушание. В ⚙ «Слушание разговора» можно включить или выключить свой микрофон и звук звонка отдельно, затем сохранить настройки.</p><p>Когда слушание включено, 🎧 сменится на ⏹. Нажмите ещё раз, чтобы остановить. Аудиофрагменты отправляются выбранному сервису распознавания. Только с согласия участников.</p></> },
    { eyebrow: 'Рабочее окно · экран', title: 'Сделайте снимок экрана', target: '[data-guide="capture-screen"]',
      text: <p>Откройте своё учебное задание. После тура нажмите «📷 Экран»: приложение сделает снимок экрана и сразу отправит его выбранной модели. Для этого нужна модель с поддержкой изображений. Уберите личные данные до нажатия.</p> },
    { eyebrow: 'Рабочее окно · область', title: 'Снимите только нужную область', target: '[data-guide="capture-region"]',
      text: <p>Нажмите «◱ Область», затем мышью выделите прямоугольник вокруг своего задания. После выделения снимок отправится модели. Esc отменяет выбор. Руководство не делает снимков.</p> },
    { eyebrow: 'Рабочее окно · разговор', title: 'Задайте вопрос по разговору', target: '[data-guide="ask-transcript"]',
      text: <p>После согласованного учебного диалога нажмите «💬 По разговору», чтобы попросить модель ответить с учётом распознанного текста. Во время ответа кнопка «Стоп» отменяет генерацию и сохраняет уже показанный текст.</p> },
    { eyebrow: 'Рабочее окно · история', title: 'Вернитесь к предыдущим ответам', target: '[data-guide="history-button"]',
      text: <p>«История» открывает предыдущие собеседования и сохранённые вопросы и ответы. В рабочем окне стрелки переключают ответы, когда они появились.</p> },
    { eyebrow: 'Рабочее окно · управление мышью', title: 'Как вернуть управление окном', target: '[data-guide="click-through"]',
      text: <><p>👆 включает сквозной режим: щелчки идут в приложение под этим окном. Само окно остаётся на экране, яркость не меняется.</p><p>{shortcutLabel ? <>Нажмите <kbd>{shortcutLabel}</kbd>, чтобы снова нажимать кнопки, печатать и перетаскивать окно. Та же комбинация переключает обратно.</> : 'Горячая клавиша не назначена. Назначьте её в настройках.'} Если комбинация не сработала, используйте меню Quiet Helper в трее → «Вернуть управление мышью».</p></> },
    { eyebrow: 'Готово · самостоятельная практика', title: 'Готовы потренироваться', target: '[data-guide="overlay-settings"]',
      text: <p>Кнопка настроек вернёт к выбору модели и сохранённым параметрам. Настройте подключение, затем задайте собственный учебный вопрос. Для повторного просмотра есть кнопка «?».</p> }
  ]

  return (
    <>
    <div className="overlay">
      <div className="overlay-card">
        <div className="overlay-header">
          <span className={`dot ${busy ? 'busy' : listening ? 'live' : ''}`} />
          <span className="title">
            Quiet Helper{listening ? ` · слушаю (${questions} воп.)` : ''}
          </span>
          <button
            className="icon-btn"
            data-guide="click-through"
            title={interactive ? 'Сделать сквозным (не перехватывать мышь)' : 'Сделать активным'}
            onClick={() => window.api.setClickThrough(interactive)}
          >
            {interactive ? '👆' : '✋'}
          </button>
          <button
            className="icon-btn"
            data-guide="listen-toggle"
            title={listening ? 'Остановить слушание' : 'Слушать разговор'}
            onClick={toggleListening}
          >
            {listening ? '⏹' : '🎧'}
          </button>
          {kbCount > 0 && (
            <button
              className="icon-btn"
              title={kbEnabled ? `База знаний включена (${kbCount} док.)` : 'База знаний выключена'}
              onClick={() => void toggleKb()}
              style={{ opacity: kbEnabled ? 1 : 0.4 }}
            >
              📚
            </button>
          )}
          <button
            className="icon-btn"
            data-guide="history-button"
            title="История собеседований"
            aria-pressed={showHistory}
            onClick={() => {
              if (!showHistory && scrollRef.current) scrollRef.current.scrollTop = 0
              setShowHistory(!showHistory)
            }}
          >
            История
          </button>
          <button className="icon-btn" title="Руководство" aria-label="Руководство" onClick={() => setGuide(true)}>?</button>
          <button data-guide="overlay-settings" className="icon-btn" title="Настройки" onClick={() => window.api.openSettings()}>
            ⚙
          </button>
          <button className="icon-btn" title="Скрыть" onClick={() => window.api.hideOverlay()}>
            ✕
          </button>
        </div>

        {!interactive && showClickHint && (
          <aside className="click-through-hint" role="status">
            <strong>Сквозной режим включён</strong>
            <p>Мышь теперь управляет приложением под этим окном.</p>
            {shortcutLabel && <p>Нажмите <kbd>{shortcutLabel}</kbd>, чтобы снова перемещать окно и нажимать его кнопки.</p>}
            <small>{shortcutLabel ? 'Если клавиши не сработали: ' : ''}значок Quiet Helper в трее → «Вернуть управление мышью».</small>
          </aside>
        )}

        {!showHistory && total > 0 && (
          <div className="answer-nav">
            <button
              className="icon-btn"
              disabled={history.current <= 0}
              title="Предыдущий ответ (Ctrl+Alt+←)"
              onClick={() => dispatch({ t: 'prev' })}
            >
              ◀
            </button>
            <span className="nav-pos">
              {history.current + 1}/{total}
            </span>
            <span className="nav-title">
              {cur?.title}
            </span>
            {busy && cur?.text && <span className="nav-streaming" role="status">Отвечаю…</span>}
            {!history.following && total > 0 && <span className="nav-new">● новее</span>}
            <button
              className="icon-btn"
              disabled={history.current >= total - 1}
              title="Следующий ответ (Ctrl+Alt+→)"
              onClick={() => dispatch({ t: 'next' })}
            >
              ▶
            </button>
          </div>
        )}

        <div
          className="overlay-body-scroll"
          ref={scrollRef}
          onScroll={showHistory ? undefined : updateScrollFollowing}
        >
          {showHistory ? (
            <InterviewHistory onClose={() => setShowHistory(false)} />
          ) : (
            <>
              {cur?.error && <div className="error-banner">{cur.error}</div>}
              {cur?.text && <Markdown text={cur.text} />}
              {busy && !cur?.text && <div className="placeholder">Думаю…</div>}
              {total === 0 && (
                <div className="placeholder">
                  <p>Готов помочь. Способы задать вопрос:</p>
                  <p>
                    <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>S</kbd> — выделить область экрана
                    <br />
                    <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>A</kbd> — скриншот всего экрана
                    <br />
                    <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>L</kbd> — слушать разговор
                    <br />
                    <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>←</kbd>/<kbd>→</kbd> — листать ответы
                    <br />
                    <kbd>Alt</kbd>+<kbd>↑</kbd>/<kbd>↓</kbd> — прокручивать ответ
                    <br />
                    <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>C</kbd> — сделать окно активным для ввода
                  </p>
                </div>
              )}
            </>
          )}
        </div>

        {transcript.length > 0 && (
          <div className="transcript">
            {transcript.slice(-6).map((s) => (
              <div key={s.id} className={`seg ${s.isQuestion ? 'q' : ''}`}>
                <span className="who">{s.source === 'microphone' ? 'Я' : 'Собеседник'}:</span>
                {s.text}
              </div>
            ))}
          </div>
        )}

        <div className="toolbar">
          <button data-guide="capture-screen" className="btn" onClick={captureScreen}>
            📷 Экран
          </button>
          <button data-guide="capture-region" className="btn" onClick={() => window.api.beginRegionSelection()}>
            ◱ Область
          </button>
          <button data-guide="ask-transcript" className="btn" onClick={() => window.api.ask({ includeTranscript: true })}>
            💬 По разговору
          </button>
          {busy && cur && (
            <button className="btn ghost" onClick={() => window.api.cancelAsk(cur.id)}>
              Стоп
            </button>
          )}
        </div>

        <div className="overlay-input" data-guide="ask-input">
          <textarea
            value={input}
            placeholder={interactive ? 'Спросить что угодно…' : shortcutLabel ? `${shortcutLabel}, чтобы печатать` : 'Верните управление через трей'}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                void send()
              }
            }}
            rows={1}
          />
          <button className="btn primary" onClick={() => void send()} disabled={!input.trim()}>
            ➤
          </button>
        </div>

        <div className="resize-grip" onMouseDown={startResize} title="Потяните, чтобы изменить размер" />
      </div>
    </div>
    {guide && <WelcomeGuide steps={steps} contentSelector=".overlay"
      onFinish={() => setGuide(false)} onDismiss={() => setGuide(false)} />}
    </>
  )
}
