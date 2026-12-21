import { app, safeStorage } from 'electron'
import { existsSync, readFileSync, writeFileSync, mkdirSync, renameSync } from 'fs'
import { join, dirname } from 'path'
import { apiKeySecret } from '@shared/apiConnection'

/**
 * Хранилище секретов (API-ключи, OAuth-токены) с шифрованием через safeStorage
 * (на Windows — DPAPI, привязан к учётной записи пользователя). Значения на диске
 * лежат в base64 от зашифрованного буфера.
 */
class SecretStore {
  private filePath = ''
  private cache: Record<string, string> = {}

  init(legacyApiBaseUrl = ''): void {
    this.filePath = join(app.getPath('userData'), 'secrets.json')
    try {
      if (existsSync(this.filePath)) {
        this.cache = JSON.parse(readFileSync(this.filePath, 'utf-8'))
      }
    } catch (err) {
      console.error('[secrets] load failed:', err)
      this.cache = {}
    }
    const currentKey = apiKeySecret(legacyApiBaseUrl)
    if (!currentKey) return

    // Older profiles stored one API key under a provider-specific name.
    const legacyKey = Object.keys(this.cache).find((key) => /^[\w-]+\.apiKey$/.test(key))
    if (!legacyKey) return
    this.cache[currentKey] ??= this.cache[legacyKey]
    delete this.cache[legacyKey]
    try {
      this.persist()
    } catch (err) {
      console.error('[secrets] migration failed:', err)
    }
  }

  private persist(): void {
    mkdirSync(dirname(this.filePath), { recursive: true })
    const temporaryPath = `${this.filePath}.tmp`
    writeFileSync(temporaryPath, JSON.stringify(this.cache), 'utf-8')
    renameSync(temporaryPath, this.filePath)
  }

  /** Subscription tokens must never use the legacy unencrypted fallback. */
  canStoreSecurely(): boolean {
    return safeStorage.isEncryptionAvailable() &&
      (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text')
  }

  setSecure(key: string, value: string): void {
    if (!this.canStoreSecurely()) throw new Error('Безопасное хранилище недоступно. Не удалось сохранить подписку.')
    const previous = this.cache[key]
    this.cache[key] = safeStorage.encryptString(value).toString('base64')
    try {
      this.persist()
    } catch (error) {
      if (previous === undefined) delete this.cache[key]
      else this.cache[key] = previous
      throw error
    }
  }

  getSecure(key: string): string | null {
    if (!this.canStoreSecurely() || this.cache[key]?.startsWith('plain:')) return null
    return this.get(key)
  }

  set(key: string, value: string): void {
    if (safeStorage.isEncryptionAvailable()) {
      this.cache[key] = safeStorage.encryptString(value).toString('base64')
    } else {
      // Фолбэк без шифрования (например, если ОС не предоставляет ключницу).
      this.cache[key] = 'plain:' + Buffer.from(value, 'utf-8').toString('base64')
    }
    this.persist()
  }

  get(key: string): string | null {
    const stored = this.cache[key]
    if (!stored) return null
    try {
      if (stored.startsWith('plain:')) {
        return Buffer.from(stored.slice('plain:'.length), 'base64').toString('utf-8')
      }
      return safeStorage.decryptString(Buffer.from(stored, 'base64'))
    } catch (err) {
      console.error('[secrets] decrypt failed for', key, err)
      return null
    }
  }

  has(key: string): boolean {
    return Boolean(this.cache[key])
  }

  clear(key: string): void {
    delete this.cache[key]
    this.persist()
  }
}

export const secretStore = new SecretStore()
