import { reviseGuide } from '../src/agents/knowledge'
import type { Settings } from '../src/types'
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { generate, checkClaude } from '../src/agents/claude'
import type { Ticket } from '../src/types'

const ticket: Ticket = {
  source: 'demo',
  id: 'sensitive-id',
  customer: 'sensitive-name',
  updatedAt: '',
  revision: '1',
  department: 'Support',
  subject: 'Help',
  messages: [{ role: 'customer', text: 'Sensitive question' }],
}
const draft = { body: 'Hello', group: 'Greeting', needsInput: false, reason: 'Evidence' }
const cliTest = process.platform === 'win32' ? test.skip : test
async function fake(t: TestContext, mode: string) {
  const dir = await mkdtemp(join(tmpdir(), 'claude-fixture-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'claude')
  await writeFile(
    path,
    `#!/usr/bin/env node
const assert=require('node:assert/strict')
const fs=require('node:fs')
const args=process.argv.slice(2)
const option=key=>args[args.indexOf(key)+1]
const mode=${JSON.stringify(mode)}
const print=data=>console.log(JSON.stringify(data))
const auth=args.includes('auth')
fs.appendFileSync(__filename+'.calls',auth?'auth':'turn')
for(const arg of ['--safe-mode','--restricted','--strict-mcp-config']) assert.ok(args.includes(arg))
assert.deepEqual(JSON.parse(option('--settings')),{disableAllHooks:true,forceLoginMethod:'claudeai'})
assert.equal(process.env.ANTHROPIC_API_KEY,undefined)
assert.equal(process.env.CLAUDE_CODE_OAUTH_TOKEN,undefined)
assert.equal(args.join(' ').includes('Sensitive question'),false)
const text=fs.readFileSync(0,'utf8')
if(auth){
  assert.equal(text,'')
  assert.deepEqual(args.slice(-3),['auth','status','--json'])
  print({loggedIn: mode!=='signed-out',authMethod:mode==='key'?'api_key':'claude.ai',
    apiProvider:mode==='third-party'?'bedrock':'firstParty',forcedLoginMethod:mode==='policy'?'console':'claudeai',
    subscriptionType:mode==='free'?'free':'max',email:'private'})
} else {
  for(const arg of ['--print','--no-session-persistence','--disable-slash-commands','--no-chrome']) assert.ok(args.includes(arg))
  assert.equal(option('--tools'),'')
  assert.equal(option('--permission-mode'),'dontAsk')
  assert.equal(option('--permission-prompts'),'none')
  assert.equal(option('--output-format'),'json')
  assert.equal(JSON.parse(option('--json-schema')).additionalProperties,false)
  if(mode==='guide')assert.deepEqual(JSON.parse(text),{document:'# Greeting',discussion:['Keep short'],request:'Improve'})
    else assert.equal(JSON.parse(text).history[0].text,'Sensitive question')
  assert.doesNotMatch(text,/sensitive-id|sensitive-name|private-path/)
  if(mode==='ok'){
    assert.equal(JSON.parse(text).previous,'Hello')
    assert.equal(JSON.parse(text).reviewerChat[0].text,'Shorten')
    assert.equal(JSON.parse(text).references[0].text,'Public text')
    assert.deepEqual(fs.readdirSync('.'),[])
  }
  if(mode==='oversize') process.stdout.write('a'.repeat(600000))
  else if(mode==='failed'){ console.error('private details');process.exit(1) }
  else print({type:'result',subtype:'success',is_error:mode==='error',
      structured_output:mode==='invalid'?{body:'private details'}:${JSON.stringify(draft)},
      usage:{input_tokens:5,cache_creation_input_tokens:10,cache_read_input_tokens:20,output_tokens:15}})
}
`,
    { mode: 0o700 },
  )
  return path
}
cliTest('subscription check does not send a prompt or start a model turn', async (t) => {
  const path = await fake(t, 'ok')
  await checkClaude(path)
  assert.equal(await readFile(path + '.calls', 'utf8'), 'auth')
})
cliTest(
  'Claude receives minimal support context over stdin, returns validated draft and aggregate token count',
  async (t) => {
    const path = await fake(t, 'ok')
    const tokens: number[] = []
    const old = process.env.ANTHROPIC_API_KEY
    process.env.ANTHROPIC_API_KEY = 'mock-key'
    try {
      assert.deepEqual(
        await generate(
          path,
          ticket,
          [{ path: 'private-path', title: 'Guide', text: 'Public text' }],
          [{ role: 'user', text: 'Shorten' }],
          draft,
          (n) => tokens.push(n),
        ),
        draft,
      )
    } finally {
      if (old === undefined) delete process.env.ANTHROPIC_API_KEY
      else process.env.ANTHROPIC_API_KEY = old
    }
    assert.deepEqual(tokens, [50])
    assert.equal(await readFile(path + '.calls', 'utf8'), 'authturn')
  },
)
for (const mode of ['key', 'signed-out', 'third-party', 'policy', 'free']) {
  cliTest('Claude rejects ' + mode + ' before disclosing a ticket', async (t) => {
    const path = await fake(t, mode)
    await assert.rejects(generate(path, ticket, [], []), /Sign in to a Claude Code subscription/)
    assert.equal(await readFile(path + '.calls', 'utf8'), 'auth')
  })
}
for (const mode of ['invalid', 'error', 'failed', 'oversize']) {
  cliTest('Claude rejects ' + mode + ' output without leaking details or counting tokens', async (t) => {
    const path = await fake(t, mode)
    const tokens: number[] = []
    await assert.rejects(
      generate(path, ticket, [], [], undefined, (n) => tokens.push(n)),
      (e) => {
        assert.match(String(e), /Claude Code (returned an invalid draft|failed|response is too large)/)
        assert.doesNotMatch(String(e), /private/)
        return true
      },
    )
    assert.deepEqual(tokens, [])
  })
}
test('Claude rejects unsafe paths before launch', async () => {
  await assert.rejects(checkClaude('./claude'), /trusted Claude/)
})

cliTest(
  'Guide assistant uses the configured claude with only the active guide and discussion',
  async (t) => {
    const executable = await fake(t, 'guide')
    const settings = { provider: 'claude', claudePath: executable, host: 'private-host' } as Settings
    const data = { document: '# Greeting', discussion: ['Keep short'], request: 'Improve' }
    assert.deepEqual(await reviseGuide(settings, data), { answer: draft.reason, proposal: draft.body })
    await assert.rejects(reviseGuide(settings, { ...data, extra: 'other guide' }))
  },
)
