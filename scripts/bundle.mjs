import { build } from 'esbuild'
import { compile } from './numeric-core.mjs'
const remote = process.env.B3_RUST_REMOTE === '1'
const rust = remote || process.env.B3_RUST_CORE === '1'
await build({
  entryPoints: ['src/main.ts', 'src/preload.ts', 'src/knowledge/history.ts'],
  outbase: 'src',
  alias: { 'jsonc-parser': 'jsonc-parser/lib/esm/main.js' },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  external: ['electron', 'better-sqlite3-multiple-ciphers'],
  outExtension: { '.js': '.cjs' },
  outdir: 'dist',
  logLevel: 'info',
  define: {
    B3_RUST_REMOTE: JSON.stringify(remote),
    B3_NUMERIC_MODULE: JSON.stringify(rust ? compile().toString('base64') : ''),
  },
})
