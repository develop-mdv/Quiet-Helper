import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  DEFAULT_CODEX_MODEL,
  type CodexModel,
  type KnowledgeDocMeta,
  type KnowledgeSearchMode,
  type ProviderConfig,
  type ProviderKind,
  type Settings,
  type SttMode
} from '@shared/types'
import { apiKeySecret } from '@shared/apiConnection'
import '../styles.css'

// Порядок = приоритет в UI: сначала два рабочих способа (ключ и Codex), затем OAuth-заглушки.
const PROVIDER_LABELS: Record<ProviderKind, string> = {
  apikey: 'OpenAI-совместимый API',
  'oauth-chatgpt': 'Подписка ChatGPT (Codex)',
  'oauth-google': 'Google Gemini (OAuth)',
  'oauth-anthropic': 'Claude (OAuth)'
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

const STT_LABELS: Record<SttMode, string> = {
  'local-whisper': 'Локальный Whisper',
  'cloud-api': 'Облако (API)',
  codex: 'Codex (подписка ChatGPT)',
  'web-speech': 'Web Speech (мик)'
}

function SettingsApp(): JSX.Element {
  const [settings, setSettings] = useState<Settings | null>(null)
  const [apiKey, setApiKey] = useState('')
  const [hasKey, setHasKey] = useState(false)
  const [test, setTest] = useState<{ ok: boolean; message: string } | null>(null)
  const [testing, setTesting] = useState(false)
  const [saved, setSaved] = useState(false)
  const [addingApiModel, setAddingApiModel] = useState(false)
  const [apiModelId, setApiModelId] = useState('')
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
  const apiModels = settings.customApiModels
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
    if (provider.kind === kind) return
    let next: ProviderConfig
    if (kind === 'apikey') {
      next = { kind, ...settings.apiConnection }
    } else if (kind === 'oauth-chatgpt') {
      next = { kind, model: '', source: 'codex-cli' }
    } else {
      next = { kind, model: '' }
    }
    setSettings({ ...settings, provider: next })
    setAddingApiModel(false)
    setTest(null)
  }

  const addApiModel = (): void => {
    const model = apiModelId.trim()
    if (provider.kind !== 'apikey' || !model) return
    const customApiModels = apiModels.includes(model)
      ? settings.customApiModels
      : [...settings.customApiModels, model]
    patch({ customApiModels, provider: { ...provider, model } })
    setApiModelId('')
    setAddingApiModel(false)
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

  const enableApiFullCycle = async (): Promise<void> => {
    if (!apiSecretId || !settings.apiConnection.model.trim() || !settings.stt.apiModel.trim()) {
      setTest({ ok: false, message: 'Укажите базовый URL API, модель для ответов и модель для распознавания речи.' })
      return
    }
    if (!await saveApiKey()) return
    const nextProvider: ProviderConfig = { kind: 'apikey', ...settings.apiConnection }
    const nextStt: Settings['stt'] = { ...settings.stt, mode: 'cloud-api' }
    const nextBehavior: Settings['behavior'] = {
      ...settings.behavior,
      autoAnswerQuestions: true,
      // Локальная эвристика уже находит вопросы. Второй LLM-вызов увеличивает
      // задержку и занимает ещё один API-слот перед каждым ответом.
      classifyQuestions: false
    }
    setSettings({
      ...settings,
      provider: nextProvider,
      apiConnection: settings.apiConnection,
      stt: nextStt,
      behavior: nextBehavior
    })
    setAddingApiModel(false)
    await window.api.updateSettings({
      provider: nextProvider,
      customApiModels: settings.customApiModels,
      stt: nextStt,
      behavior: nextBehavior
    })
    setTest({ ok: true, message: 'Полный цикл API включён. Аудио → текст → автоответ.' })
    setSaved(true)
    setTimeout(() => setSaved(false), 1800)
  }

  const save = async (markOnboarded = false): Promise<void> => {
    if (!await saveApiKey()) return
    await window.api.updateSettings({
      provider: settings.provider,
      apiConnection: settings.apiConnection,
      customApiModels: settings.customApiModels,
      hotkeys: settings.hotkeys,
      stt: settings.stt,
      behavior: settings.behavior,
      knowledgeBase: settings.knowledgeBase,
      consentAcknowledged: settings.consentAcknowledged,
      ...(markOnboarded ? { onboardingComplete: true } : {})
    })
    setSaved(true)
    setTimeout(() => setSaved(false), 1800)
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

  return (
    <div className="settings">
      <h1>Quiet Helper — настройки</h1>
      <div className="sub">
        Приватный помощник со стелс-оверлеем. Невидим при демонстрации экрана (Zoom/Teams/OBS).
      </div>

      {!settings.onboardingComplete && (
        <div className="warn-box">
          Настройте OpenAI-совместимый API или войдите через Codex. Нажмите
          «Проверить подключение», затем «Завершить настройку».
        </div>
      )}

      {/* Провайдер */}
      <div className="section">
        <h2>Модель и доступ</h2>
        <div
          className={
            provider.kind === 'apikey' &&
            settings.stt.mode === 'cloud-api' &&
            Boolean(apiSecretId && settings.apiConnection.model.trim() && settings.stt.apiModel.trim()) &&
            settings.behavior.autoAnswerQuestions
              ? 'status ok'
              : 'warn-box'
          }
        >
          <div>
            <b>Полный цикл API</b>
            <br />
            Один режим включает ответы, облачную расшифровку и автоответ на найденные вопросы.
          </div>
          <button
            className="btn primary"
            style={{ marginTop: 10 }}
            onClick={() => void enableApiFullCycle()}
          >
            Включить полный цикл API
          </button>
        </div>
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
              <div className="pill-group">
                {(['codex-cli', 'own-oauth'] as const).map((s) => (
                  <div
                    key={s}
                    className={`pill ${
                      provider.kind === 'oauth-chatgpt' && provider.source === s ? 'active' : ''
                    }`}
                    onClick={() => patchProvider({ source: s })}
                  >
                    {s === 'codex-cli' ? 'Codex CLI (~/.codex/auth.json)' : 'Свой OAuth (M6)'}
                  </div>
                ))}
              </div>
              <div className="hint">
                Режим «Codex CLI»: установите Codex и выполните <code>codex login</code> — токен
                будет взят автоматически.
              </div>
            </div>
          </>
        )}

        {(provider.kind === 'oauth-google' || provider.kind === 'oauth-anthropic') && (
          <div className="warn-box">
            Официальный OAuth ({PROVIDER_LABELS[provider.kind]}) будет подключён на этапе M6.
            Пока используйте API-ключ.
          </div>
        )}

        <div className="field">
          <label htmlFor="answer-model">Модель</label>
          {provider.kind === 'apikey' ? (
            <>
              <select
                id="answer-model"
                value={provider.model}
                onChange={(e) => patchProvider({ model: e.target.value })}
              >
                <option value="">Выберите модель</option>
                {apiModels.map((id) => <option key={id} value={id}>{id}</option>)}
              </select>
              {addingApiModel ? (
                <form className="actions" onSubmit={(event) => {
                  event.preventDefault()
                  addApiModel()
                }}>
                  <input
                    aria-label="ID модели API"
                    placeholder="Точный ID модели"
                    value={apiModelId}
                    onChange={(event) => setApiModelId(event.target.value)}
                  />
                  <button className="btn" type="submit" disabled={!apiModelId.trim()}>Добавить</button>
                </form>
              ) : (
                <div className="actions">
                  <button className="btn" onClick={() => setAddingApiModel(true)}>Добавить модель…</button>
                  {settings.customApiModels.includes(provider.model) && (
                    <button className="btn" onClick={() => patch({
                      customApiModels: settings.customApiModels.filter((id) => id !== provider.model),
                      provider: { ...provider, model: '' }
                    })}>Убрать из списка</button>
                  )}
                </div>
              )}
              <div className="hint">
                Укажите ID из каталога вашего API. Для вопросов с экрана модель должна поддерживать изображения.
              </div>
            </>
          ) : provider.kind === 'oauth-chatgpt' ? (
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
          ) : (
            <input
              id="answer-model"
              type="text"
              value={provider.model}
              onChange={(e) => patchProvider({ model: e.target.value })}
            />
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
        )}
      </div>

      {/* Распознавание речи */}
      <div className="section">
        <h2>Слушание разговора</h2>
        <div className="field">
          <label>Движок распознавания</label>
          <div className="pill-group">
            {(['local-whisper', 'codex', 'cloud-api'] as SttMode[]).map((m) => (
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
            <b>Локальный Whisper</b> — офлайн и бесплатно, требует установки модели.{' '}
            <b>Codex</b> — по вашей подписке ChatGPT (whisper-1), нужен <code>codex login</code>.{' '}
            <b>Облако (API)</b> — распознавание через настроенный API. Этот режим также включается,
            если локальный Whisper не установлен.
          </div>
        </div>
        {settings.stt.mode !== 'codex' && (
          <div className="row">
            <div className="field">
              <label htmlFor="speech-api-model">ID модели распознавания через API</label>
              <input
                id="speech-api-model"
                value={settings.stt.apiModel}
                onChange={(e) => patch({ stt: { ...settings.stt, apiModel: e.target.value } })}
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
        <div className="row">
          <div className="field">
            <label>Модель Whisper</label>
            <select
              value={settings.stt.whisperModel}
              onChange={(e) => patch({ stt: { ...settings.stt, whisperModel: e.target.value } })}
            >
              {['base', 'small', 'medium', 'large-v3-turbo'].map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </div>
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
        </div>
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

      {/* Поведение */}
      <div className="section">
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
      <div className="section">
        <h2>База знаний (ответы по вашим материалам)</h2>
        <label className="check">
          <input
            type="checkbox"
            checked={settings.knowledgeBase.enabled}
            onChange={(e) => patchKb({ enabled: e.target.checked })}
          />
          Искать ответ в базе знаний (если там нет — обычный ответ)
        </label>

        <div className="row">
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
              <input
                id="embedding-model"
                value={settings.knowledgeBase.embeddingModel}
                onChange={(e) => patchKb({ embeddingModel: e.target.value })}
              />
            </div>
          )}
        </div>
        {settings.knowledgeBase.searchMode !== 'lexical' && (
          <div className="hint">
            Семантический поиск использует URL API из раздела «Модель и доступ» и модель
            эмбеддингов. Без этих настроек используется лексический поиск.
          </div>
        )}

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
      <div className="section">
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

      {/* Согласие */}
      <div className="section">
        <h2>Приватность и ответственность</h2>
        <div className="warn-box">
          Запись и распознавание разговора может подпадать под законы о согласии на запись
          (в т.ч. в РФ/ЕС). Используйте функцию слушания ответственно и только там, где это
          допустимо. Стелс-режим скрывает окно от программного захвата экрана, но не от
          физической камеры.
        </div>
        <label className="check">
          <input
            type="checkbox"
            checked={settings.consentAcknowledged}
            onChange={(e) => patch({ consentAcknowledged: e.target.checked })}
          />
          Я понимаю и принимаю ответственность за использование
        </label>
      </div>

      <div className="actions">
        {saved && <span className="status ok">Сохранено</span>}
        <button className="btn" onClick={() => void save(false)}>
          Сохранить
        </button>
        {!settings.onboardingComplete && (
          <button className="btn primary" onClick={() => void save(true)}>
            Завершить настройку
          </button>
        )}
      </div>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <SettingsApp />
  </StrictMode>
)
