import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { runInNewContext } from 'node:vm'
import { transformSync } from 'esbuild'
import { createRequire } from 'node:module'

// The Electron package exports a path under Node. Exercise the same CJS bundle
// with stubbed native dialogs and no access to the operating system's devices.
function fixture(displayOnly = false, media?: () => boolean) {
  const dirname = resolve('dist')
  const page = pathToFileURL(join(dirname, 'index.html')).href
  const f = {
    enabled: true,
    focused: true,
    url: page,
    consent: 0,
    prompts: 0,
    pickers: 0,
    selection: false,
  }
  type Request = Parameters<Electron.Session['setPermissionRequestHandler']>[0]
  type Display = Parameters<Electron.Session['setDisplayMediaRequestHandler']>[0]
  let request: NonNullable<Request>, display: NonNullable<Display>, check: () => boolean
  const owner = {
    getURL: () => f.url,
    isDestroyed: () => false,
    mainFrame: {},
    session: {
      setPermissionCheckHandler(cb: typeof check) {
        check = cb
      },
      setPermissionRequestHandler(cb: typeof request) {
        request = cb
      },
      setDisplayMediaRequestHandler(cb: typeof display) {
        display = cb
      },
    },
  } as unknown as Electron.WebContents
  const win = { webContents: owner, isDestroyed: () => false, isFocused: () => f.focused }
  const api = {
    dialog: {
      showMessageBox: async () => {
        f.prompts++
        return { response: f.consent }
      },
    },
    desktopCapturer: { getSources: async () => [{ name: 'Example', id: 'window:1' }] },
    Menu: {
      buildFromTemplate: (template: Electron.MenuItemConstructorOptions[]) => ({
        popup: ({ callback }: { callback: () => void }) => {
          f.pickers++
          if (f.selection) (template[2].click as () => void)()
          callback()
        },
      }),
    },
  }
  const output = {
    exports: {} as {
      installMediaPermissions: (
        window: unknown,
        allowed: () => boolean,
        source?: undefined,
        displayOnly?: boolean,
        media?: () => boolean,
      ) => void
    },
  }
  const require = createRequire(import.meta.url)
  const { code } = transformSync(readFileSync('src/mediaPermissions.ts', 'utf8'), {
    format: 'cjs',
    loader: 'ts',
  })
  runInNewContext(code, {
    module: output,
    __dirname: dirname,
    setImmediate,
    require: (id: string) => (id === 'electron' ? api : require(id)),
  })
  output.exports.installMediaPermissions(win, () => f.enabled, undefined, displayOnly, media)
  return {
    f,
    check: () => check(),
    ask: (
      patch: Partial<Electron.MediaAccessPermissionRequest> = {},
      permission: Parameters<typeof request>[1] = 'media',
      wc = owner,
    ) =>
      new Promise<boolean>((done) =>
        request(wc, permission, done, {
          isMainFrame: true,
          requestingUrl: page,
          mediaTypes: ['audio'],
          ...patch,
        }),
      ),
    share: (patch: Partial<Electron.DisplayMediaRequestHandlerHandlerRequest> = {}) =>
      new Promise<Electron.Streams | null>((done) =>
        display(
          {
            frame: owner.mainFrame,
            userGesture: true,
            videoRequested: true,
            audioRequested: false,
            securityOrigin: 'file://',
            ...patch,
          },
          done,
        ),
      ),
  }
}
test('capture permission is local, foreground, explicit and never persistent', async () => {
  const { f, check, ask } = fixture()
  assert.equal(check(), false)
  assert.equal(await ask({}, 'notifications'), false)
  assert.equal(await ask({ isMainFrame: false }), false)
  assert.equal(await ask({ requestingUrl: 'https://example.test/' }), false)
  assert.equal(await ask({ mediaTypes: [] }), false)
  f.enabled = false
  assert.equal(await ask(), false)
  f.enabled = true
  f.focused = false
  assert.equal(await ask(), false)
  f.focused = true
  assert.equal(f.prompts, 0)
  assert.equal(await ask(), false)
  f.consent = 1
  assert.equal(await ask({ mediaTypes: ['audio', 'video'] }), true)
  assert.equal(check(), false)
  const pending = ask()
  f.enabled = false
  assert.equal(await pending, false)
  assert.equal(f.prompts, 3)
})
test('sharing requires a local user gesture and explicit source choice without system audio', async () => {
  const { f, share } = fixture()
  assert.equal(await share({ frame: null }), null)
  assert.equal(await share({ userGesture: false }), null)
  assert.equal(await share({ audioRequested: true }), null)
  f.enabled = false
  assert.equal(await share(), null)
  f.enabled = true
  assert.equal(f.pickers, 0)
  assert.equal(await share(), null)
  f.selection = true
  const stream = await share()
  assert.equal(stream?.audio, undefined)
  assert.equal((stream?.video as Electron.DesktopCapturerSource).id, 'window:1')
  assert.equal(f.pickers, 2)
})

test('support requires separate foreground consent for each device during sharing', async () => {
  const legacy = fixture(true)
  legacy.f.consent = 1
  assert.equal(await legacy.ask(), false)
  let session = false
  const { f, ask, share, check } = fixture(true, () => session)
  f.enabled = false
  assert.equal(await ask(), false)
  session = true
  assert.equal(await share(), null)
  assert.equal(await ask(), false)
  f.consent = 1
  assert.equal(await ask(), true)
  assert.equal(await ask({ mediaTypes: ['video'] }), true)
  assert.equal(check(), false)
  f.focused = false
  assert.equal(await ask(), false)
  f.focused = true
  const pending = ask()
  session = false
  assert.equal(await pending, false)
  assert.equal(f.prompts, 4)
})
