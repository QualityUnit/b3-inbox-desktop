import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { type BrowserWindow } from 'electron'
import { waylandHost } from './core/controlHost'
import type { NativeInput } from './core/assistance'

export function wayland(
  win: BrowserWindow,
  enabled: () => boolean,
  reset: () => void,
  selected?: () => void,
) {
  const wc = win.webContents
  let active: ReturnType<typeof launch> | undefined
  function close() {
    const prev = active
    active = undefined
    if (prev) {
      reset()
      prev.close()
    }
  }
  function launch() {
    const id = randomUUID()
    const child = spawn('/usr/bin/python3', ['-I', '-B', join(__dirname, 'wayland.py')], {
      stdio: ['pipe', 'pipe', 'ignore'],
    })
    const lost = () => {
      if (active?.id === id) close()
    }
    let keyboard = false,
      first = true,
      buf = Buffer.alloc(0),
      last = 0,
      read = Date.now(),
      seq = 0
    let frame: Buffer | undefined
    const timer = setInterval(() => {
      if (Date.now() - read > 5000 || (last && Date.now() - last > 5000) || !enabled()) lost()
    }, 500)
    child.on('exit', lost)
    child.on('error', lost)
    child.stdin.on('error', lost)
    child.stdout.on('data', (chunk: Buffer) => {
      if (active?.id !== id) return
      buf = Buffer.concat([buf, chunk])
      if (first) {
        first = false
        if (buf[0] !== 75 && buf[0] !== 80) return lost()
        keyboard = buf[0] === 75
        buf = buf.subarray(1)
      }
      while (buf.length >= 4) {
        const n = buf.readUInt32BE()
        if (!n || n > 2097152) return lost()
        if (buf.length < 4 + n) return
        if (!seq) selected?.()
        frame = buf.subarray(4, n + 4)
        buf = buf.subarray(n + 4)
        last = Date.now()
        seq++
      }
    })
    const write: NativeInput = (op, x, y, key) => {
      if (
        active?.id !== id ||
        !last ||
        Date.now() - last > 2000 ||
        Date.now() - read > 2000 ||
        !child.stdin.writable ||
        (op === 'grant' && key === 'keyboard' && !keyboard)
      )
        return false
      if (!child.stdin.write(JSON.stringify([op, x, y, key]) + '\n')) {
        lost()
        return false
      }
      return true
    }
    return {
      id,
      write,
      valid: () => !!last && Date.now() - last < 2000 && Date.now() - read < 2000,
      pull: (previous: number) => {
        read = Date.now()
        return { seq, keyboard, frame: previous === seq ? undefined : frame }
      },
      close: () => {
        clearInterval(timer)
        child.stdin.end()
        child.kill()
        const kill = setTimeout(() => child.kill('SIGKILL'), 1500)
        kill.unref()
        child.once('exit', () => clearTimeout(kill))
      },
    }
  }
  const route = 'b3:wayland'
  wc.ipc.handle(route, (e, op, id, seq) => {
    if (e.sender !== wc || e.senderFrame !== wc.mainFrame || !waylandHost()) return
    if (op === 'available') return true
    if (op === 'start') {
      if (active || !enabled() || !win.isFocused()) return
      reset()
      active = launch()
      return active.id
    }
    if (!active || active.id !== id) return
    if (op === 'close') close()
    else if (op === 'read' && Number.isSafeInteger(seq) && enabled()) return active.pull(seq)
  })
  wc.on('did-start-navigation', close)
  wc.on('render-process-gone', close)
  win.once('closed', close)
  return {
    close,
    valid: () => !!active?.valid(),
    write: ((...args) => active?.write(...args) ?? false) as NativeInput,
  }
}
