import { compile } from './numeric-core.mjs'
import assert from 'node:assert/strict'
import { bundledCore } from '../src/knowledge/numeric.ts'
globalThis.B3_NUMERIC_MODULE = compile().toString('base64')
assert.ok(bundledCore())
assert.deepEqual(WebAssembly.Module.imports(bundledCore()), [])
import { NumericIndex } from '../src/knowledge/numeric.ts'
const a = new NumericIndex(bundledCore())
const b = new NumericIndex(bundledCore())
const query = new Map([['shared', 1]])
a.add(13, query)
b.add(12, new Map([['private', 1]]))
a.finish()
b.finish()
assert.deepEqual(a.nearest(query), [{ id: 13, score: 1 }])
assert.deepEqual(b.nearest(query), [])
assert.deepEqual(a.nearest(new Map()), [])
assert.deepEqual(b.cluster([]), [])
assert.deepEqual(
  b.cluster([
    [0, 0],
    [1, 0],
    [1, 0],
    [0, 1],
  ]),
  [0, 1, 1, 2],
)
assert.throws(() => a.cluster([[1], [1, 2]]), RangeError)
