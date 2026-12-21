import { CLOUD_CHAT_MODEL, type ProviderConfig } from '@shared/types'
import { apiKeySecret, normalizeApiBaseUrl } from '@shared/apiConnection'
import type { LLMProvider } from './provider'
import { OpenAiCompatProvider } from './openai-compatible'
import { ChatGptCodexProvider } from './oauth/chatgpt-codex'
import { secretStore } from '../secrets'
import { cloudBaseUrl, requireCloudToken } from '../quietCloud'

export class ProviderNotConfiguredError extends Error {}

/** Создаёт активный провайдер по конфигу настроек и сохранённым секретам. */
export function buildProvider(config: ProviderConfig): LLMProvider {
  switch (config.kind) {
    case 'apikey': {
      const baseUrl = normalizeApiBaseUrl(config.baseUrl)
      if (!baseUrl) throw new ProviderNotConfiguredError('Укажите базовый URL API в настройках.')
      if (!config.model.trim()) throw new ProviderNotConfiguredError('Укажите ID модели для ответов.')
      return new OpenAiCompatProvider({
        baseUrl,
        apiKey: secretStore.get(apiKeySecret(baseUrl))?.trim(),
        model: config.model
      })
    }
    case 'quiet-cloud':
      return new OpenAiCompatProvider({
        baseUrl: cloudBaseUrl(), apiKey: requireCloudToken(), model: CLOUD_CHAT_MODEL, managed: true
      })
    case 'oauth-chatgpt':
      return new ChatGptCodexProvider(config)
    default: {
      const _exhaustive: never = config
      throw new Error(`Неизвестный провайдер: ${JSON.stringify(_exhaustive)}`)
    }
  }
}
