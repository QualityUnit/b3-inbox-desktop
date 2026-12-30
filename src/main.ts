import {installSpeech} from './speech'
import { Organizations } from './core/organizations'
import { wordText, maxDownload } from './connectors/documentText'
import { attended } from './attended'
import { invitation } from './ui/chatRooms'
import { installMediaPermissions } from './mediaPermissions'
import { writeFile } from 'node:fs/promises'
import { chatInput } from './team/chat'
import { labelFor } from './core/ticketActions'
import { ticketLink } from './core/ticketLink'
import { extraGenerators, checkExtra } from './agents/extra'
import { extraAgents } from './agents/catalog'
import { DocumentImports } from './connectors/documents'
import { checkRelease } from './core/updates'
import { Accounts } from './storage/accounts'
import { reviseGuide } from './agents/knowledge'
import { plan } from './agents/commands'
import { powerMonitor } from 'electron'
import QRCode from 'qrcode'
import { act } from './mobile/actions'
import { phoneCalls } from './mobile/calls'
import { PhoneView } from './mobile/view'
import { startMobileFromEnv } from './mobile/server'
import { RepoLogin } from './byos/oauth'
import { Outlook, authorizeOutlook } from './connectors/outlook'
import { Intercom } from './connectors/intercom'
import { HelpScout } from './connectors/helpscout'
import { Freshservice } from './connectors/freshservice'
import { Jira } from './connectors/jira'
import { authorizeZendesk } from './connectors/zendeskOAuth'
import { Zendesk } from './connectors/zendesk'
import { Freshdesk } from './connectors/freshdesk'
import { app, BrowserWindow, ipcMain, safeStorage, session, Menu, dialog, shell } from 'electron'
import { join, isAbsolute } from 'node:path'
import { pathToFileURL } from 'node:url'
import { accountBytes } from './storage/size'
import { eraseProfile } from './storage/erase'
import { openEncrypted } from './storage/local'
import { Trust, WorkspaceTrust } from './team/trust'
import { startMeshFromEnv } from './mesh'
import { startPeerFromEnv } from './peer/server'
import { Projects } from './core/projects'
import { Gmail, authorizeGmail, hostedGmailId, configurePrivateGmail } from './connectors/gmail'
import { authorizeLiveAgent } from './connectors/liveOAuth'
import { LiveAgent } from './connectors/live'
import { existsSync, readFileSync, lstatSync } from 'node:fs'
import { checkClaude, generate as generateClaude } from './agents/claude'
import { generate, checkCodex, readUsage } from './agents/codex'
import type { Api } from './types'

process.umask(0o077)
// Keep the existing Electron profile and Keychain identity across the b3.inbox rename.
app.setName('Agent Inbox')
async function openAuthorization(value: string) {
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.username || url.password)
    throw Error('Expected an HTTPS authorization URL.')
  await shell.openExternal(url.href)
}

let assistance: ReturnType<typeof attended> | undefined
let controller: (id: string) => string | undefined = () => undefined
let mediaEnabled: () => boolean = () => false
let main: BrowserWindow | null = null
let lockOnClose = () => {}
if (process.platform === 'linux' && process.env.WAYLAND_DISPLAY)
  app.commandLine.appendSwitch('enable-features', 'GlobalShortcutsPortal')
const page = join(__dirname, 'index.html')
function open() {
  if (main) {
    main.show()
    main.focus()
    return main
  }
  const icon = join(__dirname, 'assets', 'b3-inbox.png')
  app.dock?.setIcon(icon)
  const win = (main = new BrowserWindow({
    icon,
    title: 'b3.inbox',
    width: 1440,
    height: 940,
    minWidth: 1020,
    minHeight: 660,
    backgroundColor: '#f6f7f8',
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      sandbox: true,
      devTools: !app.isPackaged,
      webSecurity: true,
      webviewTag: false,
      allowRunningInsecureContent: false,
      spellcheck: false,
      contextIsolation: true,
      nodeIntegration: false,
    },
  }))
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-attach-webview', (e) => e.preventDefault())
  win.webContents.on('will-frame-navigate', (e) => e.preventDefault())
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.on('closed', () => {
    if (main === win) {
      main = null
      lockOnClose()
    }
  })
  assistance = attended(
    win,
    (id) => (mediaEnabled() ? controller(id) : undefined),
    () => mediaEnabled(),
  )
  installMediaPermissions(win, () => mediaEnabled(), assistance.source)
  void win.loadFile(page)
  return win
}
function focusAfterSignIn(win: BrowserWindow) {
  if (win.isMinimized()) win.restore()
  win.show()
  if (process.platform === 'darwin') app.focus({ steal: true })
  win.focus()
}
if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => {
    if (app.isReady()) open()
  })
  app
    .whenReady()
    .then(async () => {
      session.defaultSession.setPermissionCheckHandler(() => false)
      session.defaultSession.setDevicePermissionHandler(() => false)
      session.defaultSession.on('will-download', (event) => event.preventDefault())
      session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false))

      const security = {
        encrypt(value: string) {
          if (
            !safeStorage.isEncryptionAvailable() ||
            (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')
          )
            throw Error('Unlock OS credential storage first.')
          return safeStorage.encryptString(value).toString('base64')
        },
        decrypt: (value: string) => {
          if (
            !safeStorage.isEncryptionAvailable() ||
            (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')
          )
            throw Error('Unlock OS credential storage first.')
          return safeStorage.decryptString(Buffer.from(value, 'base64'))
        },
      }
      const db = openEncrypted(join(app.getPath('userData'), 'inbox.sqlite'), security)
      const handles = new Set<typeof db>()
      let erasing = false
      const accounts = new Accounts(db, app.getPath('userData'), security)
      const trust = new Trust(db, security)
      await trust.reload()
      const enrollments = new WorkspaceTrust(db, security, trust)
      if (process.env.B3_POLICY_FILE) setInterval(() => void trust.reload(), 10000)
      // Accounts.open checks the selected account's encrypted vault after workspace authorization.
      const mesh = await startMeshFromEnv()
      if (mesh) app.once('before-quit', () => void mesh.close())
      const peer = await startPeerFromEnv()
      if (peer)
        app.once('before-quit', () => {
          void peer.close()
        })
      db.exec('create table if not exists googleClient(id integer primary key,cipher text)')
      db.exec('create table if not exists microsoftClient(id integer primary key,client text)')
      const registrations = JSON.parse(readFileSync(join(__dirname, 'mail-clients.json'), 'utf8'))
      delete process.env.B3_GOOGLE_DESKTOP_JSON
      const privateGmail = process.env.B3_PRIVATE_GMAIL_FILE
      let invalidPrivateGmail = false
      if (privateGmail !== undefined) {
        try {
          const info = lstatSync(privateGmail)
          if (
            !isAbsolute(privateGmail) ||
            !info.isFile() ||
            info.size > 16384 ||
            (process.platform !== 'win32' &&
              ((info.mode & 0o077) !== 0 || info.uid !== process.getuid?.()))
          )
            throw Error()
          configurePrivateGmail(readFileSync(privateGmail, 'utf8'))
        } catch {
          invalidPrivateGmail = true
        }
      }
      if (!process.env.OUTLOOK_CLIENT_ID) {
        const row = db.prepare('select client from microsoftClient where id=1').get()
        if (row) process.env.OUTLOOK_CLIENT_ID = String(row.client)
        else if (registrations.microsoft) process.env.OUTLOOK_CLIENT_ID = registrations.microsoft
      }
      function loadGoogle() {
        if (invalidPrivateGmail) return false
        if (process.env.GMAIL_CLIENT_ID) return true
        const row = db.prepare('select cipher from googleClient where id=1').get()
        const id = row
          ? JSON.parse(security.decrypt(String(row.cipher))).client_id
          : registrations.google
        if (typeof id !== 'string' || !id.endsWith('.apps.googleusercontent.com')) return false
        process.env.GMAIL_CLIENT_ID = id
        return true
      }
      const documentImports = new DocumentImports(db, {
        open: openAuthorization,
        google: async () => {
          const client_id = process.env.DRIVE_CLIENT_ID || (loadGoogle() && process.env.GMAIL_CLIENT_ID)
          if (!client_id || client_id === hostedGmailId)
            throw Error('Google Drive sign-in is unavailable in this build of b3.inbox.')
          return { client_id }
        },
        microsoft: process.env.SHAREPOINT_CLIENT_ID || process.env.OUTLOOK_CLIENT_ID,
      })
      async function google(current: () => boolean) {
        if (!loadGoogle()) throw Error('Google sign-in is unavailable in this build of b3.inbox.')
        const auth = await authorizeGmail(openAuthorization)
        if (!current()) throw Error('Workspace changed. Connect Gmail again.')
        return workspace.grant(auth)
      }
      const organizations = new Organizations(db, security, openAuthorization)
      let quitting = false
      app.once('before-quit', () => {
        quitting = true
        organizations.cancel()
        if (!erasing) organizations.lock()
      })
      const locked = () => organizations.privacy().locked
      lockOnClose = () => {
        if (!erasing) organizations.lock()
      }
      const workspace = new Projects(
        db,
        {
          ...security,
          organizations,
          hasGoogleClient: () =>
            !invalidPrivateGmail &&
            (!!registrations.google || !!db.prepare('select 1 from googleClient where id=1').get()),
          trust,
          connect: (host, key, mode, mcp) => {
            if (mode === 'outlook') return new Outlook(host, key)
            if (mode === 'jira') return new Jira(host, key)
            if (mode === 'freshservice') return new Freshservice(host, key)
            if (mode === 'intercom') return new Intercom(host, key)
            if (mode === 'helpscout') return new HelpScout(host, key)
            if (mode === 'zendesk') return new Zendesk(host, key)
            if (mode === 'freshdesk') return new Freshdesk(host, key)
            if (mode === 'gmail') {
              loadGoogle()
              return new Gmail(host, key)
            }
            if (mode === 'liveagent') return new LiveAgent(host, key, mcp)
            throw Error('Unsupported helpdesk connection.')
          },
          generate,
          generateClaude,
          extra: extraGenerators,
        },
        (id) => {
          const handle = accounts.open(id)
          handles.add(handle)
          return handle
        },
        undefined,
        app.isPackaged,
        (id: string) => enrollments.get(id),
      )
      const activeTrust = () => enrollments.get(workspace.workspaceId)
      let collecting=false
      setInterval(async()=>{
        if(collecting||erasing||locked()||!workspace.workspaceId||!workspace.connected)return
        collecting=true
        try{
          const base=activeTrust(),id=workspace.workspaceId
          for(const scope of base.departments()){
            if(erasing||locked()||id!==workspace.workspaceId)break
            await organizations.approval(id,base,scope,false).catch(()=>{})
          }
        }finally{collecting=false}
      },30000)
      controller = (id) => workspace.service.controller(id)
      mediaEnabled = () =>
        !erasing && !locked() && workspace.connected && workspace.service.callsEnabled()
      let view = new PhoneView(activeTrust())
      const calls=phoneCalls()
      let phoneGrants:string[]=[]
      const canCall=()=>mediaEnabled() && activeTrust().policy()?.allowMobile!==false
      const phone = await startMobileFromEnv(
        () =>
          locked() || erasing
            ? null
            : view.read(workspace.activeId, workspace.service.settings, workspace.service.phoneItems()),
        (input, valid) => {
          if (locked() || erasing) throw Error('Unlock b3.inbox first.')
          return act(
            view,
            workspace.activeId,
            workspace.service,
            input,
            () => !locked() && !erasing && valid(),
          )
        },
        {
          resetCalls:()=>calls.reset(),
          calling:()=>phoneGrants.includes('calls')&&canCall(),
          calls:(body,valid)=>calls.run(body,valid,(input)=>workspace.service.teamChat(input,()=>false,async()=>{throw Error()}),phoneGrants.includes('schedule')),
          begin: () => organizations.beginPhone(),
          finish: (request, receipt) => organizations.verifyPhone(request, receipt),
        },
      ).catch(() => {
        console.error('Phone review disabled. Check private HTTPS configuration.')
        return undefined
      })

      const revoke = () => {
        phoneGrants = []
        view.reset()
        phone?.revoke()
      }
      const cancelSpeech=installSpeech(()=>!locked()&&!erasing&&workspace.connected?main:null)
      let scopeEpoch = 0
      let login = new RepoLogin()
      const endScope = () => {
        cancelSpeech()
        ++scopeEpoch
        revoke()
        view = new PhoneView(activeTrust())
        assistance?.source('')
        login = new RepoLogin()
        documentImports.reset()
      }
      organizations.onLock = () => {
        // A new webContents discards the old DOM, JS objects, history and media.
        // Never allow an outstanding poll from the old renderer to reach the new one.
        const old = main
        if (old && !old.isDestroyed()) old.hide()
        workspace.suspend()
        endScope()
        if (!old || old.isDestroyed() || quitting || erasing) return
        const bounds = old.getBounds()
        main = null
        try {
          open().setBounds(bounds)
        } finally {
          old.destroy()
        }
      }
      const lockDesktop = () => {
        if (erasing) return
        organizations.lock()
        revoke()
      }
      powerMonitor.on('lock-screen', lockDesktop)
      powerMonitor.on('suspend', lockDesktop)
      powerMonitor.on('user-did-resign-active', lockDesktop)
      if (phone) {
        app.on('browser-window-created', (_, win) => win.once('closed', revoke))
        app.once('before-quit', () => {
          revoke()
          void phone.close()
        })
      }
      const checkOrganizations = () => {
        if (erasing) return
        void organizations
          .revalidate()
          .catch(() => {
            // Offline use remains available until the existing grant expires.
          })
          .finally(() => {
            if (erasing || locked()) return
            const prior = workspace.workspaceId
            try {
              workspace.refreshScope()
              if (workspace.workspaceId !== prior) {
                endScope()
                // Revocation must also discard every renderer-side ticket and open editor.
                main?.webContents.reload()
              }
              workspace.dropExpiredOrganizations()
            } catch {
              lockDesktop()
            }
          })
      }
      checkOrganizations()
      ipcMain.on('inbox:system-dictation', (e) => {
        if (
          process.platform === 'darwin' &&
          !locked() &&
          main?.isFocused() &&
          e.sender === main.webContents &&
          e.senderFrame === main.webContents.mainFrame &&
          e.senderFrame.url === pathToFileURL(page).href
        )
          Menu.sendActionToFirstResponder('startDictation:')
      })
      for (const method of [
        'privacy',
        'lock',
        'findText',
        'wordAttachment',
        'discardDocument',
        'previewDocument',
        'importDocument',
        'diskUsage',
        'eraseLocal',
        'reconnectRepo',
        'phoneStatus',
        'phonePair',
        'phoneCode',
        'phoneApprove',
        'phoneRevoke',
        'repoStart',
        'repoPoll',
        'snapshot',
        'poll',
        'sync',
        'plan',
        'schedule',
        'runJob',
        'approveDraft',
        'edit',
        'assistance',
        'teamActivity',
        'teamChat',
        'ticketActions',
        'manageTicket',
        'sendReviewed',
        'act',
        'chat',
        'undoRevisions',
        'reviseSelected',
        'discuss',
        'prepareOne',
        'retry',
        'configure',
        'providerChoices',
        'switchProvider',
        'checkProvider',
        'usage',
        'authorizeOutlook',
        'authorizeGmail',
        'authorizeLiveAgent',
        'authorizeZendesk',
        'publishSkill',
        'subscribeSkills',
        'setTeam',
        'exportDevice','deviceApproval','deviceDashboard',
        'accountPasskeys',
        'organization',
        'installPolicy',
        'guidance',
        'knowledgeAccess',
        'vectorCache',
        'shareVectors',
        'overlap',
        'moveStorage',
        'guideRevision',
        'openTicket',
        'supportPortal',
        'conversation',
        'searchTickets',
        'searchGuides',
        'conversations',
        'archiveMap',
        'guideShelf',
        'guides',
        'askView',
        'askKnowledge',
        'website',
        'backtest',
        'guide',
        'guideHistory',
        'saveGuide',
        'reviseGuide',
        'testAccount',
        'saveProject',
        'switchAccount',
        'switchWorkspace',
        'moveProjects',
        'chooseFolder',
      ] as const satisfies readonly (keyof Api)[]) {
        ipcMain.handle('inbox:' + method, async (e, ...args) => {
          if (
            !main ||
            e.sender !== main.webContents ||
            e.senderFrame !== main.webContents.mainFrame ||
            e.senderFrame.url !== pathToFileURL(page).href
          )
            throw Error('Invalid sender')
          if (erasing) throw Error('Local reset in progress.')
          if (method === 'privacy') return organizations.privacy()
          if (method === 'lock') return lockDesktop()
          const wasLocked = locked()
          if (
            wasLocked &&
            (method !== 'organization' ||
              (args[0] !== undefined && !['signIn', 'cancel'].includes(args[0]?.type)))
          )
            throw Error('Unlock b3.inbox first.')
          const sender = main
          const atRequest = scopeEpoch
          const currentWindow = () =>
            atRequest === scopeEpoch && !erasing && !locked() && sender === main && !sender.isDestroyed()
          if (method === 'switchWorkspace' || method === 'moveProjects') {
            if (organizations.busy) throw Error('Finish organization sign-in first.')
            const [target, ids] = args
            if (method === 'switchWorkspace') {
              if (args.length !== 1 || (target !== null && (typeof target !== 'string' || !target)))
                throw Error('Choose a workspace.')
              if ((target ?? '') === workspace.workspaceId) return
              workspace.selectWorkspace(target ?? '')
            } else {
              const view = organizations.view()
              const org = view.organizations.find((o) => o.id === target)
              if (
                args.length !== 2 ||
                !org ||
                !view.signedIn ||
                target !== view.selected ||
                !view.permissions?.desktop ||
                !Array.isArray(ids) ||
                !ids.length ||
                !ids.every((id) => typeof id === 'string') ||
                new Set(ids).size !== ids.length
              )
                throw Error('Select your personal projects and a signed-in organization.')
              const projects = (workspace.personalProjects ?? []).filter((p) => ids.includes(p.id))
              if (projects.length !== ids.length || !sender.isFocused())
                throw Error('Review the selected projects again.')
              const listed = projects
                .slice(0, 5)
                .map((p) => p.name.replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 80))
                .join(', ')
              const answer = dialog.showMessageBoxSync(sender, {
                type: 'question',
                buttons: ['Cancel', 'Move to organization'],
                defaultId: 0,
                cancelId: 0,
                message:
                  'Move ' +
                  (ids.length === 1 ? 'this project' : ids.length + ' projects') +
                  ' to ' +
                  org.name +
                  '?',
                detail:
                  listed +
                  (projects.length > 5 ? ' and ' + (projects.length - 5) + ' more' : '') +
                  '\n\nThese projects will leave Personal. You’ll need access to this organization to open them. Tickets and knowledge stay on this Mac. Team sharing is a separate step.',
              })
              if (answer !== 1 || !currentWindow()) throw Error('Move cancelled.')
              workspace.movePersonalProjects(ids, target)
            }
            endScope()
            if (workspace.connected) void start()
            return
          }
          if (method === 'accountPasskeys') {
            if (args.length || !main.isFocused()) throw Error('Open the organization menu first.')
            return openAuthorization('https://dashboard.b3inbox.com/passkeys')
          }
          if(method==='deviceDashboard'){
            if(!main.isFocused()||args.length)throw Error()
            return openAuthorization('https://dashboard.b3inbox.com/#devices')
          }
          if(method==='deviceApproval'){
            const [account,department,request]=args
            if(!workspace.connected||account!==workspace.activeId||typeof department!=='string'||typeof request!=='boolean'||(request&&!main.isFocused()))throw Error()
            const {mode,host}=workspace.service.settings
            return organizations.approval(workspace.workspaceId,activeTrust(),JSON.stringify([mode,host,department]),request)
          }
          if (method === 'exportDevice') {
            if (args.length || !main.isFocused()) throw Error('Open device enrollment first.')
            const target = await dialog.showSaveDialog(main, {
              title: 'Save public device record',
              defaultPath: 'b3-inbox-device.json',
              filters: [{ name: 'JSON', extensions: ['json'] }],
            })
            if (!currentWindow() || target.canceled || !target.filePath) return false
            const { id, name, signingKey, encryptionKey } = activeTrust().keys.device
            try {
              await writeFile(target.filePath, JSON.stringify({ id, name, signingKey, encryptionKey }), {
                flag: 'wx',
                mode: 0o600,
              })
              return true
            } catch {
              throw Error('Choose a new file name in a writable folder.')
            }
          }
          if (method === 'organization') {
            if (
              ['switch', 'assign', 'connect', 'accept', 'create', 'signOut', 'revoke'].includes(
                args[0]?.type,
              )
            )
              revoke()
            try {
              const before = workspace.workspaceId
              const result = await organizations.run(args[0], () => {
                if (!workspace.workspaceId || workspace.workspaceId !== organizations.view().selected)
                  throw Error('Move this personal project into your organization before sharing.')
                const service = workspace.service
                const settings = service.settings
                if (!workspace.connected || settings.mode === 'demo')
                  throw Error('Choose a live account.')
                return {
                  id: workspace.activeId,
                  host: settings.host,
                  department: settings.department,
                  attach: (department, binding) => service.connectOrganization(department, binding),
                }
              })
              if (result.signedIn && currentWindow() && args[0]) {
                try {
                  if (result.selected && result.permissions?.desktop)
                    await enrollments.prepare(result.selected)
                  if (!currentWindow()) throw Error('Session changed.')
                  if (wasLocked)
                    workspace.resume(result.permissions?.desktop ? result.selected : undefined)
                  else if (
                    ['switch', 'create', 'accept', 'signIn'].includes(args[0].type) &&
                    result.selected &&
                    result.permissions?.desktop
                  )
                    workspace.selectWorkspace(result.selected)
                  else workspace.refreshScope()
                  if (wasLocked || before !== workspace.workspaceId) {
                    endScope()
                    if (workspace.connected) void start()
                  }
                  if (args[0].type === 'signIn') focusAfterSignIn(sender)
                } catch {
                  organizations.lock()
                  throw Error('Unable to open the protected profile.')
                }
              }
              const selected = result.organizations.find(o => o.id === result.selected)
              if (selected && result.permissions?.desktop && currentWindow()) {
                try {
                  const trust = enrollments.get(selected.id)
                  const policy = trust.policy()
                  if (policy?.company === selected.id && policy.allowChat !== false) {
                    const me = trust.keys.device.id
                    const scopes = policy.members.find(m => m.device.id === me)?.departments ?? []
                    const allowed = scopes.filter(scope => {
                      const [, host, department] = JSON.parse(scope)
                      return selected.grants.some(g => g.host === host && g.departments.includes(department))
                    })
                    if (allowed.length) selected.groups = [...new Set(['general',
                      ...(policy.chatChannels ?? []).filter(c => allowed.includes(c.scope) &&
                        c.members.includes(me)).map(c => c.room)])]
                  }
                } catch {
                  // Until device approval, only the server-authorized directory is available.
                }
              }
              return result
            } finally {
              workspace.dropExpiredOrganizations()
            }
          }
          const scoped = async () => {
            if (method === 'findText') {
              const [text, next] = args
              const wc = sender.webContents
              if (typeof text !== 'string' || text.length > 256) throw Error('Invalid search')
              if (!text) {
                wc.stopFindInPage('clearSelection')
                return ''
              }
              // Chromium includes the find field itself, appended last in the active page or modal.
              const forward = next !== false
              return new Promise<string>((resolve) => {
                const finish = (value: string) => {
                  clearTimeout(timer)
                  wc.off('found-in-page', found)
                  resolve(value)
                }
                const timer = setTimeout(() => finish(''), 3000)
                let skipped = false
                const found = (_: Electron.Event, result: Electron.FoundInPageResult) => {
                  if (result.requestId !== id || !result.finalUpdate) return
                  const count = Math.max(0, result.matches - 1)
                  if (!count) {
                    wc.stopFindInPage('clearSelection')
                    return finish('0 / 0')
                  }
                  if (result.activeMatchOrdinal > count && !skipped) {
                    skipped = true
                    id = wc.findInPage(text, { forward, findNext: false })
                    return
                  }
                  finish(Math.min(result.activeMatchOrdinal, count) + ' / ' + count)
                }
                let id = wc.findInPage(text, { forward, findNext: next === undefined })
                wc.on('found-in-page', found)
              })
            }
            if (method === 'wordAttachment') {
              if (!(args[0] instanceof Uint8Array) || args[0].byteLength > maxDownload)
                throw Error('Invalid document.')
              return wordText(Buffer.from(args[0]))
            }
            if (method === 'assistance') return assistance?.run(args[0])
            if (method === 'conversation') {
              if (!workspace.connected || workspace.activeId !== args[0]) throw Error('Account changed.')
              return workspace.service.readConversation(args[1], args[2])
            }
            if (method === 'supportPortal') {
              const file = join(
                app.getPath('home'),
                '.local',
                'share',
                'b3-inbox',
                'support',
                'agent.b3agent',
              )
              const portal = 'https://support.b3inbox.com/#agent'
              if (!existsSync(file)) return shell.openExternal(portal)
              const stat = lstatSync(file)
              if (
                !stat.isFile() ||
                stat.size !== 43 ||
                (process.platform !== 'win32' && (stat.mode & 0o077) !== 0)
              )
                throw Error('Check support agent file permissions.')
              const auth = readFileSync(file, 'utf8')
              if (!/^[\w-]{43}$/.test(auth)) throw Error('Invalid support agent.')
              const response = await fetch('https://support.b3inbox.com/api', {
                method: 'POST',
                redirect: 'error',
                signal: AbortSignal.timeout(8000),
                body: JSON.stringify({ op: 'portal', auth }),
              })
              if (!response.ok) throw Error('Support access unavailable.')
              const { ticket } = (await response.json()) as { ticket: string }
              if (typeof ticket !== 'string' || !/^[\w-]{43}$/.test(ticket))
                throw Error('Support access unavailable.')
              if (!currentWindow()) throw Error('Unlock b3.inbox first.')
              return shell.openExternal(portal + '.' + ticket)
            }
            if (method === 'openTicket') {
              if (!workspace.connected || workspace.activeId !== args[0]) throw Error('Account changed.')
              const service = workspace.service
              const ticket = service.conversation(args[1], args[2])
              const url = ticketLink(service.settings, ticket)
              if (!url) throw Error('This ticket has no browser link. Refresh your inbox.')
              return shell.openExternal(url).catch(() => {
                throw Error('Could not open your default browser.')
              })
            }
            if (method === 'discardDocument') return documentImports.discard(args[0])
            if (method === 'previewDocument' || method === 'importDocument') {
              const current = () => {
                if (
                  !currentWindow() ||
                  !workspace.connected ||
                  workspace.activeId !== args[0] ||
                  workspace.service.settings.mode === 'demo'
                )
                  throw Error('Choose a connected account.')
                if (activeTrust().policy()?.allowSharedFolders === false)
                  throw Error('Company policy disables shared documents.')
                return workspace.service
              }
              if (method === 'previewDocument') return documentImports.preview(args[0], current, args[1])
              return documentImports.save(current(), args[1])
            }
            const wake = () => {
              if (currentWindow() && workspace.activeId === args[0])
                sender.webContents.send('inbox:teamWake')
            }
            if (method === 'teamActivity') {
              if (
                (!workspace.connected && !workspace.workspaceId) ||
                workspace.activeId !== args[0] ||
                !Number.isSafeInteger(args[1])
              )
                throw Error('Account changed.')
              const state = await workspace.service.teamChat(
                { op: 'poll' },
                () => false,
                async () => {},
                wake,
              )
              const recent = state.messages.filter((m) => m.from !== state.me && m.at > args[1])
              return {
                enabled: state.enabled,
                live: state.live,
                unread: recent.filter((m) => !m.signal).length,
                ringing: recent.some((m) => m.target === state.me && invitation(m, Date.now())),
              }
            }
            if (method === 'teamChat') {
              if ((!workspace.connected && !workspace.workspaceId) || workspace.activeId !== args[0]) throw Error('Account changed.')
              const service = workspace.service
              const input = chatInput.parse(args[1])
              const active = () =>
                currentWindow() && !!main?.isFocused() && workspace.service === service
              const confirm = (message: string) =>
                !!main &&
                active() &&
                dialog.showMessageBoxSync(sender, {
                  type: 'question',
                  buttons: ['Cancel', 'Continue'],
                  defaultId: 0,
                  cancelId: 0,
                  message,
                }) === 1
              if (
                input.op === 'settings' &&
                input.enabled &&
                !confirm(
                  'Enable encrypted chat for this department?' +
                    (input.calls ? ' Accept calls and share network addresses with participants.' : '') +
                    (input.relay ? ' Use the managed relay for calls when needed.' : ''),
                )
              )
                throw Error('Settings cancelled.')
              return service.teamChat(
                input,
                confirm,
                async (file) => {
                  if (!main || !active()) throw Error('Open the team conversation first.')
                  const name = file.name.replace(/[^a-zA-Z0-9._ -]/g, '_').slice(0, 120)
                  const target = await dialog.showSaveDialog(main, {
                    title: 'Save untrusted team attachment',
                    defaultPath: name + '.bin',
                  })
                  if (!target.canceled && target.filePath && active())
                    await writeFile(target.filePath, Buffer.from(file.data, 'base64'), {
                      flag: 'wx',
                      mode: 0o600,
                    })
                },
                wake,
              )
            }
            if (method === 'ticketActions' || method === 'manageTicket') {
              if (!workspace.connected || workspace.activeId !== args[0]) throw Error('Account changed.')
              const service = workspace.service
              if (method === 'ticketActions') return service.ticketActions(args[1], args[2])
              return service.manageTicket(args[1], args[2], args[3], args[4], (op, t) => {
                if (!currentWindow() || !main?.isFocused() || workspace.activeId !== args[0])
                  return false
                const label = labelFor(t.source, op.kind)
                const detail = [
                  service.settings.host,
                  t.id,
                  t.subject.slice(0, 120),
                  op.until && new Date(op.until).toLocaleString(),
                  op.code,
                  op.value?.slice(0, 500),
                  op.kind === 'delete'
                    ? 'This permanently closes the ticket. Restoring it cannot reopen it.'
                    : 'No customer reply will be sent. Help desk workflows may send notifications.',
                ]
                  .filter(Boolean)
                  .join('\n')
                return (
                  dialog.showMessageBoxSync(sender, {
                    type: op.kind === 'delete' ? 'warning' : 'question',
                    buttons: ['Cancel', label],
                    defaultId: 0,
                    cancelId: 0,
                    message: label + '?',
                    detail,
                  }) === 1
                )
              })
            }
            if (method === 'sendReviewed') {
              const current = () =>
                currentWindow() &&
                !!main?.isFocused() &&
                workspace.connected &&
                workspace.activeId === args[0]
              if (args.length !== 4 || !current()) throw Error('Focus this account and review again.')
              return workspace.service.sendReviewed(args[1], args[2], args[3], current)
            }
            if (method === 'act') {
              if (args.length !== 2 || !workspace.connected || workspace.activeId !== args[0])
                throw Error('Account changed. Review again.')
              const service = workspace.service
              return service.act(args[1], undefined, (count) => {
                if (!currentWindow() || !main?.isFocused()) return false
                const label = count === 1 ? 'Send 1 reply' : 'Send ' + count + ' replies'
                return (
                  dialog.showMessageBoxSync(sender, {
                    type: 'question',
                    buttons: ['Cancel', label],
                    defaultId: 0,
                    cancelId: 0,
                    message: label + ' to customers?',
                    detail: service.settings.host + ' · Only the reviewed versions will be sent.',
                  }) === 1
                )
              })
            }
            if (method === 'diskUsage') {
              if (!workspace.connected || workspace.activeId !== args[0]) throw Error('Account changed.')
              const result = await accountBytes(app.getPath('userData'), workspace.activeId)
              if (workspace.activeId !== args[0]) throw Error('Account changed.')
              return result
            }
            if (method === 'eraseLocal') {
              if (args.length || workspace.resetBlocked || organizations.busy)
                throw Error('Wait for background work to finish.')
              const choice = dialog.showMessageBoxSync(sender, {
                type: 'warning',
                buttons: ['Cancel', 'Delete local data and quit'],
                defaultId: 0,
                cancelId: 0,
                message: 'Delete all b3.inbox data in this local profile?',
                detail:
                  'Every project and account in this profile will lose its tickets, drafts, saved credentials, device keys, knowledge, history and settings. Unpublished changes and keys may be unrecoverable. Cloud workspaces, helpdesks, other installations, external files and backups stay unchanged.',
              })
              if (choice !== 1) return
              erasing = true
              revoke()
              try {
                await session.defaultSession.clearStorageData()
                await session.defaultSession.clearCache()
                for (const handle of handles) handle.close()
                db.close()
                eraseProfile(app.getPath('userData'))
                dialog.showMessageBoxSync(sender, {
                  message: 'Local profile deleted. Reopen b3.inbox to start fresh.',
                })
              } catch {
                dialog.showErrorBox(
                  'Local deletion incomplete',
                  'Some data may remain. Close other processes using the profile and retry before reconnecting.',
                )
              }
              app.exit(0)
              return
            }
            if (method === 'phoneStatus') {
              if (!phone) return null
              const policy = activeTrust().policy()
              if (policy && !policy.allowMobile) return null
              const relay = !policy || policy.mobileRelay === phone.relay ? phone.relay : undefined
              if (!phone.direct && !relay) return null
              return {
                ...phone.status(),
                appOnly: organizations.requiresPhonePasskey(),
                grants: phoneGrants,
                direct: phone.direct,
                relay,
                allowed: [...(policy ? policy.allowMobileActions??[] : ['chat','edit','approve','send']),...(canCall()?['calls',...(workspace.service.canScheduleMeetings()?['schedule']:[])]:[])],
              }
            }
            if (method === 'phoneCode') {
              const code = phone?.currentCode()
              if (!code) return null
              const image = await QRCode.toDataURL(code.link, { width: 600, margin: 4 })
              return phone?.currentCode()?.link === code.link ? { image, expires: code.expires } : null
            }
            if (method === 'phoneRevoke') return revoke()
            if (method === 'phonePair') {
              if (!phone || !workspace.connected || workspace.activeId !== args[0])
                throw Error('Phone unavailable.')
              revoke()
              const mode = args[2] ?? 'browser'
              const permissions = args[3] ?? []
              const policy = activeTrust().policy()
              if (
                !['browser', 'native', 'relay'].includes(mode) ||
                !Array.isArray(permissions) || permissions.length>6 || new Set(permissions).size!==permissions.length ||
                permissions.some((v) => !['chat', 'edit', 'approve', 'send','calls','schedule'].includes(v)) || (permissions.includes('calls') && !canCall()) ||
                (permissions.includes('schedule') && (!permissions.includes('calls') || !workspace.service.canScheduleMeetings())) ||
                (mode === 'browser' && (permissions.length || organizations.requiresPhonePasskey())) ||
                (mode === 'relay' && (!phone.relay || (policy && policy.mobileRelay !== phone.relay)))
              )
                throw Error('Unavailable')
              if (
                mode === 'browser' &&
                ((await organizations.beginPhone()) || locked() || workspace.activeId !== args[0])
              )
                throw Error('Use the mobile app to verify your passkey.')
              view.select(
                workspace.activeId,
                workspace.service.settings,
                workspace.service.phoneItems(),
                args[1],
                permissions.filter(v=>v!=='calls'&&v!=='schedule'),permissions.includes('calls'),
              )
              phoneGrants = permissions
              const link = mode === 'browser' ? phone.pair() : await phone.native(mode === 'relay')
              return QRCode.toDataURL(link, { width: 600, margin: 4 })
            }
            if (method === 'phoneApprove') {
              if (!phone) throw Error('Phone unavailable.')
              return phone.approve(args[0])
            }
            if (
              ['saveProject', 'switchAccount', 'configure', 'installPolicy', 'setTeam'].includes(method)
            )
              revoke()
            if (method === 'repoStart')
              return login.start(args[0]).then(async (data) => {
                await openAuthorization('https://github.com/login/device')
                return data
              })
            if (method === 'reconnectRepo') {
              if (!workspace.connected || workspace.activeId !== args[0]) throw Error('Account changed.')
              return workspace.service.reconnectRepo(args[1], login.resolve(args[2]))
            }
            if (method === 'repoPoll') return login.poll(args[0])
            if (method === 'setTeam' && args[1]) {
              if (workspace.workspaceId) throw Error('Use your organization’s encrypted sync settings.')
              const options = args[4]
              if (options?.mode === 'github') args[3] = login.resolve(args[3])
              if (options?.github) options.github.token = login.resolve(options.github.token)
            }
            if (
              method === 'reviseGuide' ||
              method === 'plan' ||
              method === 'schedule' ||
              method === 'runJob'
            ) {
              if (!workspace.connected || workspace.activeId !== args[0]) throw Error('Account changed.')
              const service = workspace.service
              if (method === 'schedule') return service.tasks.set(args[1], args[2])
              if (method === 'runJob') return service.runJob(args[1])
              if (service.settings.provider !== 'demo') activeTrust().checkAI(service.settings)
              if (method === 'reviseGuide') {
                if (args[2] !== undefined && args[2] !== service.settings.provider)
                  throw Error('AI provider changed. Review before sending.')
                return reviseGuide(service.settings, args[1])
              }
              return plan(service.settings, args[1], args[2])
            }
            if (method === 'usage') {
              const s = workspace.service.settings
              if (!workspace.connected || s.mode === 'demo' || s.provider !== 'codex')
                throw Error('Connect a Codex account to check usage.')
              return readUsage(s.codexPath)
            }
            if (method === 'providerChoices') return workspace.providerChoices(args[0])
            if (method === 'switchProvider')
              return workspace.switchProvider(args[0], args[1], async (provider, path) => {
                if (provider === 'claude') return checkClaude(path)
                if (provider === 'codex') return checkCodex(path)
                return checkExtra(provider, path)
              })
            if (method === 'checkProvider') {
              for (const id of extraAgents) if (args[0] === id) return checkExtra(id, args[1])
              if (args[0] === 'claude') return checkClaude(args[1])
              if (args[0] === 'codex') return checkCodex(args[1])
              throw Error('Unsupported provider.')
            }
            if (method === 'chooseFolder')
              return dialog
                .showOpenDialog(sender, { properties: ['openDirectory'] })
                .then((r) => r.filePaths[0] || '')
            if (method === 'authorizeZendesk')
              return authorizeZendesk(args[0], openAuthorization).then((auth) => {
                if (!currentWindow()) throw Error('Workspace changed. Connect Zendesk again.')
                return { handle: workspace.grantLive(auth, 'zendesk') }
              })
            if (method === 'authorizeLiveAgent')
              return authorizeLiveAgent(args[0], openAuthorization).then((auth) => {
                if (!currentWindow()) throw Error('Workspace changed. Connect LiveAgent again.')
                return workspace.grantLive(auth)
              })
            if (method === 'installPolicy')
              return activeTrust().install(String(args[0]).trim(), String(args[1]).trim())
            if (
              method === 'discuss' ||
              method === 'prepareOne' ||
              method === 'undoRevisions' ||
              method === 'reviseSelected' ||
              method === 'approveDraft' ||
              method === 'guidance' ||
              method === 'knowledgeAccess' ||
              method === 'vectorCache' ||
              method === 'shareVectors' ||
              method === 'overlap' ||
              method === 'moveStorage' ||
              method === 'guideRevision' ||
              method === 'searchTickets' ||
              method === 'searchGuides' ||
              method === 'conversations' ||
              method === 'archiveMap' ||
              method === 'guideShelf' ||
              method === 'guides' ||
              method === 'askView' ||
              method === 'askKnowledge' ||
              method === 'website' ||
              method === 'backtest' ||
              method === 'guide' ||
              method === 'guideHistory' ||
              method === 'saveGuide' ||
              method === 'setTeam' ||
              method === 'publishSkill' ||
              method === 'subscribeSkills'
            ) {
              if (!workspace.connected || workspace.activeId !== args[0]) throw Error('Account changed.')
              if (method === 'website') return workspace.service.website(args[1])
              return Reflect.apply(workspace.service[method], workspace.service, args.slice(1))
            }
            if (method === 'authorizeOutlook')
              return authorizeOutlook(openAuthorization).then((auth) => {
                if (!currentWindow()) throw Error('Workspace changed. Connect Outlook again.')
                return workspace.grant(auth, 'outlook')
              })
            if (method === 'authorizeGmail') return google(currentWindow)
            if (
              method === 'poll' ||
              method === 'snapshot' ||
              method === 'testAccount' ||
              method === 'saveProject' ||
              method === 'switchAccount' ||
              method === 'configure'
            )
              return Reflect.apply(workspace[method], workspace, args)
            const service = workspace.service
            return Reflect.apply(service[method], service, args)
          }
          const result = await scoped()
          if (!currentWindow()) throw Error('Workspace changed. Refresh and try again.')
          return result
        })
      }
      const start = () =>
        workspace.service.start().catch(() => {
          /* service exposes errors in snapshot */
        })
      const archiveArg = process.argv.indexOf('--import-archive')
      if (locked()) {
        // Never run startup automation, imports or live helpdesk sync before unlock.
      } else if (archiveArg !== -1) {
        const [origin, folder] = process.argv.slice(archiveArg + 1)
        workspace
          .importArchive(origin, folder)
          .then(() => console.info('Local archive configured'))
          .catch(() =>
            console.error('Archive setup failed. Check the HTTPS origin, knowledge folder and archive.'),
          )
      } else if (
        process.argv.includes('--connect-liveagent') &&
        workspace.service.settings.mode === 'liveagent'
      ) {
        const id = workspace.activeId
        const host = workspace.service.settings.host
        authorizeLiveAgent(host, openAuthorization)
          .then(async (auth) => {
            if (id !== workspace.activeId) throw Error('Account changed.')
            await workspace.configure({
              ...workspace.service.settings,
              key: workspace.grantLive(auth),
              liveWrites: false,
              autoDraft: false,
            })
            console.info('LiveAgent OAuth connected')
            main?.show()
          })
          .catch((e) => {
            console.error(
              'LiveAgent sign-in incomplete',
              e instanceof Error &&
                /^(LiveAgent OAuth|LiveAgent sign-in|LiveAgent access|Invalid LiveAgent|Expected LiveAgent|Refusing cross|Unlock OS)/.test(
                  e.message,
                )
                ? e.message
                : 'Check the LiveAgent connection in Settings.',
            )
            void start()
          })
      } else if (workspace.connected) void start()
      setInterval(() => {
        if (erasing) return
        checkOrganizations()
        if (locked()) return
        const service = workspace.service
        if (workspace.connected && !service.busy && service.settings.mode !== 'demo') {
          service.cleanup()
          void service.website(undefined, true).catch(() => {})
          void service.tasks.tick((task) => service.runJob(task)).catch(() => {})
        }
      }, 15000)
      app.on('activate', open)
      app.on('window-all-closed', () => {
        if (process.platform !== 'darwin') app.quit()
      })
      const origin = process.env.B3_UPDATE_ORIGIN
      const pinned = process.env.B3_RELEASE_PUBLIC_KEY
      let checking = false
      let notified = ''
      async function updates(manual: boolean) {
        if (!origin || !pinned || checking || erasing || !main) return
        checking = true
        try {
          const release = await checkRelease(origin, pinned, app.getVersion())
          if (!main || erasing) return
          if (!release) {
            if (manual)
              await dialog.showMessageBox(main, { message: 'No newer signed release is available.' })
            return
          }
          if (!manual && notified === release.version) return
          notified = release.version
          const choice = await dialog.showMessageBox(main, {
            message: 'b3.inbox ' + release.version + ' is available',
            detail: 'Download a verified archive to Downloads? Installation is manual.',
            buttons: ['Later', 'Download'],
            defaultId: 0,
            cancelId: 0,
          })
          if (choice.response === 1 && !erasing)
            shell.showItemInFolder(await release.stage(app.getPath('downloads')))
        } catch {
          if (manual || notified)
            dialog.showErrorBox(
              'Update unavailable',
              'The release could not be downloaded or verified. Keep using the current version.',
            )
        } finally {
          checking = false
        }
      }
      Menu.setApplicationMenu(
        Menu.buildFromTemplate([
          ...(process.platform === 'darwin' ? [{ role: 'appMenu' as const, label: 'b3.inbox' }] : []),
          { role: 'editMenu' },
          { role: 'viewMenu' },
          { role: 'windowMenu' },
          ...(origin && pinned
            ? [
                {
                  label: 'Updates',
                  submenu: [{ label: 'Check for signed updates…', click: () => void updates(true) }],
                },
              ]
            : []),
        ]),
      )
      open()
      if (origin && pinned && app.isPackaged) {
        setTimeout(() => void updates(false), 15000)
        setInterval(() => void updates(false), 86400000)
      }
    })
    .catch((e) => {
      console.error('Unable to open protected workspace.', e instanceof Error ? e.name : 'startup error')
      dialog.showErrorBox(
        'Unable to open protected workspace',
        'Unlock your OS credential store and check the database and peer configuration. No unencrypted fallback will be used.',
      )
      app.quit()
    })
}
