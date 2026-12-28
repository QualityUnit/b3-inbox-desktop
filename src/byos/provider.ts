import { z } from 'zod'
import type { Operation } from '../team/protocol'
import { githubCall, githubTest, githubOrigin } from './github'
import { s3Call, s3Origin, s3Test } from './s3'
import { meshCall, meshStatus } from '../mesh'
import { peerCall } from '../peer/client'
import type { Options } from '../team/trust'

export const storageOptions = z
  .object({
    mode: z.enum(['peer', 'cloud', 'node', 'mesh', 'github', 's3']),
    pin: z.string().optional(),
    github: z
      .object({ url: z.string().max(512), token: z.string().min(20).max(4096) })
      .strict()
      .optional(),
  })
  .strict()

export interface Store {
  call: (input: Operation) => Promise<unknown>
  test?: () => Promise<void>
  status?: () => string
}
export function provider(
  options: Options,
  url: string,
  token: string,
  author: string,
): Store | undefined {
  switch (options.mode) {
    case 'github':
      if (githubOrigin(url) !== url) throw Error('Use a canonical private repository URL.')
      return { test: () => githubTest(url, token), call: (op) => githubCall(url, token, author, op) }
    case 's3':
      if (s3Origin(url) !== url) throw Error('Use the canonical bucket URL.')
      return { test: () => s3Test(url, token), call: (op) => s3Call(url, token, author, op) }
    case 'mesh':
      if (!/^https:\/\/[a-z0-9][a-z0-9-]{0,62}\.mesh\.invalid$/.test(url))
        throw Error('Enter the group URL from your private peer configuration.')
      return { call: (op) => meshCall(url, author, op), status: () => meshStatus(url) }
    case 'peer':
    case 'node':
      return { call: (op) => peerCall(url, options.pin || '', token, op) }
    case 'cloud':
      return undefined
    default:
      throw Error('Reconnect to an approved storage provider.')
  }
}
