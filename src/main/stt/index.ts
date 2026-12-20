import { settingsStore } from '../settingsStore'
import { transcribeCloud } from './cloud'
import { transcribeCodex } from './codex'

/** Транскрибирует один WAV-фрагмент через явно выбранный движок STT. */
export async function transcribe(wavBase64: string): Promise<string> {
  const stt = settingsStore.get().stt
  switch (stt.mode) {
    case 'codex':
      return transcribeCodex(wavBase64, stt.language)
    case 'cloud-api':
      return transcribeCloud(wavBase64, stt.language)
    default:
      throw new Error('Выберите движок распознавания в настройках и сохраните изменения.')
  }
}
