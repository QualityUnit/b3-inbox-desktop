import { test } from 'node:test'
import assert from 'node:assert/strict'
import { preferEfficientVideo } from '../src/ui/videoCodec'
test('video hints preserve fallback codecs and leave audio untouched', async (t) => {
  const prev = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  const orig = Object.getOwnPropertyDescriptor(globalThis, 'RTCRtpReceiver')
  t.after(() => {
    for (const [k, d] of [
      ['navigator', prev],
      ['RTCRtpReceiver', orig],
    ] as const)
      if (d) Object.defineProperty(globalThis, k, d)
      else Reflect.deleteProperty(globalThis, k)
  })
  const codecs = ['video/VP8', 'video/rtx', 'video/H264'].map((mimeType) => ({ mimeType }))
  Object.defineProperty(globalThis, 'RTCRtpReceiver', {
    configurable: true,
    value: { getCapabilities: () => ({ codecs }) },
  })
  let failed = false
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      mediaCapabilities: {
        encodingInfo: async ({ video }: { video: { contentType: string } }) => {
          if (failed) throw Error('unavailable')
          return { supported: true, smooth: true, powerEfficient: video.contentType === 'video/H264' }
        },
      },
    },
  })
  const seen: unknown[] = []
  const pc = {
    getTransceivers: () => [
      { receiver: { track: { kind: 'audio' } }, setCodecPreferences: () => seen.push('audio') },
      { receiver: { track: { kind: 'video' } }, setCodecPreferences: (c: unknown) => seen.push(c) },
    ],
  } as unknown as RTCPeerConnection
  await preferEfficientVideo(pc)
  assert.deepEqual(seen, [[codecs[2], codecs[0], codecs[1]]])
  failed = true
  await preferEfficientVideo(pc)
  assert.equal(seen.length, 1)
})
