import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { checkExtra, extraGenerators, planExtra } from '../src/agents/extra'
import { extraAgents, binaries, type ExtraAgent } from '../src/agents/catalog'
import { planWithProvider } from '../src/agents/provider'
import type { Settings, Ticket } from '../src/types'
const cli = process.platform === 'win32' ? test.skip : test
async function fixture(t: TestContext, id: ExtraAgent) {
  const root = await mkdtemp(join(tmpdir(), 'b3-test-cli-'))
  const before = process.env
  process.env = {
    ...before,
    HOME: root,
    XDG_CONFIG_HOME: join(root, '.config'),
    XDG_DATA_HOME: join(root, '.local/share'),
    OPENAI_API_KEY: 'fake',
    KIRO_API_KEY: 'fake',
    GEMINI_API_KEY: 'fake',
  }
  t.after(async () => {
    process.env = before
    await rm(root, { recursive: true, force: true })
  })
  const save = async (path: string, data: unknown) => writeFile(join(root, path), JSON.stringify(data))
  for (const name of ['.gemini', '.local/share/opencode', '.config/opencode'])
    await mkdir(join(root, name), { recursive: true })
  await save('.gemini/settings.json', { security: { auth: { selectedType: 'oauth-personal' } } })
  await save('.gemini/oauth_creds.json', { refresh_token: 'fixture' })
  await save('.config/opencode/opencode.json', { model: 'openai/example' })
  await save('.local/share/opencode/auth.json', { openai: { type: 'oauth', access: 'fixture' } })
  const exe = join(root, binaries[id])
  const log = join(root, 'log')
  await writeFile(
    exe,
    `#!/usr/bin/env node
 const fs=require('node:fs'),assert=require('node:assert/strict'),args=process.argv.slice(2)
 const id=${JSON.stringify(id)}
 assert(!process.env.OPENAI_API_KEY&&!process.env.KIRO_API_KEY&&!process.env.GEMINI_API_KEY)
 if(args[0]==='--version'){console.log('kiro-cli 3.11.1');process.exit()}
 if(args[0]==='agent'){const profile=JSON.parse(fs.readFileSync(args.at(-1)));assert.deepEqual(profile.tools,[]);assert.equal(profile.includeMcpJson,false);process.exit()}
 if(args[0]==='whoami'){console.log('{"email":"demo@example.test"}');process.exit()}
 if(args.includes('--help')){console.log('--pure --admin-policy');process.exit()}
 if(id==='kiro'){assert(args.includes('--v3')&&args.includes('--no-interactive'));assert(!args.includes('--trust-all-tools'))}
 if(id==='gemini'){assert(fs.readFileSync(args[1],'utf8').includes('decision = "deny"'));assert(args.includes('--prompt'))}
 if(id==='opencode'){const config=JSON.parse(process.env.OPENCODE_CONFIG_CONTENT);assert.equal(config.permission['*'],'deny');assert.equal(config.share,'disabled');assert(args.includes('--pure'))}
 const input=fs.readFileSync(0,'utf8')
 assert(!args.join(' ').includes('private')&&!input.includes('hidden-address'))
 fs.writeFileSync(${JSON.stringify(log)},JSON.stringify({input,dir:process.cwd()}))
 if(input.includes('malformed')){console.log('PRIVATE ERROR');process.exit()}
 const text=JSON.stringify({body:'draft',group:'test',needsInput:false,reason:'ok'})
 if(id==='kiro')console.log(text)
 if(id==='gemini')console.log(JSON.stringify({response:text,stats:{models:{a:{tokens:{total:42}}}}}))
 if(id==='opencode'){console.log(JSON.stringify({type:'text',part:{text}}));console.log(JSON.stringify({type:'step_finish',part:{reason:'stop',tokens:{total:42}}}))}
 `,
    { mode: 0o700 },
  )
  return { exe, log, save }
}
for (const id of extraAgents) {
  cli(id + ' checks without a prompt, drafts via stdin, validates and cleans up', async (t) => {
    const { exe, log } = await fixture(t, id)
    await checkExtra(id, exe)
    await assert.rejects(stat(log))
    let measured = 0
    const result = await extraGenerators[id](
      exe,
      {
        customer: 'hidden-address',
        subject: 'private',
        messages: [{ role: 'customer', text: 'Question' }],
      } as Ticket,
      [],
      [],
      undefined,
      (n) => (measured = n),
    )
    assert.equal(result.body, 'draft')
    assert.equal(measured, id === 'kiro' ? 0 : 42)
    const { input, dir } = JSON.parse(await readFile(log, 'utf8'))
    assert.match(input, /private/)
    await assert.rejects(stat(dir))
    const settings = { provider: id, [id + 'Path']: exe } as unknown as Settings
    assert.equal((await planWithProvider(settings, 'private', 'test')).body, 'draft')
    await assert.rejects(planExtra(id, exe, 'malformed', 'test'), /invalid or incomplete/)
    await assert.rejects(checkExtra(id, '/tmp/arbitrary'), /trusted/)
  })
}
cli('rejects API-only agents before a prompt can be sent', async (t) => {
  const { exe, log, save } = await fixture(t, 'opencode')
  await save('.local/share/opencode/auth.json', { openai: { type: 'api' } })
  await assert.rejects(planExtra('opencode', exe, 'private', 'test'), /OAuth/)
  await save('.gemini/settings.json', { security: { auth: { selectedType: 'gemini-api-key' } } })
  await assert.rejects(planExtra('gemini', 'gemini', 'private', 'test'), /OAuth/)
  await assert.rejects(stat(log))
})
