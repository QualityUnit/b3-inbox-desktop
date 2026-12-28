import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { createHash, randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { z } from 'zod'
import { isSealed, operation, record, storageKey, type Operation, type Key } from '../team/protocol'
import { Conflict, transition, lifetime } from '../team/transition'

const prefix = 'b3-inbox/v1/'
const sha = (text: string) => createHash('sha256').update(text).digest('hex')
const device = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
const stored = record
  .omit({ id: true, revision: true })
  .extend({
    author: device,
    claimDigest: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
  })
  .strict()
const maxBytes = 360000
const bucketName = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/
function destination(url: string) {
  const u = new URL(url)
  const aws = /^([a-z0-9-]+)\.s3\.([a-z]{2}(?:-[a-z]+)+-\d+)\.amazonaws\.com$/.exec(u.hostname)
  const r2 = /^[a-f0-9]{32}\.r2\.cloudflarestorage\.com$/.test(u.hostname)
  const bucket = aws ? aws[1] : u.pathname.slice(1)
  if (
    u.protocol !== 'https:' ||
    url !== u.origin + (aws ? '' : '/' + bucket) ||
    !bucketName.test(bucket) ||
    bucket.includes('..') ||
    (aws && u.port) ||
    (!aws && /(^|\.)amazonaws\.com$/.test(u.hostname)) ||
    (u.hostname.endsWith('.r2.cloudflarestorage.com') && (!r2 || u.port))
  )
    throw Error('Use an HTTPS regional S3 bucket or an approved HTTPS origin with one bucket path.')
  return {
    bucket,
    region: aws ? aws[2] : r2 ? 'auto' : 'us-east-1',
    endpoint: aws ? 'https://s3.' + aws[2] + '.amazonaws.com' : u.origin,
    custom: !aws,
  }
}
export function s3Origin(url: string) {
  destination(url)
  return url
}

// Deliberately do not instantiate the SDK credential chain. No role assumption,
// subprocess, environment credentials, instance metadata or default fallback.
function credentials(profile: string, url: string, custom: boolean) {
  try {
    if (!/^[A-Za-z0-9_.@-]{1,128}$/.test(profile)) throw Error()
    const path = process.env.AWS_SHARED_CREDENTIALS_FILE || join(homedir(), '.aws', 'credentials')
    const text = readFileSync(path, 'utf8')
    const fields = new Map<string, string>()
    let selected = false,
      seen = false
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim()
      if (!line || /^[;#]/.test(line)) continue
      if (line.startsWith('[')) {
        selected = line === '[' + profile + ']'
        if (selected && seen) throw Error()
        seen ||= selected
      } else if (selected) {
        const m =
          /^(aws_access_key_id|aws_secret_access_key|aws_session_token|b3_endpoint)\s*=\s*([!-~]+)$/.exec(
            line,
          )
        if (!m || fields.has(m[1])) throw Error()
        fields.set(m[1], m[2])
      }
    }
    const accessKeyId = fields.get('aws_access_key_id'),
      secretAccessKey = fields.get('aws_secret_access_key'),
      sessionToken = fields.get('aws_session_token')
    if (
      !accessKeyId ||
      !secretAccessKey ||
      ((custom || fields.has('b3_endpoint')) && fields.get('b3_endpoint') !== url)
    )
      throw Error()
    return { accessKeyId, secretAccessKey, sessionToken }
  } catch {
    throw Error('Check the named AWS credentials profile and its b3_endpoint binding.')
  }
}
function code(e: unknown) {
  return (e as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode
}

class Store {
  readonly client: S3Client
  readonly bucket: string
  constructor(url: string, profile: string) {
    const { bucket, region, endpoint, custom } = destination(url)
    this.bucket = bucket
    this.client = new S3Client({
      region,
      endpoint,
      credentials: credentials(profile, url, custom),
      forcePathStyle: custom,
      followRegionRedirects: false,
      useAccelerateEndpoint: false,
      useDualstackEndpoint: false,
      useFipsEndpoint: false,
      maxAttempts: 1,
      requestChecksumCalculation: 'WHEN_REQUIRED',
    })
    // Reject SDK endpoint rewrites before credentials can leave the machine.
    const allowed = new URL(url)
    this.client.middlewareStack.add(
      (next) => async (args) => {
        const req = args.request as { protocol: string; hostname: string; port?: number; path: string }
        if (
          req.protocol !== 'https:' ||
          req.hostname !== allowed.hostname ||
          String(req.port || '') !== allowed.port ||
          !req.path.startsWith((custom ? '/' + bucket : '') + '/' + prefix)
        )
          throw Error('Unexpected S3 destination.')
        return next(args)
      },
      { step: 'finalizeRequest', name: 'b3EndpointGuard', priority: 'high' },
    )
  }
  async get(Key: string) {
    try {
      const result = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key }), {
        abortSignal: AbortSignal.timeout(10000),
      })
      const stream = result.Body
      if (!stream || !('destroy' in stream)) throw Error()
      try {
        if (
          !result.ETag ||
          !/^"[^"\s]{1,256}"$/.test(result.ETag) ||
          !result.ContentLength ||
          result.ContentLength > maxBytes
        )
          throw Error()
        let bytes = 0
        const chunks: Buffer[] = []
        for await (const part of stream) {
          bytes += part.length
          if (bytes > maxBytes) throw Error()
          chunks.push(Buffer.from(part))
        }
        if (bytes !== result.ContentLength) throw Error()
        return { etag: result.ETag, text: Buffer.concat(chunks).toString('utf8') }
      } finally {
        stream.destroy()
      }
    } catch (e) {
      if (code(e) === 404 && (e as Error).name === 'NoSuchKey') return
      throw Error('S3 read failed. Verify the endpoint, credentials, permissions and object size.')
    }
  }
  async put(Key: string, Body: string, etag?: string) {
    if (Buffer.byteLength(Body) > maxBytes) throw Error('S3 record too large.')
    try {
      await this.client.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key,
          Body,
          ContentType: 'application/json',
          ...(etag ? { IfMatch: etag } : { IfNoneMatch: '*' }),
        }),
        { abortSignal: AbortSignal.timeout(10000) },
      )
    } catch (e) {
      if (code(e) === 412) throw new Conflict()
      throw Error('S3 write not confirmed. Check the bucket before retrying.')
    }
  }
  async lookup(key: Key) {
    const { host, department, id, revision } = storageKey(key)
    const path = prefix + 'records/' + sha(JSON.stringify([host, department, id, revision]))
    const data = await this.get(path)
    if (!data) return { path }
    let value: z.infer<typeof stored>
    try {
      value = stored.parse(JSON.parse(data.text))
      if (
        value.state === 'draft'
          ? !isSealed({ op: 'save', key, body: value.body, version: 0 })
          : value.body !== ''
      )
        throw Error()
      if ((value.state === 'sending') !== !!value.claimDigest) throw Error()
    } catch {
      throw Error('Invalid S3 team record.')
    }
    const { claimDigest, ...rest } = value
    const expired =
      !id.startsWith('k.') && rest.state === 'draft' && rest.updated < Date.now() - lifetime
    return { path, etag: data.etag, row: expired ? undefined : { id, revision, ...rest }, claimDigest }
  }
}

export async function s3Call(
  url: string,
  profile: string,
  author: string,
  op: Operation,
): Promise<unknown> {
  const input = operation.parse(op)
  if (!device.safeParse(author).success || !isSealed(input))
    throw Error('S3 requires sealed team records and an enrolled device.')
  const store = new Store(url, profile)
  try {
    if (input.op === 'read') {
      const rows = []
      let bytes = 0
      for (let i = 0; i < input.keys.length; i += 6) {
        const page = await Promise.all(input.keys.slice(i, i + 6).map((k) => store.lookup(k)))
        for (const { row } of page)
          if (row) {
            bytes += Buffer.byteLength(row.body)
            if (bytes > 4000000) throw new RangeError('Batch too large.')
            rows.push(row)
          }
      }
      return rows
    }
    const { path, row, claimDigest, etag } = await store.lookup(input.key)
    const update = 'claim' in input ? { ...input, claim: sha(input.claim) } : input
    const next = transition(author, update, row && { ...row, claim: claimDigest })
    const { id, revision, claim, ...value } = next
    await store.put(
      path,
      JSON.stringify({ ...value, ...(claim ? { claimDigest: sha(claim) } : {}) }),
      etag,
    )
    return next
  } catch (e) {
    if (e instanceof Conflict)
      throw Error('Another agent changed or claimed the draft. Refresh before continuing.')
    throw e
  } finally {
    store.client.destroy()
  }
}

export async function s3Test(url: string, profile: string): Promise<void> {
  const store = new Store(url, profile)
  const key = prefix + 'probes/' + randomUUID()
  const payload = (seq: number) =>
    JSON.stringify({ seq, expiresAt: Math.floor(Date.now() / 1000) + 86400 })
  async function mustReject(text: string, etag?: string) {
    try {
      await store.put(key, text, etag)
    } catch (e) {
      if (e instanceof Conflict) return
      throw e
    }
    throw Error('This bucket ignores conditional writes. Sharing is disabled.')
  }
  try {
    if (await store.get(key)) throw Error('Unexpected S3 probe object.')
    const first = payload(1),
      second = payload(2)
    await store.put(key, first)
    const initial = await store.get(key)
    if (initial?.text !== first) throw Error('S3 probe read failed.')
    await mustReject(payload(3))
    await store.put(key, second, initial.etag)
    await mustReject(payload(4), initial.etag)
    if ((await store.get(key))?.text !== second) throw Error('S3 conditional write probe failed.')
  } finally {
    store.client.destroy()
  }
}
