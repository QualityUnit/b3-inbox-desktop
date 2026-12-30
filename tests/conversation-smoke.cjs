const { app, session } = require('electron')
const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = require('node:fs')
const { join } = require('node:path')
const { tmpdir } = require('node:os')
const { DatabaseSync } = require('node:sqlite')
const root = mkdtempSync(join(process.env.INBOX_TEST_PARENT || tmpdir(), 'b3-test-history-'))
for (const key of Object.keys(process.env)) if (/^(B3_|LIVEAGENT_)/.test(key)) delete process.env[key]
app.setPath('userData', root)
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND')
app
  .whenReady()
  .then(() =>
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_, cb) =>
      cb({ cancel: true }),
    ),
  )
const folder = join(root, 'guides')
mkdirSync(join(folder, 'state'), { recursive: true })
writeFileSync(join(folder, 'policy.md'), 'Synthetic guide')
const db = new DatabaseSync(join(folder, 'state', 'scan.sqlite'))
db.exec(
  'create table api_found(ticket text primary key,created text);create table outgoing(ticket,created,n,chat);create table replies(ticket,topics,articles,author,stamp);create table excluded(ticket);',
)
db.close()
process.argv.push('--import-archive', 'https://fixture.example', folder)
if (!process.env.INBOX_TEST_PARENT) app.on('quit', () => rmSync(root, { recursive: true, force: true }))
setTimeout(() => app.exit(1), 25000)
app.on('browser-window-created', (_, win) =>
  win.webContents.once('did-finish-load', async () => {
    win.webContents.setBackgroundThrottling(false)
    try {
      await win.webContents.executeJavaScript(`(async()=>{
 const wait=async match=>{for(let i=0;i<130;i++){if(match())return;await new Promise(r=>setTimeout(r,60))}throw Error(String(match)+' '+document.querySelector('dialog')?.innerText.slice(-490))}
 const button=t=>[...document.querySelectorAll('button')].find(x=>x.textContent.includes(t))
 await wait(()=>button('Knowledge'))
 button('Knowledge').click()
 await wait(()=>document.querySelector('.libraryGrid'))
 if(document.querySelector('.knowledgePage .prefs'))throw Error('Settings shown before library')
 document.querySelector('[aria-label="Knowledge settings"]').click()
 const section=()=>[...document.querySelectorAll('summary')].find(x=>x.textContent.startsWith('Import conversations'))
 await wait(section)
 section().click()
 const data=new DataTransfer()
 data.items.add(new File([JSON.stringify({host:'https://fixture.example',source:'liveagent',id:'case-1',subject:'Invoice request',created:'2025-03-22',messages:[{role:'customer',text:'My invoice?'},{role:'note',text:'Internal contact'},{role:'agent',text:'Open Billing to download invoices.'}]})],'cases.jsonl'))
 const input=section().parentElement.querySelector('input[type=file]')
 input.files=data.files
 input.dispatchEvent(new Event('change',{bubbles:true}))
 await wait(()=>button('Guide suggestions 1'))
 button('Guide suggestions 1').click()
 await wait(()=>button('Invoice request'))
 button('Invoice request').click()
 await wait(()=>button('Save reviewed guide'))
 const review=section().parentElement
 if(!button('Save reviewed guide').disabled || review.querySelector('textarea').value.includes('Internal contact'))throw Error('Missing consent or unsafe guide')
 const state=await window.inbox.snapshot()
 if((await window.inbox.guides(state.accountId)).length!==1||state.items.length||state.settings.liveWrites)throw Error('Import changed live state')
 review.querySelector('input[type=checkbox]').click()
 await wait(()=>!button('Save reviewed guide').disabled)
 button('Save reviewed guide').click()
 await wait(()=>button('Guide suggestions 0'))
 if((await window.inbox.guides(state.accountId)).length!==2)throw Error('No approved guide')
 document.querySelector('[aria-label="Close knowledge settings"]').click()
 await wait(()=>!document.querySelector('dialog[open]'))
 if(document.querySelector('dialog[open]')||!document.querySelector('main.knowledgePage'))throw Error('Knowledge should be a page')
 button('Insights').click()
 await wait(()=>button('Ticket map'))
 button('Ticket map').click()
 await wait(()=>button('Text clusters'))
 button('Text clusters').click()
 await wait(()=>button('Invoices'))
 button('Invoices').click()
 await wait(()=>document.querySelector('.ticket-map')?.innerText.includes('Invoice request'))
 button('Backtest').click()
 await wait(()=>button('Use imported conversations'))
 button('Use imported conversations').click()
 await wait(()=>document.querySelector('.audit').innerText.includes('1 available pair'))
 if(!button('Run backtest').disabled)throw Error('Missing backtest consent')
 await window.inbox.conversations(state.accountId,{op:'clear',confirm:true})
 if((await window.inbox.archiveMap(state.accountId,'cluster')).groups.length!==0 || (await window.inbox.guides(state.accountId)).length!==2)throw Error('Incorrect scope for deletion')
 })()`)
      console.log('Passed local import, review, map, backtest selection and archive deletion')
      app.exit(0)
    } catch (e) {
      console.error(e)
      app.exit(1)
    }
  }),
)
require('./start-desktop.cjs')
