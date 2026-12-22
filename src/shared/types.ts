// Общие типы, используемые в main / preload / renderer.

export interface ApiConnection {
  baseUrl: string
  model: string
}

export const CLOUD_CHAT_MODEL = 'quiet-helper-chat'
export const CLOUD_STT_MODEL = 'quiet-helper-stt'
export const CLOUD_EMBEDDING_MODEL = 'quiet-helper-embedding'

export interface CloudAccessStatus {
  active: boolean
  hasToken: boolean
  expiresAt: string | null
  limits: Record<string, number>
  embeddingIndexVersion?: string
  message?: string
}

/** Активный LLM-провайдер и способ авторизации. */
export type ProviderConfig =
  | ({ kind: 'apikey' } & ApiConnection)
  | { kind: 'oauth-chatgpt'; model: string; source: 'codex-cli'; reasoningEffort?: string }
  | { kind: 'quiet-cloud'; model: typeof CLOUD_CHAT_MODEL }

export type ProviderKind = ProviderConfig['kind']

export interface CodexModel {
  id: string
  label: string
  isDefault: boolean
  defaultEffort: string
  efforts: string[]
}

/** Способ распознавания речи. */
// 'unconfigured' prevents legacy local profiles from silently sending audio to a cloud provider.
export type SttMode = 'cloud-api' | 'codex' | 'unconfigured'

export interface HotkeyMap {
  toggleOverlay: string
  captureRegion: string
  captureScreen: string
  askLastQuestion: string
  toggleListening: string
  panicHide: string
  toggleClickThrough: string
  prevAnswer: string
  nextAnswer: string
  scrollUp: string
  scrollDown: string
}

export type KnowledgeSearchMode = 'lexical' | 'semantic' | 'hybrid'

/** Метаданные документа базы знаний (сам текст хранится отдельным файлом). */
export interface KnowledgeDocMeta {
  id: string
  title: string
  chars: number
  addedAt: number
  source: 'text' | 'file'
}

export type WelcomeGuideStatus = 'pending' | 'dismissed' | 'complete'

export interface Settings {
  provider: ProviderConfig
  apiConnection: ApiConnection
  codexConnection: Extract<ProviderConfig, { kind: 'oauth-chatgpt' }>
  customApiModels: string[]
  hotkeys: HotkeyMap
  stt: {
    mode: SttMode
    apiFormat: 'transcriptions' | 'chat-audio'
    apiModel: string
    customApiModels: string[]
    captureSystemAudio: boolean
    captureMicrophone: boolean
    language: string // 'auto' | 'ru' | 'en' ...
  }
  behavior: {
    autoAnswerQuestions: boolean
    /** Перед авто-ответом проверять LLM-классификатором, что это вопрос ко мне. */
    classifyQuestions: boolean
    systemPrompt: string
    launchOnStartup: boolean
    overlayOpacity: number
  }
  knowledgeBase: {
    /** Использовать базу знаний при ответах (если есть документы). */
    enabled: boolean
    /** Тип поиска: лексический (BM25), семантический (эмбеддинги) или гибридный. */
    searchMode: KnowledgeSearchMode
    /** Идентификатор модели на настроенном API-эндпоинте. */
    embeddingModel: string
    customEmbeddingModels: string[]
  }
  clickThroughHintSeen: boolean
  welcomeGuideStatus: WelcomeGuideStatus
  onboardingComplete: boolean
}

export const DEFAULT_CODEX_MODEL = 'gpt-6.2-sol'

export const DEFAULT_HOTKEYS: HotkeyMap = {
  toggleOverlay: 'Control+\\',
  captureRegion: 'Control+Shift+S',
  captureScreen: 'Control+Shift+A',
  askLastQuestion: 'Control+Shift+Space',
  toggleListening: 'Control+Shift+L',
  panicHide: 'Control+Shift+X',
  toggleClickThrough: 'Control+Shift+C',
  prevAnswer: 'Control+Alt+Left',
  nextAnswer: 'Control+Alt+Right',
  scrollUp: 'Alt+Up',
  scrollDown: 'Alt+Down'
}

export const DEFAULT_SYSTEM_PROMPT =
  'Ты — незаметный помощник на экране пользователя. Отвечай кратко, точно и по делу. ' +
  'Если это задача по программированию — дай рабочее решение с коротким пояснением. ' +
  'Если это вопрос из разговора — дай прямой ответ, который можно быстро прочитать и произнести. ' +
  'Форматируй ответ в Markdown, код — в блоках с указанием языка.'

export const DEFAULT_SETTINGS: Settings = {
  customApiModels: [],
  apiConnection: { baseUrl: '', model: '' },
  codexConnection: { kind: 'oauth-chatgpt', model: '', source: 'codex-cli' },
  provider: { kind: 'apikey', baseUrl: '', model: '' },
  hotkeys: DEFAULT_HOTKEYS,
  stt: {
    mode: 'cloud-api',
    apiFormat: 'transcriptions',
    apiModel: '',
    customApiModels: [],
    captureSystemAudio: true,
    captureMicrophone: true,
    language: 'auto'
  },
  behavior: {
    autoAnswerQuestions: true,
    classifyQuestions: false,
    systemPrompt: DEFAULT_SYSTEM_PROMPT,
    launchOnStartup: false,
    overlayOpacity: 0.95
  },
  knowledgeBase: {
    enabled: true,
    searchMode: 'hybrid',
    embeddingModel: '',
    customEmbeddingModels: []
  },
  clickThroughHintSeen: false,
  welcomeGuideStatus: 'pending',
  onboardingComplete: false
}

/** Роль сообщения в диалоге с LLM. */
export type ChatRole = 'system' | 'user' | 'assistant'

export interface ChatImage {
  /** data:image/png;base64,... */
  dataUrl: string
}

export interface ChatMessage {
  role: ChatRole
  content: string
  images?: ChatImage[]
}

export type AudioSourceKind = 'microphone' | 'system'

/** Прямоугольник области экрана (DIP-координаты рендерера). */
export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/** Сегмент транскрипта из аудио-пайплайна. */
export interface TranscriptSegment {
  id: string
  source: AudioSourceKind
  text: string
  isQuestion: boolean
  startedAt: number
  final: boolean
}

export interface InterviewTurn {
  id: string
  question: string
  answer: string
}

export interface Interview {
  id: string
  startedAt: number
  turns: InterviewTurn[]
}

export interface InterviewHistory {
  current: Interview
  archived: Interview[]
}

/** Событие стрима ответа от LLM. */
export type StreamEvent =
  | { type: 'start'; requestId: string; title?: string }
  | { type: 'question'; requestId: string; text: string }
  | { type: 'delta'; requestId: string; text: string }
  | { type: 'done'; requestId: string }
  | { type: 'error'; requestId: string; message: string }

export interface AskOptions {
  prompt?: string
  images?: ChatImage[]
  /** Добавить недавний транскрипт как контекст. */
  includeTranscript?: boolean
}
