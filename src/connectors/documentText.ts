import { fromBufferPromise } from 'yauzl'
import { SaxesParser } from 'saxes'

export const maxText = 1_000_000
export const maxDownload = 8_000_000
export async function bounded(response: Response, limit: number) {
  if (!response.body || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel()
    throw Error('Document unavailable or too large.')
  }
  const reader = response.body.getReader()
  const parts: Buffer[] = []
  let length = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return Buffer.concat(parts, length)
      length += value.length
      if (length > limit) throw Error('Document too large.')
      parts.push(Buffer.from(value))
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
}

// Never write an archive entry to disk, resolve a relationship or read embedded objects.
export async function wordText(data: Buffer) {
  if (data.length > maxDownload) throw Error('Word document too large.')
  const zip = await fromBufferPromise(data, { strictFileNames: true, validateEntrySizes: true })
  try {
    if (zip.entryCount > 2048) throw Error('Too many entries.')
    let text: string | undefined
    for await (const entry of zip.eachEntry()) {
      if (entry.fileName !== 'word/document.xml') continue
      if (text !== undefined || entry.isEncrypted() || entry.uncompressedSize > maxDownload)
        throw Error('Unsupported Word document.')
      const stream = await zip.openReadStreamPromise(entry)
      const parser = new SaxesParser({ xmlns: true })
      const ns = new Set([
        'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
        'http://purl.oclc.org/ooxml/wordprocessingml/main',
      ])
      let capture = false,
        skip = 0,
        depth = 0,
        bytes = 0,
        result = ''
      parser.on('doctype', () => {
        throw Error('Document types disabled.')
      })
      parser.on('opentag', (tag) => {
        if (++depth > 128) throw Error('Excessive nesting.')
        if (skip) {
          skip++
          return
        }
        if (!ns.has(tag.uri)) return
        if (['del', 'moveFrom', 'txbxContent'].includes(tag.local)) skip = 1
        else if (tag.local === 't') capture = true
        else if (tag.local === 'br') result += '\n'
        else if (tag.local === 'tab') result += '\t'
      })
      parser.on('text', (part) => {
        if (capture && !skip) result += part
        if (result.length > maxText) throw Error('Text too large.')
      })
      parser.on('closetag', (tag) => {
        depth--
        if (skip) {
          skip--
          return
        }
        if (!ns.has(tag.uri)) return
        if (tag.local === 't') capture = false
        if (tag.local === 'p') result += '\n'
      })
      const decoder = new TextDecoder('utf-8', { fatal: true })
      for await (const chunk of stream) {
        bytes += chunk.length
        if (bytes > maxDownload) throw Error('Word document too large.')
        parser.write(decoder.decode(chunk, { stream: true }))
      }
      parser.write(decoder.decode()).close()
      text = result.trim()
    }
    if (!text || Buffer.byteLength(text) > maxText) throw Error('No supported Word text.')
    return text
  } finally {
    zip.close()
  }
}
