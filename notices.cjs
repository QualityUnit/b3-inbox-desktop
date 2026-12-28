const fs = require('node:fs')
const path = require('node:path')
const entries = Object.entries(require('./package-lock.json').packages)
for (const [dir, pkg] of entries) {
  if (!dir || pkg.dev || !fs.existsSync(dir)) continue
  const files = fs
    .readdirSync(dir)
    .filter(
      (name) =>
        /^(licen[cs]e|notice|copying)([.-].*)?$/i.test(name) &&
        fs.statSync(path.join(dir, name)).isFile(),
    )
  const name = dir.split('node_modules/').pop()
  console.log('\n###', name, pkg.version, pkg.license || '')
  if (!files.length && name === 'saxes' && pkg.version === '6.0.0' && pkg.license === 'ISC') {
    // The npm tarball omits https://github.com/lddubeau/saxes/blob/v6.0.0/LICENSE
    console.log(fs.readFileSync('licenses/saxes-6.0.0.txt', 'utf8'))
  } else if (
    !files.length &&
    name.startsWith('@napi-rs/canvas-') &&
    pkg.license === 'MIT' &&
    require('./node_modules/@napi-rs/canvas/package.json').optionalDependencies?.[name] === pkg.version
  ) {
    // The platform binary and JS wrapper are published from the same canvas release.
    console.log(fs.readFileSync('node_modules/@napi-rs/canvas/LICENSE', 'utf8'))
  } else if (!files.length && pkg.license === 'Apache-2.0') {
    console.log(fs.readFileSync('node_modules/@aws-sdk/client-s3/LICENSE', 'utf8'))
  } else {
    if (!files.length) throw Error('Review missing license for ' + name)
    for (const file of files) console.log(fs.readFileSync(path.join(dir, file), 'utf8'))
  }
}
