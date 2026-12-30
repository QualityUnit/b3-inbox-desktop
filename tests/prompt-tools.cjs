const { app, ipcMain } = require('electron')
const { mkdtempSync, writeFileSync, mkdirSync, rmSync } = require('node:fs')
const { join } = require('node:path')
const { tmpdir } = require('node:os')
const { DatabaseSync } = require('node:sqlite')
const root = mkdtempSync(join(process.env.INBOX_TEST_PARENT || tmpdir(), 'b3-knowledge-'))
for (const key of Object.keys(process.env))
  if (key.startsWith('B3_') || key.startsWith('LIVEAGENT_')) delete process.env[key]
app.setPath('userData', root)
const folder = join(root, 'guides')
mkdirSync(join(folder, 'state'), { recursive: true })
writeFileSync(
  join(folder, 'guide.md'),
  '# Billing\n\n- **Refunds** [Policy](https://example.test/123456-refunds)',
)
writeFileSync(join(folder, 'other.txt'), 'Refunds')
const db = new DatabaseSync(join(folder, 'state', 'scan.sqlite'))
db.exec(`create table api_found(ticket text primary key,created text);create table outgoing(ticket,created,n,chat);create table replies(ticket,topics,articles,author,stamp);create table excluded(ticket);
insert into api_found values('a','2020-03-15T12:00:00Z'),('b','2020-03-15T23:59:59Z'),('c','2020-03-16T00:00:00Z');
insert into outgoing select ticket,created,1,0 from api_found;
insert into replies select ticket,'billing','123456','agent','2020-03-17T01:00:00Z' from api_found;`)
db.close()
process.argv.push('--import-archive', 'https://fixture.example', folder)
if (!process.env.INBOX_TEST_PARENT) app.on('quit', () => rmSync(root, { recursive: true, force: true }))
setTimeout(() => app.exit(1), 25000)
app.on('browser-window-created', (_, win) =>
  win.webContents.once('did-finish-load', async () => {
    win.webContents.setBackgroundThrottling(false)
    const wc = win.webContents
    const run = (script) => wc.executeJavaScript(script)
    const assert = require('node:assert/strict')
    const delay = (ms) => new Promise((r) => setTimeout(r, ms))
    const wait = async (code) => {
      for (let n = 0; n < 100; n++) {
        if (await run(code)) return
        await delay(60)
      }
      throw Error(code + ' timed out')
    }
    try {
      // Intercept the request before it reaches the OS. Never activate a microphone in tests.
      let starts = 0
      ipcMain.removeAllListeners('inbox:system-dictation')
      ipcMain.on('inbox:system-dictation', () => {
        starts++
      })
      win.show()
      win.focus()
      app.focus({ steal: true })
      await wait("!!document.querySelector('.projectTrigger .deskIcon')?.naturalWidth")
      const clickProject = async (selector) =>
        run('document.querySelector(' + JSON.stringify(selector) + ').click()')
      const openProjects = async () => {
        await clickProject('.projectTrigger')
        await wait("!!document.querySelector('.projectMenu:popover-open')")
        await wait("document.activeElement?.getAttribute('aria-checked')==='true'")
      }
      await openProjects()
      assert.equal(await run("document.querySelector('.projectTrigger img').alt"), 'LiveAgent')
      assert.equal(
        await run(
          "document.querySelector('.projectMenu').getBoundingClientRect().top>=document.querySelector('.projectTrigger').getBoundingClientRect().bottom",
        ),
        true,
      )
      await run(
        "document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'End',bubbles:true}))",
      )
      assert.equal(await run('document.activeElement.innerText'), 'Manage projects')
      await clickProject('.projectActions button:last-child')
      await wait("document.querySelector('#setup-title')?.innerText==='Projects'")
      await wait("!!document.querySelector('.w-switch img')?.naturalWidth")
      await clickProject('[aria-label="Close project setup"]')
      await wait("!document.querySelector('.ai-wizard')")
      await openProjects()
      await clickProject('.projectActions button:first-child')
      await wait("document.querySelector('#setup-title')?.innerText==='Create a project'")
      await clickProject('[aria-label="Close project setup"]')
      await wait("!document.querySelector('.ai-wizard')")
      console.log(
        'Passed: LiveAgent icon, project menu placement, keyboard focus, add and manage projects',
      )
      await wait("!!document.querySelector('#side-knowledge .nav')")
      await run("document.querySelector('#side-knowledge .nav').click()")
      await wait("!!document.querySelector('.guideBody h1')")
      const originalSize = win.getSize()
      const widthOf = selector => run('document.querySelector('+JSON.stringify(selector)+').offsetWidth')
      for (const [handle, panel, dx, storage] of [
        ['.sidebarEdge .panelDivider','aside',42,'layout.sidebar.width'],
        ['.libraryGrid .rightDivider','.libraryChat',-42,'layout.ask.width']
      ]) {
        app.focus({ steal: true })
        win.focus()
        wc.focus()
        await wait("document.hasFocus()")
        await run('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))')
        const before = await widthOf(panel)
        const el = 'document.querySelector('+JSON.stringify(handle)+')'
        const pt = await run(`(()=>{const r=${el}.getBoundingClientRect();return {x:Math.floor(r.x+r.width/2),y:Math.floor(r.y+r.height/2)}})()`)
        wc.sendInputEvent({type:'mouseDown',...pt,button:'left',clickCount:1})
        await delay(65)
        wc.sendInputEvent({type:'mouseMove',x:pt.x+dx,y:pt.y,button:'left',modifiers:['leftButtonDown']})
        await delay(80)
        wc.sendInputEvent({type:'mouseUp',x:pt.x+dx,y:pt.y,button:'left',clickCount:1})
        await delay(90)
        assert.equal(await widthOf(panel),before+42,panel+' drag')
        assert.equal(await run('Number(localStorage.getItem('+JSON.stringify(storage)+'))'),before+42)
        await run(`${el}.dispatchEvent(new KeyboardEvent('keydown',{key:'End',bubbles:true}))`)
        await delay(90)
        const expanded=await widthOf(panel)
        win.setSize(1020,760)
        await delay(200)
        assert.ok(await run("document.querySelector('.libraryGrid').children[0].offsetWidth + document.querySelector('.libraryChat').offsetWidth + 300 <= document.querySelector('.libraryGrid').clientWidth"))
        win.setSize(...originalSize)
        await delay(200)
        assert.equal(await widthOf(panel),expanded)
        await run(`${el}.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))`)
        await delay(80)
        assert.equal(await widthOf(panel),before)
      }
      console.log('Passed: sidebar and Ask AI drag, keyboard, storage, window resizing and reset')
      app.focus({ steal: true })
      win.focus()
      wc.focus()
      await wait("document.hasFocus()")
      await run("document.querySelector('.guideBody .tiptap').focus()")
      await wait("document.activeElement?.matches('.tiptap[data-voice][contenteditable=true]')")
      const key = (keyCode, shift = false) => {
        const modifiers = [
          process.platform === 'darwin' ? 'meta' : 'control',
          ...(shift ? ['shift'] : []),
        ]
        for (const type of ['keyDown', 'keyUp']) wc.sendInputEvent({ type, keyCode, modifiers })
      }
      if (process.platform === 'darwin') {
        key('D', true)
        await delay(180)
        assert.equal(starts, 1)
        const pt = await run(
          "(()=>{const r=document.querySelector('.askBox .voiceButton').getBoundingClientRect();return {x:Math.floor(r.x+10),y:Math.floor(r.y+10)}})()",
        )
        for (const type of ['mouseDown', 'mouseUp'])
          wc.sendInputEvent({ type, ...pt, button: 'left', clickCount: 1 })
        await delay(150)
        assert.equal(starts, 2)
        assert.equal(
          await run("document.activeElement.getAttribute('data-voice')"),
          'knowledge question',
        )
        await run("document.querySelector('.askBox .voiceButton').click()")
        await delay(90)
        assert.equal(starts, 2)
      }
      await run("document.querySelector('.guideBody .tiptap').focus()")
      key('F')
      await wait("!!document.querySelector('.findText input')")
      await wc.insertText('Refunds')
      await delay(500)
      const first = await run("document.querySelector('.findText small').textContent")
      assert.equal(first, '1 / 2')
      await wait("document.querySelector('.findText small').textContent.includes(' / ')")
      await run('document.querySelector(\'[aria-label="Next match"]\').click()')
      await delay(250)
      assert.equal(await run("document.querySelector('.findText small').textContent"), '2 / 2')
      await run('document.querySelector(\'[aria-label="Next match"]\').click()')
      await delay(250)
      assert.equal(await run("document.querySelector('.findText small').textContent"), first)
      await run("document.querySelector('.findText input').select()")
      await wc.insertText('B3NoHit99999')
      await delay(400)
      assert.equal(await run("document.querySelector('.findText small').textContent"), '0 / 0')
      await run('document.querySelector(\'[aria-label="Close find"]\').click()')
      await delay(120)
      key('F', true)
      await wait("document.activeElement.getAttribute('aria-label')==='Search knowledge'")
      await delay(120)
      await wc.insertText('Refunds')
      await delay(500)
      await wait("!!document.querySelector('.guide-hit')")
      await run(
        "document.querySelector('.guideShelf [role=separator]').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}))",
      )
      await delay(120)
      assert.equal(await run("document.querySelector('.guideShelf').offsetWidth"), 286)
      assert.equal(await run('!!document.querySelector(\'[aria-label="Search mode"]\')'), false)
      const handle = await run(
        "(()=>{const r=document.querySelector('.guideShelf [role=separator]').getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+20)}})()",
      )
      wc.sendInputEvent({ type: 'mouseDown', ...handle, button: 'left', clickCount: 1 })
      await delay(80)
      wc.sendInputEvent({
        type: 'mouseMove',
        x: handle.x + 40,
        y: handle.y,
        button: 'left',
        modifiers: ['leftButtonDown'],
      })
      await delay(80)
      wc.sendInputEvent({
        type: 'mouseUp',
        x: handle.x + 40,
        y: handle.y,
        button: 'left',
        clickCount: 1,
      })
      await delay(120)
      assert.ok(await run("document.querySelector('.guideShelf').offsetWidth>310"))
      const pdf = await wc.printToPDF({})
      const upload = async (name, data) => {
        await run(
          `(()=>{const el=document.querySelector('.askBox input[type=file]');const dt=new DataTransfer();dt.items.add(new File([Uint8Array.from(atob('${data.toString('base64')}'),x=>x.charCodeAt(0))],'${name}'));el.files=dt.files;el.dispatchEvent(new Event('change',{bubbles:true}))})()`,
        )
        await wait(
          "!!document.querySelector('.attachPreview[open] pre,.attachPreview[open] [role=alert]')",
        )
        const preview = await run("document.querySelector('.attachPreview[open] .prefs').innerText")
        if (!preview.includes('Refunds')) throw Error(preview.slice(0, 200))
      }
      await upload('guide.pdf', pdf)
      await run('document.querySelector(\'.attachPreview[open] [aria-label="Close preview"]\').click()')
      await delay(100)
      await upload('guide.md', Buffer.from('Refunds only for sample orders.'))
      await run("document.querySelector('.attachPreview[open] .primary').click()")
      await wait("!!document.querySelector('.askBox .attached')")
      let sent
      ipcMain.removeHandler('inbox:askKnowledge')
      ipcMain.handle('inbox:askKnowledge', (_, account, request) => {
        sent = request
        return { answer: 'Reviewed.', sources: [] }
      })
      await run("document.querySelector('.askBox textarea').focus()")
      await wc.insertText('Review this')
      await run("document.querySelector('.askBox .primary').click()")
      await wait("!!document.querySelector('.answerMarkdown')")
      assert.equal(sent.file.text, 'Refunds only for sample orders.')
      assert.equal(await run("!!document.querySelector('.askBox .attached')"), false)
      console.log(
        'Passed: focused dictation handoff, search, resize, PDF and Markdown attachment review',
      )
      await run("document.querySelector('.knowledgeMenu button:last-child').click()")
      await wait('!!document.querySelector(\'[aria-label="New private guide"]\')')
      await run('document.querySelector(\'[aria-label="New private guide"]\').click()')
      await wait("!!document.querySelector('.guideBody .tiptap')")
      await run("document.querySelector('.guideBody .tiptap').focus()")
      await wc.insertText('Personal-only example')
      await wait("!!document.querySelector('.guideBar .primary')")
      await run("document.querySelector('.guideBar .primary').click()")
      await wait("!!document.querySelector('.libraryTree button[draggable=true]')")
      assert.equal(
        await run("!!document.querySelector('.libraryTree > button, .libraryTree .categoryDrop')"),
        false,
      )
      await run(
        "document.querySelector('.libraryTree button[draggable=true]').dispatchEvent(new KeyboardEvent('keydown',{key:'F2',bubbles:true}))",
      )
      await wait("!!document.querySelector('.libraryTree input')")
      await run(
        "document.querySelector('.libraryTree input').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))",
      )
      await wait("!document.querySelector('.libraryTree input')")
      await run(
        "document.querySelector('.libraryTree button[draggable=true]').dispatchEvent(new DragEvent('dragstart',{bubbles:true,dataTransfer:new DataTransfer()}))",
      )
      await wait("!!document.querySelector('.libraryTree .categoryDrop')")
      await run(
        "document.querySelector('.libraryTree .categoryDrop').dispatchEvent(new DragEvent('drop',{bubbles:true,dataTransfer:new DataTransfer()}))",
      )
      await wait("!!document.querySelector('.libraryTree input')")
      await wc.insertText('Finance')
      await run("document.querySelector('.libraryTree form').requestSubmit()")
      await wait("document.querySelector('.libraryTree summary')?.textContent.includes('Finance')")
      await run(
        "document.querySelector('.libraryTree button[draggable=true]').dispatchEvent(new DragEvent('dragstart',{bubbles:true,dataTransfer:new DataTransfer()}))",
      )
      await delay(80)
      await run(
        "document.querySelectorAll('.libraryTree summary')[1].dispatchEvent(new DragEvent('drop',{bubbles:true,dataTransfer:new DataTransfer()}))",
      )
      await wait("document.querySelector('.libraryTree summary')?.textContent.includes('General')")
      await run("document.querySelector('.knowledgeMenu button:first-child').click()")
      await wait("!!document.querySelector('.askBox')")
      assert.equal(
        await run("document.querySelector('.libraryTree').textContent.includes('Personal-only')"),
        false,
      )
      await run("document.querySelector('.knowledgeMenu button:last-child').click()")
      await wait("document.querySelector('.guideBody .tiptap')?.innerText.includes('Personal-only')")
      assert.equal(await run("!!document.querySelector('#side-private')"), false)
      let revision
      ipcMain.removeHandler('inbox:reviseGuide')
      ipcMain.handle('inbox:reviseGuide', (_, account, r, provider) => {
        revision = { r, provider }
        return { answer: '**Ready**', proposal: '# Edited locally' }
      })
      await run("document.querySelector('.knowledgePage [data-ask-view]').click()")
      await wait("!!document.querySelector('.privateCoach textarea')")
      await run("document.querySelector('.privateCoach textarea').focus()")
      await wc.insertText('Change title')
      await run("document.querySelector('.privateCoach .promptExtras .primary').click()")
      await wait("!!document.querySelector('.privateCoach .answerMarkdown strong')")
      assert.equal(revision.provider, 'codex')
      assert.equal(revision.r.document, 'Personal-only example')
      await run("document.querySelector('.privateCoach .scroll .primary').click()")
      await wait("!!document.querySelector('.guideBody h1')")
      await run("document.querySelector('.knowledgeMenu button:first-child').click()")
      await wait("!!document.querySelector('.askBox')")
      await run("document.querySelector('.knowledgeMenu button:last-child').click()")
      await wait("document.querySelector('.guideBody h1')?.innerText==='Edited locally'")
      assert.equal(
        await run(
          "(async()=>{const a=await window.inbox.snapshot();return (await window.inbox.guideShelf(a.accountId,{action:'list',personal:true})).notes[0].body})()",
        ),
        'Personal-only example',
      )
      await run("document.querySelector('#side-insights .nav').click()")
      await wait("!!document.querySelector('.trends [data-ask-view]')")
      await run("document.querySelector('.trends [data-ask-view]').click()")
      await wait("!!document.querySelector('.viewChat textarea')")
      ipcMain.removeHandler('inbox:askView')
      let ctx
      ipcMain.handle('inbox:askView', (_, account, r) => {
        ctx = r
        return { answer: '**Report**', searches: [] }
      })
      await run("document.querySelector('.viewChat textarea').focus()")
      await wc.insertText('Summarize')
      await run("document.querySelector('.viewChat .primary').click()")
      await wait("!!document.querySelector('.viewChat strong')")
      assert.match(ctx.view, /Insights/)
      assert.ok(ctx.report && !JSON.stringify(ctx).includes('Personal-only'))
      await run("document.querySelector('.viewAssistant header button').click()")
      await wait("!document.querySelector('.viewAssistant')")
      await run("document.querySelector('#side-knowledge .nav').click()")
      await wait("!!document.querySelector('.knowledgePage header button')")
      await run("document.querySelector('.knowledgePage header button').click()")
      await wait('!!document.querySelector(\'.sourceSettings [aria-label="Ask AI about this view"]\')')
      await run(
        'document.querySelector(\'.sourceSettings [aria-label="Ask AI about this view"]\').click()',
      )
      await wait("!!document.querySelector('.viewAssistant .viewChat textarea')")
      await run("document.querySelector('.viewChat textarea').focus()")
      await wc.insertText('What can I do here?')
      await run("document.querySelector('.viewChat .primary').click()")
      await wait("!!document.querySelector('.viewChat strong')")
      assert.equal(ctx.view, 'Knowledge settings')
      assert.equal(ctx.tickets.length, 0)
      assert.equal(ctx.report, undefined)
      console.log('Passed: private guide save, category creation, drag and drop, isolation and reopen')
      app.exit(0)
    } catch (error) {
      console.error(error)
      app.exit(1)
    }
  }),
)
require('./start-desktop.cjs')
