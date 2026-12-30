// Exercise the real N-API boundary with a synthetic sink. Never load a real OS input adapter.
const { execFileSync } = require('node:child_process')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const assert = require('node:assert/strict')
const { build, compiler } = require('../scripts/attended.cjs')
const dir = mkdtempSync(join(tmpdir(), 'b3-test-attended-'))
function exercise(input) {
  const key = (value, code) => input('key', 1, code / 65535, value)
  for (const [i, name] of [
    'Enter',
    'Backspace',
    'Tab',
    'ArrowLeft',
    'ArrowRight',
    'ArrowDown',
    'ArrowUp',
    'Delete',
  ].entries())
    assert.equal(key(name, i + 1), true, name)
  for (let i = 0; i < 65536; i++) {
    const allowed = i >= 32 && !(i >= 127 && i < 160) && !(i >= 0xd800 && i <= 0xdfff)
    assert.equal(key(String.fromCharCode(i), i), allowed, 'character ' + i)
  }
  for (const [i, op] of ['move', 'drag', 'down', 'up', 'release'].entries()) {
    assert.equal(input(op, (i + 1) / 7, 0, ''), true, op)
    assert.equal(input(op, (i + 1) / 7, 0, 'X'), false)
    assert.equal(input(op + '\0x', (i + 1) / 7, 0, ''), false)
  }
  for (const sign of ['+', '-'])
    assert.equal(input('scroll', 6 / 7, sign.charCodeAt(0) / 65535, sign), true)
  for (const invalid of ['+x', '-\0', '++', '+\0x', ''])
    assert.equal(input('scroll', 6 / 7, 43 / 65535, invalid), false)
  for (const invalid of ['Enter\0', 'Enter\0Extra', 'Enter'.repeat(20), 'Escape', 'F11', '🙂', 'Ctrl+A'])
    assert.equal(key(invalid, 1), false)
  for (const n of [undefined, null, Infinity, -Infinity, NaN, 1.001, -0.01, '1', {}]) {
    assert.equal(input('key', n, 1 / 65535, 'Enter'), false)
    assert.equal(input('move', 1 / 7, n, ''), false)
  }
  assert.equal(input('move', 1 / 7, 0, '', false), false)
  assert.equal(input('move', 1 / 7, 0), false)
}
if (process.argv[2] === '--fixture') {
  assert.match(process.argv[3], /fixture-(rust|cpp)\.node$/)
  try {
    exercise(require(process.argv[3]))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
} else {
  try {
    const binary = join(dir, process.platform === 'win32' ? 'unit.exe' : 'unit')
    execFileSync(compiler, ['--edition', '2024', '--test', 'native/input/lib.rs', '-o', binary], {
      stdio: 'inherit',
    })
    execFileSync(binary, [], { stdio: 'inherit' })
    for (const rust of [false, true]) {
      const target = join(dir, rust ? 'fixture-rust.node' : 'fixture-cpp.node')
      build(target, rust, true)
      execFileSync(process.execPath, [__filename, '--fixture', target], { stdio: 'inherit' })
    }
    console.log(
      'Passed Rust and C++ synthetic attended-input translation, bounds, exact strings and all UTF-16 code units',
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
