import { apiKeySecret, normalizeApiBaseUrl } from '@shared/apiConnection'
import { secretStore } from '../secrets'
import { settingsStore } from '../settingsStore'
import { apiErrorFromResponse, runApiRequest, apiErrorStatus } from '../apiRequest'
import { CLOUD_STT_MODEL } from '@shared/types'
import { cloudBaseUrl, cloudError, ensureCloudAccess, requireCloudToken } from '../quietCloud'

export async function transcribeCloud(wavBase64: string, language: string): Promise<string> {
  const { provider, apiConnection, stt } = settingsStore.get()
  if (provider.kind === 'quiet-cloud') {
    const token = requireCloudToken()
    await ensureCloudAccess(token)
    const form = new FormData()
    form.set('model', CLOUD_STT_MODEL)
    form.set('file', new Blob([Uint8Array.from(Buffer.from(wavBase64, 'base64'))], { type: 'audio/wav' }), 'speech.wav')
    if (language && language !== 'auto') form.set('language', language)
    try {
      return await runApiRequest(async () => {
        requireCloudToken(token)
        const res = await fetch(cloudBaseUrl() + '/audio/transcriptions', {
          method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: form,
          redirect: 'error', signal: AbortSignal.timeout(60_000)
        })
        if (!res.ok) throw Object.assign(new Error('Quiet Helper Cloud'), { status: res.status })
        const { text } = (await res.json()) as { text?: string }
        return text?.trim() ?? ''
      }, { maxAttempts: 1 })
    } catch (error) {
      throw cloudError(apiErrorStatus(error))
    }
  }
  const baseUrl = normalizeApiBaseUrl(apiConnection.baseUrl)
  const model = stt.apiModel.trim()
  if (!baseUrl || !model) {
    throw new Error('Укажите базовый URL API и ID модели для облачного распознавания в настройках.')
  }
  const apiKey = secretStore.get(apiKeySecret(baseUrl))?.trim()
  const auth = apiKey ? { Authorization: `Bearer ${apiKey}` } : undefined
  const lang = language && language !== 'auto' ? language : ''

  if (stt.apiFormat === 'transcriptions') {
    const form = new FormData()
    form.set('model', model)
    form.set('file', new Blob([Uint8Array.from(Buffer.from(wavBase64, 'base64'))], { type: 'audio/wav' }), 'speech.wav')
    if (lang) form.set('language', lang)
    return runApiRequest(async () => {
      const res = await fetch(`${baseUrl}/audio/transcriptions`, { method: 'POST', headers: auth, body: form })
      if (!res.ok) throw await apiErrorFromResponse(res, 'Облако (API)')
      const { text } = (await res.json()) as { text?: string }
      return text?.trim() ?? ''
    })
  }

  const json = await runApiRequest(async () => {
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        ...auth,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model,
        max_tokens: 192,
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'text',
                text:
                  'Расшифруй речь на аудио дословно. Верни только текст без комментариев.' +
                  (lang ? ` Язык аудио: ${lang}.` : '')
              },
              {
                type: 'input_audio',
                input_audio: { data: wavBase64, format: 'wav' }
              }
            ]
          }
        ]
      })
    })
    if (!res.ok) throw await apiErrorFromResponse(res, 'Облако (API)')
    return (await res.json()) as {
      choices?: { message?: { content?: string } }[]
    }
  })
  return (json.choices?.[0]?.message?.content ?? '').trim()
}
