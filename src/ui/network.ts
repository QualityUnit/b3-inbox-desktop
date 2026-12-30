// Keep identifiers, candidates, and media in the renderer. Pass just scalar
// measurements from this video sender to its isolated Rust controller.
function valid(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n >= 0
}

export function videoSample(report: RTCStatsReport) {
  let available: number | undefined, rtt: number | undefined, loss: number | undefined
  report.forEach((s) => {
    if (s.type === 'transport') {
      const pair = report.get(s.selectedCandidatePairId)
      if (pair?.type !== 'candidate-pair' || pair.state !== 'succeeded') return
      if (valid(pair.availableOutgoingBitrate))
        available = Math.floor(Math.min(1e7, pair.availableOutgoingBitrate) / 1000)
      if (valid(pair.currentRoundTripTime))
        rtt = Math.round(Math.min(10, pair.currentRoundTripTime) * 1000)
    }
    if (s.type === 'remote-inbound-rtp' && s.kind === 'video') {
      if (valid(s.fractionLost) && s.fractionLost <= 1)
        loss = Math.max(loss ?? 0, Math.round(s.fractionLost * 1000))
      if (valid(s.roundTripTime))
        rtt = Math.max(rtt ?? 0, Math.round(Math.min(10, s.roundTripTime) * 1000))
    }
  })
  if (available === undefined && rtt === undefined && loss === undefined) return
  return { available: available ?? 0xffffffff, rtt: rtt ?? 0, loss: loss ?? 0 }
}

export function monitorScreen(
  sender: RTCRtpSender,
  maxBitrate: number,
  maxFps: number,
  signal: AbortSignal,
  apply: (bitrate: number, fps: number) => Promise<void>,
  worker: Worker,
) {
  const track = sender.track
  let timer: ReturnType<typeof setTimeout> | undefined
  let closed = false
  let previous = { bitrate: maxBitrate, fps: maxFps }
  function stop() {
    if (closed) return
    closed = true
    clearTimeout(timer)
    signal.removeEventListener('abort', stop)
    worker.terminate()
  }
  const validTrack = () =>
    !closed &&
    !signal.aborted &&
    track?.kind === 'video' &&
    track.readyState === 'live' &&
    sender.track === track
  if (!validTrack()) return stop()
  signal.addEventListener('abort', stop, { once: true })
  const schedule = () => {
    if (validTrack()) timer = setTimeout(sample, 2000)
    else stop()
  }
  async function sample() {
    if (!validTrack()) return stop()
    try {
      const fields = videoSample(await sender.getStats())
      if (!validTrack()) return stop()
      if (!fields) return schedule()
      worker.postMessage({ cap: Math.floor(maxBitrate / 1000), ...fields })
    } catch {
      stop()
    }
  }
  worker.onerror = stop
  worker.onmessageerror = stop
  worker.onmessage = async ({ data }) => {
    if (!validTrack() || data === 'unavailable') return stop()
    if (data === 'ready') return schedule()
    const { bitrate, fps } = data ?? {}
    if (
      !Number.isInteger(bitrate) ||
      bitrate < 1000 ||
      bitrate > maxBitrate ||
      !Number.isInteger(fps) ||
      fps < 1 ||
      fps > maxFps
    )
      return stop()
    if (bitrate !== previous.bitrate || fps !== previous.fps) {
      try {
        await apply(bitrate, fps)
      } catch {
        return stop()
      }
      previous = { bitrate, fps }
    }
    schedule()
  }
}
