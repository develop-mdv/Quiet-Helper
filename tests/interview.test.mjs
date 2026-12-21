import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

const profile = mkdtempSync(join(tmpdir(), 'quiet-helper-test-'))
mkdirSync(join(profile, '.codex'))
writeFileSync(join(profile, '.codex', 'auth.json'), JSON.stringify({ access_token: 'fixture-codex' }))

// Use the production main-process code with an isolated Electron profile.
const loader = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'electron') {
      return next('data:text/javascript,' + encodeURIComponent(
        `export const app = { getPath: () => ${JSON.stringify(profile)} };
        export const safeStorage = {
          isEncryptionAvailable: () => Boolean(globalThis.__testSecureStorage),
          getSelectedStorageBackend: () => 'gnome_libsecret',
          encryptString: (value) => Buffer.from([...value].reverse().join('')),
          decryptString: (value) => [...value.toString()].reverse().join('')
        };`
      ), context)
    }
    if (specifier === 'os' && context.parentURL?.endsWith('/chatgpt-codex.ts')) {
      return next('data:text/javascript,' + encodeURIComponent(
        `export const homedir = () => ${JSON.stringify(profile)};`
      ), context)
    }
    if (specifier.startsWith('@shared/')) {
      return next(new URL(`../src/shared/${specifier.slice(8)}.ts`, import.meta.url).href, context)
    }
    if (context.parentURL?.endsWith('.ts') && specifier.startsWith('.') && !specifier.endsWith('.ts')) {
      try {
        return next(`${specifier}.ts`, context)
      } catch (error) {
        if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error
        return next(`${specifier}/index.ts`, context)
      }
    }
    return next(specifier, context)
  }
})

const { askService } = await import('../src/main/askService.ts')
const { InterviewStore, interviewStore } = await import('../src/main/interviewStore.ts')
const { buildProvider } = await import('../src/main/llm/router.ts')
const { settingsStore } = await import('../src/main/settingsStore.ts')
const { secretStore } = await import('../src/main/secrets.ts')
const { apiKeySecret } = await import('../src/shared/apiConnection.ts')
const { transcribeCloud } = await import('../src/main/stt/cloud.ts')
const { embedOne, getEmbeddingConfig } = await import('../src/main/knowledge/embeddings.ts')
const { transcriptBuffer } = await import('../src/main/transcriptBuffer.ts')
const { setClickThrough } = await import('../src/main/stealth.ts')

const requests = []
let respondToApi = (_body) => ['Ответ API']
let completeApiStream = true
const server = createServer(async (req, res) => {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const rawBody = Buffer.concat(chunks).toString()
  const isMultipart = req.headers['content-type']?.startsWith('multipart/form-data;')
  const body = isMultipart ? { multipart: rawBody } : JSON.parse(rawBody)
  const authorization = req.headers.authorization
  requests.push({ path: req.url, authorization, ...body })
  const needsAuth = !req.url.startsWith('/public/')
  if (authorization !== (needsAuth ? 'Bearer fixture-api' : undefined)) {
    res.writeHead(401, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: { message: 'Invalid key' } }))
    return
  }
  if (req.url.endsWith('/audio/transcriptions')) {
    res.setHeader('Content-Type', 'application/json')
    return res.end(JSON.stringify({ text: 'Текст из WAV' }))
  }
  if (req.url.endsWith('/embeddings')) {
    res.setHeader('Content-Type', 'application/json')
    return res.end(JSON.stringify({ data: [{ index: 0, embedding: [1, 0] }] }))
  }
  if (body.messages?.[0]?.content?.[1]?.type === 'input_audio') {
    res.setHeader('Content-Type', 'application/json')
    return res.end(JSON.stringify({ choices: [{ message: { content: 'Текст из чата' } }] }))
  }
  if (body.model === 'completion-limit-model' && body.max_tokens) {
    res.writeHead(400, { 'Content-Type': 'application/json' })
    return res.end(JSON.stringify({ error: { param: 'max_tokens', message: 'Use max_completion_tokens instead' } }))
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  for (const content of respondToApi(body)) {
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`)
  }
  if (completeApiStream) {
    res.write('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n')
    res.write('data: [DONE]\n\n')
  }
  res.end()
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')

after(() => {
  server.close()
  server.closeAllConnections()
  loader.deregister()
  rmSync(profile, { recursive: true, force: true })
})

const api = { kind: 'apikey', model: 'test-model', baseUrl: `http://127.0.0.1:${server.address().port}/v1` }
const codex = { kind: 'oauth-chatgpt', model: 'test-model', source: 'codex-cli' }
const historyPath = join(profile, 'interviews.json')
settingsStore.init()
settingsStore.update({ provider: api, knowledgeBase: { enabled: false } })
secretStore.init()
interviewStore.init(historyPath)

test('API check reports missing configuration, rejected keys, successful replies and empty streams', async () => {
  assert.throws(() => buildProvider({ ...api, baseUrl: '' }), /URL API/)
  assert.throws(() => buildProvider({ ...api, model: '' }), /ID модели/)
  assert.match((await buildProvider(api).test()).message, /401.*ключ/)
  secretStore.set(apiKeySecret(api.baseUrl), 'bad-key')
  assert.match((await buildProvider(api).test()).message, /401.*ключ/)
  secretStore.set(apiKeySecret(api.baseUrl), 'fixture-api')
  assert.equal((await buildProvider(api).test()).ok, true)
  respondToApi = () => []
  assert.deepEqual(await buildProvider(api).test(), {
    ok: false, message: 'Модель вернула пустой ответ. Проверьте выбранную модель.'
  })
})

test('queued follow-ups carry SQL context, persist on disk and survive a provider switch', async (t) => {
  const question = 'Сравни INNER JOIN и LEFT JOIN в SQL'
  const followUp = 'Что будет со строками без пары?'
  const events = []
  requests.length = 0
  respondToApi = () => ['Ответ ', 'про SQL']
  await Promise.all([
    askService.ask({ prompt: question }, (event) => events.push(event)),
    askService.ask({ prompt: followUp }, (event) => events.push(event))
  ])
  assert.equal(requests[0].path, '/v1/chat/completions')
  assert.deepEqual(requests[1].messages.slice(-3), [
    { role: 'user', content: question },
    { role: 'assistant', content: 'Ответ про SQL' },
    { role: 'user', content: followUp }
  ])
  assert.equal(events.filter(({ type }) => type === 'done').length, 2)

  const saved = JSON.parse(readFileSync(historyPath, 'utf8'))
  assert.deepEqual(saved.current.turns.map(({ question }) => question), [question, followUp])

  const codexRequests = []
  let endEvent = 'response.completed'
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.equal(url, 'https://chatgpt.com/backend-api/codex/responses')
    assert.equal(opts.headers.Authorization, 'Bearer fixture-codex')
    const body = JSON.parse(opts.body)
    codexRequests.push(body)
    return new Response(
      'data: {"type":"response.output_text.delta","delta":"Ответ Codex"}\r\n\r\n' +
      `data: ${JSON.stringify({ type: endEvent, message: 'Provider error' })}\r\n\r\n`
    )
  })
  settingsStore.update({ provider: codex })
  assert.equal((await buildProvider(codex).test()).ok, true)
  assert.ok(codexRequests[0].instructions)
  await askService.ask({ prompt: 'Покажи пример' }, () => {})
  assert.deepEqual(codexRequests[1].input.map(({ role }) => role), [
    'user', 'assistant', 'user', 'assistant', 'user'
  ])
  assert.equal(codexRequests[1].input[0].content, question)
  assert.equal(codexRequests[1].reasoning, undefined)
  assert.equal(interviewStore.history().current.turns[2].answer, 'Ответ Codex')
  settingsStore.update({ provider: { ...codex, model: 'gpt-6.2-sol', reasoningEffort: 'high' } })
  assert.equal((await buildProvider(settingsStore.get().provider).test()).ok, true)
  assert.equal(codexRequests[2].model, 'gpt-6.2-sol')
  assert.deepEqual(codexRequests[2].reasoning, { effort: 'high' })
  endEvent = 'error'
  const failed = []
  await askService.ask({ prompt: 'Неудачный запрос' }, (event) => failed.push(event))
  assert.match(failed.at(-1).message, /Provider error/)
  assert.equal(interviewStore.history().current.turns.length, 3)

  askService.startInterview()
  assert.equal(interviewStore.history().archived[0].turns.length, 3)
  assert.deepEqual(interviewStore.context(), [])
  settingsStore.update({ provider: api })
  await askService.ask({ prompt: 'Что такое генератор в Python?' }, () => {})
  assert.deepEqual(requests.at(-1).messages.map(({ role }) => role), ['system', 'user'])
})

test('each launch opens a fresh interview and restores the previous one only in the archive', () => {
  for (const quitNormally of [true, false]) {
    const file = join(profile, `interviews-reopen-${quitNormally}.json`)
    const firstLaunch = new InterviewStore()
    firstLaunch.init(file)
    const previous = firstLaunch.history().current
    const turn = { id: 'answered-question', question: 'Что такое SQL?', answer: 'Язык запросов.' }
    firstLaunch.append(previous.id, turn)
    if (quitNormally) {
      firstLaunch.start()
      assert.equal(JSON.parse(readFileSync(file, 'utf8')).archived[0].id, previous.id)
    }

    const nextLaunch = new InterviewStore()
    nextLaunch.init(file)
    assert.notEqual(nextLaunch.currentId, previous.id)
    assert.deepEqual(nextLaunch.context(), [])
    assert.deepEqual(nextLaunch.history().archived, [{ ...previous, turns: [turn] }])

    nextLaunch.start()
    nextLaunch.init(file)
    assert.deepEqual(nextLaunch.history().archived, [{ ...previous, turns: [turn] }])
    assert.deepEqual(nextLaunch.history().current.turns, [])
  }
})

test('audio and screen prompts are listed by question and canceled turns never enter history', async () => {
  askService.startInterview()
  transcriptBuffer.add({ source: 'system', text: 'Что такое индекс в SQL?', isQuestion: true })
  await askService.ask({ includeTranscript: true }, () => {})
  assert.match(requests.at(-1).messages.at(-1).content, /Текущий вопрос:\nЧто такое индекс в SQL/)

  respondToApi = ({ max_tokens }) => [max_tokens === 192 ? 'Что такое primary key?' : 'Первичный ключ']
  await askService.ask({ images: [{ dataUrl: 'data:image/png;base64,fixture' }] }, () => {})
  assert.deepEqual(interviewStore.history().current.turns.map(({ question }) => question), [
    'Что такое индекс в SQL?', 'Что такое primary key?'
  ])
  assert.equal(requests.at(-1).messages.at(-1).content[1].type, 'image_url')
  assert.ok(!JSON.stringify(interviewStore.history()).includes('data:image'))

  await askService.ask({ prompt: 'Отменённый вопрос' }, (event) => {
    if (event.type === 'start') askService.cancel(event.requestId)
  })
  assert.equal(interviewStore.history().current.turns.length, 2)

  completeApiStream = false
  const interrupted = []
  await askService.ask({ prompt: 'Оборванный ответ' }, (event) => interrupted.push(event))
  assert.match(interrupted.at(-1).message, /Поток API прервался/)
  assert.equal(interviewStore.history().current.turns.length, 2)
})

test('custom API model IDs survive saving and switching providers', () => {
  const model = 'vendor/custom-chat'
  settingsStore.update({ provider: { ...api, model }, customApiModels: [model] })
  settingsStore.update({ provider: codex })
  settingsStore.init()
  assert.deepEqual(settingsStore.get().customApiModels, [model])
  assert.equal(settingsStore.get().provider.kind, 'oauth-chatgpt')
  assert.deepEqual(settingsStore.get().apiConnection, { baseUrl: api.baseUrl, model })
})

test('speech and embedding model lists migrate, persist independently and support deletion', () => {
  const snapshot = settingsStore.get()
  writeFileSync(join(profile, 'settings.json'), JSON.stringify({
    ...snapshot,
    provider: codex,
    stt: { ...snapshot.stt, apiModel: 'old-stt', customApiModels: undefined },
    knowledgeBase: { ...snapshot.knowledgeBase, embeddingModel: 'old-embedding', customEmbeddingModels: undefined }
  }))
  settingsStore.init()
  let settings = settingsStore.get()
  assert.deepEqual(settings.stt.customApiModels, ['old-stt'])
  assert.deepEqual(settings.knowledgeBase.customEmbeddingModels, ['old-embedding'])
  settingsStore.update({
    stt: { ...settings.stt, apiModel: 'new-stt', customApiModels: ['old-stt', 'new-stt', 'new-stt'] },
    knowledgeBase: { ...settings.knowledgeBase, embeddingModel: 'new-embedding', customEmbeddingModels: ['old-embedding', 'new-embedding'] }
  })
  settingsStore.init()
  settings = settingsStore.get()
  assert.equal(settings.provider.kind, 'oauth-chatgpt')
  assert.deepEqual(settings.stt.customApiModels, ['old-stt', 'new-stt'])
  assert.equal(settings.stt.apiModel, 'new-stt')
  assert.deepEqual(settings.knowledgeBase.customEmbeddingModels, ['old-embedding', 'new-embedding'])
  assert.equal(settings.knowledgeBase.embeddingModel, 'new-embedding')
  settingsStore.update({
    stt: { ...settings.stt, apiModel: '', customApiModels: ['old-stt'] },
    knowledgeBase: { ...settings.knowledgeBase, embeddingModel: '', customEmbeddingModels: ['old-embedding'] }
  })
  settingsStore.init()
  settings = settingsStore.get()
  assert.deepEqual(settings.stt.customApiModels, ['old-stt'])
  assert.equal(settings.stt.apiModel, '')
  assert.deepEqual(settings.knowledgeBase.customEmbeddingModels, ['old-embedding'])
  assert.equal(settings.knowledgeBase.embeddingModel, '')
  settingsStore.update(snapshot)
})

test('old unavailable OAuth choices return to API setup without losing the configured endpoint', () => {
  const snapshot = settingsStore.get()
  for (const kind of ['oauth-google', 'oauth-anthropic']) {
    writeFileSync(join(profile, 'settings.json'), JSON.stringify({
      provider: { kind, model: 'old-placeholder' },
      apiConnection: { baseUrl: api.baseUrl, model: api.model },
      onboardingComplete: true
    }))
    settingsStore.init()
    assert.equal(settingsStore.get().provider.kind, 'apikey')
    assert.deepEqual(settingsStore.get().apiConnection, { baseUrl: api.baseUrl, model: api.model })
    assert.equal(settingsStore.get().onboardingComplete, false)
  }
  settingsStore.update(snapshot)
})

test('another compatible endpoint works without sending the saved key', async () => {
  respondToApi = () => ['Ответ API']
  completeApiStream = true
  const openApi = { ...api, baseUrl: api.baseUrl.replace('/v1', '/public/v1'), model: 'completion-limit-model' }
  assert.equal((await buildProvider(openApi).test()).ok, true)
  assert.equal(requests.at(-2).max_tokens, 128)
  assert.equal(requests.at(-1).max_completion_tokens, 128)
  assert.equal(requests.at(-1).authorization, undefined)
})

test('speech and embedding models use the configured endpoint while Codex answers', async () => {
  const settings = settingsStore.get()
  settingsStore.update({
    provider: codex,
    apiConnection: { baseUrl: `${api.baseUrl}/`, model: 'chat-model' },
    stt: { ...settings.stt, apiFormat: 'transcriptions', apiModel: 'speech-model' },
    knowledgeBase: { ...settings.knowledgeBase, embeddingModel: 'embedding-model' }
  })
  const speech = Buffer.from('wav fixture').toString('base64')
  assert.equal(await transcribeCloud(speech, 'ru'), 'Текст из WAV')
  assert.equal(requests.at(-1).path, '/v1/audio/transcriptions')
  assert.match(requests.at(-1).multipart, /name="model"\r\n\r\nspeech-model/)
  assert.match(requests.at(-1).multipart, /name="language"\r\n\r\nru/)
  assert.match(requests.at(-1).multipart, /filename="speech.wav"/)
  assert.equal(requests.at(-1).authorization, 'Bearer fixture-api')

  settingsStore.update({ stt: { ...settingsStore.get().stt, apiFormat: 'chat-audio' } })
  assert.equal(await transcribeCloud(speech, 'auto'), 'Текст из чата')
  assert.equal(requests.at(-1).path, '/v1/chat/completions')
  assert.equal(requests.at(-1).model, 'speech-model')
  assert.equal(requests.at(-1).messages[0].content[1].input_audio.data, speech)

  assert.deepEqual(await embedOne('тест', getEmbeddingConfig()), [1, 0])
  assert.equal(requests.at(-1).path, '/v1/embeddings')
  assert.equal(requests.at(-1).model, 'embedding-model')
})

test('old settings and saved key migrate without changing the saved endpoint', () => {
  const legacyMode = 'cloud-legacy-gateway'
  const oldKeyName = 'legacy-gateway.apiKey'
  const keyFile = join(profile, 'secrets.json')
  const savedKey = 'plain:' + Buffer.from('saved-key').toString('base64')
  writeFileSync(join(profile, 'settings.json'), JSON.stringify({ provider: api, stt: { mode: legacyMode } }))
  writeFileSync(keyFile, JSON.stringify({ [oldKeyName]: savedKey }))

  settingsStore.init()
  secretStore.init(settingsStore.legacyApiBaseUrl)
  const settings = settingsStore.get()
  assert.deepEqual(settings.apiConnection, { baseUrl: api.baseUrl, model: api.model })
  assert.equal(settings.stt.mode, 'cloud-api')
  assert.equal(settings.stt.apiFormat, 'chat-audio')
  assert.equal(settings.stt.apiModel, api.model)
  assert.equal(secretStore.get(apiKeySecret(api.baseUrl)), 'saved-key')
  assert.deepEqual(JSON.parse(readFileSync(keyFile, 'utf8')), { [apiKeySecret(api.baseUrl)]: savedKey })
})

test('overlay keeps its taskbar tab hidden when focusability changes', () => {
  let canFocus = true
  let skipTaskbar = true
  let ignoreMouse = false
  const win = {
    isFocusable: () => canFocus,
    setFocusable(value) {
      canFocus = value
      // On Windows Electron calls SetSkipTaskbar(!focusable).
      skipTaskbar = !value
    },
    setSkipTaskbar: (value) => { skipTaskbar = value },
    setIgnoreMouseEvents: (value) => { ignoreMouse = value }
  }
  for (const enabled of [true, false, false, true]) {
    setClickThrough(win, enabled)
    assert.equal(canFocus, !enabled)
    assert.equal(ignoreMouse, enabled)
    assert.equal(skipTaskbar, true)
  }
})

test('legacy custom OAuth source is normalized to Codex CLI without losing API settings', () => {
  const snapshot = settingsStore.get()
  try {
    settingsStore.update({ provider: { ...codex, source: 'own-oauth', reasoningEffort: 'high' } })
    assert.deepEqual(settingsStore.get().provider, { ...codex, reasoningEffort: 'high' })
    assert.deepEqual(settingsStore.get().apiConnection, snapshot.apiConnection)
    settingsStore.init()
    assert.equal(settingsStore.get().provider.source, 'codex-cli')
    assert.deepEqual(settingsStore.get().apiConnection, snapshot.apiConnection)
  } finally {
    settingsStore.update(snapshot)
  }
})

test('removed local STT requires explicit selection and does not send audio to the cloud', async () => {
  const snapshot = settingsStore.get()
  const { transcribe } = await import('../src/main/stt/index.ts')
  try {
    writeFileSync(join(profile, 'settings.json'), JSON.stringify({ ...snapshot, stt: { ...snapshot.stt, mode: 'local-whisper' } }))
    settingsStore.init()
    assert.equal(settingsStore.get().stt.mode, 'unconfigured')
    const before = requests.length
    await assert.rejects(transcribe('AA=='), /Выберите движок распознавания/)
    assert.equal(requests.length, before)
    settingsStore.update({ stt: { ...settingsStore.get().stt, mode: 'cloud-api' } })
    assert.equal(settingsStore.get().stt.mode, 'cloud-api')
  } finally {
    settingsStore.update(snapshot)
  }
})


test('managed cloud is code-only, routes vision/text/STT/embeddings, preserves user settings, and fails closed', async () => {
  const { activateCloud, getCloudAccess, forgetCloud } = await import('../src/main/quietCloud.ts')
  const { transcribe } = await import('../src/main/stt/index.ts')
  const { resolveEmbeddingConfig } = await import('../src/main/knowledge/embeddings.ts')
  const { buildProvider } = await import('../src/main/llm/router.ts')
  const original = settingsStore.get()
  const originalKey = secretStore.get(apiKeySecret(original.apiConnection.baseUrl))
  const captured = []
  const token = 'fixture-subscription-token'
  const expiresAt = new Date(Date.now() + 3600000).toISOString()
  let active = true
  let version = 'embedding-space-v1'
  const cloud = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const raw = Buffer.concat(chunks).toString()
    captured.push({ url: req.url, auth: req.headers.authorization, raw })
    const json = (body, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    const access = { active, expiresAt, limits: { requestsRemaining: 10, audioSecondsRemaining: 60 }, embeddingIndexVersion: version }
    if (req.url === '/v1/activate') {
      if (JSON.parse(raw).code !== 'fixture-code') return json({}, 400)
      return json({ token, ...access })
    }
    if (req.headers.authorization !== 'Bearer ' + token) return json({}, 401)
    if (req.url === '/v1/access') return json(access)
    if (!active) return json({}, 402)
    if (req.url === '/v1/audio/transcriptions') return json({ text: 'Тест аудио' })
    if (req.url === '/v1/embeddings') return json({ data: [{ index: 0, embedding: [1, 0] }] })
    if (req.url === '/v1/chat/completions') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write('data: {"choices":[{"delta":{"content":"Тест Cloud"}}]}\n\n')
      res.write('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n')
      return res.end('data: [DONE]\n\n')
    }
    return json({}, 404)
  })
  cloud.listen(0, '127.0.0.1')
  await once(cloud, 'listening')
  process.env.QH_CLOUD_MOCK_URL = 'http://127.0.0.1:' + cloud.address().port + '/v1'
  try {
    forgetCloud()
    const savedCodex = { kind: 'oauth-chatgpt', source: 'codex-cli', model: 'codex-fixture', reasoningEffort: 'high' }
    settingsStore.update({ provider: savedCodex, stt: { ...original.stt, mode: 'unconfigured' },
      knowledgeBase: { ...original.knowledgeBase, searchMode: 'lexical', enabled: false } })
    settingsStore.update({ provider: { kind: 'quiet-cloud', model: 'untrusted-model' } })
    assert.equal(settingsStore.get().provider.model, 'quiet-helper-chat')
    assert.equal((await getCloudAccess()).hasToken, false)
    assert.throws(() => buildProvider(settingsStore.get().provider), /код доступа/)
    await assert.rejects(transcribe('AA=='), /код доступа/)
    assert.equal(captured.length, 0)
    await assert.rejects(activateCloud('fixture-code'), /Безопасное хранилище/)
    assert.equal(captured.length, 0)
    globalThis.__testSecureStorage = true
    await assert.rejects(activateCloud('invalid'), /код неверен/)
    const activated = await activateCloud('fixture-code')
    assert.equal(activated.active, true)
    assert.equal(activated.token, undefined)
    assert.equal(activated.limits.audioSecondsRemaining, 60)
    const secretJson = readFileSync(join(profile, 'secrets.json'), 'utf8')
    assert(!secretJson.includes('fixture-code') && !secretJson.includes(token))
    assert(!JSON.parse(secretJson)['quiet-cloud.access-token'].startsWith('plain:'))
    assert(!readFileSync(join(profile, 'settings.json'), 'utf8').includes(token))
    settingsStore.init()
    secretStore.init()
    assert.equal(settingsStore.get().provider.kind, 'quiet-cloud')
    assert.deepEqual(settingsStore.get().codexConnection, savedCodex)
    assert.deepEqual(settingsStore.get().apiConnection, original.apiConnection)
    assert.equal((await getCloudAccess()).active, true)
    const events = []
    askService.startInterview()
    await askService.ask({ prompt: 'Синтетический вопрос', images: [{ dataUrl: 'data:image/png;base64,AA==' }] }, (e) => events.push(e))
    assert(events.some((e) => e.type === 'delta' && e.text === 'Тест Cloud'))
    const chat = captured.filter((x) => x.url === '/v1/chat/completions').at(-1)
    assert.equal(chat.auth, 'Bearer ' + token)
    assert.equal(JSON.parse(chat.raw).model, 'quiet-helper-chat')
    assert(chat.raw.includes('data:image/png;base64,AA=='))
    assert.equal(await transcribe('AA=='), 'Тест аудио')
    const audio = captured.find((x) => x.url === '/v1/audio/transcriptions')
    assert(audio.raw.includes('quiet-helper-stt'))
    assert.equal(audio.auth, 'Bearer ' + token)
    const config = await resolveEmbeddingConfig(settingsStore.get())
    assert.equal(config.cacheNamespace, 'quiet-cloud:embedding-space-v1')
    assert.deepEqual(await embedOne('Синтетический текст', config), [1, 0])
    const embedding = captured.find((x) => x.url === '/v1/embeddings')
    assert.equal(JSON.parse(embedding.raw).model, 'quiet-helper-embedding')
    assert.equal(embedding.auth, 'Bearer ' + token)
    version = 'embedding-space-v2'
    assert.equal((await resolveEmbeddingConfig(settingsStore.get())).cacheNamespace, 'quiet-cloud:embedding-space-v2')
    active = false
    assert.equal((await getCloudAccess()).active, false)
    const before = captured.length
    await assert.rejects(transcribe('AA=='), /исчерпан/)
    assert.equal(captured.length, before)
    forgetCloud()
    assert.equal((await getCloudAccess()).hasToken, false)
    settingsStore.update({ provider: settingsStore.get().codexConnection })
    assert.equal(settingsStore.get().provider.model, savedCodex.model)
    assert.equal(settingsStore.get().stt.mode, 'unconfigured')
    assert.equal(settingsStore.get().knowledgeBase.searchMode, 'lexical')
    settingsStore.update({ provider: { kind: 'apikey', ...original.apiConnection } })
    assert.equal(secretStore.get(apiKeySecret(original.apiConnection.baseUrl)), originalKey)
  } finally {
    forgetCloud()
    delete globalThis.__testSecureStorage
    delete process.env.QH_CLOUD_MOCK_URL
    settingsStore.update(original)
    cloud.close()
    cloud.closeAllConnections()
  }
})
