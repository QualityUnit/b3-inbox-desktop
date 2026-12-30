const { spawn, spawnSync } = require('node:child_process')
const path = require('node:path')
const { existsSync } = require('node:fs')

// A standalone smoke run can start from a clean checkout or an interrupted build.
const desktopTests = ['smoke', 'knowledge-smoke', 'organization-smoke', 'privacy-smoke', 'privacy-native-smoke', 'workspace-native-smoke', 'conversation-smoke', 'large-smoke', 'erase-smoke', 'prompt-tools']
if (desktopTests.some(name => path.resolve(process.argv[2] || '.') === path.join(__dirname, 'tests', name + '.cjs'))) {
  const missing = () => ['main.cjs', 'preload.cjs', 'index.html', 'knowledge/history.cjs']
    .some(file => !existsSync(path.join(__dirname, 'dist', file)))
  if (missing()) {
    console.log('Building missing desktop files before starting Electron…')
    const build = spawnSync('npm run build', { cwd: __dirname, shell: true, stdio: 'inherit' })
    if (build.status !== 0 || missing()) {
      console.error('Desktop build incomplete. Electron was not started.')
      process.exit(1)
    }
  }
}
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
const electron = require('electron')
const binary = process.platform === 'darwin' ? require('./scripts/mac-launcher.cjs')(electron) : electron
// Windows holds profile files until Electron exits. Only clean directories created by this parent.
delete env.INBOX_TEST_PARENT
if (process.platform === 'win32' && [...desktopTests, 'phone-smoke', 'stop-indicator', 'attended-smoke'].some(
  name => path.resolve(process.argv[2] || '.') === path.join(__dirname, 'tests', name + '.cjs')
)) {
  const fs = require('node:fs')
  const root = fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'b3-test-'))
  env.INBOX_TEST_PARENT = root
  process.on('exit', () => fs.rmSync(root, {recursive:true, force:true, maxRetries:8}))
}
const proc = spawn(binary, [process.argv[2] || '.'], { env, stdio: 'inherit' })
proc.on('exit', (code) => (process.exitCode = code ?? 1))
