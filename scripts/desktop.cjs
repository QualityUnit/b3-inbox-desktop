const fs = require('node:fs')
const path = require('node:path')
const { execFileSync: run } = require('node:child_process')
const { inspect, filename } = require('./verify-desktop.cjs')
const { platform, arch } = process
const os = { darwin: 'macos', win32: 'windows', linux: 'linux' }[platform]
if (!os || !['x64', 'arm64'].includes(arch)) throw Error('Unsupported desktop target')
const tag = 'b3-inbox-' + os + '-' + arch
const out = path.resolve('artifacts')
fs.mkdirSync(out, { recursive: true })
if (fs.existsSync(path.join(out, filename + '.sig')))
  throw Error('Move the signed archive and its signature before rebuilding')
const exec = (file, args) => run(file, args, { stdio: 'inherit' })
if (platform === 'darwin') {
  exec('bash', ['package-mac.sh'])
  exec('ditto', ['-c', '-k', '--keepParent', 'dist/b3.inbox.app', path.join(out, tag + '.zip')])
} else {
  const electron = require('electron')
  const folder = path.resolve('dist', tag)
  if (fs.existsSync(folder)) throw Error('Use a clean output directory')
  fs.cpSync(path.dirname(electron), folder, { recursive: true })
  fs.rmSync(path.join(folder, 'resources/default_app.asar'))
  const bin = path.join(folder, platform === 'win32' ? 'b3.inbox.exe' : 'b3-inbox')
  fs.renameSync(path.join(folder, path.basename(electron)), bin)
  if (platform === 'win32') exec(process.execPath, ['scripts/windows-icon.mjs', bin])
  const app = path.join(folder, 'resources/app')
  const native = 'better-sqlite3-multiple-ciphers'
  const copy = (from, to = from) => fs.cpSync(from, path.join(app, to), { recursive: true })
  for (const file of [
    'package.json',
    'dist/index.html',
    'dist/attended.node',
    'dist/assets',
    'dist/knowledge/history.cjs',
    'dist/main.cjs',
    'dist/mail-clients.json',
    'dist/preload.cjs',
  ])
    copy(file)
  if(platform==='linux')copy('dist/wayland.py')
  copy('LICENSE', 'AGPL-3.0.txt')
  for (const file of ['lib', 'LICENSE', 'package.json', 'prebuilds/' + platform + '-' + arch + '.node'])
    copy('node_modules/' + native + '/' + file)
  fs.writeFileSync(
    path.join(app, 'THIRD-PARTY-NOTICES.txt'),
    run(process.execPath, ['notices.cjs'], { maxBuffer: 16000000 }),
  )
  run(
    bin,
    [
      '-e',
      `const DB=require(process.argv[1]);const db=new DB(':memory:');if(db.pragma('cipher=sqlcipher',{simple:true})!=='sqlcipher')throw Error('Cipher unavailable');db.exec('create virtual table probe using fts5(body)');db.close()`,
      path.join(app, 'node_modules', native),
    ],
    { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'inherit' },
  )
  if (process.env.B3_TINYASR === '1') exec(process.execPath, ['scripts/tinyasr-package.mjs', path.dirname(app)])
  inspect(path.resolve('dist'))
  if (platform === 'linux') {
    fs.chmodSync(bin, 0o755)
    exec('tar', ['-czf', path.join(out, tag + '.tar.gz'), '-C', 'dist', tag])
  } else exec('tar.exe', ['-a', '-cf', path.join(out, tag + '.zip'), '-C', 'dist', tag])
}
