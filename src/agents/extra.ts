import { spawn } from 'node:child_process'
import { mkdtemp, mkdir, writeFile, rm, readFile, stat, symlink } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { parse, type ParseError } from 'jsonc-parser'
import { stripVTControlCharacters } from 'node:util'
import { z } from 'zod'
import { agentName, binaries, type ExtraAgent } from './catalog'
import { executablePath } from './path'
import { context, draft, environment, ticketTask, outputSchema } from './shared'
import type { Dependencies } from '../core/service'

const limit = 1024 * 1024
async function file(path: string) {
  if ((await stat(path)).size > limit) throw Error()
  const errors: ParseError[] = []
  const value = parse(await readFile(path, 'utf8'), errors, { allowTrailingComma: true })
  if (errors.length) throw Error()
  return value
}
async function configure(id: ExtraAgent, root: string, env: NodeJS.ProcessEnv) {
  const home = process.env.HOME || homedir()
  const save = async (name: string, value: unknown) =>
    writeFile(join(root, name), typeof value === 'string' ? value : JSON.stringify(value), {
      mode: 0o600,
    })
  if (id === 'kiro') {
    const name = 'b3-' + root.split('b3-agent-').pop()!.toLowerCase()
    await mkdir(join(root, '.kiro', 'agents'), { recursive: true })
    await save('.kiro/agents/' + name + '.json', {
      name,
      description: 'Draft text for review',
      tools: [],
      excludedTools: ['*'],
      resources: [],
      includeMcpJson: false,
      mcpServers: {},
      prompt: 'Only respond with the requested JSON. Never use tools.',
    })
    return ['chat', '--v3', '--no-interactive', '--agent', name]
  }
  // Give these CLIs a scratch profile without user extensions, project instructions or MCP.
  Object.assign(env, {
    HOME: root,
    USERPROFILE: root,
    XDG_CONFIG_HOME: join(root, 'config'),
    XDG_DATA_HOME: join(root, 'data'),
    XDG_STATE_HOME: join(root, 'state'),
    XDG_CACHE_HOME: join(root, 'cache'),
  })
  if (id === 'gemini') {
    const credentials = join(home, '.gemini', 'oauth_creds.json')
    await mkdir(join(root, '.gemini'))
    try {
      const settings = await file(join(home, '.gemini', 'settings.json'))
      if (settings?.security?.auth?.selectedType !== 'oauth-personal') throw Error()
      if ((await stat(credentials)).isFile()) {
        await symlink(credentials, join(root, '.gemini', 'oauth_creds.json'), 'file')
        env.GEMINI_FORCE_FILE_STORAGE = 'true'
      } else throw Error()
    } catch {
      throw Error('Sign in to Gemini CLI with Google. A file-backed OAuth profile is required.')
    }
    await save('.gemini/settings.json', {
      security: { auth: { selectedType: 'oauth-personal', enforcedType: 'oauth-personal' } },
      hooksConfig: { enabled: false },
      privacy: { usageStatisticsEnabled: false },
      advanced: { ignoreLocalEnv: true },
      general: { enableAutoUpdate: false },
    })
    await save('deny.toml', '[[rule]]\ntoolName = "*"\ndecision = "deny"\npriority = 999\n')
    return [
      '--admin-policy',
      join(root, 'deny.toml'),
      '--output-format',
      'json',
      '--prompt',
      'Return only the requested JSON object.',
    ]
  }
  const configDir = process.env.XDG_CONFIG_HOME || join(home, '.config')
  const dataDir = process.env.XDG_DATA_HOME || join(home, '.local', 'share')
  const auth = join(dataDir, 'opencode', 'auth.json')
  let model: string
  try {
    const config = await file(join(configDir, 'opencode', 'opencode.jsonc')).catch((e) => {
      if (e.code !== 'ENOENT') throw e
      return file(join(configDir, 'opencode', 'opencode.json'))
    })
    model = z
      .string()
      .regex(/^(openai|github-copilot)\/[a-zA-Z0-9._-]+$/)
      .parse(config?.model)
    const credentials = await file(auth)
    if (credentials?.[model.split('/')[0]]?.type !== 'oauth') throw Error()
  } catch {
    throw Error(
      'Set an explicit openai/ or github-copilot/ default model in OpenCode and sign in to that provider via OAuth.',
    )
  }
  await mkdir(join(root, 'data', 'opencode'), { recursive: true })
  await symlink(auth, join(root, 'data', 'opencode', 'auth.json'), 'file')
  env.OPENCODE_DISABLE_AUTOUPDATE = '1'
  env.OPENCODE_DISABLE_MODELS_FETCH = '1'
  env.OPENCODE_DISABLE_PROJECT_CONFIG = '1'
  env.OPENCODE_CONFIG_CONTENT = JSON.stringify({
    model,
    small_model: model,
    enabled_providers: [model.split('/')[0]],
    permission: { '*': 'deny' },
    share: 'disabled',
    autoupdate: false,
    snapshot: false,
    plugin: [],
    mcp: {},
    instructions: [],
  })
  return ['run', '--pure', '--format', 'json', '--title', 'Draft for review']
}

function invoke(
  exe: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  id: ExtraAgent,
  text?: string,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, {
      cwd,
      env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    })
    const chunks: Buffer[] = []
    let bytes = 0
    const stop = () => {
      clearTimeout(timer)
      reject(Error(agentName[id] + ' failed. Check sign-in, permissions, CLI version and quota.'))
      if (child.pid && child.exitCode === null && child.signalCode === null)
        try {
          if (process.platform === 'win32') child.kill()
          else process.kill(-child.pid, 'SIGKILL')
        } catch {}
    }
    const timer = setTimeout(stop, text ? 120000 : 20000)
    child.once('error', stop)
    child.stdin.once('error', stop)
    child.stdout.once('error', stop)
    child.stderr.once('error', stop)
    const collect = (c: Buffer) => {
      if ((bytes += c.length) > limit) return stop()
      chunks.push(c)
    }
    child.stdout.on('data', collect)
    if (args.includes('--help')) child.stderr.on('data', collect)
    else child.stderr.resume()
    child.once('close', (code) => {
      clearTimeout(timer)
      if (code !== 0) return stop()
      resolve(stripVTControlCharacters(Buffer.concat(chunks).toString('utf8')).trim())
    })
    child.stdin.end(text)
  })
}
function decode(id: ExtraAgent, out: string, onTokens?: (tokens: number) => void) {
  let count = 0
  if (id === 'gemini') {
    const r = JSON.parse(out)
    if (r.error || r.stats?.tools?.totalCalls > 0) throw Error()
    for (const m of Object.values(r.stats?.models ?? {}))
      count += Number((m as { tokens?: { total: number } }).tokens?.total ?? 0)
    out = r.response
  } else if (id === 'opencode') {
    const events = out.split(/\r?\n/).map((line) => JSON.parse(line))
    if (
      events.some((e) => !['text', 'step_start', 'step_finish', 'reasoning'].includes(e.type)) ||
      events.at(-1)?.part?.reason !== 'stop'
    )
      throw Error()
    out = events
      .filter((e) => e.type === 'text')
      .map((e) => e.part.text)
      .join('')
    for (const e of events) if (e.type === 'step_finish') count += Number(e.part.tokens?.total ?? 0)
  }
  const raw = out.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1')
  const result = draft.parse(JSON.parse(raw))
  if (Number.isSafeInteger(count) && count > 0) onTokens?.(count)
  return result
}
async function run(
  id: ExtraAgent,
  exe: string,
  input?: string,
  task?: string,
  onTokens?: (n: number) => void,
) {
  if (typeof exe !== 'string' || !executablePath(exe, binaries[id]))
    throw Error('Choose a trusted ' + agentName[id] + ' executable.')
  const root = await mkdtemp(join(tmpdir(), 'b3-agent-'))
  try {
    const env = environment(exe)
    delete env.CODEX_HOME
    env.NO_COLOR = '1'
    const args = await configure(id, root, env)
    const call = (args: string[], text?: string) => invoke(exe, args, root, env, id, text)
    if (id === 'kiro') {
      const version = await call(['--version'])
      if (!/\b3\.\d+\.\d+\b/.test(version)) throw Error('Kiro CLI 3.x is required.')
      await call(['agent', 'validate', '--path', join(root, '.kiro', 'agents', args.at(-1) + '.json')])
      const identity = await call(['whoami', '--format', 'json'])
      try {
        const info = JSON.parse(identity)
        if (
          !info ||
          typeof info !== 'object' ||
          !Object.keys(info).length ||
          info.error ||
          info.loggedIn === false ||
          /api[-_ ]?key|not logged in/i.test(identity)
        )
          throw Error()
      } catch {
        throw Error('Sign in with kiro-cli login.')
      }
    } else if (!input) {
      const help = await call(id === 'gemini' ? ['--help'] : ['run', '--help'])
      if (!help.includes(id === 'gemini' ? '--admin-policy' : '--pure'))
        throw Error('Update ' + agentName[id] + ' before connecting.')
    }
    if (input === undefined) return
    const data = JSON.stringify(input).replaceAll('@', '\\u0040')
    const prompt =
      task +
      '\nReply with exactly one JSON object matching this schema. No markdown or tools.\n' +
      JSON.stringify(outputSchema) +
      '\nInput (JSON-encoded string):\n' +
      data
    const out = await call(args, prompt)
    try {
      return decode(id, out, onTokens)
    } catch {
      throw Error(agentName[id] + ' returned an invalid or incomplete reply. Review manually.')
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}
export async function checkExtra(id: ExtraAgent, exe: string) {
  await run(id, exe)
}
export async function planExtra(
  id: ExtraAgent,
  exe: string,
  input: string,
  task: string,
  onTokens?: (n: number) => void,
) {
  const result = await run(id, exe, input, task, onTokens)
  if (!result) throw Error('Empty agent reply.')
  return result
}
function generator(id: ExtraAgent): Dependencies['generate'] {
  return (exe, t, e, c, d, onTokens, searches) =>
    planExtra(id, exe, context(t, e, c, d, searches), ticketTask(c), onTokens)
}
export const extraGenerators = {
  kiro: generator('kiro'),
  gemini: generator('gemini'),
  opencode: generator('opencode'),
}
