import './portalPreload'
import { installDictation } from './dictation'
import { contextBridge, ipcRenderer } from 'electron'
import type { Api } from './types'
const call = (name: keyof Api, ...args: unknown[]) => ipcRenderer.invoke('inbox:' + name, ...args)
// The isolated world binds one native click to the visible draft. A script,
// scheduler or synthetic DOM click cannot grant or reuse this capability.
let portalGesture: MouseEvent | undefined
let grantGesture: { event: MouseEvent; access: string; peer: string } | undefined
let gesture:
  { event: MouseEvent; account: string; id: string; version: number; body: string } | undefined
window.addEventListener(
  'click',
  (event) => {
    gesture = undefined
    grantGesture = undefined
    portalGesture = undefined
    if (!event.isTrusted || event.button !== 0 || event.detail > 1 || !(event.target instanceof Element))
      return
    const support = event.target.closest<HTMLButtonElement>('button[data-support-portal]')
    if (support && !support.disabled && document.hasFocus() && support.getClientRects().length) {
      portalGesture = event
      setTimeout(() => {
        if (portalGesture === event) portalGesture = undefined
      }, 0)
      return
    }
    const grant = event.target.closest<HTMLButtonElement>('button[data-grant-access]')
    if (grant && !grant.disabled && document.hasFocus() && grant.getClientRects().length) {
      grantGesture = { event, access: grant.dataset.grantAccess!, peer: grant.dataset.peer! }
      setTimeout(() => {
        if (grantGesture?.event === event) grantGesture = undefined
      }, 0)
      return
    }
    const button = event.target.closest<HTMLButtonElement>('button[data-send-ticket]')
    const editor = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Reply draft"]')
    if (
      !button ||
      button.disabled ||
      !editor ||
      editor.readOnly ||
      !document.hasFocus() ||
      !button.getClientRects().length ||
      !editor.getClientRects().length
    )
      return
    gesture = {
      event,
      account: button.dataset.account!,
      id: button.dataset.sendTicket!,
      version: Number(button.dataset.version),
      body: editor.value,
    }
    setTimeout(() => {
      if (gesture?.event === event) gesture = undefined
    }, 0)
  },
  true,
)
installDictation()
const api: Api = {
  findText: (text, next) => call('findText', text, next),
  wordAttachment: (bytes) => call('wordAttachment', bytes),
  assistance: (input) => {
    if (input && typeof input === 'object' && 'op' in input && input.op === 'grant') {
      const g = grantGesture
      grantGesture = undefined
      if (
        !g?.event.eventPhase ||
        !('peer' in input) ||
        input.peer !== g.peer ||
        !('access' in input) ||
        input.access !== g.access
      )
        return Promise.reject(Error('Click a permission button during screen sharing.'))
    }
    return call('assistance', input)
  },
  onTeamWake(fn) {
    const listener = () => fn()
    ipcRenderer.on('inbox:teamWake', listener)
    return () => {
      ipcRenderer.off('inbox:teamWake', listener)
    }
  },
  teamActivity: (...args) => call('teamActivity', ...args),
  teamChat: (...args) => call('teamChat', ...args),
  ticketActions: (...args) => call('ticketActions', ...args),
  manageTicket: (...args) => call('manageTicket', ...args),
  sendReviewed: (account, id, version, body) => {
    const g = gesture
    gesture = undefined
    if (
      !g?.event.eventPhase ||
      g.account !== account ||
      g.id !== id ||
      g.version !== version ||
      g.body !== body
    )
      return Promise.reject(Error('Review the displayed draft and click Send.'))
    return call('sendReviewed', account, id, version, body)
  },
  guideRevision: (...args) => call('guideRevision', ...args),
  discardDocument: (key) => call('discardDocument', key),
  previewDocument: (...args) => call('previewDocument', ...args),
  importDocument: (...args) => call('importDocument', ...args),
  diskUsage: (accountId) => call('diskUsage', accountId),
  eraseLocal: () => call('eraseLocal'),
  reconnectRepo: (...args) => call('reconnectRepo', ...args),
  phoneStatus: () => call('phoneStatus'),
  phoneCode: () => call('phoneCode'),
  phonePair: (...args) => call('phonePair', ...args),
  phoneApprove: (code) => call('phoneApprove', code),
  phoneRevoke: () => call('phoneRevoke'),
  repoStart: (client) => call('repoStart', client),
  repoPoll: (id) => call('repoPoll', id),
  installPolicy: (...args) => call('installPolicy', ...args),
  backtest: (...args) => call('backtest', ...args),
  shareVectors: (...args) => call('shareVectors', ...args),
  vectorCache: (...args) => call('vectorCache', ...args),
  overlap: (...args) => call('overlap', ...args),
  moveStorage: (...args) => call('moveStorage', ...args),
  supportPortal: () => {
    const event = portalGesture
    portalGesture = undefined
    if (!event?.eventPhase) return Promise.reject(Error('Click Invite to remote support.'))
    return call('supportPortal')
  },
  openTicket: (...args) => call('openTicket', ...args),
  conversation: (...args) => call('conversation', ...args),
  searchTickets: (...args) => call('searchTickets', ...args),
  searchGuides: (...args) => call('searchGuides', ...args),
  conversations: (...args) => call('conversations', ...args),
  archiveMap: (...args) => call('archiveMap', ...args),
  website: (...args) => call('website', ...args),
  askView: (...args) => call('askView', ...args),
  askKnowledge: (...args) => call('askKnowledge', ...args),
  guideShelf: (...args) => call('guideShelf', ...args),
  guides: (...args) => call('guides', ...args),
  guide: (...args) => call('guide', ...args),
  guideHistory: (...args) => call('guideHistory', ...args),
  saveGuide: (...args) => call('saveGuide', ...args),
  reviseGuide: (...args) => call('reviseGuide', ...args),
  knowledgeAccess: (...args) => call('knowledgeAccess', ...args),
  guidance: (...args) => call('guidance', ...args),
  privacy: () => call('privacy'),
  lock: () => call('lock'),
  deviceDashboard:()=>call("deviceDashboard"),
  deviceApproval:(...args)=>call("deviceApproval",...args),
  exportDevice: () => call('exportDevice'),
  speechLanguages: () => ipcRenderer.invoke('speech:languages'),
  accountPasskeys: () => call('accountPasskeys'),
  organization: (action) => call('organization', action),
  setTeam: (...args) => call('setTeam', ...args),
  publishSkill: (...args) => call('publishSkill', ...args),
  subscribeSkills: (...args) => call('subscribeSkills', ...args),
  authorizeZendesk: (host) => call('authorizeZendesk', host),
  authorizeLiveAgent: (host) => call('authorizeLiveAgent', host),
  usage: () => call('usage'),
  providerChoices: (account) => call('providerChoices', account),
  switchProvider: (account, provider) => call('switchProvider', account, provider),
  checkProvider: (provider, path) => call('checkProvider', provider, path),
  chooseFolder: () => call('chooseFolder'),
  authorizeOutlook: () => call('authorizeOutlook'),
  authorizeGmail: () => call('authorizeGmail'),
  testAccount: (a) => call('testAccount', a),
  saveProject: (p) => call('saveProject', p),
  switchWorkspace: (workspace) => call('switchWorkspace', workspace),
  moveProjects: (organization, projects) => call('moveProjects', organization, projects),
  switchAccount: (p, a) => call('switchAccount', p, a),
  poll: (stamp) => call('poll', stamp),
  snapshot: () => call('snapshot'),
  configure: (s) => call('configure', s),
  sync: () => call('sync'),
  runJob: (...args) => call('runJob', ...args),
  schedule: (...args) => call('schedule', ...args),
  plan: (...args) => call('plan', ...args),
  approveDraft: (...args) => call('approveDraft', ...args),
  edit: (...args) => call('edit', ...args),
  undoRevisions: (...args) => call('undoRevisions', ...args),
  reviseSelected: (...args) => call('reviseSelected', ...args),
  discuss: (...args) => call('discuss', ...args),
  chat: (...args) => call('chat', ...args),
  act: (account, actions) => call('act', account, actions),
  prepareOne: (...args) => call('prepareOne', ...args),
  retry: (id) => call('retry', id),
}
contextBridge.exposeInMainWorld('inbox', api)
