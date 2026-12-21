import { apiKeySecret, normalizeApiBaseUrl } from '@shared/apiConnection'
import { secretStore } from '../secrets'
import { settingsStore } from '../settingsStore'
import { apiErrorFromResponse, runApiRequest, apiErrorStatus } from '../apiRequest'
import { CLOUD_EMBEDDING_MODEL, type Settings } from '@shared/types'
import { cloudBaseUrl, cloudError, ensureCloudAccess, requireCloudToken } from '../quietCloud'

export interface EmbeddingConfig {
  apiKey?: string
  baseUrl: string
  model: string
  managed?: boolean
  cacheNamespace?: string
}

export function getEmbeddingConfig(settings = settingsStore.get()): EmbeddingConfig | null {
  const { provider, apiConnection, knowledgeBase } = settings
  if (provider.kind === 'quiet-cloud') {
    return { baseUrl: cloudBaseUrl(), model: CLOUD_EMBEDDING_MODEL, apiKey: requireCloudToken(), managed: true }
  }
  const baseUrl = normalizeApiBaseUrl(apiConnection.baseUrl)
  const model = knowledgeBase.embeddingModel.trim()
  if (!baseUrl || !model) return null
  return { baseUrl, model, apiKey: secretStore.get(apiKeySecret(baseUrl))?.trim() }
}

/** Ask the service for its embedding space version before reusing local vectors. */
export async function resolveEmbeddingConfig(settings: Settings): Promise<EmbeddingConfig | null> {
  const config = getEmbeddingConfig(settings)
  if (!config?.managed) return config
  const access = await ensureCloudAccess(config.apiKey!, true)
  return {
    ...config,
    cacheNamespace: access.embeddingIndexVersion ? 'quiet-cloud:' + access.embeddingIndexVersion : undefined
  }
}

const BATCH = 96

/** Векторизует список текстов через OpenAI-совместимый /embeddings. */
export async function embedTexts(texts: string[], { apiKey, baseUrl, model, managed }: EmbeddingConfig): Promise<number[][]> {
  if (texts.length === 0) return []
  const out: number[][] = []
  for (let i = 0; i < texts.length; i += BATCH) {
    const batch = texts.slice(i, i + BATCH)
    let json: { data?: { embedding: number[]; index: number }[] }
    try {
      json = await runApiRequest(async () => {
        if (managed) requireCloudToken(apiKey)
        const res = await fetch(`${baseUrl}/embeddings`, {
          method: 'POST',
          ...(managed ? { redirect: 'error', signal: AbortSignal.timeout(60_000) } : {}),
          headers: {
            ...(apiKey && { Authorization: `Bearer ${apiKey}` }),
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ model, input: batch })
        })
        if (!res.ok) {
          if (managed) throw Object.assign(new Error('Quiet Helper Cloud'), { status: res.status })
          throw await apiErrorFromResponse(res, 'Эмбеддинги')
        }
        return (await res.json()) as { data?: { embedding: number[]; index: number }[] }
      }, managed ? { maxAttempts: 1 } : {})
    } catch (error) {
      if (managed) throw cloudError(apiErrorStatus(error))
      throw error
    }
    const data = (json.data ?? []).slice().sort((a, b) => a.index - b.index)
    if (managed && (data.length !== batch.length || data.some((d, index) =>
      d.index !== index || !Array.isArray(d.embedding) || !d.embedding.length ||
      d.embedding.some((v) => !Number.isFinite(v)) || d.embedding.length !== (out[0]?.length ?? data[0].embedding.length))))
      throw new Error('Quiet Helper Cloud: сервер вернул несовместимые эмбеддинги.')
    for (const d of data) out.push(d.embedding)
  }
  return out
}

export async function embedOne(text: string, config: EmbeddingConfig): Promise<number[]> {
  const [v] = await embedTexts([text], config)
  return v ?? []
}

export function cosine(a: number[], b: number[]): number {
  let dot = 0
  let na = 0
  let nb = 0
  const n = Math.min(a.length, b.length)
  for (let i = 0; i < n; i++) {
    dot += a[i] * b[i]
    na += a[i] * a[i]
    nb += b[i] * b[i]
  }
  if (na === 0 || nb === 0) return 0
  return dot / (Math.sqrt(na) * Math.sqrt(nb))
}
