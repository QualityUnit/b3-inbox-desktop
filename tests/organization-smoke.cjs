const { app, ipcMain } = require('electron')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { strict: assert } = require('node:assert')
const { generateKeyPairSync } = require('node:crypto')
const folder = mkdtempSync(join(process.env.INBOX_TEST_PARENT || tmpdir(), 'org-smoke-'))
app.setPath('userData', folder)
for (const key of Object.keys(process.env))
  if (key.startsWith('B3_') || key.startsWith('LIVEAGENT_')) delete process.env[key]
if (!process.env.INBOX_TEST_PARENT)
  app.on('quit', () => rmSync(folder, { recursive: true, force: true }))
setTimeout(() => {
  console.error('Organization smoke timeout')
  app.exit(1)
}, 30000)
app.on('browser-window-created', (_, win) => {
  const wc = win.webContents
  wc.setBackgroundThrottling(false)
  wc.once('did-finish-load', async () => {
    try {
      // Only public UI and mock IPC. No real Google session, organization or helpdesk.
      const mock = (name, fn) => {
        ipcMain.removeHandler('inbox:' + name)
        ipcMain.handle('inbox:' + name, fn)
      }
      const expires = Date.now() + 3600000
      const host = 'https://acme.example.test'
      const empty = { signedIn: false, organizations: [], invitations: [], devices: [] }
      let data = empty,
        resolveLogin,
        fixture
      const calls = []
      const invite = 'invited.' + 'A'.repeat(43)
      const pending = 'gZa-83'
      let keysOpened = false
      mock('accountPasskeys', async () => { keysOpened=true })
      mock('organization', async (_, action) => {
        if (!action) return data
        calls.push(action)
        switch (action.type) {
          case 'signIn': {
            data = { ...empty, pendingCode: pending }
            const cancelled = await new Promise((r) => {
              resolveLogin = r
              setTimeout(() => r(false), 1300)
            })
            if (cancelled) return empty
            data = {
              signedIn: true,
              expires,
              email: 'agent@example.test',
              organizations: [
                {
                  id: 'acme',
                  name: 'Acme',
                  colleagues: ['colleague@example.test'], groups:['general','support'],
                  role: 'Owner',
                  grants: [{ id: 'acme-grant', host, role: 'Owner', departments: ['team1', 'team2'] }],
                },
                { id: 'second', name: 'Support', role: 'Member', grants: [] },
              ],
              invitations: [{ id: invite, name: 'Invited', role: 'Agent' }],
              devices: [
                { id: 'here', name: 'Desktop', current: true, expires },
                { id: 'other', name: 'Laptop', current: false, expires },
              ],
            }
            break
          }
          case 'cancel':
            resolveLogin(true)
            data = empty
            break
          case 'signOut':
            data = empty
            break
          case 'switch':
            data.permissions =
              action.id === 'second'
                ? { roles: ['Analyst'], desktop: false, directory: false, reports: true }
                : { roles: ['Owner'], desktop: true, directory: true, reports: true }
            data.selected = action.id
            break
          case 'revoke':
            data.devices = data.devices.filter((d) => d.id !== action.id)
            break
          case 'create':
            data.organizations.push({ id: 'new', name: action.name, role: 'Owner', grants: [] })
            data.selected = 'new'
            break
          case 'accept':
            assert.equal(action.id, invite)
            data.invitations = []
            data.organizations.push({ id: 'invited', name: 'Invited', role: 'Member', grants: [] })
            data.selected = 'invited'
            break
          case 'refresh':
            break
          case 'assign':
            data.organizations[0].grants[0].departments.push(action.department)
            break
          case 'connect':
            fixture.team = {
              url: 'https://sync.b3inbox.com',
              mode: 'cloud',
              department: action.department,
              sharing: action.sharing,
              error: '',
            }
            break
          default:
            throw Error('Unexpected request')
        }
        return data
      })
      const run = (body) =>
        wc.executeJavaScript(`(async()=>{
        const el=s=>document.querySelector(s)
        const button=t=>[...document.querySelectorAll('.orgDialog button')].find(b=>b.textContent.trim().includes(t))
        const wait=async test=>{for(let i=0;i<110;i++){if(test())return;await new Promise(r=>setTimeout(r,45))}throw Error('Timed out '+String(test)+' '+el('.orgDialog')?.innerText.slice(0,480))}
        const click=async t=>{await wait(()=>button(t)&&!button(t).matches(':disabled'));button(t).click()}
        const field=value=>{const input=el('.orgBody form input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}))}
        const fits=()=>[el('.orgBody'),el('.orgDialog')].every(e=>e.scrollWidth<=e.clientWidth+1)
        ${body}
      })()`)
      await run(`
        await wait(()=>el('.ai-wizard [data-join]'))
        el('.ai-wizard [data-join]').click()
        await wait(()=>el('.orgWait code')?.textContent==='gZa-83')
        await click('Cancel sign-in')
        await wait(()=>!el('.orgDialog'))
        el('.ai-wizard [data-create]').click()
        await wait(()=>el('.orgWait code')?.textContent==='gZa-83')
        await wait(()=>button('Create organization'))
        if (!fits() || !el('.orgBody form input')) throw Error('Missing creation form')
        el('[aria-label="Close organizations"]').click()
        await wait(()=>!el('.orgDialog'))
        el('.ai-wizard [data-join]').click()
        await wait(()=>button('Accept invitation'))
        if(!fits())throw Error('Dialog overflow')
        if(button('Passkeys')||button('Devices'))throw Error('Management controls in setup')
        await click('Accept invitation')
        await wait(()=>el('.orgItem[aria-pressed=true]')?.innerText.includes('Invited'))
        await click('Use invitation link')
        field('https://untrusted.example/invite#org.'+'a'.repeat(43))
        if(!button('Accept invitation').disabled)throw Error('Untrusted invitation enabled')
        el('[aria-label=Back]').click()
        await click('New organization')
        field('New team')
        await click('Create organization')
        await wait(()=>el('.orgItem[aria-pressed=true]')?.innerText.includes('New team'))
        await click('Switch')
        await click('Acme')
        await click('Continue with Acme')
        await wait(()=>el('input[placeholder="Acme Support"]')?.value==='Acme')
        await wait(()=>!el('.orgDialog'))
        await window.inbox.saveProject({name:'Test workspace',knowledgeDir:'',provider:'demo',codexPath:'codex',accounts:[{label:'Test inbox',mode:'demo',host:'',key:'',department:''}]})
        await wait(()=>el('aside .projectTrigger')?.textContent.includes('Acme'))
      `)
      fixture = await wc.executeJavaScript('window.inbox.snapshot()')
      fixture.workspaceId = 'acme'
      fixture.projects[0].workspaceId = 'acme'
      fixture.settings.host = host
      fixture.settings.mode = 'liveagent'
      fixture.settings.department = ''
      fixture.departmentNames = { team1: 'Support', team2: 'Billing', team3: 'Accounting' }
      Object.assign(fixture.projects[0].accounts[0], { mode: 'liveagent', host })
      const personalProjects = [{id:'personal-one',name:'Personal inbox',accounts:2},{id:'personal-two',name:'Personal team',accounts:1}]
      fixture.personalProjects = personalProjects
      const orgFixture = fixture
      const personalFixture = {...fixture, workspaceId:'', projectId:'',accountId:'',projects:[], items:[]}
      const moved = []
      const switched = []
      mock('switchWorkspace', (_, scope) => {
        switched.push(scope); if(!scope) orgFixture.security.pinned=pub
        assert([null,'acme'].includes(scope))
        fixture = scope ? orgFixture : personalFixture
      })
      mock('moveProjects', (_, scope, ids) => {
        moved.push({scope, ids})
        fixture = orgFixture
        fixture.personalProjects=[]
      })
      let automatic = true
      mock('teamChat', (_, account, input) => {
        assert.equal(input.op, 'poll')
        if(automatic) return {mode:'cloud', enabled:true, organization:true, calls:false, blockedExport:true, channels:[], retention:30, iceServers:[], messages:[], peers:[{id:'a',name:'agent',online:false},{id:'b',name:'colleague@example.test',online:false}], me:'a', department:'general'}
        return { mode:'offline', enabled:false, messages:[], peers:[], me:'', department:'' }
      })
      let stamp = 0
      mock('poll', () => ({ stamp: 'fixture' + ++stamp, snapshot: data.selected === 'acme' ? fixture : {...personalFixture,personalProjects:[]} }))
      let saved = false,
        installed = false
      const pub = generateKeyPairSync('ed25519')
        .publicKey.export({ format: 'der', type: 'spki' })
        .toString('base64url')
      mock('deviceApproval',(_,account,dept,request)=>request?{state:'pending',code:'abcd1234',until:Date.now()+900000}:{state:'idle'})
      mock('exportDevice', () => (saved = true))
      mock('installPolicy', (_, key) => {
        assert.equal(key, pub)
        installed = true
        Object.assign(fixture.security, {
          company: 'acme',
          locked: false,
          pinned: pub,
          modes: ['cloud'],
          approvedScopes: ['team1','team2'].map(dept=>JSON.stringify(['liveagent',host,dept])),
        })
      })
      await run(`
        await wait(()=>el('aside .projectTrigger .workspaceLabel')?.innerText.includes('Acme'))
        const chat=[...document.querySelectorAll('aside button')].find(x=>x.textContent.trim()==='Team chat')
        chat.click()
        await wait(()=>el('.teamChat .tcHeading')?.innerText.includes('general') && el('.tcRail')?.innerText.includes('colleague@example.test'))
        if(el('.teamChat .orgTrigger') || el('.teamChat').innerText.includes('Set up encrypted chat'))throw Error('Unexpected chat setup')
        ;[...document.querySelectorAll('.tcRail button')].find(x=>x.innerText.includes('colleague@example.test')).click()
        await wait(()=>el('.tcHeading')?.innerText.includes('Encrypted direct message'))
        el('[aria-label="Close team chat"]').click()
        await wait(()=>!el('.teamChat'))
      `)
      automatic=false
      await run(`
        ;[...document.querySelectorAll('aside button')].find(x=>x.textContent.trim()==='Team chat').click()
        await wait(()=>el('.teamChat .tcRail')?.innerText.includes('colleague@example.test'))
        if(el('.teamChat .orgTrigger')||!el('.teamChat .tcRail').innerText.includes('support'))throw Error('Missing team directory')
        el('.teamChat .tcRail button').click()
        await wait(()=>el('.tcEmpty h2')?.innerText==='#general')
        el('[aria-label="Close team chat"]').click()
        await wait(()=>!el('.teamChat'))
        const share=()=>[...document.querySelectorAll('aside button')].find(x=>x.textContent.trim()==='Share with team')
        await wait(()=>share())
        share().click()
        await wait(()=>el('.projectChoices button'))
        const chooseDept=label=>[...document.querySelectorAll('.projectChoices button')].find(x=>x.innerText.trim()===label).click()
        chooseDept('Accounting')
        await wait(()=>el('.projectSharing .primary')?.innerText==='Add Accounting')
        if(el('.projectSharing').scrollWidth>el('.projectSharing').clientWidth+1||el('.projectSharing .phoneSetup')) throw Error('Cluttered sharing view')
        el('.projectSharing .line button').click()
        await wait(()=>el('.projectChoices button'))
        chooseDept('Support')
        await wait(()=>el('.projectSharing .primary')?.innerText==='Request approval')
        el('.projectSharing .primary').click()
        await wait(()=>el('.projectSharing').innerText.includes('abcd1234'))
        if(el('.projectSharing .shareChoice')) throw Error('Approval bypass')
        el('dialog[open] [aria-label="Close"]').click()
        await wait(()=>!el('.projectSharing'))
        if(el('aside > .orgTrigger') || !el('aside .projectTrigger').innerText.includes('Test workspace'))throw Error('Missing unified selector')
        el('aside .projectTrigger').click()
        await wait(()=>el('.projectMenu:popover-open [data-workspace=personal]'))
        el('[data-workspace=personal]').click()
        await wait(()=>el('.w-body .w-spaces [aria-pressed=true]')?.innerText.includes('Personal'))
        if(el('aside')||el('.ticketNav')||el('.w-top .projectTrigger')||!el('.w-spaces').innerText.includes('Acme'))throw Error('Workspace isolation failed')
        el('[data-workspace=acme]').click()
        await wait(()=>el('aside .projectTrigger .workspaceLabel')?.innerText.includes('Acme'))
        el('aside .projectTrigger').click()
        el('.projectMenu [data-move-projects]').click()
        await wait(()=>el('.orgDialog .moveRow.all input'))
        if(!fits()||!el('[data-review-move]').disabled)throw Error('Unexpected move selection')
        el('.moveProjects input').click()
        if(document.querySelectorAll('.moveProjects input:checked').length!==1)throw Error('Single project move')
        await click('Cancel')
        await wait(()=>!el('.orgDialog'))
        el('aside .projectTrigger').click()
        el('.projectMenu [data-move-projects]').click()
        await wait(()=>el('.orgDialog .moveRow.all input'))
        el('.orgDialog .moveRow.all input').click()
        await click('Review move')
        await wait(()=>!el('.orgDialog')&&el('aside .projectTrigger'))
        el('aside .projectTrigger').click()
        el('.projectMenu [data-organization]').click()
        await click('Passkeys')
        await click('Devices')
        await click('Disconnect')
        await click('Disconnect device')
        await wait(()=>button('Sign out')&&!button('Disconnect'))
        el('[aria-label=Back]').click()
        await wait(()=>el('.orgBody select option[value="team1"]'))
        el('.orgBody details summary').click()
        const assignment=el('.orgBody details select')
        assignment.value='team3'
        assignment.dispatchEvent(new Event('change',{bubbles:true}))
        await click('Add access')
        await wait(()=>el('.orgGrant').innerText.includes('Accounting'))
        const select=[...document.querySelectorAll('.orgBody select')].find(s=>s.querySelector('option[value="team1"]'))
        select.value='team1'
        select.dispatchEvent(new Event('change',{bubbles:true}))
        await wait(()=>el('.protection summary'))
        el('.protection summary').click()
        await click('Save public device record')
        await wait(()=>el('.protection')?.innerText.includes('record saved'))
        if(button('Start encrypted sync'))throw Error('Approval bypass')
        const load=(extension,contents)=>{
          const input=el('input[accept=".'+extension+'"]')
          const list=new DataTransfer()
          list.items.add(new File([contents],'fixture.'+extension))
          input.files=list.files
          input.dispatchEvent(new Event('change',{bubbles:true}))
        }
        load('jws','a.b.'+'c'.repeat(86))
        await wait(()=>el('.protection')?.innerText.includes('policy.jws loaded'))
        if(button('Verify and apply').disabled||!fits())throw Error('Pinned approval or layout failed')
        await click('Verify and apply')
        await wait(()=>button('Start encrypted sync'))
        if(!button('Start encrypted sync').disabled)throw Error('Consent missing')
        if(!button('Connect for chat only'))throw Error('Chat-only option missing')
        const choices=document.querySelectorAll('.orgBody .orgConsent input')
        if(choices.length!==2||choices[0].checked||choices[1].checked)throw Error('Sharing must be opt-in')
        choices[0].click()
        choices[1].click()
        await wait(()=>!button('Start encrypted sync').disabled)
        select.value='team2'
        select.dispatchEvent(new Event('change',{bubbles:true}))
        await wait(()=>button('Start encrypted sync').disabled)
        el('[aria-label="Close organizations"]').click()
        await wait(()=>!el('.orgDialog'))
        const projectShare=()=>[...document.querySelectorAll('aside button')].find(x=>x.textContent.trim()==='Share with team')
        await wait(()=>projectShare())
        projectShare().click()
        const chooseShare=label=>[...document.querySelectorAll('.projectChoices button')].find(x=>x.innerText.trim()===label).click()
        await wait(()=>el('.projectChoices button'))
        chooseShare('Support')
        await wait(()=>el('.projectSharing .shareChoice'))
        if(!el('.projectSharing .primary').disabled) throw Error('Sharing consent missing')
        el('.projectSharing .shareChoice').click()
        await wait(()=>!el('.projectSharing .primary').disabled)
        el('.projectSharing .line button').click()
        await wait(()=>el('.projectChoices button'))
        chooseShare('Billing')
        await wait(()=>el('.projectSharing .primary')?.disabled)
        if(el('.projectSharing [aria-pressed=true]'))throw Error('Sharing consent transferred')
        el('.projectSharing .shareChoice').click()
        await wait(()=>!el('.projectSharing .primary').disabled)
        el('.projectSharing .primary').click()
        await wait(()=>el('.projectSharing .shareSync')?.innerText.includes('Unsent drafts'))
        el('dialog[open] [aria-label="Close"]').click()
        await wait(()=>!el('.projectSharing'))
        el('aside .projectTrigger').click()
        await wait(()=>el('.projectMenu [data-organization]'))
        el('.projectMenu [data-organization]').click()
        await click('Switch')
        await click('Support')
        await click('Switch organization')
        await wait(()=>el('.orgItem[aria-pressed=true]')?.innerText.includes('Support'))
        if(!el('.orgBody').innerText.includes('Usage reports') || !el('.orgBody').innerText.includes('Ask an owner'))throw Error('Missing permission summary')
        if(el('.orgGrant'))throw Error('Old organization data visible')
        await click('Sign out')
        await wait(()=>el('#orgTitle')?.innerText.includes('Sign out'))
        await click('Sign out')
        await wait(()=>!el('.orgDialog')&&el('.ai-wizard [data-join]'))
      `)
      assert.deepEqual(switched,[null,'acme'])
      assert.deepEqual(moved,[{scope:'acme',ids:['personal-one','personal-two']}])
      assert.equal(saved && installed, true)
      assert.deepEqual(
        calls.filter((a) => a.type === 'assign'),
        [{ type: 'assign', accountId: fixture.accountId, department: 'team3' }],
      )
      assert.deepEqual(
        calls.filter((a) => a.type === 'connect'),
        [{ type: 'connect', department: 'team2', grantId: 'acme-grant', accountId: fixture.accountId, sharing: {drafts:true,knowledge:false} }],
      )
      assert.deepEqual(
        calls.filter((a) => a.type === 'revoke'),
        [{ type: 'revoke', id: 'other' }],
      )
      if(!keysOpened)throw Error('Missing account passkeys action')
      console.log(
        'Passed: combined workspace picker, personal migration, personal setup, Google sign-in and cancellation, invitations, creation, devices, approval, explicit encrypted sync, switching and sign-out',
      )
      app.exit(0)
    } catch (e) {
      console.error(e)
      app.exit(1)
    }
  })
})
require('./start-desktop.cjs')
