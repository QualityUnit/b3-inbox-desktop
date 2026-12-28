import { prepareOverlap } from './overlap'
import { clusters } from './topics'
import { ordered, project } from './map'
import { corpusKey, reuse, type Blocks } from './vectors'

self.onmessage = async ({ data }) => {
  const prepared = data.report ? prepareOverlap(data.report) : undefined
  const map = !!prepared || data.mapMode
  const items = map ? ordered(prepared?.docs ?? data.items) : ordered(data.items)
  const finish = (blocks: Blocks, key?: string, publish = false) => {
    const calculate = reuse(blocks)
    const result = map ? project(items, calculate) : clusters(items, calculate)
    if (key && publish && Object.keys(blocks).length) self.postMessage({ op: 'store', key, blocks })
    self.postMessage({
      op: 'done',
      result: prepared ? prepared.finish(result as ReturnType<typeof project>) : result,
    })
  }
  if (!data.share || !items.length || !crypto.subtle) return finish({})
  const key = await corpusKey(items, map ? 'map' : 'topics')
  self.onmessage = ({ data: reply }) => finish(reply.blocks || {}, key, reply.publish)
  self.postMessage({ op: 'lookup', key })
}
