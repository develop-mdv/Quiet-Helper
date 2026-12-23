import { StrictMode, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  DEFAULT_CODEX_MODEL,
  CLOUD_CHAT_MODEL,
  type CloudAccessStatus,
  type CodexModel,
  type KnowledgeDocMeta,
  type KnowledgeSearchMode,
  type ProviderConfig,
  type ProviderKind,
  type Settings,
  type SttMode
} from '@shared/types'
import { apiKeySecret } from '@shared/apiConnection'
import { WelcomeGuide, type GuideStep } from '../WelcomeGuide'
import { guideExitStatus } from '@shared/welcomeGuide'
import '../styles.css'

// Три поддерживаемых способа подключения.
const PROVIDER_LABELS: Record<ProviderKind, string> = {
  apikey: 'OpenAI-совместимый API',
  'oauth-chatgpt': 'Подписка ChatGPT (Codex)',
  'quiet-cloud': 'Quiet Helper Cloud'
}

const EFFORT_LABELS = new Map([
  ['none', 'Без рассуждения'],
  ['minimal', 'Минимальный'],
  ['low', 'Низкий'],
  ['medium', 'Средний'],
  ['high', 'Высокий'],
  ['xhigh', 'Очень высокий'],
  ['max', 'Максимальный'],
  ['ultra', 'Ультра']
])

function effortLabel(effort: string): string {
  return EFFORT_LABELS.get(effort) ?? effort
}

const STT_LABELS: Record<Exclude<SttMode, 'unconfigured'>, string> = {
  'cloud-api': 'Облако (API)',
  codex: 'Codex (подписка ChatGPT)'
}

interface SavedModelSelectProps {
  id: string
  value: string
  models: string[]
  onChange: (value: string, models: string[]) => void
}

function SavedModelSelect({ id, value, models, onChange }: SavedModelSelectProps): JSX.Element {
  const [adding, setAdding] = useState(false)
  const [draft, setDraft] = useState('')
  const add = (): void => {
    const model = draft.trim()
    if (!model) return
    onChange(model, models.includes(model) ? models : [...models, model])
    setDraft('')
    setAdding(false)
  }
  return (
    <>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value, models)}>
        <option value="">Выберите модель</option>
        {models.map((model) => <option key={model} value={model}>{model}</option>)}
      </select>
      {adding ? (
        <form className="actions model-actions" onSubmit={(e) => {
          e.preventDefault()
          add()
        }}>
          <input
            type="text"
            aria-label="ID новой модели"
            placeholder="Точный ID модели"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
          <button type="submit" className="btn" disabled={!draft.trim()}>Добавить</button>
          <button type="button" className="btn" onClick={() => {
            setDraft('')
            setAdding(false)
          }}>Отмена</button>
        </form>
      ) : (
        <div className="actions model-actions">
          <button className="btn" onClick={() => setAdding(true)}>Добавить модель…</button>
          {value && models.includes(value) && (
            <button className="btn" onClick={() => onChange('', models.filter((model) => model !== value))}>
              Убрать из списка
            </button>
          )}
        </div>
      )}
    </>
  )
}

const LIMIT_LABELS: Record<string, string> = {
  requestsRemaining: 'Осталось запросов',
  audioSecondsRemaining: 'Осталось секунд аудио',
  embeddingTokensRemaining: 'Осталось токенов эмбеддингов',
  chatTokensRemaining: 'Осталось токенов ответов'
}

function CloudAccessPanel({ onActivated, onBusyChange }: {
  onActivated: () => Promise<void>
  onBusyChange: (busy: boolean) => void
}): JSX.Element {
  const [status, setStatus] = useState<CloudAccessStatus | null>(null)
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    let alive = true
    void window.api.cloudAccess().then((access) => { if (alive) setStatus(access) },
      () => { if (alive) setError('Не удалось проверить доступ.') })
    return () => { alive = false }
  }, [])

  const refresh = async (): Promise<void> => {
    setBusy(true)
    setError('')
    try { setStatus(await window.api.cloudAccess()) }
    catch { setError('Не удалось проверить доступ.') }
    finally { setBusy(false) }
  }
  const activate = async (): Promise<void> => {
    if (!code.trim() || busy) return
    setBusy(true)
    onBusyChange(true)
    setError('')
    try {
      const access = await window.api.cloudActivate(code)
      setStatus(access)
      await onActivated()
    } catch (e) {
      // The service only returns fixed, non-secret errors.
      setError(e instanceof Error ? e.message : 'Не удалось активировать код.')
    } finally { setCode(''); setBusy(false); onBusyChange(false) }
  }
  const forget = async (): Promise<void> => {
    setBusy(true)
    setError('')
    try { setStatus(await window.api.cloudForget()) }
    catch { setError('Не удалось удалить доступ на этом устройстве.') }
    finally { setBusy(false) }
  }
  const limits = Object.entries(status?.limits ?? {})
  return (
    <div className="field">
      <div className="hint">Один код для ответов, изображений, распознавания речи и базы знаний.
        Модели и подключения настраиваются сервером. Закрытое тестирование по выданным кодам; покупка пока недоступна.</div>
      {status?.active ? (
        <div className="status ok">✓ Подписка активна
          {status.expiresAt && <> · До {new Date(status.expiresAt).toLocaleString('ru-RU')}</>}
        </div>
      ) : (
        <div className="hint">{status?.message ?? 'Проверяем статус…'}</div>
      )}
      {status?.expiresAt && !status.active && (
        <div className="hint">Срок доступа: {new Date(status.expiresAt).toLocaleString('ru-RU')}</div>
      )}
      {status?.active && limits.map(([key, count]) => (
        <div className="hint" key={key}>{LIMIT_LABELS[key] ?? key}: {count.toLocaleString('ru-RU')}</div>
      ))}
      <label htmlFor="cloud-access-code">{status?.hasToken ? 'Новый код доступа' : 'Код доступа'}</label>
      <form className="actions model-actions" onSubmit={(event) => {
        event.preventDefault()
        void activate()
      }}>
        <input id="cloud-access-code" type="password" autoComplete="off" spellCheck={false}
          placeholder="Введите полученный код" maxLength={512} value={code}
          onChange={(event) => setCode(event.target.value)} />
        <button className="btn primary" type="submit" disabled={busy || !code.trim()}>
          {busy ? 'Подождите…' : 'Активировать'}
        </button>
      </form>
      {status?.hasToken && (
        <div className="actions">
          <button className="btn" disabled={busy} onClick={() => void refresh()}>Обновить статус</button>
          <button className="btn" disabled={busy} onClick={() => void forget()}>Удалить доступ с устройства</button>
        </div>
      )}
      {error && <div className="status err">{error}</div>}
    </div>
  )
}

function SettingsApp(): JSX.Element {
  const [settings, setSettings] = useState<Settings | null>(null)
  const [guide, setGuide] = useState<'auto' | 'manual' | null>(null)
  const guideInitialized = useRef(false)
  const [apiKey, setApiKey] = useState('')
  const [activatingCloud, setActivatingCloud] = useState(false)
  const [hasKey, setHasKey] = useState(false)
  const [test, setTest] = useState<{ ok: boolean; message: string } | null>(null)
  const [testing, setTesting] = useState(false)
  const [saved, setSaved] = useState(false)
  const [codexModels, setCodexModels] = useState<CodexModel[]>([])
  const [catalogStatus, setCatalogStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [catalogRefresh, setCatalogRefresh] = useState(0)
  const [docs, setDocs] = useState<KnowledgeDocMeta[]>([])
  const [kbTitle, setKbTitle] = useState('')
  const [kbText, setKbText] = useState('')
  const [kbMsg, setKbMsg] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)

  useEffect(() => {
    void (async () => {
      const s = await window.api.getSettings()
      // Добавляем к списку собственную модель, выбранную до появления каталога.
      const model = s.apiConnection.model.trim()
      if (model && !s.customApiModels.includes(model)) {
        s.customApiModels = [...s.customApiModels, model]
      }
      setSettings(s)
      if (!guideInitialized.current) {
        guideInitialized.current = true
        if (s.welcomeGuideStatus === 'pending') setGuide('auto')
      }
      setDocs(await window.api.kbList())
    })()
    return window.api.onKbChanged(setDocs)
  }, [])

  const apiSecretId = apiKeySecret(settings?.apiConnection.baseUrl ?? '')
  useEffect(() => {
    let active = true
    setHasKey(false)
    if (apiSecretId) {
      void window.api.hasSecret(apiSecretId).then((hasSecret) => {
        if (active) setHasKey(hasSecret)
      })
    }
    return () => { active = false }
  }, [apiSecretId])

  const usingCodex = settings?.provider.kind === 'oauth-chatgpt'
  useEffect(() => {
    if (!usingCodex) return
    let active = true
    setCatalogStatus('loading')
    void window.api.listCodexModels().then((models) => {
      if (!active) return
      setCodexModels(models)
      setCatalogStatus('ready')
      setSettings((current) => {
        if (current?.provider.kind !== 'oauth-chatgpt') return current
        const config = current.provider
        const model = config.model || (models.find(({ isDefault }) => isDefault) ?? models[0]).id
        const available = models.find(({ id }) => id === model)
        const reasoningEffort = available && config.reasoningEffort &&
          !available.efforts.includes(config.reasoningEffort) ? undefined : config.reasoningEffort
        if (config.model === model && config.reasoningEffort === reasoningEffort) return current
        return { ...current, provider: { ...config, model, reasoningEffort } }
      })
    }, () => {
      if (active) setCatalogStatus('error')
    })
    return () => { active = false }
  }, [usingCodex, catalogRefresh])

  if (!settings) return <div className="settings">Загрузка…</div>

  const provider = settings.provider
  const selectedCodexModel = codexModels.find(({ id }) => id === provider.model)
  const managed = provider.kind === 'quiet-cloud'
  const patch = (p: Partial<Settings>): void => {
    const next = { ...settings, ...p }
    if (p.provider?.kind === 'apikey') {
      next.apiConnection = { baseUrl: p.provider.baseUrl, model: p.provider.model }
    } else if (p.apiConnection && next.provider.kind === 'apikey') {
      next.provider = { kind: 'apikey', ...p.apiConnection }
    }
    setSettings(next)
  }
  const patchProvider = (p: Partial<ProviderConfig>): void =>
    patch({ provider: { ...provider, ...p } as ProviderConfig })
  // Настройки базы знаний сохраняем сразу (без кнопки «Сохранить»).
  const patchKb = (p: Partial<Settings['knowledgeBase']>): void => {
    const next = { ...settings.knowledgeBase, ...p }
    setSettings({ ...settings, knowledgeBase: next })
    void window.api.updateSettings({ knowledgeBase: next })
  }

  const setKind = (kind: ProviderKind): void => {
    if (activatingCloud || provider.kind === kind) return
    let next: ProviderConfig
    if (kind === 'apikey') {
      next = { kind, ...settings.apiConnection }
    } else if (kind === 'quiet-cloud') {
      next = { kind, model: CLOUD_CHAT_MODEL }
    } else {
      next = settings.codexConnection
    }
    setSettings({ ...settings, provider: next,
      codexConnection: provider.kind === 'oauth-chatgpt' ? provider : settings.codexConnection })
    setTest(null)
  }

  const saveApiKey = async (): Promise<boolean> => {
    if (!apiKey.trim()) return true
    if (!apiSecretId) {
      setTest({ ok: false, message: 'Укажите базовый URL API перед сохранением ключа.' })
      return false
    }
    await window.api.setSecret(apiSecretId, apiKey.trim())
    setHasKey(true)
    setApiKey('')
    return true
  }

  const save = async (markOnboarded = false): Promise<void> => {
    if (!managed && !await saveApiKey()) return
    await window.api.updateSettings({
      provider: settings.provider,
      codexConnection: settings.provider.kind === 'oauth-chatgpt' ? settings.provider : settings.codexConnection,
      apiConnection: settings.apiConnection,
      customApiModels: settings.customApiModels,
      hotkeys: settings.hotkeys,
      stt: settings.stt,
      behavior: settings.behavior,
      knowledgeBase: settings.knowledgeBase,
      ...(markOnboarded ? { onboardingComplete: true } : {})
    })
    setSaved(true)
    setTimeout(() => setSaved(false), 1800)
  }

  const handleCloudActivation = async (): Promise<void> => {
    const cloudProvider: ProviderConfig = { kind: 'quiet-cloud', model: CLOUD_CHAT_MODEL }
    // Activating a code is sufficient: no second Save click or manual model selection.
    await window.api.updateSettings({
      provider: cloudProvider,
      codexConnection: settings.codexConnection,
      apiConnection: settings.apiConnection,
      customApiModels: settings.customApiModels,
      stt: settings.stt,
      knowledgeBase: settings.knowledgeBase,
      onboardingComplete: true
    })
    setSettings((current) => current && ({ ...current, provider: cloudProvider, onboardingComplete: true }))
  }

  const runTest = async (): Promise<void> => {
    setTesting(true)
    setTest(null)
    try {
      if (provider.kind === 'apikey' && !await saveApiKey()) return
      setTest(await window.api.testProvider(settings.provider))
    } catch {
      setTest({ ok: false, message: 'Не удалось выполнить проверку подключения.' })
    } finally {
      setTesting(false)
    }
  }

  const saveKb = async (): Promise<void> => {
    if (!kbText.trim()) return
    if (editingId) {
      await window.api.kbUpdate(editingId, kbTitle, kbText)
      setKbMsg('Изменения сохранены')
    } else {
      await window.api.kbAddText(kbTitle, kbText)
      setKbMsg('Добавлено в базу знаний')
    }
    setEditingId(null)
    setKbTitle('')
    setKbText('')
    setTimeout(() => setKbMsg(''), 1600)
  }

  const startEdit = async (d: KnowledgeDocMeta): Promise<void> => {
    const text = await window.api.kbGet(d.id)
    setEditingId(d.id)
    setKbTitle(d.title)
    setKbText(text)
  }

  const cancelEdit = (): void => {
    setEditingId(null)
    setKbTitle('')
    setKbText('')
  }

  const importKbFile = async (): Promise<void> => {
    const res = await window.api.kbImportFile()
    const parts: string[] = []
    if (res.added.length) parts.push(`Добавлено: ${res.added.join(', ')}`)
    if (res.errors.length) parts.push(`Ошибки: ${res.errors.join('; ')}`)
    setKbMsg(parts.join(' · ') || 'Файл не выбран')
    setTimeout(() => setKbMsg(''), 5000)
  }

  const kbTotalChars = docs.reduce((n, d) => n + d.chars, 0)
  const closeGuide = (completed: boolean, dontShowAgain: boolean): void => {
    const status = guideExitStatus(completed, dontShowAgain)
    setGuide(null)
    if (status) {
      setSettings(current => current && ({ ...current, welcomeGuideStatus: status }))
      void window.api.updateSettings({ welcomeGuideStatus: status })
    }
    if (completed) window.api.openOverlayGuide()
  }
  const steps: GuideStep[] = [
    { eyebrow: 'Знакомство с Quiet Helper', title: 'Добро пожаловать!', text: <>
      <p>Подготовьтесь к техническим собеседованиям: задавайте учебные вопросы, разбирайте задачи и вспоминайте материал.</p>
      <p>За несколько шагов покажем, где выбрать модель, настроить функции и попробовать учебный пример. Руководство не отправляет запросы, не записывает звук и не делает скриншоты.</p>
    </> },
    { eyebrow: 'Настройка · модель', title: 'Выберите способ подключения', target: '[data-guide="provider"]', text: <>
      <ul><li><b>OpenAI-совместимый API:</b> собственный URL, ключ при необходимости и модель.</li>
      <li><b>Codex:</b> личная подписка ChatGPT, нужен Codex CLI и вход. Неофициальное подключение может перестать работать.</li>
      <li><b>Quiet Helper Cloud:</b> только закрытое тестирование по выданному коду, покупка недоступна.</li></ul>
      <p>Выйдите из руководства, чтобы выбрать вариант. Проверка подключения запускается только по вашему нажатию.</p>
    </> },
    { eyebrow: 'Настройка · аудио', title: 'Слушание только с согласия', target: '[data-guide="listening"]', text: <>
      <p>Выберите движок и язык распознавания. Если требуется, укажите модель; в режиме Quiet Helper Cloud она назначается автоматически.</p>
      <p>Аудио отправляется выбранному сервису при явном включении слушания. Не записывайте других без согласия.</p>
    </> },
    { eyebrow: 'Настройка · источники звука', title: 'Выберите, что слушать', target: '[data-guide="audio-sources"]', text: <>
      <p>«Слушать мой микрофон» — ваша речь. «Слушать системный звук» — звук звонка или других приложений.</p>
      <p>Чтобы потренироваться одному, после тура оставьте только микрофон и нажмите «Сохранить». Чтобы его выключить, снимите галочку. Изменения источников применяются при следующем запуске слушания.</p>
    </> },
    { eyebrow: 'Настройка · ответы', title: 'Настройте стиль ответа', target: '[data-guide="behavior"]', text: <>
      <p>Вы можете изменить системный промпт и непрозрачность окна. Автоматические ответы и умный фильтр работают после включения слушания.</p>
      <p>Для самостоятельной тренировки удобно отключить автоматические ответы.</p>
    </> },
    { eyebrow: 'Настройка · материалы', title: 'Ваши конспекты и заметки', target: '[data-guide="knowledge"]', text: <>
      <p>Добавьте собственные учебные материалы текстом или файлом TXT, MD, PDF. Используйте лексический поиск без модели эмбеддингов либо настройте совместимый API.</p>
      <p>Перед использованием внешнего ИИ проверьте, какие данные вы готовы передать.</p>
    </> },
    { eyebrow: 'Настройка · управление', title: 'Запомните нужные клавиши', target: '[data-guide="hotkeys"]', text: <>
      <p>Показать или убрать рабочее окно: <kbd>{settings.hotkeys.toggleOverlay}</kbd></p>
      <p>Предыдущий и следующий ответ: <kbd>{settings.hotkeys.prevAnswer}</kbd> / <kbd>{settings.hotkeys.nextAnswer}</kbd>.</p>
      <p>Все комбинации можно изменить и сохранить в настройках.</p>
    </> },
    { eyebrow: 'Первый запуск', title: 'Теперь познакомимся с рабочим окном', target: '[data-guide="save"]', text: <>
      <p>Чтобы выполнить настоящий запрос после экскурсии, настройте подключение и сохраните его. Руководство не завершает настройку провайдера вместо вас.</p>
      <p>Сейчас откроем учебный тур по кнопкам рабочего окна без отправки данных.</p>
    </> }
  ]

  return (
    <>
    <div className="settings">
      <h1>Quiet Helper — настройки</h1>
      <div className="sub">
        Приватный помощник со стелс-оверлеем. Невидим при демонстрации экрана (Zoom/Teams/OBS).
      </div>

      <div className="guide-help-row"><button type="button" className="btn" onClick={() => setGuide('manual')}>? Руководство по приложению</button></div>

      {!settings.onboardingComplete && (
        <div className="warn-box">
          Введите код Quiet Helper Cloud или настройте свой API / Codex. Для собственного подключения нажмите
          «Проверить подключение», затем «Завершить настройку».
        </div>
      )}

      {/* Провайдер */}
      <div className="section" data-guide="provider">
        <h2>Модель и доступ</h2>
        <div className="field">
          <label>Провайдер</label>
          <div className="pill-group">
            {(Object.keys(PROVIDER_LABELS) as ProviderKind[]).map((k) => (
              <div
                key={k}
                className={`pill ${provider.kind === k ? 'active' : ''}`}
                onClick={() => setKind(k)}
              >
                {PROVIDER_LABELS[k]}
              </div>
            ))}
          </div>
        </div>

        {provider.kind === 'apikey' && (
          <>
            <div className="field">
              <label htmlFor="api-base-url">Базовый URL OpenAI-совместимого API</label>
              <input
                id="api-base-url"
                type="text"
                placeholder="https://example.com/v1"
                value={settings.apiConnection.baseUrl}
                onChange={(e) => patch({ apiConnection: { ...settings.apiConnection, baseUrl: e.target.value } })}
              />
              <div className="hint">Используется для ответов через API, облачного распознавания речи и эмбеддингов.</div>
            </div>
            <div className="field">
              <label htmlFor="api-key">API-ключ {hasKey && '· сохранён для этого URL'}</label>
              <div className="row">
                <input
                  id="api-key"
                  type="password"
                  placeholder={hasKey ? '••••••••' : 'Если требуется эндпоинтом'}
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                />
                {hasKey && (
                  <button className="btn" onClick={async () => {
                    await window.api.clearSecret(apiSecretId)
                    setHasKey(false)
                  }}>Удалить ключ</button>
                )}
              </div>
            </div>
          </>
        )}

        {provider.kind === 'oauth-chatgpt' && (
          <>
            <div className="warn-box">
              ChatGPT через Codex OAuth использует вашу подписку ChatGPT (как «Sign in with
              ChatGPT» в Codex CLI). Путь неофициальный для сторонних приложений и может
              перестать работать при изменениях OpenAI. Только личный аккаунт, без раздачи
              токенов.
            </div>
            <div className="field">
              <label>Источник авторизации</label>
              <div className="hint">
                Codex CLI. Установите Codex и выполните <code>codex login</code> — токен
                будет взят автоматически.
              </div>
            </div>
          </>
        )}

        {managed && <CloudAccessPanel onActivated={handleCloudActivation} onBusyChange={setActivatingCloud} />}
        {!managed && <><div className="field">
          <label htmlFor="answer-model">Модель</label>
          {provider.kind === 'apikey' ? (
            <>
              <SavedModelSelect
                id="answer-model"
                value={provider.model}
                models={settings.customApiModels}
                onChange={(model, customApiModels) => patch({ customApiModels, provider: { ...provider, model } })}
              />
              <div className="hint">
                Укажите ID из каталога вашего API. Для вопросов с экрана модель должна поддерживать изображения.
              </div>
            </>
          ) : (
            <>
              {codexModels.length > 0 ? (
                <select
                  id="answer-model"
                  value={provider.model}
                  onChange={(event) => patchProvider({ model: event.target.value, reasoningEffort: undefined })}
                >
                  {!selectedCodexModel && (
                    <option value={provider.model}>{provider.model || 'Выберите модель'}</option>
                  )}
                  {codexModels.map(({ id, label, isDefault }) => (
                    <option key={id} value={id}>{label}{isDefault ? ' (по умолчанию)' : ''}</option>
                  ))}
                </select>
              ) : (
                <input
                  id="answer-model"
                  type="text"
                  placeholder={DEFAULT_CODEX_MODEL}
                  value={provider.model}
                  onChange={(event) => patchProvider({ model: event.target.value, reasoningEffort: undefined })}
                />
              )}
              <div className="actions">
                <button className="btn" disabled={catalogStatus === 'loading'} onClick={() => setCatalogRefresh((n) => n + 1)}>
                  {catalogStatus === 'loading' ? 'Загружаю модели…' : 'Обновить список моделей'}
                </button>
              </div>
              {catalogStatus === 'error' && (
                <div className="hint">Каталог недоступен. Проверьте, что команда <code>codex</code> доступна, и обновите список.</div>
              )}
              <label htmlFor="codex-effort">Уровень рассуждения (reasoning)</label>
              <select
                id="codex-effort"
                value={provider.reasoningEffort ?? ''}
                onChange={(event) => patchProvider({ reasoningEffort: event.target.value || undefined })}
              >
                <option value="">По умолчанию</option>
                {provider.reasoningEffort && !selectedCodexModel && (
                  <option value={provider.reasoningEffort}>{effortLabel(provider.reasoningEffort)} (сохранённый)</option>
                )}
                {selectedCodexModel?.efforts.map((effort) => (
                  <option key={effort} value={effort}>
                    {effortLabel(effort)}{effort === selectedCodexModel.defaultEffort ? ' (рекомендован Codex)' : ''}
                  </option>
                ))}
              </select>
            </>
          )}
        </div>

        <div className="actions">
          <button className="btn" onClick={runTest} disabled={testing}>
            {testing ? 'Проверяю…' : 'Проверить подключение'}
          </button>
        </div>
        {test && (
          <div className={`status ${test.ok ? 'ok' : 'err'}`}>
            {test.ok ? '✓ ' : '✕ '}
            {test.message}
          </div>
        )}</>}
      </div>

      {/* Распознавание речи */}
      <div className="section" data-guide="listening">
        <h2>Слушание разговора</h2>
        {managed ? (
          <div className="hint">Распознавание речи автоматически через Quiet Helper Cloud. Модель не нужно выбирать.</div>
        ) : <><div className="field">
          <label>Движок распознавания</label>
          <div className="pill-group">
            {(['codex', 'cloud-api'] as const).map((m) => (
              <div
                key={m}
                className={`pill ${settings.stt.mode === m ? 'active' : ''}`}
                onClick={() => patch({ stt: { ...settings.stt, mode: m } })}
              >
                {STT_LABELS[m]}
              </div>
            ))}
          </div>
          <div className="hint">
            <b>Codex</b> — по вашей подписке ChatGPT (whisper-1), нужен <code>codex login</code>.{' '}
            <b>Облако (API)</b> — распознавание через настроенный API. Аудио передаётся выбранному сервису.
            {provider.kind === 'oauth-chatgpt' && settings.stt.mode === 'cloud-api' && (
              <> Для API временно выберите «OpenAI-совместимый API» в разделе «Модель и доступ»,
                настройте URL и ключ (при необходимости), вернитесь к Codex и нажмите «Сохранить».</>
            )}
          </div>
        </div>
        {settings.stt.mode === 'unconfigured' && (
          <div className="warn-box">
            Прежний движок больше недоступен. Выберите Codex или Облако (API) и сохраните настройки,
            чтобы включить слушание. Автоматической отправки аудио в облако не будет.
          </div>
        )}
        {settings.stt.mode === 'cloud-api' && (
          <div className="row model-row">
            <div className="field">
              <label htmlFor="speech-api-model">ID модели распознавания через API</label>
              <SavedModelSelect
                id="speech-api-model"
                value={settings.stt.apiModel}
                models={settings.stt.customApiModels}
                onChange={(apiModel, customApiModels) => patch({
                  stt: { ...settings.stt, apiModel, customApiModels }
                })}
              />
            </div>
            <div className="field">
              <label htmlFor="speech-api-format">Формат запросов распознавания</label>
              <select
                id="speech-api-format"
                value={settings.stt.apiFormat}
                onChange={(e) => patch({
                  stt: { ...settings.stt, apiFormat: e.target.value as Settings['stt']['apiFormat'] }
                })}
              >
                <option value="transcriptions">Распознавание аудио</option>
                <option value="chat-audio">Чат с аудиовходом</option>
              </select>
            </div>
          </div>
        )}
        </>}
        <div className="field">
          <label>Язык</label>
          <select
            value={settings.stt.language}
            onChange={(e) => patch({ stt: { ...settings.stt, language: e.target.value } })}
          >
            {['auto', 'ru', 'en'].map((l) => (
              <option key={l} value={l}>
                {l}
              </option>
            ))}
          </select>
        </div>
        <div data-guide="audio-sources">
        <label className="check">
          <input
            type="checkbox"
            checked={settings.stt.captureMicrophone}
            onChange={(e) => patch({ stt: { ...settings.stt, captureMicrophone: e.target.checked } })}
          />
          Слушать мой микрофон
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={settings.stt.captureSystemAudio}
            onChange={(e) =>
              patch({ stt: { ...settings.stt, captureSystemAudio: e.target.checked } })
            }
          />
          Слушать системный звук (голос собеседника в звонке)
        </label>
        </div>
      </div>

      {/* Поведение */}
      <div className="section" data-guide="behavior">
        <h2>Поведение</h2>
        <label className="check">
          <input
            type="checkbox"
            checked={settings.behavior.autoAnswerQuestions}
            onChange={(e) =>
              patch({ behavior: { ...settings.behavior, autoAnswerQuestions: e.target.checked } })
            }
          />
          Автоматически отвечать на распознанные вопросы
        </label>
        <label className="check" style={{ opacity: settings.behavior.autoAnswerQuestions ? 1 : 0.5 }}>
          <input
            type="checkbox"
            disabled={!settings.behavior.autoAnswerQuestions}
            checked={settings.behavior.classifyQuestions}
            onChange={(e) =>
              patch({ behavior: { ...settings.behavior, classifyQuestions: e.target.checked } })
            }
          />
          Умный фильтр: отвечать только на вопросы, обращённые ко мне (LLM-проверка)
        </label>
        <div className="field">
          <label>Системный промпт (стиль ответов)</label>
          <textarea
            rows={4}
            value={settings.behavior.systemPrompt}
            onChange={(e) =>
              patch({ behavior: { ...settings.behavior, systemPrompt: e.target.value } })
            }
          />
        </div>
        <div className="field">
          <label>Непрозрачность оверлея: {Math.round(settings.behavior.overlayOpacity * 100)}%</label>
          <input
            type="range"
            min={0.3}
            max={1}
            step={0.05}
            value={settings.behavior.overlayOpacity}
            onChange={(e) =>
              patch({ behavior: { ...settings.behavior, overlayOpacity: Number(e.target.value) } })
            }
          />
        </div>
      </div>

      {/* База знаний */}
      <div className="section" data-guide="knowledge">
        <h2>База знаний (ответы по вашим материалам)</h2>
        <label className="check">
          <input
            type="checkbox"
            checked={settings.knowledgeBase.enabled}
            onChange={(e) => patchKb({ enabled: e.target.checked })}
          />
          Искать ответ в базе знаний (если там нет — обычный ответ)
        </label>

        {managed ? (
          <div className="hint">Гибридный поиск через Quiet Helper Cloud. Модель эмбеддингов настроена сервером.</div>
        ) : <><div className="row model-row">
          <div className="field">
            <label>Тип поиска</label>
            <select
              value={settings.knowledgeBase.searchMode}
              onChange={(e) => patchKb({ searchMode: e.target.value as KnowledgeSearchMode })}
            >
              <option value="hybrid">Гибридный (смысл + слова) — рекоменд.</option>
              <option value="semantic">Семантический (по смыслу)</option>
              <option value="lexical">Лексический (по словам, офлайн)</option>
            </select>
          </div>
          {settings.knowledgeBase.searchMode !== 'lexical' && (
            <div className="field">
              <label htmlFor="embedding-model">ID модели эмбеддингов</label>
              <SavedModelSelect
                id="embedding-model"
                value={settings.knowledgeBase.embeddingModel}
                models={settings.knowledgeBase.customEmbeddingModels}
                onChange={(embeddingModel, customEmbeddingModels) => patchKb({
                  embeddingModel, customEmbeddingModels
                })}
              />
            </div>
          )}
        </div>
        {settings.knowledgeBase.searchMode !== 'lexical' && (
          <div className="hint">
            Подписка ChatGPT (Codex) не предоставляет доступ к эмбеддингам. Для поиска по смыслу
            настройте OpenAI-совместимый API с поддержкой эмбеддингов: укажите URL и свой API-ключ
            (если API требует ключ), выберите модель. Собственная подписка Quiet Helper с
            готовым доступом доступна только в закрытом тестировании; покупка пока недоступна. Без доступных эмбеддингов используется лексический поиск.
            {provider.kind === 'oauth-chatgpt' && (
              <> Для настройки API временно выберите «OpenAI-совместимый API» в разделе
                «Модель и доступ», затем вернитесь к Codex и нажмите «Сохранить».</>
            )}
          </div>
        )}

        </>}

        {docs.length > 0 ? (
          <div className="kb-list">
            {docs.map((d) => (
              <div className={`kb-item ${editingId === d.id ? 'editing' : ''}`} key={d.id}>
                <span className="kb-title">📄 {d.title}</span>
                <span className="kb-meta">{Math.max(1, Math.round(d.chars / 1000))}k симв.</span>
                <button className="icon-btn" title="Редактировать" onClick={() => void startEdit(d)}>
                  ✎
                </button>
                <button
                  className="icon-btn"
                  title="Удалить"
                  onClick={() => void window.api.kbRemove(d.id)}
                >
                  ✕
                </button>
              </div>
            ))}
            <div className="hint">
              Всего: {docs.length} док., ~{Math.round(kbTotalChars / 1000)}k символов.
            </div>
          </div>
        ) : (
          <div className="hint">
            Пока пусто. Добавьте текст или файл — и ответы будут учитывать эти материалы.
          </div>
        )}

        <div className="field" style={{ marginTop: 12 }}>
          <label>
            {editingId
              ? '✎ Редактирование документа'
              : 'Добавить текст (конспект, теория, легенда для собеседования…)'}
          </label>
          <input
            type="text"
            placeholder="Название (необязательно)"
            value={kbTitle}
            onChange={(e) => setKbTitle(e.target.value)}
          />
          <textarea
            rows={4}
            placeholder="Вставьте текст материала…"
            value={kbText}
            onChange={(e) => setKbText(e.target.value)}
            style={{ marginTop: 8 }}
          />
        </div>
        <div className="actions" style={{ justifyContent: 'space-between' }}>
          <button className="btn" onClick={importKbFile} disabled={!!editingId}>
            📎 Добавить файл (.txt / .md / .pdf)
          </button>
          <div style={{ display: 'flex', gap: 10 }}>
            {editingId ? (
              <button className="btn ghost" onClick={cancelEdit}>
                Отмена
              </button>
            ) : (
              docs.length > 0 && (
                <button className="btn ghost" onClick={() => void window.api.kbClear()}>
                  Очистить всё
                </button>
              )
            )}
            <button className="btn primary" onClick={saveKb} disabled={!kbText.trim()}>
              {editingId ? 'Сохранить изменения' : 'Добавить текст'}
            </button>
          </div>
        </div>
        {kbMsg && <div className="status ok">{kbMsg}</div>}
      </div>

      {/* Хоткеи */}
      <div className="section" data-guide="hotkeys">
        <h2>Горячие клавиши</h2>
        {(
          [
            ['toggleOverlay', 'Показать/скрыть оверлей'],
            ['captureRegion', 'Выделить область → вопрос'],
            ['captureScreen', 'Скриншот экрана → вопрос'],
            ['askLastQuestion', 'Ответ по последнему вопросу'],
            ['toggleListening', 'Слушание вкл/выкл'],
            ['panicHide', 'Паника (скрыть)'],
            ['toggleClickThrough', 'Сквозной режим вкл/выкл'],
            ['prevAnswer', 'Предыдущий ответ'],
            ['nextAnswer', 'Следующий ответ'],
            ['scrollUp', 'Прокрутить ответ вверх'],
            ['scrollDown', 'Прокрутить ответ вниз']
          ] as const
        ).map(([key, label]) => (
          <div className="field" key={key}>
            <label>{label}</label>
            <input
              type="text"
              value={settings.hotkeys[key]}
              onChange={(e) => patch({ hotkeys: { ...settings.hotkeys, [key]: e.target.value } })}
            />
          </div>
        ))}
        <div className="hint">
          Формат Electron-акселераторов, напр. <code>Control+Shift+S</code>. Изменения применяются
          после сохранения.
        </div>
      </div>

      {/* Предупреждение */}
      <div className="section">
        <h2>Приватность и ответственность</h2>
        <div className="warn-box">
          Запись и распознавание разговора может подпадать под законы о согласии на запись
          (в т.ч. в РФ/ЕС). Используйте функцию слушания ответственно и только там, где это
          допустимо. Стелс-режим скрывает окно от программного захвата экрана, но не от
          физической камеры.
        </div>
      </div>

      <div className="actions" data-guide="save">
        {saved && <span className="status ok">Сохранено</span>}
        <button className="btn" disabled={activatingCloud} onClick={() => void save(false)}>
          Сохранить
        </button>
        {!settings.onboardingComplete && (
          <button className="btn primary" disabled={activatingCloud} onClick={() => void save(true)}>
            Завершить настройку
          </button>
        )}
      </div>
    </div>
    {guide && <WelcomeGuide steps={steps} contentSelector=".settings" firstRun={guide === 'auto'}
      finalLabel="Посмотреть оверлей" onFinish={() => closeGuide(true, false)}
      onDismiss={dontShow => closeGuide(false, dontShow)} />}
    </>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <SettingsApp />
  </StrictMode>
)
