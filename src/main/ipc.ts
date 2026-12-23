import { ipcMain, app, dialog, type IpcMainInvokeEvent } from 'electron'
import { randomUUID } from 'crypto'
import { IPC } from '@shared/ipc'
import { settingsStore } from './settingsStore'
import { secretStore } from './secrets'
import { activateCloud, getCloudAccess, forgetCloud, CLOUD_TOKEN_KEY } from './quietCloud'
import { askService } from './askService'
import { windows } from './windows'
import { captureScreen, captureRegion, downscaleDataUrl, type Rect } from './capture'
import { transcriptBuffer } from './transcriptBuffer'
import { buildProvider } from './llm/router'
import { listCodexModels } from './llm/oauth/codex-models'
import { transcribe } from './stt'
import { isQuestion } from './questionDetector'
import { isAnswerableQuestion } from './questionClassifier'
import { knowledgeStore } from './knowledge/store'
import { interviewStore } from './interviewStore'
import type {
  AskOptions,
  ProviderConfig,
  Settings,
  TranscriptSegment,
  StreamEvent,
  AudioSourceKind
} from '@shared/types'

export function registerIpc(): void {
  let routeEpoch = 0
  let listening = false
  let activationPending = false
  const stopPreviousRoute = (): void => {
    routeEpoch++
    listening = false
    askService.cancelAll()
    transcriptBuffer.clear()
  }
  // ---- Настройки ----
  ipcMain.handle(IPC.getSettings, () => settingsStore.get())
  ipcMain.handle(IPC.updateSettings, (_e, patch: Partial<Settings>) => {
    const previous = settingsStore.get()
    const updated = settingsStore.update(patch)
    if (previous.provider.kind !== updated.provider.kind) stopPreviousRoute()
    if (patch.behavior?.overlayOpacity !== undefined && windows.overlay) {
      windows.overlay.setOpacity(updated.behavior.overlayOpacity)
    }
    windows.broadcast(IPC.onSettingsChanged, updated)
    return updated
  })

  // ---- Секреты ----
  ipcMain.handle(IPC.setSecret, (_e, key: string, value: string) => {
    if (key === CLOUD_TOKEN_KEY) throw new Error('Используйте активацию Quiet Helper Cloud.')
    secretStore.set(key, value)
    return true
  })
  ipcMain.handle(IPC.hasSecret, (_e, key: string) => secretStore.has(key))
  ipcMain.handle(IPC.clearSecret, (_e, key: string) => {
    if (key === CLOUD_TOKEN_KEY) throw new Error('Используйте выход из Quiet Helper Cloud.')
    secretStore.clear(key)
    return true
  })

  // ---- Подписка ----
  ipcMain.handle(IPC.cloudActivate, async (_e, code: string) => {
    if (activationPending) throw new Error('Активация уже выполняется.')
    activationPending = true
    try {
      const result = await activateCloud(code)
      stopPreviousRoute()
      windows.broadcast(IPC.cloudChanged, undefined)
      return result
    } finally { activationPending = false }
  })
  ipcMain.handle(IPC.cloudAccess, () => getCloudAccess())
  ipcMain.handle(IPC.cloudForget, () => {
    if (activationPending) throw new Error('Дождитесь окончания активации.')
    const result = forgetCloud()
    stopPreviousRoute()
    windows.broadcast(IPC.cloudChanged, undefined)
    return result
  })

  // ---- LLM ----
  ipcMain.handle(IPC.ask, async (event: IpcMainInvokeEvent, opts: AskOptions) => {
    const emit = (ev: StreamEvent): void => {
      if (!event.sender.isDestroyed()) event.sender.send(IPC.onStream, ev)
    }
    return askService.ask(opts, emit)
  })
  ipcMain.on(IPC.cancelAsk, (_e, requestId: string) => askService.cancel(requestId))

  ipcMain.handle(IPC.testProvider, async (_e, config: ProviderConfig) => {
    try {
      const provider = buildProvider(config)
    return await provider.test()
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) }
    }
  })

  ipcMain.handle(IPC.listCodexModels, () => listCodexModels(app.getVersion()))
  ipcMain.handle(IPC.getInterviewHistory, () => interviewStore.history())
  ipcMain.handle(IPC.startInterview, () => {
    askService.startInterview()
    windows.sendToOverlay(IPC.interviewChanged, undefined)
  })

  // ---- Захват экрана ----
  ipcMain.handle(IPC.captureScreen, async () => downscaleDataUrl(await captureScreen()))
  ipcMain.handle(IPC.captureRegion, async (_e, rect: Rect) =>
    downscaleDataUrl(await captureRegion(rect))
  )

  // Результат выделения из selection-окна: снимаем регион и спрашиваем модель.
  ipcMain.on(IPC.selectionDone, async (_e, rect: Rect) => {
    windows.closeSelection()
    windows.showOverlay()
    try {
      const dataUrl = downscaleDataUrl(await captureRegion(rect))
      const emit = (ev: StreamEvent): void => windows.sendToOverlay(IPC.onStream, ev)
      await askService.ask({ images: [{ dataUrl }] }, emit)
    } catch (err) {
      windows.sendToOverlay(IPC.onStream, {
        type: 'error',
        requestId: 'region',
        message: err instanceof Error ? err.message : String(err)
      } satisfies StreamEvent)
    }
  })
  ipcMain.on(IPC.selectionCancel, () => windows.closeSelection())
  ipcMain.on(IPC.beginRegionSelection, () => windows.createSelection())

  // ---- Оверлей ----
  ipcMain.on(IPC.toggleOverlay, () => windows.toggleOverlay())
  ipcMain.on(IPC.hideOverlay, () => windows.hideOverlay())
  ipcMain.on(IPC.showOverlay, () => windows.showOverlay())
  ipcMain.on(IPC.moveOverlay, (_e, dx: number, dy: number) => windows.moveOverlay(dx, dy))
  ipcMain.on(IPC.resizeOverlay, (_e, w: number, h: number) => windows.resizeOverlay(w, h))
  ipcMain.on(IPC.setClickThrough, (_e, enabled: boolean) => windows.setClickThrough(enabled))
  ipcMain.handle(IPC.getClickThrough, () => windows.isClickThrough())
  ipcMain.on(IPC.openSettings, () => windows.createSettings())
  ipcMain.on(IPC.openOverlayGuide, () => windows.openOverlayGuide())
  ipcMain.on(IPC.quitApp, () => app.quit())

  // ---- Аудио-сегмент из рендерера: транскрибируем и раздаём как транскрипт ----
  type AudioPayload = { source: AudioSourceKind; wav: string }
  let transcriptionQueue: Promise<void> = Promise.resolve()
  let answerQueue: Promise<void> = Promise.resolve()

  const emitAudioError = (err: unknown): void => {
    windows.sendToOverlay(IPC.onStream, {
      type: 'error',
      requestId: 'stt',
      message: err instanceof Error ? err.message : String(err)
    } satisfies StreamEvent)
  }

  const answerTranscript = async (seg: TranscriptSegment, interviewId: string, epoch: number): Promise<void> => {
    const behavior = settingsStore.get().behavior
    if (epoch !== routeEpoch || interviewId !== interviewStore.currentId || !behavior.autoAnswerQuestions) return

    // Опциональный LLM-фильтр: точно ли это вопрос ко мне.
    if (behavior.classifyQuestions) {
      try {
        const ok = await isAnswerableQuestion(seg.text, transcriptBuffer.recentText())
        if (!ok) return
      } catch {
        // Классификатор недоступен — не теряем вопрос, отвечаем.
      }
    }
    if (epoch !== routeEpoch || interviewId !== interviewStore.currentId) return
    windows.showOverlay()
    const emit = (ev: StreamEvent): void => windows.sendToOverlay(IPC.onStream, ev)
    await askService.ask({ prompt: seg.text, includeTranscript: true }, emit)
  }

  const processAudioSegment = async (payload: AudioPayload, interviewId: string, epoch: number): Promise<void> => {
    if (epoch !== routeEpoch || interviewId !== interviewStore.currentId) return
    const text = await transcribe(payload.wav)
    if (!text || epoch !== routeEpoch || interviewId !== interviewStore.currentId) return
    const seg: TranscriptSegment = {
      id: randomUUID(),
      source: payload.source,
      text,
      isQuestion: isQuestion(text),
      startedAt: Date.now(),
      final: true
    }
    transcriptBuffer.add(seg)
    windows.sendToOverlay(IPC.onTranscript, seg)

    if (seg.isQuestion && settingsStore.get().behavior.autoAnswerQuestions) {
      // Ответы идут строго по одному. Ошибка одной задачи не ломает очередь.
      answerQueue = answerQueue.then(() => answerTranscript(seg, interviewId, epoch)).catch(emitAudioError)
    }
  }

  ipcMain.on(IPC.audioSegment, (_e, payload: AudioPayload) => {
    // VAD микрофона и системного звука может завершить два сегмента одновременно.
    // Последовательная очередь сохраняет порядок и не создаёт всплеск API-вызовов.
    const interviewId = interviewStore.currentId
    const epoch = routeEpoch
    if (!listening) return
    transcriptionQueue = transcriptionQueue
      .then(() => processAudioSegment(payload, interviewId, epoch))
      .catch((error) => {
        if (interviewId === interviewStore.currentId) emitAudioError(error)
      })
  })

  ipcMain.on(IPC.listeningState, (_e, state: boolean) => {
    listening = state
    windows.broadcast(IPC.listeningState, state)
  })

  // ---- База знаний ----
  const broadcastKb = (): void => windows.broadcast(IPC.kbChanged, knowledgeStore.list())

  ipcMain.handle(IPC.kbList, () => knowledgeStore.list())
  ipcMain.handle(IPC.kbGet, (_e, id: string) => knowledgeStore.getText(id))
  ipcMain.handle(IPC.kbAddText, (_e, payload: { title: string; text: string }) => {
    const meta = knowledgeStore.addText(payload.title, payload.text)
    broadcastKb()
    return meta
  })
  ipcMain.handle(
    IPC.kbUpdate,
    (_e, payload: { id: string; title: string; text: string }) => {
      const meta = knowledgeStore.update(payload.id, payload.title, payload.text)
      broadcastKb()
      return meta
    }
  )
  ipcMain.handle(IPC.kbImportFile, async () => {
    const parent = windows.settings ?? undefined
    const result = await dialog.showOpenDialog(parent!, {
      title: 'Добавить файл в базу знаний',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'Документы', extensions: ['txt', 'md', 'markdown', 'pdf', 'json', 'csv'] },
        { name: 'Все файлы', extensions: ['*'] }
      ]
    })
    if (result.canceled || result.filePaths.length === 0) return { added: [], errors: [] }
    const added: string[] = []
    const errors: string[] = []
    for (const fp of result.filePaths) {
      try {
        const meta = await knowledgeStore.importFile(fp)
        added.push(meta.title)
      } catch (err) {
        errors.push(`${fp}: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
    broadcastKb()
    return { added, errors }
  })
  ipcMain.handle(IPC.kbRemove, (_e, id: string) => {
    knowledgeStore.remove(id)
    broadcastKb()
    return true
  })
  ipcMain.handle(IPC.kbClear, () => {
    knowledgeStore.clear()
    broadcastKb()
    return true
  })
}
