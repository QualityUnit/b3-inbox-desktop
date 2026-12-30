import { test } from 'node:test'
import assert from 'node:assert/strict'
import { controlHost } from '../src/core/controlHost'
test('control host requires a local session and matching display protocol', () => {
  assert.equal(controlHost('win32'), true)
  assert.equal(controlHost('darwin'), true)
  const local = { XDG_SESSION_TYPE: 'x11', DISPLAY: ':0' }
  assert.equal(controlHost('linux', local), true)
  assert.equal(controlHost('linux',{XDG_SESSION_TYPE:'wayland',WAYLAND_DISPLAY:'wayland-0'}),true)
  for (const env of [
    {},
    { DISPLAY: ':1' },
    { ...local, DISPLAY: 'host:0' },
    { ...local, XDG_SESSION_TYPE: 'wayland' },
    { ...local, WAYLAND_DISPLAY: 'wayland-0' },
    { ...local, SSH_CONNECTION: 'remote' },
  ])
    assert.equal(controlHost('linux', env), false)
})
