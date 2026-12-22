// Real built Electron, isolated Windows userData, no provider credentials or real requests.
const { _electron } = require('../capture-deps/node_modules/playwright-core')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { createServer } = require('node:http')
const { once } = require('node:events')

async function main() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'qh-welcome-smoke-'))
  const bootstrap = path.join(temp, 'bootstrap.cjs')
  const out = path.resolve('welcome-guide-artifacts')
  fs.mkdirSync(out, { recursive: true })
  fs.writeFileSync(bootstrap, "require('electron').app.setPath('userData',process.env.QH_SMOKE_PROFILE);require(process.env.QH_SMOKE_MAIN);")
  const requests = []
  const server = createServer((req, res) => { requests.push(req.url); res.writeHead(500); res.end() })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  let app
  const getWindow = async (entry) => {
    for (let i = 0; i < 100; i++) {
      const match = app.windows().find(w => w.url().includes(entry + '.html'))
      if (match) return match
      await new Promise(r => setTimeout(r, 200))
    }
    throw new Error('Window missing: ' + entry)
  }
  const launch = async (profile) => {
    await fs.promises.mkdir(profile, { recursive: true })
    app = await _electron.launch({
      executablePath: require('electron'),
      args: [bootstrap, '--force-device-scale-factor=1'],
      env: { ...process.env, QH_SMOKE_PROFILE: profile, QH_SMOKE_MAIN: path.resolve('out/main/index.js'),
        QH_CLOUD_MOCK_URL: 'http://127.0.0.1:' + server.address().port + '/v1' },
      timeout: 60000
    })
    return getWindow('overlay')
  }
  const close = async () => { if (app) await app.close(); app = null }
  const shot = (win, name) => win.screenshot({path: path.join(out, name + '.png'), animations: 'disabled'})
  const read = profile => JSON.parse(fs.readFileSync(path.join(profile, 'settings.json'), 'utf8'))
  try {
    const profile = path.join(temp, 'new')
    const overlay = await launch(profile)
    const settings = await getWindow('settings')
    const dialog = settings.getByRole('dialog')
    await dialog.getByRole('heading', { name: 'Добро пожаловать!' }).waitFor()
    await shot(settings, '01-welcome')
    await dialog.getByRole('button', { name: 'Начать' }).click()
    await dialog.getByRole('heading', { name: 'Выберите способ подключения' }).waitFor()
    await settings.locator('.guide-spotlight').waitFor()
    assert.equal(await settings.locator('.settings').evaluate(el => el.inert), true)
    await shot(settings, '02-provider')
    await dialog.getByRole('button', { name: 'Далее' }).click()
    await dialog.getByRole('heading', { name: 'Слушание только с согласия' }).waitFor()
    await shot(settings, '03-listening')
    await dialog.getByRole('button', { name: 'Назад' }).click()
    await dialog.getByRole('heading', { name: 'Выберите способ подключения' }).waitFor()
    for (let i = 0; i < 5; i++) await dialog.getByRole('button', { name: 'Далее' }).click()
    await dialog.getByRole('button', { name: 'Посмотреть оверлей' }).click()
    const od = overlay.getByRole('dialog')
    await od.getByRole('heading', { name: 'Попробуйте учебный вопрос' }).waitFor()
    await od.getByRole('button', {name:'Показать пример ответа'}).click()
    await od.getByRole('status').getByText(/LEFT JOIN сохраняет/).waitFor()
    await shot(overlay, '04-local-demo')
    await od.getByRole('button', { name: 'Далее' }).click()
    await shot(overlay, '05-screen')
    for (let i = 0; i < 2; i++) await od.getByRole('button', {name:'Далее'}).click()
    await od.getByRole('button',{name:'Готово'}).click()
    await od.waitFor({state:'hidden'})
    assert.equal(await overlay.evaluate(() => window.api.getInterviewHistory().then(x=>x.current.turns.length)), 0)
    assert.equal(await overlay.evaluate(() => window.api.getSettings().then(x=>x.onboardingComplete)), false)
    assert.equal(read(profile).welcomeGuideStatus,'complete')
    assert.equal(read(profile).provider.kind,'apikey')
    assert.equal(requests.length,0)
    await settings.getByRole('button',{name:'? Руководство по приложению'}).click()
    await dialog.getByRole('heading',{name:'Добро пожаловать!'}).waitFor()
    await dialog.press('Escape')
    await dialog.waitFor({state:'hidden'})
    assert.equal(read(profile).welcomeGuideStatus,'complete')
    await close()
    await launch(profile)
    const rs = await getWindow('settings')
    await rs.getByRole('heading',{name:'Модель и доступ'}).waitFor()
    assert.equal(await rs.getByRole('dialog').count(),0)
    await close()

    const skipped = path.join(temp,'skipped')
    await launch(skipped)
    let sw = await getWindow('settings')
    await sw.getByRole('button',{name:'Пропустить'}).click()
    assert.equal(await sw.evaluate(()=>window.api.getSettings().then(s=>s.welcomeGuideStatus)),'pending')
    await close()
    await launch(skipped)
    sw = await getWindow('settings')
    await sw.getByRole('checkbox',{name:'Больше не показывать автоматически'}).check()
    await sw.getByRole('button',{name:'Пропустить'}).click()
    assert.equal(read(skipped).welcomeGuideStatus,'dismissed')
    await close()
    await launch(skipped)
    sw=await getWindow('settings')
    await sw.getByRole('heading',{name:'Модель и доступ'}).waitFor()
    assert.equal(await sw.getByRole('dialog').count(),0)
    await close()

    const legacy = path.join(temp,'legacy')
    fs.mkdirSync(legacy)
    const existing = {onboardingComplete:true, provider:{kind:'apikey',baseUrl:'http://127.0.0.1:8081/v1',model:'fixture'}, hotkeys:{prevAnswer:'Control+Alt+J'}}
    fs.writeFileSync(path.join(legacy,'settings.json'),JSON.stringify(existing))
    const legacyOverlay = await launch(legacy)
    await legacyOverlay.getByTitle('Настройки',{exact:true}).click()
    const ls = await getWindow('settings')
    await ls.getByRole('heading',{name:'Модель и доступ'}).waitFor()
    assert.equal(await ls.getByRole('dialog').count(),0)
    assert.equal(await ls.evaluate(()=>window.api.getSettings().then(s=>s.welcomeGuideStatus)),'dismissed')
    assert.equal(await ls.locator('#api-base-url').inputValue(),existing.provider.baseUrl)
    const saved=await ls.evaluate(()=>window.api.getSettings())
    assert.equal(saved.hotkeys.prevAnswer,existing.hotkeys.prevAnswer)
    assert.equal(saved.onboardingComplete,true)
    assert.equal(requests.length,0)
    console.log('Welcome walkthrough: fresh profile, all steps, local demo, keyboard escape, skip, opt-out, restart, manual reopen, legacy migration and no loopback requests passed.')
  } finally {
    await close()
    server.close(); server.closeAllConnections()
    fs.rmSync(temp,{recursive:true,force:true})
  }
}
main().catch(e=>{ console.error(e);process.exitCode=1 })
