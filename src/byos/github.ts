import { decodeProtectedHeader } from 'jose'
import { z } from 'zod'
import { isSealed, operation, type Operation, type Key, type RecordData } from '../team/protocol'

export function githubOrigin(value: string) {
  const match =
    /^https:\/\/github\.com\/([a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?)\/([a-z0-9_.-]{1,100})$/i.exec(value)
  if (!match || /^\.{1,2}$|\.git$/i.test(match[2]))
    throw Error('Use https://github.com/owner/repo without credentials or a path suffix.')
  return 'https://github.com/' + match[1] + '/' + match[2]
}

const repo = z.object({
  private: z.literal(true),
  visibility: z.literal('private'),
  full_name: z.string(),
  archived: z.boolean(),
  disabled: z.boolean(),
})
const stored = z.strictObject({ body: z.string().max(340000), updated: z.number().int().positive() })
const pathFor = (key: Key) => '.b3/knowledge/' + key.id + '/' + key.revision + '.json'
const handle = /^[A-Za-z0-9_-]{43}$/

// Validate the transport representation before committing. Channel verifies
// signatures and context against the pinned policy before revealing plaintext.
function asRecord(key: Key, value: z.infer<typeof stored>): RecordData {
  try {
    if (!isSealed({ op: 'save', key, version: 0, body: value.body })) throw Error()
    const [, , head, payload, signature] = value.body.split('.')
    const outer = decodeProtectedHeader(head + '.' + payload + '.' + signature)
    const encrypted = Buffer.from(payload, 'base64url').toString('utf8')
    const inner = decodeProtectedHeader(encrypted)
    if (
      outer.typ !== 'inbox-signature-v1' ||
      outer.alg !== 'EdDSA' ||
      !outer.kid ||
      !handle.test(outer.kid) ||
      inner.typ !== 'inbox-payload-v1' ||
      inner.alg !== 'dir' ||
      inner.enc !== 'A256GCM' ||
      !inner.kid ||
      !handle.test(inner.kid) ||
      !/^[\w-]+\.\.[\w-]{16}\.[\w-]+\.[\w-]{22}$/.test(encrypted) ||
      signature.length !== 86
    )
      throw Error()
    return {
      id: key.id,
      revision: key.revision,
      author: outer.kid,
      version: 1,
      state: 'draft',
      ...value,
    }
  } catch {
    throw Error('Invalid encrypted GitHub guidance.')
  }
}

async function repository(url: string, token: string) {
  const name = githubOrigin(url).slice('https://github.com/'.length)
  if (!/^(?:github_pat_|ghs_|ghu_)[a-zA-Z0-9_]{1,4096}$/.test(token))
    throw Error('Use a fine-grained GitHub token or GitHub App user or installation token.')
  const request = async (path: string, body?: object) => {
    const response = await fetch('https://api.github.com/repos/' + name + path, {
      headers: {
        Authorization: 'Bearer ' + token,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'X-GitHub-Api-Version': '2026-03-10',
        'User-Agent': 'b3-inbox',
      },
      redirect: 'error',
      signal: AbortSignal.timeout(20000),
      cache: 'no-store',
      ...(body ? { method: 'PUT', body: JSON.stringify(body) } : {}),
    }).catch(() => {
      throw Error('GitHub request failed. Check the repository before retrying.')
    })
    if (response.status === 404 && path.startsWith('/contents/') && !body) return null
    if (body && [409, 422].includes(response.status))
      throw Error(
        'GitHub rejected the creation. Check for an existing guidance package or branch restrictions.',
      )
    if (response.status !== (body ? 201 : 200))
      throw Error('GitHub returned HTTP ' + response.status + '. Check repository access.')
    try {
      return (await response.json()) as unknown
    } catch {
      throw Error('Invalid GitHub response.')
    }
  }
  const status = repo.safeParse(await request(''))
  if (
    !status.success ||
    status.data.full_name.toLowerCase() !== name.toLowerCase() ||
    status.data.archived ||
    status.data.disabled
  )
    throw Error('Choose an active private GitHub repository.')
  return request
}

export async function githubTest(url: string, token: string): Promise<void> {
  const request = await repository(url, token)
  const branches = await request('/branches?per_page=1')
  if (!Array.isArray(branches) || !branches.length)
    throw Error('Initialize the private GitHub repository with a default branch.')
}

export async function githubCall(
  url: string,
  token: string,
  author: string,
  op: Operation,
): Promise<unknown> {
  const parsed = operation.safeParse(op)
  if (!parsed.success) throw Error('Invalid guidance operation.')
  const input = parsed.data
  if ((input.op !== 'save' && input.op !== 'read') || !isSealed(input) || !handle.test(author))
    throw Error('GitHub stores only encrypted guidance.')
  const keys = input.op === 'save' ? [input.key] : input.keys
  if (!keys.every((k) => k.id.startsWith('k.'))) throw Error('GitHub stores only encrypted guidance.')
  if (input.op === 'save') {
    const value = { body: input.body, updated: Date.now() }
    const result = asRecord(input.key, value)
    if (result.author !== author) throw Error('Guidance signer does not match the device.')
    const request = await repository(url, token)
    const path = pathFor(input.key)
    // GitHub's Contents API requires a blob SHA to replace an existing file.
    // Never supply one, including after a conflict or ambiguous response.
    const created = await request('/contents/' + path, {
      message: 'Publish encrypted guidance',
      content: Buffer.from(JSON.stringify(value)).toString('base64'),
    })
    if (
      !z
        .object({ content: z.object({ path: z.literal(path), type: z.literal('file') }) })
        .safeParse(created).success
    )
      throw Error('GitHub did not confirm the new guidance file. Check the repository.')
    return result
  }
  const request = await repository(url, token)
  const records: RecordData[] = []
  for (const key of keys) {
    const path = pathFor(key)
    const raw = await request('/contents/' + path)
    if (raw === null) continue
    try {
      const file = z
        .object({
          path: z.literal(path),
          type: z.literal('file'),
          encoding: z.literal('base64'),
          content: z.string().max(500000),
        })
        .parse(raw)
      const data = stored.parse(JSON.parse(Buffer.from(file.content, 'base64').toString('utf8')))
      records.push(asRecord(key, data))
    } catch {
      throw Error('Invalid encrypted GitHub guidance.')
    }
  }
  return records
}
