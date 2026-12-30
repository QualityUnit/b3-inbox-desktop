const { execFileSync } = require('node:child_process')
const { dirname, resolve, join } = require('node:path')
const { homedir, tmpdir } = require('node:os')
const { existsSync, mkdtempSync, rmSync, copyFileSync } = require('node:fs')
const mac = process.platform === 'darwin'
const windows = process.platform === 'win32'
const rustc = join(
  process.env.CARGO_HOME || join(homedir(), '.cargo'),
  'bin',
  windows ? 'rustc.exe' : 'rustc',
)
const compiler = existsSync(rustc) ? rustc : 'rustc'
function build(output, rust, fixture = false) {
  const temp = mkdtempSync(join(tmpdir(), 'b3-input-'))
  try {
    const headers = mac
      ? resolve(dirname(process.execPath), '../include/node')
      : require('node-api-headers').include_dir
    const source = fixture ? 'tests/input-fixture.cc' : mac ? 'native/attended.mm' : 'native/attended.cc'
    const args = ['-std=c++17', '-O2', '-I' + headers, source, '-o', output]
    if (rust) {
      const object = join(temp, 'input.o')
      execFileSync(
        compiler,
        [
          '--edition',
          '2024',
          '--crate-type=lib',
          '--emit=obj',
          '-C',
          'panic=abort',
          '-C',
          'opt-level=3',
          '-C',
          'relocation-model=pic',
          'native/input/lib.rs',
          '-o',
          object,
        ],
        { stdio: 'inherit' },
      )
      args.push('-DB3_RUST_INPUT', object)
    }
    if (mac) {
      args.push(
        '-arch',
        process.arch === 'arm64' ? 'arm64' : 'x86_64',
        '-bundle',
        '-undefined',
        'dynamic_lookup',
      )
      if (!fixture) args.push('-fobjc-arc', '-framework', 'AppKit', '-framework', 'ApplicationServices')
    } else {
      args.push('-shared')
      if (windows) args.push('-static', '-luser32')
      else {
        args.push('-fPIC')
        if (!fixture) args.push('-lX11', '-lXtst', '-lXss')
      }
    }
    execFileSync(mac ? '/usr/bin/clang++' : process.env.CXX || 'g++', args, { stdio: 'inherit' })
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}
module.exports = { build, compiler }
if (require.main === module) {
  if (mac || windows || process.platform === 'linux')
    build('dist/attended.node', process.env.B3_RUST_INPUT === '1' || process.env.B3_RUST_REMOTE === '1')
  if (process.platform === 'linux') copyFileSync('native/wayland.py', 'dist/wayland.py')
}
