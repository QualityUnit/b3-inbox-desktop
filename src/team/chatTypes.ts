export type ChatMessage = {
  id: string
  from: string
  room: string
  members: string[]
  at: number
  text: string
  parent?: string
  ticket?: string
  attachment?: { name: string; data: string }
  target?: string
  meeting?: {at:number; guests:string[]; video:boolean}
  signal?: string
}
export type ChatState = {
  organization?: boolean
  live?: boolean
  me: string
  channels?: { room: string; members: string[] }[]
  peers: { id: string; name: string; online: boolean }[]
  messages: ChatMessage[]
  enabled: boolean
  groupCalls?: boolean
  calls: boolean
  retention: number
  iceServers: RTCIceServer[]
  error?: string
  mode: string
  department: string
  result?: string
  relay?: boolean
  blockedExport?: boolean
  canHostControl?: boolean
  blockedCalls?: boolean
  blockedRelay?: boolean
  maxRetention?: number
}
export type ChatInput =
  | { op: 'poll' }
  | { op: 'ice' }
  | { op: 'settings'; enabled: boolean; calls: boolean; retention: number; relay?: boolean }
  | ({ op: 'send' } & Omit<ChatMessage, 'from' | 'id' | 'at'>)
  | { op: 'summary' | 'knowledge'; ids: string[] }
  | { op: 'download'; id: string }
