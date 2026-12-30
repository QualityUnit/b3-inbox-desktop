// Verification only. No signing material belongs in the build checkout.
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { createHash, createPublicKey, verify } = require('node:crypto')
const { execFileSync } = require('node:child_process')
const pkg = require('../package.json')
const target = { darwin: 'macos', win32: 'windows', linux: 'linux' }[process.platform]
if (!target || !['x64', 'arm64'].includes(process.arch)) throw Error('Unsupported target')
const tag = 'b3-inbox-' + target + '-' + process.arch
const filename = tag + (target === 'linux' ? '.tar.gz' : '.zip')

function regular(file, size) {
  const stat = fs.lstatSync(file)
  if (!stat.isFile() || !stat.size || (size && stat.size !== size))
    throw Error('Invalid release file: ' + path.basename(file))
}

async function manifest(archive) {
  if (path.basename(archive) !== filename) throw Error('Expected ' + filename)
  regular(archive)
  const hash = createHash('sha256')
  for await (const chunk of fs.createReadStream(archive)) hash.update(chunk)
  return JSON.stringify({ file: filename, version: pkg.version, sha256: hash.digest('hex') }) + '\n'
}

function authenticate(data, signature, key) {
  if (!key) throw Error('Set B3_RELEASE_PUBLIC_KEY from an independent trusted source')
  const publicKey = createPublicKey({ key: Buffer.from(key, 'base64'), format: 'der', type: 'spki' })
  if (
    publicKey.asymmetricKeyType !== 'ed25519' ||
    !verify(null, Buffer.from(data), publicKey, signature)
  )
    throw Error('Release signature rejected')
}

function inspect(root) {
  const mac = target === 'macos'
  const bundle = path.join(root, mac ? 'b3.inbox.app' : tag)
  const app = path.join(bundle, mac ? 'Contents/Resources/app' : 'resources/app')
  const info = JSON.parse(fs.readFileSync(path.join(app, 'package.json'), 'utf8'))
  if (info.name !== pkg.name || info.version !== pkg.version || info.main !== pkg.main)
    throw Error('Wrong desktop identity or version')
  const dist = path.join(app, 'dist')
  const expected = ['mail-clients.json', 'main.cjs', 'preload.cjs', 'knowledge/history.cjs', 'index.html']
  if(target==='linux')expected.push('wayland.py')
  expected.push('attended.node')
  for (const name of expected) regular(path.join(dist, name))
  require('./mail-clients.cjs').verifyManifest(path.join(dist, 'mail-clients.json'))
  for (const name of fs.readdirSync(dist, { recursive: true })) {
    const file = path.join(dist, name)
    const stat = fs.lstatSync(file)
    const relative = name.split(path.sep).join('/')
    if (stat.isDirectory() && ['knowledge', 'assets'].includes(relative)) continue
    if (
      !stat.isFile() ||
      !(expected.includes(relative) || relative === 'assets/speech.html' ||
        /^assets\/pdf\.worker\.min-[\w-]+\.mjs$/.test(relative) ||
        /^assets\/[^/]+\.(js|css|png|svg|webp|woff2?)$/.test(relative))
    )
      throw Error('Unexpected packaged file: ' + relative)
  }
  regular(
    path.join(
      app,
      'node_modules/better-sqlite3-multiple-ciphers/prebuilds',
      process.platform + '-' + process.arch + '.node',
    ),
  )
  regular(
    path.join(
      bundle,
      mac ? 'Contents/MacOS/Electron' : target === 'windows' ? 'b3.inbox.exe' : 'b3-inbox',
    ),
  )
  return bundle
}

function publisher(bundle) {
  const run = (binary, args) => execFileSync(binary, args, { stdio: 'inherit' })
  if (target === 'macos') {
    const team = process.env.B3_APPLE_TEAM_ID
    if (!/^[A-Z0-9]{10}$/.test(team || '')) throw Error('Expected trusted B3_APPLE_TEAM_ID')
    const requirement =
      'anchor apple generic and identifier "com.qualityunit.agentinbox" and certificate leaf[subject.OU] = "' +
      team +
      '"'
    run('/usr/bin/codesign', ['--verify', '--strict', '--deep', bundle])
    run('/usr/bin/codesign', ['--verify', '-R=' + requirement, bundle])
    run('/usr/sbin/spctl', ['--assess', '--type', 'execute', bundle])
    run('/usr/bin/xcrun', ['stapler', 'validate', bundle])
  }
  if (target === 'windows') {
    if (!/^[a-f0-9]{64}$/i.test(process.env.B3_WINDOWS_SIGNER_SHA256 || ''))
      throw Error('Expected trusted B3_WINDOWS_SIGNER_SHA256')
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `
      $ErrorActionPreference = 'Stop'
      $sig = Get-AuthenticodeSignature -LiteralPath $env:B3_RELEASE_EXE
      if ($sig.Status -ne 'Valid' -or !$sig.TimeStamperCertificate) { throw 'Expected valid timestamped Authenticode signature' }
      $hash = [Security.Cryptography.SHA256]::Create().ComputeHash($sig.SignerCertificate.RawData)
      if ([BitConverter]::ToString($hash).Replace('-', '') -ne $env:B3_WINDOWS_SIGNER_SHA256) { throw 'Unexpected publisher' }
    `,
      ],
      { stdio: 'inherit', env: { ...process.env, B3_RELEASE_EXE: path.join(bundle, 'b3.inbox.exe') } },
    )
  }
}

async function check(archive) {
  if (path.basename(archive) !== filename) throw Error('Expected ' + filename)
  regular(archive)
  regular(archive + '.sig', 64)
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'b3-verify-'))
  try {
    const copy = path.join(temp, filename)
    fs.copyFileSync(archive, copy, fs.constants.COPYFILE_EXCL)
    const data = await manifest(copy)
    authenticate(data, fs.readFileSync(archive + '.sig'), process.env.B3_RELEASE_PUBLIC_KEY)
    // Only expand an authenticated archive in an empty private directory.
    const dest = path.join(temp, 'payload')
    fs.mkdirSync(dest)
    if (target === 'macos') execFileSync('/usr/bin/ditto', ['-x', '-k', copy, dest])
    else execFileSync(target === 'windows' ? 'tar.exe' : 'tar', ['-xf', copy, '-C', dest])
    publisher(inspect(dest))
    process.stdout.write(data)
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
}

module.exports = { manifest, authenticate, inspect, filename, tag }
if (require.main === module) {
  const archive = path.resolve('artifacts', filename)
  if (process.argv.length !== 2) throw Error('Verification accepts no options')
  void check(archive).catch((error) => {
    console.error('Desktop release verification failed.', error.message)
    process.exitCode = 1
  })
}
