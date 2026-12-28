import { reviseGuide } from '../src/agents/knowledge'
import type { Settings } from '../src/types'
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Ticket } from '../src/types'
import { generate, readUsage } from '../src/agents/codex.ts'

const ticket: Ticket = {
  source: 'demo',
  department: 'Support',
  customer: 'internal-id',
  id: 'secret-id',
  updatedAt: '',
  revision: '1',
  subject: 'Help',
  messages: [{ role: 'customer', text: 'Question' }],
}
const draft = { body: 'Hello', group: 'Greeting', needsInput: false, reason: 'Known answer' }

async function fake(t: TestContext, mode: string) {
  const dir = await mkdtemp(join(tmpdir(), 'inbox-fixture-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'codex')
  await writeFile(
    file,
    `#!/usr/bin/env node
const assert = require('node:assert/strict')
const print = data => console.log(JSON.stringify(data))
const mode = ${JSON.stringify(mode)}
require('node:readline').createInterface({input:process.stdin}).on('line', data => {
  const {id, method, params} = JSON.parse(data)
  const reply = result => print({id,result})
  if (method === 'initialize') {
    assert.equal(params.capabilities.experimentalApi,true)
    reply({})
  } else if (mode.startsWith('usage') && method !== 'initialized') {
    assert.equal(method,'account/rateLimits/read')
    assert.deepEqual(params,{excludeResetCreditDetails:true})
    if(mode === 'usage-error') return print({id,error:{message:'confidential detail'}})
    const snapshot = {
      planType:'pro',credits:{balance:'hidden'},
      primary:{usedPercent:12,windowDurationMins:300,resetsAt:1900000000},
      secondary:{usedPercent:0,windowDurationMins:10080,resetsAt:null},
    }
    if(mode === 'usage-legacy') return reply({rateLimits:{...snapshot,planType:null,
      primary:{usedPercent:100,windowDurationMins:null,resetsAt:null},secondary:null}})
    if(mode === 'usage-invalid') snapshot.primary.usedPercent='secret'
    reply({rateLimitsByLimitId:{codex:snapshot},rateLimits:{},accountId:'private-id'})
  } else if (method === 'account/read') {
    reply({account:{type:mode === 'signed-out' ? 'apiKey' : 'chatgpt'}})
  } else if (method === 'thread/start') {
    assert.equal(data.includes('Question'),false)
    assert.deepEqual(params.environments,[])
    assert.deepEqual(params.dynamicTools,[])
    assert.equal(params.ephemeral,true)
    assert.equal(params.isolatedDynamicTools,true)
    reply({thread:{id:'t',ephemeral:true},modelProvider:'openai',approvalPolicy:'never',
      sandbox:{type:'readOnly',networkAccess:false},isolatedDynamicTools:mode !== 'unsafe'})
  } else if (method === 'turn/start') {
    assert.equal(params.outputSchema.additionalProperties,false)
    assert.equal(params.outputSchema.properties.body.minLength,1)
    const input=JSON.parse(params.input[0].text)
    if(mode==='guide')assert.deepEqual(input,{document:'# Greeting',discussion:['Keep short'],request:'Improve'})
    else assert.equal(input.history[0].text,'Question')
    if(mode === 'edit') {
      assert.equal(input.reviewerChat.at(-1).text,'Shorten')
      assert.equal(input.previous,'A longer greeting')
      assert.equal(input.references[0].text,'Public text')
      assert.doesNotMatch(data,/secret-id|private-path|internal-id/)
    }
    reply({turn:{id:'r'}})
    if(mode === 'permission') print({id:9,method:'item/commandExecution/requestApproval'})
    const usage = (threadId,turnId,totalTokens) => print({method:'thread/tokenUsage/updated',params:{
      threadId,turnId,tokenUsage:{total:{totalTokens},last:{totalTokens:3}}}})
    if (mode !== 'unmeasured') {
      usage('t','r',23)
      usage('t','r',75)
    }
    usage('t','r',-1)
    usage('other','r',600)
    usage('t','other',120)
    const message = (turnId,text) => print({method:'item/completed',params:{
      threadId:'t',turnId,item:{type:'agentMessage',text:JSON.stringify(text)}}})
    message('r',mode==='blank'?{...${JSON.stringify(draft)},body:'   '}: mode === 'invalid' ? {body:'Private support data'} : ${JSON.stringify(draft)})
    message('different-turn',{})
    print({method:'turn/completed',params:{threadId:'t',turn:{
      id:'r',status:mode === 'interrupted' ? 'interrupted':'completed'}}})
  }
})
`,
    { mode: 0o700 },
  )
  return file
}

const cliTest = process.platform === 'win32' ? test.skip : test
cliTest(
  'passes reviewer edits and excerpts to isolated Codex, only accepts the matching turn',
  async (t) => {
    const path = await fake(t, 'edit')
    assert.deepEqual(
      await generate(
        path,
        ticket,
        [{ title: 'Guide', text: 'Public text', path: 'private-path' }],
        [{ role: 'user', text: 'Shorten' }],
        { ...draft, body: 'A longer greeting' },
      ),
      draft,
    )
  },
)

for (const [mode, pattern] of [
  ['unsafe', /did not confirm isolation/],
  ['signed-out', /codex login/],
  ['permission', /No permissions granted/],
  [
    'invalid',
    /^Error: Codex returned an invalid draft. The review explanation was missing or invalid. Retry or review manually\.$/,
  ],
  ['blank', /The reply text was empty/],
  ['interrupted', /turn failed/],
] as const) {
  cliTest('rejects ' + mode + ' Codex response', async (t) => {
    const counts: number[] = []
    await assert.rejects(
      generate(await fake(t, mode), ticket, [], [], undefined, (n) => counts.push(n)),
      pattern,
    )
    assert.deepEqual(counts, [])
  })
}

test('rejects oversized contexts before launching a process', async () => {
  await assert.rejects(generate('codex', { ...ticket, subject: 'a'.repeat(160000) }, [], []), /too long/)
})

cliTest('reports only the latest cumulative token count from the completed draft turn', async (t) => {
  const counts: number[] = []
  await generate(await fake(t, 'measured'), ticket, [], [], undefined, (n) => counts.push(n))
  await generate(await fake(t, 'unmeasured'), ticket, [], [], undefined, (n) => counts.push(n))
  assert.deepEqual(counts, [75])
})
cliTest('reads only Codex usage metadata without opening a thread', async (t) => {
  assert.deepEqual(await readUsage(await fake(t, 'usage')), {
    plan: 'pro',
    windows: [
      { label: '5 hours', usedPercent: 12, resetsAt: 1900000000000, minutes: 300 },
      { label: 'Weekly', usedPercent: 0, resetsAt: null, minutes: 10080 },
    ],
  })
  assert.deepEqual(await readUsage(await fake(t, 'usage-legacy')), {
    plan: 'unknown',
    windows: [{ label: 'Primary', usedPercent: 100, resetsAt: null, minutes: null }],
  })
})
cliTest('usage errors do not expose raw backend messages', async (t) => {
  await assert.rejects(
    readUsage(await fake(t, 'usage-error')),
    /^Error: Codex rejected the request. Check sign-in, quota and CLI version.$/,
  )
  await assert.rejects(
    readUsage(await fake(t, 'usage-invalid')),
    /^Error: Invalid Codex usage response.$/,
  )
  await assert.rejects(readUsage('./codex'), /trusted Codex/)
})

cliTest(
  'Guide assistant uses the configured codex with only the active guide and discussion',
  async (t) => {
    const executable = await fake(t, 'guide')
    const settings = { provider: 'codex', codexPath: executable, host: 'private-host' } as Settings
    const data = { document: '# Greeting', discussion: ['Keep short'], request: 'Improve' }
    assert.deepEqual(await reviseGuide(settings, data), { answer: draft.reason, proposal: draft.body })
    await assert.rejects(reviseGuide(settings, { ...data, extra: 'other guide' }))
  },
)
