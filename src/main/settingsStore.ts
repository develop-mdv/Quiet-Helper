import { app } from 'electron'
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'fs'
import { join, dirname } from 'path'
import { migrateWelcomeGuideStatus } from '@shared/welcomeGuide'
import { CLOUD_CHAT_MODEL, DEFAULT_SETTINGS, type Settings } from '@shared/types'

/**
 * Простое JSON-хранилище настроек в userData.
 * Собственная реализация вместо electron-store, чтобы не тянуть ESM/CJS-зависимость.
 */
class SettingsStore {
  private filePath = ''
  private cache: Settings = DEFAULT_SETTINGS
  private listeners = new Set<(s: Settings) => void>()
  legacyApiBaseUrl = ''

  init(): void {
    this.filePath = join(app.getPath('userData'), 'settings.json')
    this.legacyApiBaseUrl = ''
    this.cache = this.load()
  }

  private load(): Settings {
    try {
      if (existsSync(this.filePath)) {
        const raw = JSON.parse(readFileSync(this.filePath, 'utf-8')) as Partial<Settings>
        raw.welcomeGuideStatus = migrateWelcomeGuideStatus(raw.welcomeGuideStatus, true)
        // Removed OAuth entries were placeholders. Keep any separately saved API
        // connection, but reopen setup rather than treating it as authorized.
        if (raw.provider && raw.provider.kind !== 'apikey' && raw.provider.kind !== 'oauth-chatgpt' && raw.provider.kind !== 'quiet-cloud') {
          raw.provider = { kind: 'apikey', ...(raw.apiConnection ?? DEFAULT_SETTINGS.apiConnection) }
          raw.onboardingComplete = false
        }
        if (!raw.apiConnection && raw.provider?.kind === 'apikey') {
          this.legacyApiBaseUrl = raw.provider.baseUrl
        }
        if (raw.stt?.mode?.startsWith('cloud-') && raw.stt.mode !== 'cloud-api') {
          raw.stt = {
            ...raw.stt,
            mode: 'cloud-api',
            apiFormat: 'chat-audio',
            apiModel: raw.provider?.kind === 'apikey' ? raw.provider.model : ''
          }
        }
        return this.merge(DEFAULT_SETTINGS, raw)
      }
    } catch (err) {
      console.error('[settings] load failed, using defaults:', err)
    }
    return structuredClone(DEFAULT_SETTINGS)
  }

  /** Глубокое слияние: сохранённые значения поверх дефолтов (для новых полей). */
  private merge(base: Settings, saved: Partial<Settings>): Settings {
    const provider = saved.provider ?? base.provider
    const apiConnection = saved.apiConnection ?? (saved.provider?.kind === 'apikey'
      ? { baseUrl: saved.provider.baseUrl, model: saved.provider.model }
      : base.apiConnection)
    const codexConnection = provider.kind === 'oauth-chatgpt'
      ? { ...provider, source: 'codex-cli' as const }
      : { ...base.codexConnection, ...(saved.codexConnection ?? {}), kind: 'oauth-chatgpt' as const, source: 'codex-cli' as const }
    const stt = { ...base.stt, ...(saved.stt ?? {}) }
    // A profile that used the removed local engine must deliberately choose
    // a network STT mode before any audio is captured or transmitted.
    if (stt.mode !== 'cloud-api' && stt.mode !== 'codex') stt.mode = 'unconfigured'
    const knowledgeBase = { ...base.knowledgeBase, ...(saved.knowledgeBase ?? {}) }
    stt.apiModel = typeof stt.apiModel === 'string' ? stt.apiModel.trim() : ''
    knowledgeBase.embeddingModel = typeof knowledgeBase.embeddingModel === 'string' ? knowledgeBase.embeddingModel.trim() : ''
    // Preserve selected IDs from profiles created before the lists existed.
    const normalizeModels = (list: string[], selected: string): string[] =>
      [...new Set([...(Array.isArray(list) ? list : []), selected]
        .filter((id): id is string => typeof id === 'string')
        .map((id) => id.trim()).filter(Boolean))]
    return {
      ...base,
      ...saved,
      apiConnection,
      codexConnection,
      provider: provider.kind === 'apikey'
        ? { kind: 'apikey', ...apiConnection }
        : provider.kind === 'quiet-cloud'
          ? { kind: 'quiet-cloud', model: CLOUD_CHAT_MODEL }
          : codexConnection,
      hotkeys: { ...base.hotkeys, ...(saved.hotkeys ?? {}) },
      stt: { ...stt, customApiModels: normalizeModels(stt.customApiModels, stt.apiModel) },
      behavior: { ...base.behavior, ...(saved.behavior ?? {}) },
      knowledgeBase: { ...knowledgeBase, customEmbeddingModels: normalizeModels(knowledgeBase.customEmbeddingModels, knowledgeBase.embeddingModel) }
    }
  }

  get(): Settings {
    return this.cache
  }

  update(patch: Partial<Settings>): Settings {
    this.cache = this.merge(this.cache, patch)
    this.persist()
    for (const l of this.listeners) l(this.cache)
    return this.cache
  }

  private persist(): void {
    try {
      mkdirSync(dirname(this.filePath), { recursive: true })
      writeFileSync(this.filePath, JSON.stringify(this.cache, null, 2), 'utf-8')
    } catch (err) {
      console.error('[settings] persist failed:', err)
    }
  }

  onChange(cb: (s: Settings) => void): () => void {
    this.listeners.add(cb)
    return () => this.listeners.delete(cb)
  }
}

export const settingsStore = new SettingsStore()
