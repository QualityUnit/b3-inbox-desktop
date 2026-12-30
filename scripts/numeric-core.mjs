import { homedir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
export function compile() {
  const cwd = fileURLToPath(new URL('../native/core/', import.meta.url))
  const tool = join(homedir(), '.cargo', 'bin', process.platform === 'win32' ? 'cargo.exe' : 'cargo')
  execFileSync(
    existsSync(tool) ? tool : 'cargo',
    [
      'build',
      '--release',
      '--offline',
      '--locked',
      '--target',
      'wasm32-unknown-unknown',
      '--target-dir',
      'target',
    ],
    { cwd, stdio: 'inherit' },
  )
  return readFileSync(cwd + 'target/wasm32-unknown-unknown/release/b3_core.wasm')
}
