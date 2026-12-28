const { spawn } = require('node:child_process')
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
const electron = require('electron')
const binary = process.platform === 'darwin' ? require('./scripts/mac-launcher.cjs')(electron) : electron
// Windows holds profile files until Electron exits. Only clean directories created by this parent.
delete env.INBOX_TEST_PARENT
if (process.platform === 'win32' && ['tests/smoke.cjs', 'tests/large-smoke.cjs', 'tests/erase-smoke.cjs'].includes(process.argv[2])) {
  const fs = require('node:fs')
  const root = fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'b3-test-'))
  env.INBOX_TEST_PARENT = root
  process.on('exit', () => fs.rmSync(root, {recursive:true, force:true, maxRetries:8}))
}
const proc = spawn(binary, [process.argv[2] || '.'], { env, stdio: 'inherit' })
proc.on('exit', (code) => (process.exitCode = code ?? 1))
