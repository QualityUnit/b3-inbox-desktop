import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { strict as assert } from 'node:assert'
const app = JSON.parse(readFileSync(new URL('../mobile/app.json', import.meta.url))).expo
const [platform, artifact] = process.argv.slice(2)
assert(artifact, 'Expected android <apk> or ios <unpacked .app>')
const path = resolve(artifact)
function run(program, ...args) {
  return execFileSync(program, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}
if (platform === 'android') {
  const tools = process.env.ANDROID_BUILD_TOOLS
  assert(tools, 'Set ANDROID_BUILD_TOOLS to the trusted Android SDK build-tools directory')
  const signer = run(join(tools, 'apksigner'), 'verify', '--print-certs', path)
  assert(!/certificate DN:.*Android Debug/i.test(signer), 'Debug certificate is not a release identity')
  const fingerprints = [
    ...signer.matchAll(/^Signer #\d+ certificate SHA-256 digest: ([0-9a-f]{64})$/gim),
  ]
  const expected = process.env.B3_ANDROID_CERT_SHA256?.toLowerCase()
  assert(
    expected && /^[0-9a-f]{64}$/.test(expected),
    'Set B3_ANDROID_CERT_SHA256 independently of the APK',
  )
  assert.deepEqual(
    fingerprints.map((m) => m[1].toLowerCase()),
    [expected],
    'Unexpected Android signer',
  )
  const info = run(join(tools, 'aapt2'), 'dump', 'badging', path)
  assert(
    info.startsWith("package: name='" + app.android.package + "' ") &&
      info.split('\n')[0].includes("versionName='" + app.version + "'"),
    'Unexpected Android package or version',
  )
  assert(!info.includes('application-debuggable'), 'Debugging must be disabled')
} else if (platform === 'ios') {
  const team = process.env.B3_IOS_TEAM_ID
  assert(team && /^[A-Z0-9]{10}$/.test(team), 'Set B3_IOS_TEAM_ID independently of the app')
  const id = app.ios.bundleIdentifier
  const requirement =
    'anchor apple generic and certificate leaf[subject.OU] = "' +
    team +
    '" and certificate leaf[subject.CN] = "Apple Distribution:"* and identifier "' +
    id +
    '"'
  run('/usr/bin/codesign', '--verify', '--strict', '--deep', '-R=' + requirement, path)
  const plist = join(path, 'Info.plist')
  const read = (key) => run('/usr/bin/plutil', '-extract', key, 'raw', '-o', '-', plist)
  assert.equal(read('CFBundleIdentifier'), id)
  assert.equal(read('CFBundleShortVersionString'), app.version)
  assert.equal(read('DTPlatformName'), 'iphoneos')
  const entitlements = run('/usr/bin/codesign', '-d', '--entitlements', ':-', path)
  const data = JSON.parse(
    execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '-'], {
      input: entitlements,
      encoding: 'utf8',
    }),
  )
  assert.equal(data['com.apple.developer.team-identifier'], team)
  assert.equal(data['application-identifier'], team + '.' + id)
  assert(!data['get-task-allow'], 'Development entitlement is not permitted')
} else throw Error('Expected android or ios')
console.log('Verified mobile signer, package identity and version for ' + platform)
