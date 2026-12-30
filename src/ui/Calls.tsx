import { Schedule, type Meeting } from './Meeting'
import { CalendarClock } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  Phone,
  PhoneOff,
  Video,
  VideoOff,
  Mic,
  MicOff,
  ScreenShare,
  ScreenShareOff,
  Maximize2,
} from 'lucide-react'
import { CallSession, maxParticipants, type CallOptions, type CallView } from './callSession'
import { position, type Assistance } from './assistance'
import { inputEvent } from '../core/assistance'
import './calls.css'

type Props = CallOptions & {
  enabled: boolean
  schedule: (meeting: Meeting) => Promise<void>
  retention: number
  upcoming?: Meeting
  subscribe: (cb: (from: string, payload: string) => void) => () => void
  onActiveChange?: (active: boolean) => void
}
const idle: CallView = { phase: 'idle', remote: [] }
export function Calls(props: Props) {
  if (!props.enabled) return null
  return <RoomCalls key={JSON.stringify([props.me, props.room])} {...props} />
}
function RoomCalls(props: Props) {
  const { peers, subscribe, onActiveChange } = props
  const [portal, setPortal] = useState(false)
  useEffect(() => {
    void window.desktopPortal
      ?.available()
      .then(setPortal)
      .catch(() => {})
  }, [])
  const opts = useRef(props)
  const session = useRef<CallSession | null>(null)
  const [view, setView] = useState<CallView>(idle)
  const [selecting, choose] = useState(false)
  const [scheduling, schedule] = useState(false)
  const limit = props.groupCalls ? maxParticipants - 1 : 1
  useEffect(() => {
    if (!props.groupCalls) {
      schedule(false)
      pick((ids) => ids.slice(0, 1))
    }
  }, [props.groupCalls])
  const [picked, pick] = useState<string[]>([])
  const [large, expand] = useState<string>()
  const assist = view.assistance
  const [interacting, interact] = useState(false)
  useEffect(() => {
    interact(false)
  }, [assist, assist?.controlling])
  const active = view.phase !== 'idle'
  useLayoutEffect(() => {
    opts.current = props
    session.current?.checkPeers()
  }, [props])
  useLayoutEffect(() => {
    const call = new CallSession(() => opts.current, setView)
    session.current = call
    const unsubscribe = subscribe((from, data) => void call.receive(from, data))
    const leave = () => call.end()
    window.addEventListener('pagehide', leave)
    return () => {
      unsubscribe()
      window.removeEventListener('pagehide', leave)
      call.dispose()
      session.current = null
    }
  }, [subscribe])
  useEffect(() => {
    onActiveChange?.(active)
    if (!active) expand(undefined)
    return () => {
      if (active) onActiveChange?.(false)
    }
  }, [active, onActiveChange])
  const name = (id: string) => peers.find((p) => p.id === id)?.name || id
  const selected =
    peers.length === 1 ? [peers[0].id] : picked.filter((id) => peers.some((p) => p.id === id))
  const start = (video: boolean) => {
    choose(false)
    pick([])
    void session.current?.start(selected, video)
  }
  const voice = (
    <button
      type="button"
      disabled={!selected.length}
      onClick={(e) => {
        if (e.isTrusted) start(false)
      }}
    >
      <Phone />
      Voice call
    </button>
  )
  const video = (
    <button
      type="button"
      disabled={!selected.length}
      onClick={(e) => {
        if (e.isTrusted) start(true)
      }}
    >
      <Video />
      Video call
    </button>
  )
  const end = () => session.current?.end()
  const { phase, invite, local, source, remote, muted, changing } = view
  if (!active && !peers.length && !view.error) return null
  return (
    <section className={'calls ' + (active ? 'on' : 'off')} aria-label="Team calls">
      {view.error && <div role="alert">{view.error}</div>}
      {!active && !selecting && !scheduling && props.groupCalls && props.upcoming && (
        <div className="meetingNext">
          <CalendarClock />
          <strong>
            {props.upcoming.video ? 'Video' : 'Voice'} ·{' '}
            {new Date(props.upcoming.at).toLocaleString(undefined, {
              dateStyle: 'medium',
              timeStyle: 'short',
            })}
          </strong>
          <span>{props.upcoming.guests.map(name).join(', ')}</span>
          <button
            type="button"
            onClick={(e) => {
              if (e.isTrusted && props.upcoming)
                void session.current?.start(props.upcoming.guests, props.upcoming.video)
            }}
          >
            Start now
          </button>
        </div>
      )}
      {!active &&
        (peers.length > 1 && !selecting ? (
          <button type="button" onClick={() => choose(true)}>
            <Phone />
            Start a call
          </button>
        ) : (
          <>
            {peers.length > 1 && (
              <>
                <strong>{props.groupCalls ? 'Invite up to five teammates' : 'Choose a teammate'}</strong>
                {!props.groupCalls && <small>Group calls are available on paid plans.</small>}
                <div className="callRoster">
                  {peers.map((p) => (
                    <label key={p.id}>
                      <input
                        type={props.groupCalls ? 'checkbox' : 'radio'}
                        name="callGuest"
                        checked={selected.includes(p.id)}
                        disabled={limit > 1 && selected.length >= limit && !selected.includes(p.id)}
                        onChange={(e) =>
                          pick(
                            limit === 1
                              ? [p.id]
                              : e.target.checked
                                ? [...selected, p.id]
                                : selected.filter((id) => id !== p.id),
                          )
                        }
                      />
                      {p.name || p.id}
                    </label>
                  ))}
                </div>
              </>
            )}
            {scheduling && props.groupCalls ? (
              <Schedule
                guests={selected}
                retention={props.retention}
                post={props.schedule}
                cancel={() => {
                  schedule(false)
                  choose(false)
                  pick([])
                }}
              />
            ) : (
              <>
                {voice}
                {video}
                {props.groupCalls && (
                  <button type="button" disabled={!selected.length} onClick={() => schedule(true)}>
                    <CalendarClock />
                    Schedule
                  </button>
                )}
              </>
            )}
            {selecting && !scheduling && (
              <button
                type="button"
                onClick={() => {
                  choose(false)
                  pick([])
                }}
              >
                Cancel
              </button>
            )}
          </>
        ))}
      {phase === 'incoming' && invite && (
        <>
          <div className="callInvite" role="status">
            <strong>
              {name(invite.members[0])} is calling · {invite.video ? 'Video' : 'Voice'}
            </strong>
            {invite.members.length > 2 && (
              <div>
                Also invited ·{' '}
                {invite.members
                  .slice(1)
                  .filter((id) => id !== props.me)
                  .map(name)
                  .join(', ')}
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={(e) => {
              if (e.isTrusted) void session.current?.accept(false)
            }}
          >
            <Phone />
            Join audio
          </button>
          {invite.video && (
            <button
              type="button"
              onClick={(e) => {
                if (e.isTrusted) void session.current?.accept(true)
              }}
            >
              <Video />
              Join video
            </button>
          )}
          <button type="button" className="callEnd" onClick={end}>
            <PhoneOff />
            Decline
          </button>
        </>
      )}
      {active && phase !== 'incoming' && (
        <>
          <div className="callStatus" role="status">
            {phase === 'starting'
              ? 'Waiting for permission…'
              : phase === 'live'
                ? 'Connected'
                : 'Calling…'}{' '}
            {source === 'screen' && (
              <b>
                {' '}
                · Sharing{' '}
                {local?.getVideoTracks()[0]?.getSettings?.().displaySurface === 'window'
                  ? 'a window'
                  : 'your screen'}{' '}
                with {remote.map((p) => name(p.id)).join(', ')}
              </b>
            )}
          </div>
          {local && (
            <>
              <div className={'callTiles' + (large ? ' expanded' : '')}>
                <Tile
                  name={source === 'screen' ? 'Your screen' : 'You'}
                  stream={local}
                  local
                  video={!!source}
                  mirror={source === 'camera'}
                />
                {remote.map((p) => (
                  <Tile
                    key={p.id}
                    name={name(p.id)}
                    assistance={interacting && assist?.controlling ? assist : undefined}
                    stream={p.stream}
                    video={p.video}
                    large={large === p.id}
                    toggle={() => expand(large === p.id ? undefined : p.id)}
                  />
                ))}
              </div>
              <button type="button" aria-pressed={muted} onClick={() => session.current?.mute()}>
                {muted ? <MicOff /> : <Mic />}
                {muted ? 'Unmute' : 'Mute'}
              </button>
              <button
                type="button"
                disabled={changing}
                aria-pressed={source === 'camera'}
                onClick={(e) => {
                  if (e.isTrusted) void session.current?.video('camera')
                }}
              >
                {source === 'camera' ? <VideoOff /> : <Video />}
                {source === 'camera' ? 'Stop video' : 'Camera'}
              </button>
              <button
                type="button"
                disabled={changing}
                aria-pressed={source === 'screen'}
                onClick={(e) => {
                  if (e.isTrusted) void session.current?.video('screen')
                }}
              >
                {source === 'screen' ? <ScreenShareOff /> : <ScreenShare />}
                {source === 'screen' ? 'Stop sharing' : 'Share screen'}
              </button>
              {portal && props.canHostControl && remote.length === 1 && source !== 'screen' && (
                <button
                  type="button"
                  disabled={changing}
                  data-portal-share
                  onClick={(e) => {
                    if (e.isTrusted) void session.current?.video('screen', true)
                  }}
                >
                  Share with control option
                </button>
              )}
              {source === 'screen' && (
                <button
                  aria-pressed={!!view.low}
                  onClick={() => void session.current?.quality(!view.low)}
                >
                  {view.low ? 'Data saver on' : 'Data saver'}
                </button>
              )}
              {source === 'screen' && (
                <div
                  role="status"
                  className={assist?.hosting ? 'sharePermissions controllingNow' : 'sharePermissions'}
                >
                  <strong>
                    {assist?.hosting
                      ? name(remote[0].id) +
                        ' · ' +
                        (assist.hosting === 'keyboard'
                          ? 'Mouse + keyboard · 5 min max'
                          : 'Mouse only · 5 min max')
                      : 'View only'}
                  </strong>
                  {props.canHostControl && assist?.ready && !assist.controlling && (
                    <>
                      <button
                        data-grant-access="pointer"
                        data-peer={remote[0].id}
                        disabled={assist.pending || assist.hosting === 'pointer'}
                        onClick={(e) => {
                          if (e.isTrusted) void assist.grant('pointer')
                        }}
                      >
                        Allow mouse
                      </button>
                      <button
                        data-grant-access="keyboard"
                        data-peer={remote[0].id}
                        disabled={assist.pending || assist.hosting === 'keyboard'}
                        onClick={(e) => {
                          if (e.isTrusted) void assist.grant('keyboard')
                        }}
                      >
                        Allow mouse + keyboard
                      </button>
                      {assist.hosting && (
                        <>
                          <button className="callEnd" onClick={() => assist.stop()}>
                            Revoke control
                          </button>
                          <small>
                            Switch to another app to begin. Return here or press{' '}
                            {navigator.platform.startsWith('Mac') ? '⌘⇧Esc' : 'Ctrl+Shift+F11'} to stop
                            control.
                          </small>
                        </>
                      )}
                    </>
                  )}
                </div>
              )}
              {assist?.controlling && (
                <div className="sharePermissions">
                  <strong>
                    {assist.controlling === 'keyboard' ? 'Mouse + keyboard' : 'Mouse only'} ·{' '}
                    {name(remote[0].id)}
                  </strong>
                  <button
                    onClick={(e) => {
                      if (e.isTrusted) {
                        interact(!interacting)
                        expand(remote[0].id)
                      }
                    }}
                  >
                    {interacting ? 'Pause input' : 'Start controlling'}
                  </button>
                  <button onClick={() => expand(large ? undefined : remote[0].id)}>
                    {large ? 'Restore' : 'Enlarge screen'}
                  </button>
                  <button onClick={() => assist.stop()}>Release control</button>
                </div>
              )}
            </>
          )}
          <button type="button" className="callEnd" onClick={end}>
            <PhoneOff />
            {phase === 'live' ? 'Leave' : 'Cancel'}
          </button>
        </>
      )}
    </section>
  )
}

function Tile({
  assistance,
  stream,
  name,
  video,
  local,
  mirror,
  large,
  toggle,
}: {
  assistance?: Assistance
  stream?: MediaStream
  name: string
  video: boolean
  local?: boolean
  mirror?: boolean
  large?: boolean
  toggle?: () => void
}) {
  const ref = useRef<HTMLVideoElement>(null)
  const last = useRef(-Infinity)
  function pointer(
    e: React.PointerEvent<HTMLVideoElement> | React.WheelEvent<HTMLVideoElement>,
    op: 'down' | 'up' | 'move' | 'scroll',
  ) {
    if (!assistance || !video || !e.isTrusted) return
    const el = e.currentTarget
    const pt = position(el.getBoundingClientRect(), el.videoWidth, el.videoHeight, e.clientX, e.clientY)
    if (!pt) {
      if (op === 'up') assistance.stop()
      return
    }
    if (op === 'down' && 'pointerId' in e) {
      if (e.button !== 0) return
      el.focus({ preventScroll: true })
      el.setPointerCapture(e.pointerId)
    }
    if (op === 'move') {
      if (performance.now() - last.current < 16) return
      last.current = performance.now()
    }
    if (op === 'scroll') {
      if ('deltaY' in e) assistance.input({ op, ...pt, key: e.deltaY > 0 ? '-' : '+' })
    } else assistance.input({ op, ...pt })
  }
  const [blocked, block] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (!el || !stream) return
    el.srcObject = stream
    const start = () => {
      void el.play().then(
        () => block(false),
        () => {
          if (el.srcObject === stream) block(true)
        },
      )
    }
    stream.addEventListener('addtrack', start)
    if (stream.getTracks().length) start()
    return () => {
      stream.removeEventListener('addtrack', start)
      el.srcObject = null
    }
  }, [stream])
  return (
    <div className={'callTile' + (large ? ' enlarged' : '')}>
      <video
        tabIndex={assistance && video ? 0 : -1}
        aria-label={assistance ? 'Control shared desktop' : name}
        onPointerDown={(e) => pointer(e, 'down')}
        onPointerUp={(e) => pointer(e, 'up')}
        onPointerMove={(e) => pointer(e, 'move')}
        onPointerCancel={() => assistance?.stop()}
        onWheel={(e) => pointer(e, 'scroll')}
        onKeyDown={(e) => {
          if (!assistance || !video || !e.isTrusted) return
          if (e.key === 'Escape') {
            assistance.stop()
            return
          }
          if (e.metaKey || e.altKey || e.ctrlKey || assistance.controlling !== 'keyboard') return
          const v = inputEvent.safeParse({ op: 'key', key: e.key })
          if (v.success) {
            e.preventDefault()
            e.stopPropagation()
            assistance.input(v.data)
          }
        }}
        autoPlay
        playsInline
        muted={!!local}
        ref={ref}
        style={{ opacity: video ? 1 : 0, transform: mirror ? 'scaleX(-1)' : undefined }}
      />
      {!video && <strong>{Array.from(name)[0]?.toUpperCase()}</strong>}
      <span>
        {name}
        {!stream ? ' · Waiting' : ''}
      </span>
      {blocked && (
        <button
          type="button"
          onClick={() =>
            void ref.current
              ?.play()
              .then(() => block(false))
              .catch(() => {})
          }
        >
          Play
        </button>
      )}
      {toggle && (video || large) && (
        <button
          type="button"
          className="icon"
          aria-label={large ? 'Restore call grid' : 'Enlarge ' + name}
          onClick={toggle}
        >
          <Maximize2 />
        </button>
      )}
    </div>
  )
}
