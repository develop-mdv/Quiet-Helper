import type { ProviderConfig } from '@shared/types'
import { apiKeySecret, normalizeApiBaseUrl } from '@shared/apiConnection'
import type { LLMProvider } from './provider'
import { OpenAiCompatProvider } from './openai-compatible'
import { GoogleOAuthProvider } from './oauth/google'
import { AnthropicOAuthProvider } from './oauth/anthropic'
import { ChatGptCodexProvider } from './oauth/chatgpt-codex'
import { secretStore } from '../secrets'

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
    case 'oauth-google':
      return new GoogleOAuthProvider({ model: config.model })
    case 'oauth-anthropic':
      return new AnthropicOAuthProvider({ model: config.model })
    case 'oauth-chatgpt':
      return new ChatGptCodexProvider(config)
    default: {
      const _exhaustive: never = config
      throw new Error(`Неизвестный провайдер: ${JSON.stringify(_exhaustive)}`)
    }
  }
}
