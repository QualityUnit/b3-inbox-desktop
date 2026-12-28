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
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { accountBytes } from './storage/size'
import { eraseProfile } from './storage/erase'
import { openEncrypted } from './storage/local'
import { Trust } from './team/trust'
import { startMeshFromEnv } from './mesh'
import { startPeerFromEnv } from './peer/server'
import { Projects } from './core/projects'
import { Gmail, authorizeGmail, hostedGmailId } from './connectors/gmail'
import { authorizeLiveAgent } from './connectors/liveOAuth'
import { LiveAgent } from './connectors/live'
import { existsSync, readFileSync } from 'node:fs'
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
const page = join(__dirname, 'index.html')
function open() {
  if (main) {
    main.show()
    main.focus()
    return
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
    main = null
  })
  assistance = attended(win, (id) => (mediaEnabled() ? controller(id) : undefined))
  installMediaPermissions(win, () => mediaEnabled(), assistance.source)
  void win.loadFile(page)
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
      if (process.env.B3_POLICY_FILE) setInterval(() => void trust.reload(), 10000)
      const previous = db
        .prepare("select name from sqlite_master where type='table' and name='workspace'")
        .get()
      if (previous) {
        const row = db.prepare('select data from workspace where id=1').get()
        if (row)
          for (const p of JSON.parse(String(row.data)).projects)
            for (const account of p.accounts) accounts.check(account.id)
      }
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
      if (!process.env.OUTLOOK_CLIENT_ID) {
        const row = db.prepare('select client from microsoftClient where id=1').get()
        if (row) process.env.OUTLOOK_CLIENT_ID = String(row.client)
        else if (registrations.microsoft) process.env.OUTLOOK_CLIENT_ID = registrations.microsoft
      }
      function loadGoogle() {
        if (process.env.GMAIL_CLIENT_ID) return true
        const row = db.prepare('select cipher from googleClient where id=1').get()
        const id = row ? JSON.parse(security.decrypt(String(row.cipher))).client_id : registrations.google
        if (typeof id !== 'string' || !id.endsWith('.apps.googleusercontent.com')) return false
        process.env.GMAIL_CLIENT_ID = id
        return true
      }
      const documentImports = new DocumentImports(db, {
        open: openAuthorization,
        google: async () => {
          const client_id = process.env.DRIVE_CLIENT_ID || (loadGoogle() && process.env.GMAIL_CLIENT_ID)
          if (!client_id || client_id===hostedGmailId) throw Error('Google Drive sign-in is unavailable in this build of b3.inbox.')
          return { client_id }
        },
        microsoft: process.env.SHAREPOINT_CLIENT_ID || process.env.OUTLOOK_CLIENT_ID,
      })
      async function google() {
        if (!loadGoogle()) throw Error('Google sign-in is unavailable in this build of b3.inbox.')
        return authorizeGmail(openAuthorization).then((auth) => workspace.grant(auth))
      }
      const workspace = new Projects(
        db,
        {
          ...security,
          hasGoogleClient: () => !!registrations.google || !!db.prepare('select 1 from googleClient where id=1').get(),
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
      )
      controller = (id) => workspace.service.controller(id)
      mediaEnabled = () => !erasing && workspace.connected && workspace.service.callsEnabled()
      const view = new PhoneView(trust)
      const phone = await startMobileFromEnv(
        () => view.read(workspace.activeId, workspace.service.settings, workspace.service.phoneItems()),
        (input, valid) => act(view, workspace.activeId, workspace.service, input, valid),
      ).catch(() => {
        console.error('Phone review disabled. Check private HTTPS configuration.')
        return undefined
      })
      let phoneGrants: string[] = []
      const revoke = () => {
        phoneGrants = []
        view.reset()
        phone?.revoke()
      }
      if (phone) {
        powerMonitor.on('lock-screen', revoke)
        powerMonitor.on('suspend', revoke)
        app.on('browser-window-created', (_, win) => win.once('closed', revoke))
        app.once('before-quit', () => {
          revoke()
          void phone.close()
        })
      }
      const login = new RepoLogin()
      ipcMain.on('inbox:system-dictation', (e) => {
        if (
          process.platform === 'darwin' &&
          main?.isFocused() &&
          e.sender === main.webContents &&
          e.senderFrame === main.webContents.mainFrame &&
          e.senderFrame.url === pathToFileURL(page).href
        )
          Menu.sendActionToFirstResponder('startDictation:')
      })
      for (const method of [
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
        'installPolicy',
        'guidance',
        'knowledgeAccess',
        'vectorCache',
        'shareVectors',
        'overlap',
        'moveStorage',
        'guideRevision',
        'openTicket',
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
          if (method === 'findText') {
            const [text, next] = args
            const wc = main.webContents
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
                erasing ||
                !workspace.connected ||
                workspace.activeId !== args[0] ||
                workspace.service.settings.mode === 'demo'
              )
                throw Error('Choose a connected account.')
              if (trust.policy()?.allowSharedFolders === false)
                throw Error('Company policy disables shared documents.')
              return workspace.service
            }
            if (method === 'previewDocument') return documentImports.preview(args[0], current, args[1])
            return documentImports.save(current(), args[1])
          }
          if (method === 'teamActivity') {
            if (!workspace.connected || workspace.activeId !== args[0] || !Number.isSafeInteger(args[1]))
              throw Error('Account changed.')
            const state = await workspace.service.teamChat(
              { op: 'poll' },
              () => false,
              async () => {},
            )
            const recent = state.messages.filter((m) => m.from !== state.me && m.at > args[1])
            return {
              enabled: state.enabled,
              unread: recent.filter((m) => !m.signal).length,
              ringing: recent.some((m) => m.target === state.me && invitation(m, Date.now())),
            }
          }
          if (method === 'teamChat') {
            if (!workspace.connected || workspace.activeId !== args[0]) throw Error('Account changed.')
            const service = workspace.service
            const input = chatInput.parse(args[1])
            const active = () => !!main?.isFocused() && workspace.service === service && !erasing
            const confirm = (message: string) =>
              !!main &&
              active() &&
              dialog.showMessageBoxSync(main, {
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
            return service.teamChat(input, confirm, async (file) => {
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
            })
          }
          if (method === 'ticketActions' || method === 'manageTicket') {
            if (!workspace.connected || workspace.activeId !== args[0]) throw Error('Account changed.')
            const service = workspace.service
            if (method === 'ticketActions') return service.ticketActions(args[1], args[2])
            return service.manageTicket(args[1], args[2], args[3], args[4], (op, t) => {
              if (!main?.isFocused() || workspace.activeId !== args[0]) return false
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
                dialog.showMessageBoxSync(main, {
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
              !!main?.isFocused() && workspace.connected && workspace.activeId === args[0] && !erasing
            if (args.length !== 4 || !current()) throw Error('Focus this account and review again.')
            return workspace.service.sendReviewed(args[1], args[2], args[3], current)
          }
          if (method === 'act') {
            if (args.length !== 2 || !workspace.connected || workspace.activeId !== args[0])
              throw Error('Account changed. Review again.')
            const service = workspace.service
            return service.act(args[1], undefined, (count) => {
              if (!main?.isFocused()) return false
              const label = count === 1 ? 'Send 1 reply' : 'Send ' + count + ' replies'
              return (
                dialog.showMessageBoxSync(main, {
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
            if (args.length || workspace.resetBlocked) throw Error('Wait for background work to finish.')
            const choice = dialog.showMessageBoxSync(main, {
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
              dialog.showMessageBoxSync(main, {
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
            const policy = trust.policy()
            if (policy && !policy.allowMobile) return null
            const relay = !policy || policy.mobileRelay === phone.relay ? phone.relay : undefined
            if (!phone.direct && !relay) return null
            return {
              ...phone.status(),
              grants: phoneGrants,
              direct: phone.direct,
              relay,
              allowed: policy ? (policy.allowMobileActions ?? []) : ['chat', 'edit', 'approve', 'send'],
            }
          }
          if (method === 'phoneRevoke') return revoke()
          if (method === 'phonePair') {
            if (!phone || !workspace.connected || workspace.activeId !== args[0])
              throw Error('Phone unavailable.')
            revoke()
            const mode = args[2] ?? 'browser'
            const permissions = args[3] ?? []
            const policy = trust.policy()
            if (
              !['browser', 'native', 'relay'].includes(mode) ||
              !Array.isArray(permissions) ||
              permissions.some((v) => !['chat', 'edit', 'approve', 'send'].includes(v)) ||
              (mode === 'browser' && permissions.length) ||
              (mode === 'relay' && (!phone.relay || (policy && policy.mobileRelay !== phone.relay)))
            )
              throw Error('Unavailable')
            view.select(
              workspace.activeId,
              workspace.service.settings,
              workspace.service.phoneItems(),
              args[1],
              permissions,
            )
            phoneGrants = permissions
            const link = mode === 'browser' ? phone.pair() : await phone.native(mode === 'relay')
            return QRCode.toDataURL(link, { width: 600, margin: 4 })
          }
          if (method === 'phoneApprove') {
            if (!phone) throw Error('Phone unavailable.')
            return phone.approve(args[0])
          }
          if (['saveProject', 'switchAccount', 'configure', 'installPolicy', 'setTeam'].includes(method))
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
            if (service.settings.provider !== 'demo') trust.checkAI(service.settings)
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
              .showOpenDialog(main, { properties: ['openDirectory'] })
              .then((r) => r.filePaths[0] || '')
          if (method === 'authorizeZendesk')
            return authorizeZendesk(args[0], openAuthorization).then((auth) => ({
              handle: workspace.grantLive(auth, 'zendesk'),
            }))
          if (method === 'authorizeLiveAgent')
            return authorizeLiveAgent(args[0], openAuthorization).then((auth) =>
              workspace.grantLive(auth),
            )
          if (method === 'installPolicy')
            return trust.install(String(args[0]).trim(), String(args[1]).trim())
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
            return authorizeOutlook(openAuthorization).then((auth) => workspace.grant(auth, 'outlook'))
          if (method === 'authorizeGmail') return google()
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
        })
      }
      const start = () =>
        workspace.service.start().catch(() => {
          /* service exposes errors in snapshot */
        })
      const archiveArg = process.argv.indexOf('--import-archive')
      if (archiveArg !== -1) {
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
        const service = workspace.service
        if (!erasing && workspace.connected && !service.busy && service.settings.mode !== 'demo') {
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
