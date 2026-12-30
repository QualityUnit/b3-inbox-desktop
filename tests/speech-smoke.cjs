// Isolated smoke fixture. Supply synthetic mono S16LE 16 kHz PCM in B3_TEST_PCM.
// e.g. B3_TEST_PCM=/tmp/en.pcm node launch.cjs tests/speech-smoke.cjs
const { app, BrowserWindow } = require('electron')
const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } = require('node:fs')
const { join } = require('node:path')
const { tmpdir } = require('node:os')
const { DatabaseSync } = require('node:sqlite')
const assert = require('node:assert/strict')
const root = mkdtempSync(join(tmpdir(), 'b3-test-speech-'))
const wav = join(root, 'synthetic.wav')
const lang = process.env.B3_TEST_LANGUAGE === 'sk' ? 'sk' : 'en'
const pcm = readFileSync(process.env.B3_TEST_PCM)
assert.ok(pcm.length > 3200 && pcm.length <= 320000 && pcm.length % 2 === 0)
const header = Buffer.alloc(44)
header.write('RIFF', 0)
header.write('WAVEfmt ', 8)
header.write('data', 36)
const data = Buffer.concat([pcm, Buffer.alloc(64000)])
for (const [at, n] of [
  [4, data.length + 36],
  [16, 16],
  [24, 16000],
  [28, 32000],
  [40, data.length],
])
  header.writeUInt32LE(n, at)
for (const [at, n] of [
  [20, 1],
  [22, 1],
  [32, 2],
  [34, 16],
])
  header.writeUInt16LE(n, at)
writeFileSync(wav, Buffer.concat([header, data]))
for (const key of Object.keys(process.env)) if (/^(B3_|LIVEAGENT_)/.test(key)) delete process.env[key]
app.setPath('userData', root)
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND')
// Let the test process read its temporary WAV. The sandboxed audio utility cannot read it on macOS.
app.commandLine.appendSwitch('disable-features', 'AudioServiceOutOfProcess')
app.commandLine.appendSwitch('use-fake-device-for-media-stream')
app.commandLine.appendSwitch('use-file-for-fake-audio-capture', wav)
assert.ok(app.commandLine.hasSwitch('use-fake-device-for-media-stream'))
assert.equal(app.commandLine.getSwitchValue('use-file-for-fake-audio-capture'), wav)
const folder = join(root, 'guides')
mkdirSync(join(folder, 'state'), { recursive: true })
writeFileSync(join(folder, 'policy.md'), 'Synthetic guide')
const db = new DatabaseSync(join(folder, 'state', 'scan.sqlite'))
db.exec(
  'create table api_found(ticket text primary key,created text);create table outgoing(ticket,created,n,chat);create table replies(ticket,topics,articles,author,stamp);create table excluded(ticket);',
)
db.close()
process.argv.push('--import-archive', 'https://fixture.example', folder)
app.on('quit', () => rmSync(root, { recursive: true, force: true }))
setTimeout(() => app.exit(1), 30000)
app.on('browser-window-created', (_, win) => {
  win.webContents.on('preload-error', (_, path, error) => console.error(path, error))
  win.webContents.on('console-message', (_, entry) => {
    if (entry.level === 'error') console.error(entry.message.slice(0, 250))
  })
})
app.once('browser-window-created', (_, win) =>
  win.webContents.once('did-finish-load', async () => {
    const wc = win.webContents
    const run = (js) => wc.executeJavaScript(js)
    const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
    const wait = async (code) => {
      for (let i = 0; i < 130; i++) {
        if (await run(code)) return
        await delay(65)
      }
      throw Error(
        code +
          ' timed out, ' +
          (await run("document.querySelector('.localSpeech,.voiceHint')?.innerText")),
      )
    }
    const trigger = () => {
      for (const type of ['keyDown', 'keyUp'])
        wc.sendInputEvent({
          type,
          keyCode: 'D',
          modifiers: [process.platform === 'darwin' ? 'meta' : 'control', 'shift'],
        })
    }
    try {
      app.focus({ steal: true })
      win.show()
      win.focus()
      wc.focus()
      await wait("document.hasFocus()&&!!document.querySelector('.projectTrigger')")
      assert.ok(
        (await run('window.inbox.speechLanguages()')).includes(lang),
        'Install the requested TinyASR model first',
      )
      await run(
        "[...document.querySelectorAll('button')].find(x=>x.textContent.includes('Knowledge')).click()",
      )
      await wait("!!document.querySelector('.askBox textarea[data-voice]')")
      await run(
        `localStorage.setItem('b3.voice','${lang}');document.querySelector('.askBox textarea').focus();document.querySelector('.askBox .voiceButton').click()`,
      )
      await delay(200)
      assert.equal(await run("!!document.querySelector('.localSpeech')"), false)
      trigger()
      await wait("document.querySelector('.localSpeech strong')?.innerText.includes('Listening')")
      await wait("document.querySelector('.localSpeech [role=status]')?.innerText.length>12")
      assert.equal(await run("document.querySelector('.askBox textarea').value"), '')
      await delay(Math.max(300, pcm.length / 32 - 550))
      trigger()
      await wait(
        "!document.querySelector('.localSpeech')&&document.querySelector('.askBox textarea').value.length>12",
      )
      assert.equal(BrowserWindow.getAllWindows().length, 1)
      const result = await run("document.querySelector('.askBox textarea').value")
      assert.match(result, lang === 'sk' ? /faktúru/i : /invoice/i)
      trigger()
      await wait("document.querySelector('.localSpeech strong')?.innerText.includes('Listening')")
      await run("document.querySelector('.askBox textarea').blur()")
      await wait("!document.querySelector('.localSpeech')")
      await delay(300)
      assert.equal(BrowserWindow.getAllWindows().length, 1)
      assert.equal(await run("document.querySelector('.askBox textarea').value"), result)
      console.log(
        'Passed: ' +
          lang +
          ' synthetic audio, partial preview, insert without submit, ignored synthetic click, cancellation on blur',
      )
      app.exit(0)
    } catch (e) {
      console.error(e)
      app.exit(1)
    }
  }),
)
require('./start-desktop.cjs')
