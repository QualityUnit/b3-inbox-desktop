import { compile } from './scripts/numeric-core.mjs'
export default {
  base: './',
  define: {
    B3_RUST_REMOTE: JSON.stringify(process.env.B3_RUST_REMOTE === '1'),
    B3_NUMERIC_MODULE: JSON.stringify(
      process.env.B3_RUST_CORE === '1' || process.env.B3_RUST_REMOTE === '1'
        ? compile().toString('base64')
        : '',
    ),
  },
}
