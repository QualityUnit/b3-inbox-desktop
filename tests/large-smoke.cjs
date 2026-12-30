const { app, ipcMain } = require('electron')
const { mkdtempSync, rmSync } = require('node:fs')
const { join } = require('node:path')
const { tmpdir } = require('node:os')
const root = mkdtempSync(join(process.env.INBOX_TEST_PARENT || tmpdir(), 'b3-large-'))
app.setPath('userData', root)
for (const key of Object.keys(process.env)) if (/^(B3_|LIVEAGENT_)/.test(key)) delete process.env[key]
if (!process.env.INBOX_TEST_PARENT) app.on('quit', () => rmSync(root, { recursive: true, force: true }))
let phase = 'opening window'
setTimeout(() => {
  console.error('Large inbox timed out while ' + phase)
  app.exit(1)
}, 30000)
app.on('browser-window-created', (_, win) =>
  win.webContents.once('did-finish-load', async () => {
    try {
      // Electron throttles the polling loop when another window obscures the test.
      win.webContents.setBackgroundThrottling(false)
      phase = 'loading demo'
      const run = (s) =>
        win.webContents.executeJavaScript(
          '(async()=>{const wait=async match=>{for(let n=0;n<160;n++){if(match())return;await new Promise(r=>setTimeout(r,60))}throw Error(String(match))};' +
            s +
            '})()',
        )
      const snapshot = await run(`
await wait(()=>document.querySelector('[data-personal]'))
await window.inbox.saveProject({name:'Test workspace',knowledgeDir:'',provider:'demo',codexPath:'codex',accounts:[{label:'Test inbox',mode:'demo',host:'',key:'',department:''}]})
await wait(()=>document.querySelector('textarea'))
return window.inbox.snapshot()
`)
      phase = 'preparing a long ticket in the In progress queue'
      await run(`
const queue=name=>[...document.querySelectorAll('#group-queues .nav')].find(x=>x.textContent.startsWith(name))
queue('In progress').click()
const prepare=()=>[...document.querySelectorAll('.ticketConversation button')].find(b=>b.textContent.includes('Prepare reply'))
await wait(prepare)
const id=document.querySelector('.ticketNav code').innerText
const pane=document.querySelector('.ticketConversation')
pane.querySelector('article').style.minHeight='2200px'
pane.scrollTop=pane.scrollHeight
prepare().click()
await wait(()=>document.querySelector('.suggestedReply textarea')?.value.trim())
await wait(()=>queue('Ready').classList.contains('on'))
if(document.querySelector('.ticketNav code').innerText!==id)throw Error('Ticket selection lost after Prepare reply')
const draft=document.querySelector('.suggestedReply textarea').getBoundingClientRect()
const viewport=pane.getBoundingClientRect()
if(draft.top<viewport.top||draft.top>=viewport.bottom-30)throw Error('Prepared reply is outside viewport')
if((await window.inbox.snapshot()).items.some(t=>t.status==='sent'))throw Error('Prepared reply was sent')
queue('Inbox').click()
await wait(()=>queue('Inbox').classList.contains('on'))
`)
      console.log('Passed: manual Prepare reply keeps the ticket and reveals the editable draft')
      phase = 'loading synthetic inbox'
      const example = snapshot.items.find((t) => t.status === 'ready')
      snapshot.items = Array.from({ length: 10000 }, (_, i) => ({
        ...example,
        previewOnly: true,
        evidence: [],
        chat: [],
        id: 'large-' + i,
        subject: 'Synthetic sample ' + i,
      }))
      ipcMain.removeHandler('inbox:poll')
      ipcMain.handle('inbox:poll', (_, stamp) =>
        stamp === 'large' ? null : { stamp: 'large', snapshot },
      )
      ipcMain.removeHandler('inbox:conversation')
      ipcMain.handle('inbox:conversation', (_, account, id, version) => {
        phase = 'displaying ' + id
        if (account !== snapshot.accountId || version !== example.version)
          throw Error('Incorrect detail scope')
        return { ...example, id, messages: [{ role: 'customer', text: 'Loaded conversation ' + id }] }
      })
      ipcMain.removeHandler('inbox:searchTickets')
      ipcMain.handle('inbox:searchTickets', (_, account, query) => {
        if (account !== snapshot.accountId || query !== 'sample 9999')
          throw Error('Incorrect query scope')
        return ['large-9999']
      })
      await run(`
const panel=document.querySelector('.rows')
await wait(()=>panel.scrollHeight>1200000)
await wait(()=>document.querySelector('main').innerText.includes('Loaded conversation large-0'))
if(panel.querySelectorAll('.row').length>40)throw Error('Unbounded renderer')
panel.scrollTop=panel.scrollHeight
await wait(()=>panel.innerText.includes('Synthetic sample 9999'))
const field=document.querySelector('[aria-label="Search tickets"]')
Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,'sample 9999')
field.dispatchEvent(new Event('input',{bubbles:true}))
await wait(()=>panel.querySelectorAll('.row').length===1 && panel.querySelector('.current')?.innerText.includes('Synthetic sample 9999'))
await wait(()=>document.querySelector('main').innerText.includes('Loaded conversation large-9999'))
`)
      console.log('Passed: 10,000 synthetic rows, bounded DOM, scroll to last row and scoped filtering')
      phase = 'failed manual preparation and retry'
      const requested = {
        ...example,
        status: 'queued',
        draft: undefined,
        id: 'manual-case',
        messages: [{ role: 'customer', text: 'Question '.repeat(700) }],
      }
      let stage = 0
      ipcMain.removeHandler('inbox:poll')
      ipcMain.handle('inbox:poll', (_, stamp) =>
        stamp === 'manual-' + stage
          ? null
          : {
              stamp: 'manual-' + stage,
              snapshot: {
                ...snapshot,
                items: [
                  requested,
                  {
                    ...example,
                    id: 'other-case',
                    status: 'review',
                    draft: { ...example.draft, body: 'OTHER DRAFT' },
                  },
                ],
              },
            },
      )
      ipcMain.removeHandler('inbox:prepareOne')
      ipcMain.handle('inbox:prepareOne', async (_, account, id, version) => {
        if (account !== snapshot.accountId || id !== requested.id || version !== requested.version)
          throw Error('Stale request')
        if (stage === 1) {
          requested.status = 'preparing'
          requested.version++
          requested.error = undefined
          stage++
          await new Promise((resolve) => setTimeout(resolve, 2900))
          requested.status = 'failed'
          requested.error = 'Codex returned an invalid draft.'
          requested.version++
          stage++
          return
        }
        await new Promise((resolve) => setTimeout(resolve, 300))
        requested.status = stage ? 'review' : 'failed'
        requested.error = stage ? undefined : 'Simulated provider failure'
        requested.draft = stage ? example.draft : undefined
        requested.version++
        stage++
      })
      await run(`
const queue=name=>[...document.querySelectorAll('#group-queues .nav')].find(x=>x.textContent.startsWith(name))
queue('Inbox').click()
const btn=name=>[...document.querySelectorAll('.ticketConversation button')].find(b=>b.textContent.includes(name))
await wait(()=>btn('Prepare reply'))
btn('Prepare reply').click()
await wait(()=>document.querySelector('[data-preparing]'))
await wait(()=>btn('Retry draft')&&!btn('Retry draft').disabled)
const visible=el=>{const r=el.getBoundingClientRect(),p=document.querySelector('.ticketConversation').getBoundingClientRect();return r.top>=p.top&&r.top<p.bottom}
if(!visible(document.querySelector('[data-draft-error]')))throw Error('Failure hidden')
queue('Needs input').click()
await wait(()=>queue('Needs input').classList.contains('on'))
btn('Retry draft').click()
await wait(()=>document.querySelector('[data-preparing]'))
await new Promise(r=>setTimeout(r,2550))
if(document.querySelector('.suggestedReply')||document.querySelector('.ticketNav code')?.innerText!=='manual-case')throw Error('Another ticket appeared during retry')
await wait(()=>btn('Retry draft')&&!btn('Retry draft').disabled)
if(!document.querySelector('[data-draft-error]')?.innerText.includes('invalid draft'))throw Error('Retry failure not shown')
btn('Retry draft').click()
await wait(()=>document.querySelector('.suggestedReply textarea')?.value.trim())
if(!visible(document.querySelector('.suggestedReply textarea')))throw Error('Retry draft hidden')
`)
      console.log('Passed: immediate progress, visible failure and retry with a review draft')
      app.exit(0)
    } catch (e) {
      console.error(e.message)
      app.exit(1)
    }
  }),
)
require('./start-desktop.cjs')
