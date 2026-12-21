import { app } from 'electron'
import { secretStore } from './secrets'
import type { CloudAccessStatus } from '@shared/types'

export const CLOUD_TOKEN_KEY = 'quiet-cloud.access-token'
const PRODUCTION_URL = 'https://quiet-helper.ru/api/v1'

/** Only unpackaged development may point at a loopback mock. */
export function cloudBaseUrl(): string {
  const mock = process.env.QH_CLOUD_MOCK_URL
  if (!app.isPackaged && mock) {
    const url = new URL(mock)
    if (url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) &&
        !url.username && !url.password && !url.search && !url.hash && url.pathname === '/v1') {
      return url.href
    }
  }
  return PRODUCTION_URL
}

let cached: CloudAccessStatus | null = null
let cachedToken: string | null = null
let checkedAt = 0

function inactive(hasToken: boolean, message: string): CloudAccessStatus {
  return { active: false, hasToken, expiresAt: null, limits: {}, message }
}

export function cloudError(status?: number): Error {
  switch (status) {
    case 400: case 404: return new Error('Quiet Helper Cloud: код неверен или сервис ещё недоступен.')
    case 401: case 403: return new Error('Quiet Helper Cloud: доступ недействителен. Проверьте подписку в настройках.')
    case 402: return new Error('Quiet Helper Cloud: срок или лимит подписки исчерпан.')
    case 409: return new Error('Quiet Helper Cloud: код уже использован или конфликт активации.')
    case 429: return new Error('Quiet Helper Cloud: превышен лимит запросов. Проверьте остаток лимита.')
    default: return new Error('Quiet Helper Cloud недоступен. Повторите попытку позже.')
  }
}

function parseStatus(data: unknown, activation = false): CloudAccessStatus {
  if (!data || typeof data !== 'object') throw cloudError()
  const record = data as Record<string, unknown>
  const expiresAt = typeof record.expiresAt === 'string' && Number.isFinite(Date.parse(record.expiresAt))
    ? record.expiresAt : null
  if (activation && (!expiresAt || Date.parse(expiresAt) <= Date.now())) throw cloudError(402)
  if (!activation && typeof record.active !== 'boolean') throw cloudError()
  const active = (activation || record.active === true) && !!expiresAt && Date.parse(expiresAt) > Date.now()
  const limits: Record<string, number> = Object.create(null)
  if (record.limits && typeof record.limits === 'object' && !Array.isArray(record.limits)) {
    for (const [key, count] of Object.entries(record.limits)) {
      if (/^[a-zA-Z][a-zA-Z0-9_]{0,80}$/.test(key) && typeof count === 'number' && Number.isFinite(count) && count >= 0)
        limits[key] = count
    }
  }
  const index = record.embeddingIndexVersion
  return {
    active, hasToken: true, expiresAt, limits,
    ...(typeof index === 'string' && /^[a-zA-Z0-9._:-]{1,120}$/.test(index) ? { embeddingIndexVersion: index } : {}),
    ...(!active ? { message: 'Подписка неактивна. Введите новый код.' } : {})
  }
}

async function request(path: string, init?: RequestInit): Promise<unknown> {
  const response = await fetch(cloudBaseUrl() + path, {
    ...init,
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(15_000)
  }).catch(() => { throw cloudError() })
  if (!response.ok) throw cloudError(response.status)
  return response.json().catch(() => { throw cloudError() })
}

function remember(token: string, status: CloudAccessStatus): CloudAccessStatus {
  cachedToken = token
  cached = status
  checkedAt = Date.now()
  return status
}

/** Activation code is used once, never saved. Return only non-secret status to the renderer. */
export async function activateCloud(code: string): Promise<CloudAccessStatus> {
  if (typeof code !== 'string' || !code.trim() || code.length > 512) throw new Error('Введите код доступа.')
  // Fail before potentially redeeming a single-use code if encryption is unavailable.
  if (!secretStore.canStoreSecurely()) throw new Error('Безопасное хранилище недоступно. Активация пока невозможна.')
  const data = await request('/activate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: code.trim() })
  })
  const access = parseStatus(data, true)
  const token = (data as { token?: unknown }).token
  if (typeof token !== 'string' || token.length < 1 || token.length > 4096 || /\s/.test(token)) throw cloudError()
  secretStore.setSecure(CLOUD_TOKEN_KEY, token)
  return remember(token, access)
}

export function requireCloudToken(expected?: string): string {
  const token = secretStore.getSecure(CLOUD_TOKEN_KEY)
  if (!token || (expected && token !== expected)) throw new Error('Quiet Helper Cloud: введите код доступа в настройках.')
  if (cachedToken === token && cached && (!cached.active || !cached.expiresAt || Date.parse(cached.expiresAt) <= Date.now()))
    throw cloudError(402)
  return token
}

export async function getCloudAccess(): Promise<CloudAccessStatus> {
  const token = secretStore.getSecure(CLOUD_TOKEN_KEY)
  if (!token) return inactive(false, 'Введите код доступа.')
  try {
    const data = await request('/access', { headers: { Authorization: 'Bearer ' + token } })
    if (secretStore.getSecure(CLOUD_TOKEN_KEY) !== token) return inactive(false, 'Доступ изменён. Обновите статус.')
    return remember(token, parseStatus(data))
  } catch (error) {
    if (error instanceof Error && (error.message.includes('недействителен') || error.message.includes('исчерпан')))
      return remember(token, inactive(true, error.message))
    // Network failures are not proof that the subscription expired. Do not extend
    // the local validity period or destroy the previous token.
    return inactive(true, 'Не удалось проверить подписку. Повторите попытку позже.')
  }
}

export async function ensureCloudAccess(expected: string, force = false): Promise<CloudAccessStatus> {
  requireCloudToken(expected)
  if (!force && cachedToken === expected && cached?.active && Date.now() - checkedAt < 30_000) return cached
  const access = await getCloudAccess()
  requireCloudToken(expected)
  if (!access.active) throw new Error(access.message || 'Quiet Helper Cloud: доступ недоступен.')
  return access
}

export function forgetCloud(): CloudAccessStatus {
  secretStore.clear(CLOUD_TOKEN_KEY)
  cached = null
  cachedToken = null
  checkedAt = 0
  return inactive(false, 'Введите код доступа.')
}
