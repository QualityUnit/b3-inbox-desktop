import { execFileSync } from 'node:child_process'
import { gunzipSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import {
  existsSync,
  readFileSync,
  readdirSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
  copyFileSync,
} from 'node:fs'
import { join, dirname, relative, sep } from 'node:path'
import { homedir } from 'node:os'
import { hash, models, plain, regularFile, revision, root, worker } from './tinyasr-files.mjs'

const stage = mkdtempSync(join(root, '.stage-'))
const vendor = join(root, 'vendor', 'tinyasr')
const vendorHash = '7b2f64521f765d551ab2abc6807a7c4d11bd215419bdbd68dae5c478f81fe4c9'
const runtime = join(root, 'runtime')
const cargoHome = join(
  process.env.CARGO_HOME || join(homedir(), '.cargo'),
  'bin',
  process.platform === 'win32' ? 'cargo.exe' : 'cargo',
)
const cargo = existsSync(cargoHome) ? cargoHome : 'cargo'
function verifySource(dir) {
  plain(dir, true)
  const files = []
  function visit(base) {
    for (const entry of readdirSync(base, { withFileTypes: true })) {
      const path = join(base, entry.name)
      if (entry.isDirectory()) visit(path)
      else files.push(relative(dir, plain(path)).split(sep).join('/'))
    }
  }
  visit(dir)
  const h = createHash('sha256')
  for (const name of files.sort()) {
    h.update(name)
      .update('\0')
      .update(
        createHash('sha256')
          .update(readFileSync(join(dir, name)))
          .digest(),
      )
  }
  if (h.digest('hex') !== vendorHash) throw Error('TinyASR source verification failed.')
}
function prepareSource() {
  if (!existsSync(vendor)) {
    const dir = join(stage, 'checkout')
    mkdirSync(dir)
    const git = (...args) =>
      execFileSync('git', ['-c', 'core.autocrlf=false', ...args], { cwd: dir, stdio: 'inherit' })
    git('init', '--quiet')
    git('remote', 'add', 'origin', 'https://github.com/dkaraush/tinyasr.git')
    git('config', 'remote.origin.promisor', 'true')
    git('fetch', '--quiet', '--filter=blob:none', '--depth=1', 'origin', revision)
    git('checkout', revision, '--', 'Cargo.toml', 'LICENSE', 'src')
    rmSync(join(dir, '.git'), { recursive: true })
    verifySource(dir)
    mkdirSync(dirname(vendor), { recursive: true })
    renameSync(dir, vendor)
  }
  verifySource(vendor)
}
async function stageModel(spec) {
  const output = join(stage, 'models', spec.name)
  const prev = join(runtime, 'models', spec.name)
  if (existsSync(prev) && hash(regularFile(prev)) === spec.sha256) {
    copyFileSync(prev, output)
    return
  }
  const file = spec.name + '.gz'
  let compressed
  if (process.env.B3_TINYASR_CACHE) compressed = regularFile(join(process.env.B3_TINYASR_CACHE, file))
  else {
    console.log('Downloading ' + file)
    const res = await fetch(
      'https://raw.githubusercontent.com/dkaraush/tinyasr/' + revision + '/models/' + file,
      { redirect: 'error', signal: AbortSignal.timeout(240000) },
    )
    if (!res.ok) throw Error('Download failed for ' + file)
    const chunks = []
    let size = 0
    for await (const data of res.body) {
      size += data.byteLength
      if (size > 40000000) throw Error('Model download exceeds size limit')
      chunks.push(data)
    }
    compressed = Buffer.concat(chunks)
  }
  if (hash(compressed) !== spec.gzipSha256) throw Error('Download verification failed for ' + file)
  const bytes = gunzipSync(compressed, { maxOutputLength: spec.bytes })
  if (bytes.length !== spec.bytes || hash(bytes) !== spec.sha256)
    throw Error('Content verification failed for ' + file)
  writeFileSync(output, bytes)
}
function notices() {
  const meta = JSON.parse(
    execFileSync(cargo, ['metadata', '--locked', '--offline', '--format-version=1'], { cwd: root }),
  )
  const lines = [
    'TinyASR and recognition models',
    'https://github.com/dkaraush/tinyasr/tree/' + revision,
    readFileSync(join(vendor, 'LICENSE'), 'utf8'),
    'Training data attribution: YODAS v3 (ESPnet), CC BY 3.0',
    'https://huggingface.co/datasets/espnet/yodas3',
    'Silero VAD https://github.com/snakers4/silero-vad',
    readFileSync(join(root, 'LICENSE-SILERO'), 'utf8'),
  ]
  for (const pkg of meta.packages) {
    if (!pkg.source) continue
    lines.push(pkg.name + ' ' + pkg.version + ' (' + pkg.license + ')')
    const dir = dirname(pkg.manifest_path)
    for (const f of readdirSync(dir).filter((n) => /^(LICENSE|COPYING|NOTICE)([-.].*)?$/i.test(n)))
      lines.push(readFileSync(join(dir, f), 'utf8'))
  }
  return lines.join('\n\n')
}
try {
  prepareSource()
  execFileSync(cargo, ['fetch', '--locked'], { cwd: root, stdio: 'inherit' })
  for (const cmd of ['test', 'build'])
    execFileSync(cargo, [cmd, '--locked', '--offline', '--release'], { cwd: root, stdio: 'inherit' })
  mkdirSync(join(stage, 'models'))
  mkdirSync(join(stage, 'bin'))
  for (const spec of Object.values(models)) await stageModel(spec)
  const bin = join(root, 'target', 'release', worker)
  const credits = notices()
  copyFileSync(bin, join(stage, 'bin', worker))
  writeFileSync(join(stage, 'NOTICES.txt'), credits)
  writeFileSync(
    join(stage, 'manifest.json'),
    JSON.stringify({
      platform: process.platform,
      arch: process.arch,
      worker: hash(regularFile(bin)),
      revision,
      notices: hash(credits),
    }),
  )
  if (existsSync(runtime)) {
    plain(runtime, true)
    const previous = stage + '-previous'
    renameSync(runtime, previous)
    try {
      renameSync(stage, runtime)
    } catch (e) {
      renameSync(previous, runtime)
      throw e
    }
    rmSync(previous, { recursive: true })
  } else renameSync(stage, runtime)
  console.log('Offline dictation is ready for English and Slovak.')
} finally {
  rmSync(stage, { recursive: true, force: true })
}
