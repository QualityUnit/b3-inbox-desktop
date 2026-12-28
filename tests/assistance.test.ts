import { test } from 'node:test'
import assert from 'node:assert/strict'
import { InputGate } from '../src/core/assistance'
import { position, tune, Assistance } from '../src/ui/assistance'
test('pointer-only grants cannot type or inject other input, release drag on revoke', () => {
  const seen: string[] = []
  const gate = new InputGate('pointer', (op) => {
    seen.push(op)
    return true
  })
  const pt = { x: 0.2, y: 0.8 }
  for (const event of [
    { op: 'key', key: 'A' },
    { op: 'move', x: 2, y: 0.5 },
    { op: 'up', ...pt },
    { op: 'down', ...pt, command: 'test' },
    { op: 'file' },
  ])
    assert.equal(gate.apply(event, 1), false)
  assert.ok(gate.apply({ op: 'down', ...pt }, 1))
  assert.ok(gate.apply({ op: 'move', ...pt }, 2))
  gate.close()
  assert.equal(gate.apply({ op: 'move', ...pt }, 3), false)
  assert.deepEqual(seen, ['down', 'drag', 'release'])
})
test('keyboard uses single characters and named keys, bounded input rate', () => {
  const gate = new InputGate('keyboard', () => true)
  assert.ok(gate.apply({ op: 'key', key: 'á' }, 0))
  for (const key of ['Meta', 'Control', 'Alt', 'Escape', 'F12', 'a string', '\u0000'])
    assert.ok(!gate.apply({ op: 'key', key }, 0))
  for (let i = 0; i < 120; i++) gate.apply({ op: 'key', key: 'Enter' }, 0)
  assert.ok(!gate.apply({ op: 'key', key: 'Enter' }, 1))
  assert.ok(gate.apply({ op: 'key', key: 'Enter' }, 1100))
})
test('letterboxing does not redirect clicks, data saver divides the video budget', async () => {
  const box = { width: 400, height: 400, left: 10, top: 10 }
  assert.equal(position(box, 1920, 1080, 35, 20), undefined)
  assert.deepEqual(position(box, 1920, 1080, 210, 210), { x: 0.5, y: 0.5 })
  const params = { encodings: [{}] }
  await tune(
    { getParameters: () => params, setParameters: async () => {} } as unknown as RTCRtpSender,
    true,
    true,
    3,
  )
  assert.deepEqual(params.encodings[0], { maxBitrate: 100000, maxFramerate: 5 })
})
test('input needs approved local grant, current channel capability and live share', async () => {
  const sent: any[] = [],
    request: any[] = []
  const channel = {
    readyState: 'open',
    bufferedAmount: 0,
    send: (s: string) => sent.push(JSON.parse(s)),
    close() {},
  }
  let share = false
  const handler = new Assistance(
    channel as unknown as RTCDataChannel,
    'bob',
    () => share,
    () => {},
    async (m: any) => {
      request.push(m)
      return 'private'
    },
  )
  const receive = (m: any) => (channel as any).onmessage({ data: JSON.stringify(m) })
  await handler.grant('pointer')
  assert.equal(request.length, 0)
  share = true
  await handler.grant('pointer')
  const { token, seq } = sent[0]
  assert.ok(!JSON.stringify(sent).includes('private'))
  const packet = { type: 'input', token, seq, event: { op: 'move', x: 0, y: 0 } }
  receive(packet)
  receive({ type: 'ack', token, seq })
  receive({ ...packet, token: crypto.randomUUID() })
  receive(packet)
  handler.stop()
  receive(packet)
  await handler.grant('keyboard')
  receive(packet)
  handler.close()
  assert.deepEqual(
    request.map((i) => i.op),
    ['grant', 'pulse', 'input', 'stop', 'grant', 'stop'],
  )
})
