// Bundle the real host with a simulated Mac, virtual monotonic clock and inert OS sink.
import { buildSync } from 'esbuild'
import { compile } from './numeric-core.mjs'
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import assert from 'node:assert/strict'
const code = buildSync({
  entryPoints: ['src/attended.ts'],
  platform: 'node',
  bundle: true,
  external: ['electron'],
  write: false,
  define: { B3_RUST_REMOTE: 'true', B3_NUMERIC_MODULE: JSON.stringify(compile().toString('base64')) },
}).outputFiles[0].text
const out = { exports: {} },
  seen = []
let clock = 0,
  focused = true,
  allowed = true,
  kill,
  interval,
  confirm = false
const screen = Object.assign(new EventEmitter(), {
  getAllDisplays: () => [{}],
  getPrimaryDisplay: () => ({ id: 42 }),
})
const powerMonitor = new EventEmitter()
const webContents = Object.assign(new EventEmitter(), {
  isDestroyed: () => false,
  isCrashed: () => false,
  ipc: { handle() {} },
})
const win = Object.assign(new EventEmitter(), {
  webContents,
  isDestroyed: () => false,
  isFocused: () => focused,
})
const electron = {
  screen,
  powerMonitor,
  systemPreferences: { isTrustedAccessibilityClient: () => true },
  dialog: { showMessageBox: async () => ({ response: Number(confirm) }) },
  globalShortcut: {
    register: (_, fn) => {
      kill = fn
      return true
    },
    unregister: () => {
      kill = undefined
    },
  },
  nativeImage: { createEmpty() {} },
  Tray: class extends EventEmitter {
    setTitle() {}
    setToolTip() {}
    destroy() {}
  },
}
const require = createRequire(import.meta.url)
runInNewContext(code, {
  module: out,
  __dirname: '/synthetic',
  atob,
  process: { platform: 'darwin', env: {} },
  performance: { now: () => clock },
  setInterval: (fn) => (interval = fn),
  clearInterval: () => {
    interval = undefined
  },
  require: (id) => {
    if (id === 'electron') return electron
    if (id.endsWith('attended.node'))
      return (op) => {
        seen.push(op)
        return true
      }
    if (id.startsWith('node:')) return require(id)
    throw Error('Unexpected dependency ' + id)
  },
})
const host = out.exports.attended(win, () => (allowed ? 'synthetic' : undefined))
const request = { op: 'grant', peer: 'test', access: 'pointer' }
host.source('')
await assert.rejects(host.run(request), /entire display/)
host.source('42')
assert.equal(await host.run(request), undefined)
confirm = true
const pending = host.run(request)
await host.run({ op: 'stop' })
assert.equal(await pending, undefined)
for (const reason of [
  'shortcut',
  'focus',
  'sleep',
  'loss',
  'timeout',
  'policy',
  'display',
  'keyboard',
]) {
  allowed = true
  focused = true
  host.source('42')
  const id = await host.run(request)
  assert.ok(id && kill && interval)
  focused = false
  const press = { op: 'input', id, event: { op: 'down', x: 0.5, y: 0.5 } }
  seen.length = 0
  await host.run(press)
  assert.deepEqual(seen, ['down'])
  switch (reason) {
    case 'shortcut':
      kill()
      break
    case 'focus':
      win.emit('focus')
      break
    case 'sleep':
      powerMonitor.emit('suspend')
      break
    case 'loss':
      clock += 3500
      await host.run({ op: 'pulse', id })
      break
    case 'timeout':
      for (let i = 0; i < 300; i++) {
        clock += 1000
        await host.run({ op: 'pulse', id })
      }
      break
    case 'policy':
      allowed = false
      interval()
      break
    case 'display':
      screen.emit('display-added')
      break
    case 'keyboard':
      await host.run({ op: 'input', id, event: { op: 'key', key: 'a' } })
      break
  }
  await host.run(press)
  assert.deepEqual(seen, ['down', 'release'], reason)
  assert.equal(kill, undefined)
  assert.equal(interval, undefined)
}
win.emit('closed')
console.log(
  'Passed Rust host consent, cancellation, emergency stop, deadlines, lost policy, input release and stale requests',
)
