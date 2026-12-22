import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'

export interface GuideStep {
  title: string
  eyebrow: string
  text: ReactNode
  target?: string
  demo?: boolean
}

interface Props {
  steps: GuideStep[]
  contentSelector: string
  onFinish: () => void
  onDismiss: (dontShowAgain: boolean) => void
  firstRun?: boolean
  finalLabel?: string
}

type Highlight = { left: number; top: number; width: number; height: number }
const focusable = 'button:not([disabled]), input:not([disabled]), [tabindex="0"]'

/** A local, non-interactive spotlight. No underlying actions can be triggered by the guide. */
export function WelcomeGuide({ steps, contentSelector, onFinish, onDismiss, firstRun, finalLabel }: Props): JSX.Element {
  const [index, setIndex] = useState(0)
  const [dontShow, setDontShow] = useState(false)
  const [demo, setDemo] = useState(false)
  const [highlight, setHighlight] = useState<Highlight | null>(null)
  const card = useRef<HTMLDivElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const previousFocus = useRef(document.activeElement as HTMLElement | null)
  const step = steps[index]
  const last = index === steps.length - 1
  const next = (): void => {
    if (last) onFinish()
    else { setDemo(false); setIndex(i => i + 1) }
  }
  const prev = (): void => { setDemo(false); setIndex(i => Math.max(0, i - 1)) }

  useEffect(() => {
    const background = document.querySelector<HTMLElement>(contentSelector)
    const previouslyInert = background?.inert
    if (background) background.inert = true
    return () => {
      if (background) background.inert = !!previouslyInert
      if (previousFocus.current?.isConnected) previousFocus.current.focus()
    }
  }, [contentSelector])

  useLayoutEffect(() => {
    heading.current?.focus({ preventScroll: true })
    const target = step.target && document.querySelector<HTMLElement>(step.target)
    if (!target) { setHighlight(null); return }
    // Place long settings sections at the beginning of the visible viewport.
    target.scrollIntoView({ block: 'start', behavior: 'instant' })
    const measure = (): void => {
      const r = target.getBoundingClientRect()
      const left = Math.max(4, r.left - 4)
      const top = Math.max(4, r.top - 4)
      const right = Math.min(window.innerWidth - 4, r.right + 4)
      const bottom = Math.min(window.innerHeight - 4, r.bottom + 4)
      setHighlight(right > left && bottom > top ? { left, top, width: right - left, height: bottom - top } : null)
    }
    measure()
    window.addEventListener('resize', measure)
    window.addEventListener('scroll', measure, true)
    const observer = new ResizeObserver(measure)
    observer.observe(target)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', measure)
      window.removeEventListener('scroll', measure, true)
    }
  }, [step.target, index])

  const keydown = (event: React.KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.preventDefault()
      onDismiss(dontShow)
    } else if (event.key === 'Tab') {
      const list = [...(card.current?.querySelectorAll<HTMLElement>(focusable) ?? [])]
      const first = list[0], end = list[list.length - 1]
      if (!first) return
      if (event.shiftKey && (document.activeElement === first || document.activeElement === heading.current)) {
        event.preventDefault(); end.focus()
      } else if (!event.shiftKey && document.activeElement === end) {
        event.preventDefault(); first.focus()
      }
    }
  }

  // Bottom-oriented targets (the real input and toolbar of the overlay) need the card above them.
  const atTop = !!highlight && highlight.top > window.innerHeight - highlight.top - highlight.height
  const space = highlight && (atTop ? highlight.top : window.innerHeight - highlight.top - highlight.height)
  // Narrow overlay: leave enough room for the highlighted button itself.
  const compact = contentSelector === '.overlay'
  const cardStyle = compact && space !== null ? { maxHeight: Math.max(50, Math.min(420, space - 30)) } : undefined
  return (
    <div className={`guide-layer ${highlight ? 'has-spotlight' : 'guide-centered'} ${atTop ? 'guide-top' : ''}`}
      onKeyDown={keydown}>
      {highlight && <div className="guide-spotlight" style={highlight} aria-hidden="true" />}
      <div className="guide-card" role="dialog" aria-modal="true" aria-labelledby="guide-title" ref={card} style={cardStyle}>
        <div className="guide-header">
          <div className="guide-eyebrow"><span className="guide-mark" aria-hidden="true"><i /></span>{step.eyebrow}</div>
          <button type="button" className="btn ghost guide-close" aria-label="Закрыть руководство"
            onClick={() => onDismiss(dontShow)}>×</button>
        </div>
        <div className="guide-progress" aria-label={`Шаг ${index + 1} из ${steps.length}`}>
          <span style={{ width: `${100 * (index + 1) / steps.length}%` }} />
        </div>
        <div className="guide-step-num">Шаг {index + 1} из {steps.length}</div>
        <h2 id="guide-title" ref={heading} tabIndex={-1}>{step.title}</h2>
        <div className="guide-copy">{step.text}</div>
        {step.demo && (
          <div className="guide-demo">
            <div className="guide-demo-label">Учебный пример · без сети</div>
            <div className="guide-demo-question">Чем LEFT JOIN отличается от INNER JOIN?</div>
            {demo ? <div className="guide-demo-answer" role="status">LEFT JOIN сохраняет все строки левой таблицы, даже без совпадений; INNER JOIN возвращает только совпавшие строки.</div> :
              <button type="button" className="btn" onClick={() => setDemo(true)}>Показать пример ответа</button>}
            <small>Это подготовленный пример, он не отправляется ИИ и не сохраняется в истории.</small>
          </div>
        )}
        {firstRun && <label className="guide-check"><input type="checkbox" checked={dontShow}
          onChange={event => setDontShow(event.target.checked)} /> Больше не показывать автоматически</label>}
        <div className="guide-actions">
          <button type="button" className="btn ghost" onClick={() => onDismiss(dontShow)}>Пропустить</button>
          <div>
            {index > 0 && <button type="button" className="btn" onClick={prev}>Назад</button>}
            <button type="button" className="btn primary" onClick={next}>
              {index === 0 && firstRun ? 'Начать' : last ? (finalLabel ?? 'Готово') : 'Далее'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
