// The Dock reads the bundle name before Electron starts running our JavaScript.
// Keep the vendor runtime untouched and retain its default_app.asar for local entry points.
const { execFileSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

module.exports = function macLauncher(electron) {
  const source = path.resolve(path.dirname(electron), '../..')
  const icon = path.resolve(__dirname, '../branding/b3-inbox.icns')
  const hash = createHash('sha256')
    .update(fs.readFileSync(__filename))
    .update(fs.readFileSync(icon))
    .update(require('electron/package.json').version)
    .update(process.arch)
    .digest('hex')
    .slice(0, 16)
  const cache = path.resolve(__dirname, '../node_modules/.cache/b3-inbox', hash)
  const target = path.join(cache, 'b3.inbox.app')
  const binary = path.join(target, 'Contents/MacOS/Electron')
  if (fs.existsSync(binary)) return binary
  fs.mkdirSync(cache, { recursive: true })
  const temp = fs.mkdtempSync(path.join(cache, 'build-'))
  try {
    const bundle = path.join(temp, 'b3.inbox.app')
    execFileSync('/usr/bin/ditto', [source, bundle])
    const plist = path.join(bundle, 'Contents/Info.plist')
    for (const [key, value] of Object.entries({
      CFBundleName: 'b3.inbox',
      CFBundleDisplayName: 'b3.inbox',
      CFBundleIdentifier: 'com.qualityunit.agentinbox.dev',
    }))
      execFileSync('/usr/bin/plutil', ['-replace', key, '-string', value, plist])
    fs.copyFileSync(icon, path.join(bundle, 'Contents/Resources/electron.icns'))
    execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', bundle])
    execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle])
    try {
      fs.renameSync(bundle, target)
    } catch (error) {
      // Another launch can finish staging the same version first.
      if (!fs.existsSync(binary)) throw error
    }
    return binary
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
}
