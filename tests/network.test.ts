import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Assistance, stopTuning, tune } from '../src/ui/assistance'
import { videoSample } from '../src/ui/network'

function stats() {
  return new Map<string, unknown>([
    ['transport', { type: 'transport', selectedCandidatePairId: 'connected' }],
    [
      'connected',
      {
        type: 'candidate-pair',
        state: 'succeeded',
        currentRoundTripTime: 0.31,
        availableOutgoingBitrate: 250000,
        ip: 'private',
      },
    ],
    ['other', { type: 'candidate-pair', state: 'succeeded', availableOutgoingBitrate: 56000000 }],
    ['video', { type: 'remote-inbound-rtp', kind: 'video', roundTripTime: 0.15, fractionLost: 0.043 }],
    ['audio', { type: 'remote-inbound-rtp', kind: 'audio', roundTripTime: 0.9, fractionLost: 0.99 }],
  ]) as RTCStatsReport
}
test('screen telemetry excludes candidates, unused pairs and audio', () => {
  assert.deepEqual(videoSample(stats()), { available: 250, rtt: 310, loss: 43 })
  assert.equal(videoSample(new Map() as RTCStatsReport), undefined)
})
function sender(kind = 'video') {
  const updates: RTCRtpSendParameters[] = []
  const target = {
    track: { kind, readyState: 'live' },
    getParameters: () => ({ encodings: [{}] }),
    setParameters: async (p: RTCRtpSendParameters) => {
      updates.push(p)
    },
    getStats: async () => stats(),
  } as unknown as RTCRtpSender
  return { updates, target }
}
test('monitor stops on mode change, never touches audio and caps screen video per peer', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { target, updates } = sender()
  const messages: unknown[] = []
  let terminated = 0
  const worker = {
    terminate() {
      terminated++
    },
    postMessage: (v: unknown) => messages.push(v),
  } as unknown as Worker
  const reply = (data: unknown) => worker.onmessage!.call(worker, { data } as MessageEvent)
  await tune(target, true, true, 3, () => worker)
  reply('ready')
  t.mock.timers.tick(2000)
  await Promise.resolve()
  assert.deepEqual(messages, [{ cap: 100, available: 250, rtt: 310, loss: 43 }])
  await reply({ bitrate: 52000, fps: 2 })
  assert.deepEqual(updates.at(-1)?.encodings[0], { maxBitrate: 52000, maxFramerate: 2 })
  await tune(target, false, false, 1, () => worker)
  assert.equal(terminated, 1)
  await reply({ bitrate: 32000, fps: 2 })
  assert.deepEqual(updates.at(-1)?.encodings[0], { maxBitrate: 800000, maxFramerate: 24 })
  t.mock.timers.tick(10000)
  assert.equal(messages.length, 1)
  stopTuning(target)
  const audio = sender('audio')
  await tune(audio.target, true, false, 1, () => worker)
  assert.equal(audio.updates.length, 0)
})
test('over-budget suggestions and stale replies cannot raise the data saver ceiling', async () => {
  const { target, updates } = sender()
  let terminated = 0
  const worker = {
    terminate() {
      terminated++
    },
  } as unknown as Worker
  await tune(target, true, true, 1, () => worker)
  worker.onmessage!.call(worker, { data: { bitrate: 420000, fps: 5 } } as MessageEvent)
  assert.equal(terminated, 1)
  assert.equal(updates.length, 1)
  stopTuning(target)
})
test('stop invalidates a pending native permission prompt even if approval arrives later', async () => {
  const requests: string[] = []
  const sent: string[] = []
  let approve!: (lease: string) => void
  const channel = {
    readyState: 'open',
    bufferedAmount: 0,
    send: (m: string) => sent.push(m),
    close() {},
  } as unknown as RTCDataChannel
  const handler = new Assistance(
    channel,
    'peer',
    () => true,
    () => {},
    async (msg: any) => {
      requests.push(msg.op)
      if (msg.op === 'grant')
        return new Promise<string>((resolve) => {
          approve = resolve
        })
    },
  )
  const pending = handler.grant('keyboard')
  handler.stop()
  approve('stale-lease')
  await pending
  assert.deepEqual(requests, ['grant', 'stop'])
  assert.equal(handler.pending, false)
  assert.equal(handler.hosting, undefined)
  assert.deepEqual(sent, [])
  handler.close()
})
