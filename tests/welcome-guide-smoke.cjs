// Real built Electron, isolated Windows userData, no provider credentials or real requests.
const { _electron } = require('../capture-deps/node_modules/playwright-core')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { createServer } = require('node:http')
const { once } = require('node:events')
const { execFileSync } = require('node:child_process')

async function main() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'qh-welcome-smoke-'))
  const bootstrap = path.join(temp, 'bootstrap.cjs')
  const out = path.resolve('welcome-guide-artifacts')
  fs.mkdirSync(out, { recursive: true })
  fs.writeFileSync(bootstrap, "require('electron').app.setPath('userData',process.env.QH_SMOKE_PROFILE);require(process.env.QH_SMOKE_MAIN);")
  // Windows SendKeys triggers the registered global shortcut even when Electron is unfocusable.
  const globalReturn = () => execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
    'Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait("^+{F9}")'],{stdio:'pipe'})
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
    await dialog.getByRole('button', { name: 'Далее' }).click()
    await dialog.getByRole('button', { name: 'Далее' }).click()
    await dialog.getByRole('heading', { name: 'Выберите, что слушать' }).waitFor()
    await shot(settings, '06-audio-sources')
    for (let i = 0; i < 4; i++) await dialog.getByRole('button', { name: 'Далее' }).click()
    await dialog.getByRole('button', { name: 'Посмотреть оверлей' }).click()
    const od = overlay.getByRole('dialog')
    await od.getByRole('heading', { name: 'Попробуйте учебный вопрос' }).waitFor()
    await od.getByRole('button', {name:'Показать пример ответа'}).click()
    await od.getByRole('status').getByText(/LEFT JOIN сохраняет/).waitFor()
    await shot(overlay, '04-local-demo')
    // Actual narrow overlay, every spotlight must contain the real control and not
    // be covered by the guide card. No real capture or audio actions.
    await overlay.evaluate(() => window.api.resizeOverlay(360, 420))
    await overlay.waitForFunction(() => window.innerWidth <= 365 && window.innerHeight <= 425)
    const verifySpotlight = async (target) => {
      await overlay.waitForFunction(selector => {
        const get = s => document.querySelector(s)?.getBoundingClientRect()
        const t = get(selector), h = get('.guide-spotlight'), c = get('.guide-card')
        if (!t || !h || !c) return false
        const contains = h.left <= t.left + 1 && h.top <= t.top + 1 && h.right >= t.right - 1 && h.bottom >= t.bottom - 1
        const overlap = c.left < h.right && c.right > h.left && c.top < h.bottom && c.bottom > h.top
        return contains && !overlap
      }, target)
    }
    const step = async (name, target, screenshot) => {
      await od.getByRole('button', {name:'Далее'}).click()
      await od.getByRole('heading',{name}).waitFor()
      await verifySpotlight('[data-guide="'+target+'"]')
      if (screenshot) await shot(overlay,screenshot)
    }
    await step('Наушники: начать и остановить слушание','listen-toggle','07-headphones')
    assert.equal(await overlay.getByTitle('Слушать разговор',{exact:true}).innerText(), '🎧')
    await step('Сделайте снимок экрана','capture-screen','08-screen')
    await step('Снимите только нужную область','capture-region','09-region')
    await step('Задайте вопрос по разговору','ask-transcript','10-conversation')
    await step('Вернитесь к предыдущим ответам','history-button')
    await step('Как вернуть управление окном','click-through','11-click-through-guide')
    await step('Готовы потренироваться','overlay-settings')
    await od.getByRole('button',{name:'Готово'}).click()
    await od.waitFor({state:'hidden'})
    assert.equal(await overlay.evaluate(() => window.api.getInterviewHistory().then(x=>x.current.turns.length)), 0)
    assert.equal(await overlay.evaluate(() => window.api.getSettings().then(x=>x.onboardingComplete)), false)
    assert.equal(read(profile).welcomeGuideStatus,'complete')
    assert.equal(read(profile).provider.kind,'apikey')
    const hint = overlay.locator('.click-through-hint')
    assert.equal(await hint.count(),0)
    assert.equal(read(profile).clickThroughHintSeen,false)
    const oldSettings = await overlay.evaluate(() => window.api.getSettings())
    await overlay.evaluate(hotkeys => window.api.updateSettings({hotkeys}), {...oldSettings.hotkeys,toggleClickThrough:'Control+Shift+F9'})
    await overlay.getByTitle('Сделать сквозным (не перехватывать мышь)',{exact:true}).click()
    await hint.getByText('Сквозной режим включён').waitFor()
    assert.equal(await hint.locator('kbd').innerText(),'Ctrl+Shift+F9')
    assert.equal(await overlay.evaluate(()=>window.api.getClickThrough()), true)
    assert.equal(read(profile).clickThroughHintSeen,true)
    assert.equal(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('overlay.html')).isFocusable()),false)
    assert.equal(await app.evaluate(({globalShortcut})=>globalShortcut.isRegistered('Control+Shift+F9')),true)
    await shot(overlay,'12-first-click-through-hint')
    globalReturn()
    await overlay.waitForFunction(()=>window.api.getClickThrough().then(x=>!x))
    await hint.waitFor({state:'hidden'})
    assert.equal(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('overlay.html')).isFocusable()),true)
    await overlay.getByTitle('Сделать сквозным (не перехватывать мышь)',{exact:true}).click()
    await overlay.waitForFunction(()=>window.api.getClickThrough())
    assert.equal(await hint.count(),0)
    globalReturn()
    await overlay.waitForFunction(()=>window.api.getClickThrough().then(x=>!x))
    assert.equal(requests.length,0)
    await settings.getByRole('button',{name:'? Руководство по приложению'}).click()
    await dialog.getByRole('heading',{name:'Добро пожаловать!'}).waitFor()
    await dialog.press('Escape')
    await dialog.waitFor({state:'hidden'})
    assert.equal(read(profile).welcomeGuideStatus,'complete')
    await close()
    const restarted = await launch(profile)
    const rs = await getWindow('settings')
    await rs.getByRole('heading',{name:'Модель и доступ'}).waitFor()
    assert.equal(await rs.getByRole('dialog').count(),0)
    assert.equal(read(profile).clickThroughHintSeen,true)
    await restarted.getByTitle('Сделать сквозным (не перехватывать мышь)',{exact:true}).click()
    await restarted.waitForFunction(()=>window.api.getClickThrough())
    assert.equal(await restarted.locator('.click-through-hint').count(),0)
    globalReturn()
    await restarted.waitForFunction(()=>window.api.getClickThrough().then(x=>!x))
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
