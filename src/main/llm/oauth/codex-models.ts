import { spawn, type SpawnOptionsWithStdioTuple } from 'node:child_process'
import { homedir } from 'node:os'
import { createInterface } from 'node:readline'
import type { CodexModel } from '@shared/types'

interface ModelPage {
  data: {
    model: string
    displayName: string
    hidden: boolean
    isDefault: boolean
    defaultReasoningEffort: string
    supportedReasoningEfforts: { reasoningEffort: string }[]
  }[]
  nextCursor: string | null
}

let pending: Promise<CodexModel[]> | undefined

export function listCodexModels(version: string): Promise<CodexModel[]> {
  if (!pending) pending = queryAppServer(version).finally(() => { pending = undefined })
  return pending
}

async function queryAppServer(version: string): Promise<CodexModel[]> {
  const signal = AbortSignal.timeout(15_000)
  const options = {
    cwd: homedir(), windowsHide: true, signal, stdio: ['pipe', 'pipe', 'ignore']
  } satisfies SpawnOptionsWithStdioTuple<'pipe', 'pipe', 'ignore'>
  // Windows installations can expose codex.cmd instead of codex.exe.
  const child = process.platform === 'win32'
    ? spawn('codex app-server --listen stdio://', { ...options, shell: true })
    : spawn('codex', ['app-server', '--listen', 'stdio://'], options)
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })

  try {
    return await new Promise<CodexModel[]>((resolve, reject) => {
      child.once('error', reject)
      child.stdin.once('error', reject)
      lines.once('close', () => reject(new Error('Codex CLI завершился до загрузки списка моделей.')))
      const send = (payload: object): void => { child.stdin.write(JSON.stringify(payload) + '\n') }
      const models = new Map<string, CodexModel>()
      const cursors = new Set<string>()
      const requestPage = (cursor?: string): void => {
        send({ id: 2, method: 'model/list', params: { cursor, modelProvider: 'openai', includeHidden: false } })
      }

      lines.on('line', (line) => {
        try {
          const message = JSON.parse(line) as { id?: number; error?: object; result?: ModelPage }
          if (message.id !== 1 && message.id !== 2) return
          if (message.error) throw new Error('Codex CLI не смог загрузить каталог моделей.')
          if (message.id === 1) {
            send({ method: 'initialized', params: {} })
            requestPage()
            return
          }
          if (!Array.isArray(message.result?.data)) throw new Error('Некорректный каталог моделей Codex.')
          for (const model of message.result.data) {
            if (model.hidden || !model.model) continue
            models.set(model.model, {
              id: model.model,
              label: model.displayName || model.model,
              isDefault: model.isDefault,
              defaultEffort: model.defaultReasoningEffort,
              efforts: (model.supportedReasoningEfforts ?? []).map(({ reasoningEffort }) => reasoningEffort)
            })
          }
          const cursor = message.result.nextCursor
          if (cursor) {
            if (cursors.has(cursor)) throw new Error('Codex CLI повторил страницу каталога.')
            cursors.add(cursor)
            requestPage(cursor)
          } else if (models.size) {
            resolve([...models.values()])
          } else {
            reject(new Error('Codex CLI вернул пустой каталог моделей.'))
          }
        } catch (error) {
          reject(error)
        }
      })

      send({
        id: 1,
        method: 'initialize',
        params: { clientInfo: { name: 'quiet_helper', title: 'Quiet Helper', version } }
      })
    })
  } finally {
    lines.close()
    child.stdin.destroy()
    child.kill()
  }
}
