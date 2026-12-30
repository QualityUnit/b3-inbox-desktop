interface Portal {
  available(): Promise<boolean>
  start(): Promise<string | undefined>
  read(
    id: string,
    seq: number,
  ): Promise<{ seq: number; keyboard: boolean; frame?: Uint8Array<ArrayBuffer> } | undefined>
  close(id: string): Promise<void>
}
declare global {
  interface Window {
    desktopPortal?: Portal
  }
}
export async function portalShare(signal: AbortSignal) {
  const api = window.desktopPortal!
  const id = await api.start()
  if (!id) throw Error('Wayland portal unavailable')
  let seq = 0,
    closed = false,
    timer = 0
  const canvas = document.createElement('canvas'),
    ctx = canvas.getContext('2d', { alpha: false })!
  let track: MediaStreamTrack | undefined
  const close = () => {
    if (closed) return
    closed = true
    signal.removeEventListener('abort', close)
    clearTimeout(timer)
    void api.close(id).catch(() => {})
    if (track) {
      stop!()
      track.dispatchEvent(new Event('ended'))
    }
  }
  let stop: (() => void) | undefined
  signal.addEventListener('abort', close, { once: true })
  const next = async () => {
    const result = await api.read(id, seq)
    if (!result || signal.aborted || closed) throw Error('Portal closed')
    if (!result.frame) return false
    const bitmap = await createImageBitmap(new Blob([result.frame], { type: 'image/jpeg' }))
    try {
      if (closed || bitmap.width > 1920 || bitmap.height > 1080) throw Error('Capture unavailable')
      if (!seq) {
        canvas.width = bitmap.width
        canvas.height = bitmap.height
      }
      if (canvas.width !== bitmap.width || canvas.height !== bitmap.height)
        throw Error('Display changed')
      ctx.drawImage(bitmap, 0, 0)
      seq = result.seq
      return true
    } finally {
      bitmap.close()
    }
  }
  try {
    const until = Date.now() + 90000
    while (!(await next())) {
      if (Date.now() > until) throw Error('Selection timed out')
      await new Promise((resolve) => setTimeout(resolve, 80))
    }
    const stream = canvas.captureStream(12)
    track = stream.getVideoTracks()[0]
    stop = track.stop.bind(track)
    track.stop = () => {
      track!.onended = null
      close()
    }
    const tick = () => {
      if (!closed) timer = window.setTimeout(() => void next().then(tick, close), 60)
    }
    tick()
    return stream
  } catch (e) {
    close()
    throw e
  }
}
