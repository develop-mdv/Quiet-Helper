import { apiKeySecret, normalizeApiBaseUrl } from '@shared/apiConnection'
import { secretStore } from '../secrets'
import { settingsStore } from '../settingsStore'
import { apiErrorFromResponse, runApiRequest } from '../apiRequest'

export interface EmbeddingConfig {
  apiKey?: string
  baseUrl: string
  model: string
}

export function getEmbeddingConfig(): EmbeddingConfig | null {
  const { apiConnection, knowledgeBase } = settingsStore.get()
  const baseUrl = normalizeApiBaseUrl(apiConnection.baseUrl)
  const model = knowledgeBase.embeddingModel.trim()
  if (!baseUrl || !model) return null
  return { baseUrl, model, apiKey: secretStore.get(apiKeySecret(baseUrl))?.trim() }
}

const BATCH = 96

/** Векторизует список текстов через OpenAI-совместимый /embeddings. */
export async function embedTexts(texts: string[], { apiKey, baseUrl, model }: EmbeddingConfig): Promise<number[][]> {
  if (texts.length === 0) return []
  const out: number[][] = []
  for (let i = 0; i < texts.length; i += BATCH) {
    const batch = texts.slice(i, i + BATCH)
    const json = await runApiRequest(async () => {
      const res = await fetch(`${baseUrl}/embeddings`, {
        method: 'POST',
        headers: {
          ...(apiKey && { Authorization: `Bearer ${apiKey}` }),
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ model, input: batch })
      })
      if (!res.ok) throw await apiErrorFromResponse(res, 'Эмбеддинги')
      return (await res.json()) as { data?: { embedding: number[]; index: number }[] }
    })
    const data = (json.data ?? []).slice().sort((a, b) => a.index - b.index)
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
