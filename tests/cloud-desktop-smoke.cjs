// Runs the actual built Electron app with isolated data and a loopback-only fake service.
const { _electron } = require('../capture-deps/node_modules/playwright-core')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { createServer } = require('node:http')
const { once } = require('node:events')

async function main() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'qh-cloud-smoke-'))
  const bootstrap = path.join(profile, 'bootstrap.cjs')
  const out = path.join(process.cwd(), 'cloud-smoke-artifacts')
  fs.mkdirSync(out, { recursive: true })
  fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({
    onboardingComplete: true,
    behavior: { overlayOpacity: 1 },
    provider: { kind: 'apikey', baseUrl: 'http://127.0.0.1:8080/v1', model: 'own-model' },
    apiConnection: { baseUrl: 'http://127.0.0.1:8080/v1', model: 'own-model' },
    codexConnection: { kind: 'oauth-chatgpt', source: 'codex-cli', model: 'codex-fixture' },
    stt: { mode: 'cloud-api', apiModel: 'own-stt' },
    knowledgeBase: { searchMode: 'hybrid', embeddingModel: 'own-embeddings', enabled: false }
  }))
  const mainPath = path.resolve('out/main/index.js')
  fs.writeFileSync(bootstrap, "require('electron').app.setPath('userData',process.env.QH_SMOKE_PROFILE);require(process.env.QH_SMOKE_MAIN);")
  const requests = []
  let releaseTail
  const tailGate = new Promise(resolve => { releaseTail = resolve })
  let chatCount = 0
  const token = 'synthetic-ui-token'
  const expiresAt = new Date(Date.now() + 3600000).toISOString()
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const raw = Buffer.concat(chunks).toString()
    requests.push({ path: req.url, body: raw, authorization: req.headers.authorization })
    const json = (body, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    const access = { active: true, expiresAt, limits: { requestsRemaining: 10, audioSecondsRemaining: 60 }, embeddingIndexVersion: 'mock-1' }
    if (req.url === '/v1/activate') {
      return JSON.parse(raw).code === 'synthetic-ui-code' ? json({ ...access, token }) : json({}, 400)
    }
    if (req.headers.authorization !== 'Bearer ' + token) return json({}, 401)
    if (req.url === '/v1/access') return json(access)
    if (req.url === '/v1/chat/completions') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      chatCount++
      res.write('data: {"choices":[{"delta":{"content":"Проверочный ответ Cloud"}}]}\n\n')
      // Gate the second part on the real overlay assertion. A buffered
      // implementation cannot pass by simply waiting for the whole answer.
      if (chatCount === 1) {
        await tailGate
      } else {
        await once(res, 'close')
        return
      }
      if (res.destroyed) return
      res.write('data: {"choices":[{"delta":{"content":" — завершён."}}]}\n\n')
      res.write('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n')
      return res.end('data: [DONE]\n\n')
    }
    return json({}, 404)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  let app
  try {
    app = await _electron.launch({
      executablePath: require('electron'),
      args: [bootstrap, '--force-device-scale-factor=1.5'],
      env: {
        ...process.env,
        QH_SMOKE_PROFILE: profile,
        QH_SMOKE_MAIN: mainPath,
        QH_CLOUD_MOCK_URL: 'http://127.0.0.1:' + server.address().port + '/v1'
      },
      timeout: 60000
    })
    const overlay = await app.firstWindow({ timeout: 30000 })
    await overlay.getByText('Готов помочь. Способы задать вопрос:', { exact: true }).waitFor({ timeout: 20000 })
    const [settings] = await Promise.all([
      app.waitForEvent('window', { timeout: 15000 }),
      overlay.getByTitle('Настройки', { exact: true }).click()
    ])
    await settings.getByRole('heading', { name: 'Модель и доступ' }).waitFor({ timeout: 15000 })
    const provider = settings.locator('.section').nth(0)
    const selectCloud = async () => {
      await provider.getByText('Quiet Helper Cloud', { exact: true }).click()
      await settings.locator('#cloud-access-code').waitFor()
      for (const id of ['api-base-url', 'api-key', 'answer-model', 'codex-effort', 'speech-api-model', 'speech-api-format', 'embedding-model'])
        assert.equal(await settings.locator('#' + id).count(), 0, id)
      assert.equal(await settings.locator('.section').nth(1).locator('.pill').count(), 0)
    }
    assert.equal(await provider.locator('.pill').count(), 3)
    await selectCloud()
    await settings.getByText('Введите код доступа.', { exact: true }).waitFor()
    assert.equal(requests.length, 0)
    await settings.screenshot({ path: path.join(out, '01-enter-code.png'), animations: 'disabled', fullPage: true })
    await settings.locator('#cloud-access-code').fill('bad-code')
    await provider.getByRole('button', { name: 'Активировать' }).click()
    await provider.getByText(/код неверен/).waitFor()
    await settings.locator('#cloud-access-code').fill('synthetic-ui-code')
    await provider.getByRole('button', { name: 'Активировать' }).click()
    await provider.getByText(/Подписка активна/).waitFor()
    await provider.getByText('Осталось запросов: 10', { exact: true }).waitFor()
    await settings.waitForFunction(() => window.api.getSettings().then(s => s.provider.kind === 'quiet-cloud'))
    const saved = fs.readFileSync(path.join(profile, 'settings.json'), 'utf8')
    assert.equal(JSON.parse(saved).provider.kind, 'quiet-cloud')
    assert(!saved.includes(token) && !saved.includes('synthetic-ui-code'))
    const secrets = fs.readFileSync(path.join(profile, 'secrets.json'), 'utf8')
    assert(!secrets.includes(token) && !secrets.includes('synthetic-ui-code'))
    assert(!JSON.parse(secrets)['quiet-cloud.access-token'].startsWith('plain:'))
    await settings.screenshot({ path: path.join(out, '02-activated.png'), animations: 'disabled', fullPage: true })
    await settings.reload()
    await provider.getByText(/Подписка активна/).waitFor()
    assert(requests.some(r => r.path === '/v1/access' && r.authorization === 'Bearer ' + token))
    await overlay.getByPlaceholder('Спросить что угодно…').fill('Синтетический вопрос')
    await overlay.getByPlaceholder('Спросить что угодно…').press('Enter')
    await overlay.getByText('Проверочный ответ Cloud', { exact: true }).waitFor({ timeout: 15000 })
    await overlay.getByRole('status').filter({ hasText: 'Отвечаю…' }).waitFor()
    await overlay.getByRole('button', { name: 'Стоп', exact: true }).waitFor()
    assert.equal(await overlay.getByText(/завершён\./).count(), 0)
    await overlay.screenshot({ path: path.join(out, '03-streaming-partial.png'), animations: 'disabled' })
    releaseTail()
    await overlay.getByText('Проверочный ответ Cloud — завершён.', { exact: true }).waitFor()
    await overlay.getByRole('button', { name: 'Стоп', exact: true }).waitFor({ state: 'hidden' })
    assert.equal(await overlay.getByRole('status').filter({ hasText: 'Отвечаю…' }).count(), 0)
    await overlay.screenshot({ path: path.join(out, '04-streaming-complete.png'), animations: 'disabled' })
    const chat = requests.find(r => r.path === '/v1/chat/completions')
    assert.equal(chat.authorization, 'Bearer ' + token)
    assert.equal(JSON.parse(chat.body).model, 'quiet-helper-chat')
    assert.equal(JSON.parse(chat.body).stream, true)

    await overlay.getByPlaceholder('Спросить что угодно…').fill('Отмена синтетического вопроса')
    await overlay.getByPlaceholder('Спросить что угодно…').press('Enter')
    await overlay.getByText('Проверочный ответ Cloud', { exact: true }).waitFor({ timeout: 15000 })
    await overlay.getByRole('button', { name: 'Стоп', exact: true }).click()
    await overlay.getByRole('button', { name: 'Стоп', exact: true }).waitFor({ state: 'hidden' })
    assert.equal(await overlay.getByRole('status').filter({ hasText: 'Отвечаю…' }).count(), 0)
    await overlay.getByText('Проверочный ответ Cloud', { exact: true }).waitFor()
    assert.equal(chatCount, 2)
    await provider.getByText('OpenAI-совместимый API', { exact: true }).click()
    assert.equal(await provider.locator('#api-base-url').inputValue(), 'http://127.0.0.1:8080/v1')
    assert.equal(await provider.locator('#answer-model').inputValue(), 'own-model')
    assert.equal(await settings.locator('#speech-api-model').inputValue(), 'own-stt')
    assert.equal(await settings.locator('#embedding-model').inputValue(), 'own-embeddings')
    await selectCloud()
    await provider.getByRole('button', { name: 'Удалить доступ с устройства' }).click()
    await settings.getByText('Введите код доступа.', { exact: true }).waitFor()
    assert(!JSON.parse(fs.readFileSync(path.join(profile, 'secrets.json'), 'utf8'))['quiet-cloud.access-token'])
    console.log('Cloud activation, secure token persistence, real settings/overlay, first SSE part visible before tail, completed and canceled stream, text routing, and restored own settings passed.')
  } finally {
    releaseTail()
    if (app) await app.close()
    server.close()
    server.closeAllConnections()
    fs.rmSync(profile, { recursive: true, force: true })
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
