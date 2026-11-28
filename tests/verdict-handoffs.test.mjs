import assert from 'node:assert/strict'
import test from 'node:test'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { childPolicy, createChildContextData } from '../src/host/agent-context.mjs'
import { createCommunication } from '../src/host/communication.mjs'
import { hasHandoffPromptSections, renderHandoffPrompt } from '../src/shared/handoff-prompt.mjs'
import { createAgent, defaultTeamConfig, exportPreset, normalizeTeamConfig } from '../src/shared/schema.mjs'
import { fixture } from './fixtures/native-turn.mjs'

const verdictResponse = { type: 'object', required: ['data'], properties: { data: {
  type: 'object', required: ['pass', 'issues'], properties: {
    pass: { type: 'boolean' }, issues: { type: 'array', items: {
      type: 'object', required: ['kind', 'note'], properties: {
        kind: { type: 'string' }, note: { type: 'string' }, quote: { type: 'string' }
      }
    } }
  }
} } }
const pass = { pass: true, issues: [] }
const reject = (...issues) => ({ pass: false, issues })
const openingIssue = { kind: 'assertion', quote: 'Warm tiles.', note: 'Check the material.' }
const endingIssue = { kind: 'sequence', quote: 'The latch clicked.', note: 'Check the order.' }
const manuscript = '\n  Warm tiles. The latch clicked. Warm tiles.  \r\n'

const prompt = 'Before\r\n[[for-handoff: claims, followup ]]\r\nClaim rubric.\r\n[[/for-handoff]]'
  + '\nBetween.\n[[for-handoff:copy]]Copy rubric.[[/for-handoff]]\nAfter\n'

function teamWithReview(rules) {
  const config = defaultTeamConfig()
  const targets = [...new Set(rules.map(rule => rule.to))]
  config.agents = [
    createAgent({ id: 'author', name: 'Author', systemPrompt: prompt, outputAuthority: { user: true },
      communication: { requestTo: targets, receiveFrom: targets, handoffs: rules } }),
    ...targets.map(id => createAgent({ id, name: id, systemPrompt: prompt,
      triggers: [{ type: 'requested_by_agent', from: ['author'] }],
      communication: { requestFrom: ['author'], sendTo: ['author'] } }))
  ]
  config.output = { agentId: 'author' }
  return config
}

function lane(id, to, verdict, options = {}) {
  return { id, to, mode: 'await', terminal: true, references: true, responseSchema: verdictResponse,
    verdict, ...options }
}

test('per-handoff sections preserve the exact surviving text and use only an incoming activation', () => {
  const outside = 'Before\r\n\nBetween.\n\nAfter\n'
  const claims = 'Before\r\n\r\nClaim rubric.\r\n\nBetween.\n\nAfter\n'
  const copy = 'Before\r\n\nBetween.\nCopy rubric.\nAfter\n'
  assert.equal(hasHandoffPromptSections(prompt), true)
  assert.equal(hasHandoffPromptSections(outside), false)
  assert.equal(renderHandoffPrompt(prompt), outside)
  assert.equal(renderHandoffPrompt(prompt, 'Claims'), outside)
  assert.equal(renderHandoffPrompt(prompt, 'claims'), claims)
  assert.equal(renderHandoffPrompt(prompt, 'followup'), claims)
  assert.equal(renderHandoffPrompt(prompt, 'copy'), copy)

  const rule = lane('claims', 'reader', undefined)
  const config = normalizeTeamConfig(teamWithReview([rule]))
  assert.equal(exportPreset(config).dependencies.minimumPluginVersion, '0.8.0')
  const member = config.agents[1]
  const request = { requestId: 'request-1', to: 'reader', handoffId: 'claims' }
  const run = { runId: 'r1', conversationId: 'c1', outputAgentId: 'author', config, sources: {}, attachments: [], drafts: [],
    communication: { getRequest: () => request, allMessages: () => [], targetsFor: () => ({ sendTo: [], requestTo: [] }) } }
  const store = { snapshot: () => ({}), versionsSnapshot: () => ({}) }
  const actual = activation => {
    const input = createChildContextData({ run, agent: member, stateStore: store, activation })
    return childPolicy(member, run, 1, new Map([['x', { ...input, agentId: member.id, activationNo: 1 }]]))
  }
  assert.ok(actual({ requestId: request.requestId }).includes(claims))
  assert.ok(actual({ requestId: request.requestId, resumeFromRequestId: request.requestId }).includes(outside))
  assert.ok(actual({}).includes(outside))
  request.to = 'another-member'
  assert.ok(actual({ requestId: request.requestId }).includes(outside))
})

test('malformed verdict and group definitions identify a configuration error', () => {
  const shapes = [
    [lane('claims', 'reader', { quoteFrom: 'not-a-pointer' })],
    [lane('claims', 'reader', undefined, { group: 'memo' })],
    [lane('claims', 'reader', {}, { group: 'memo' })],
    [lane('claims', 'reader', {}, { group: 'memo' }), lane('copy', 'reader', {}, { group: 'memo' })]
  ]
  for (const rules of shapes) {
    assert.throws(() => normalizeTeamConfig(teamWithReview(rules)),
      { code: 'RP_TEAM_INVALID_CONFIG', message: /quoteFrom|pointer|group/iu })
  }
})

test('generic verdicts enforce pass consistency and exact quotes from the configured request path', async () => {
  const config = normalizeTeamConfig(teamWithReview([
    lane('claims', 'reader', { quoteFrom: '/manuscript/text' }, { requestSelectors: ['/data/visible'] }),
    lane('quality', 'reader', {}, { terminal: false, responseSchema: undefined })
  ]))
  assert.equal(config.extensions, undefined)
  const noteOnly = { kind: 'quality', note: 'The pacing needs attention.' }
  const communication = createCommunication(config, {
    async onRequest({ requestId, handoffId, message }) {
      const agentId = 'reader'
      await communication.bindTargetExecution(requestId, 'reader:1')
      const validate = data => communication.checkTargetResult({ requestId, agentId, result: { summary: 'Read', data } })
      if (handoffId === 'claims') {
        assert.deepEqual(message.data, { visible: true })
        for (const invalid of [reject(), { pass: true, issues: [openingIssue] },
          reject({ ...openingIssue, quote: 'The tiles were warm.' }), reject(noteOnly)]) {
          assert.throws(() => validate(invalid), { code: 'RP_TEAM_HANDOFF_RESPONSE_INVALID' })
        }
      } else {
        assert.throws(() => validate({ pass: true, issues: [noteOnly] }), { code: 'RP_TEAM_HANDOFF_RESPONSE_INVALID' })
      }
      const result = reject(handoffId === 'claims' ? openingIssue : noteOnly)
      assert.equal(validate(pass), true)
      assert.equal(validate(result), true)
      await communication.completeTarget({ requestId, targetExecutionId: 'reader:1', result: { typed: true, data: result } })
    }
  })
  const delivered = await communication.request({ from: 'author', to: 'reader', handoffId: 'claims',
    data: { visible: true, manuscript: { text: manuscript }, accidentalMatch: 'The tiles were warm.' } })
  assert.deepEqual(delivered.data, reject(openingIssue))
  const unquoted = await communication.request({ from: 'author', to: 'reader', handoffId: 'quality', summary: 'Check pacing.' })
  assert.deepEqual(unquoted.data, reject(noteOnly))
})

test('a grouped reply must retain its verdict evidence after response projection', async () => {
  const verdict = { quoteFrom: '/draft' }
  const config = normalizeTeamConfig(teamWithReview([
    lane('claims', 'assertions', verdict, { group: 'proof' }),
    lane('copy', 'sequence', verdict, { group: 'proof',
      responseSelectors: ['/data/pass', '/data/issues/*/kind', '/data/issues/*/note'] })
  ]))
  let rejectedAtSubmission = false
  const communication = createCommunication(config, {
    async onRequest({ requestId, handoffId, to }) {
      const executionId = `${to}:1`
      await communication.bindTargetExecution(requestId, executionId)
      if (handoffId === 'copy') {
        const response = { data: reject(openingIssue) }
        assert.throws(() => communication.checkTargetResult({ requestId, agentId: to, result: response }),
          { code: 'RP_TEAM_HANDOFF_RESPONSE_INVALID' })
        rejectedAtSubmission = true
        await communication.failTarget({ requestId, targetExecutionId: executionId,
          error: { code: 'RP_TEAM_HANDOFF_RESPONSE_INVALID' } })
        return
      }
      await communication.completeTarget({ requestId, targetExecutionId: executionId, result: { typed: true, data: pass } })
    }
  })
  const reply = await communication.request({ from: 'author', to: 'assertions', handoffId: 'claims', data: { draft: manuscript } })
  assert.equal(rejectedAtSubmission, true)
  assert.deepEqual(reply, { ref: 'claims#1', data: reject(), incomplete: true })
})

test('either generic verdict lane dispatches the whole group with its own projection and a deterministic merged receipt', async () => {
  const key = 'paragraph-review'
  const verdict = { quoteFrom: '/manuscript/text' }
  const lanes = [
    lane('claims', 'assertions', verdict, { group: key, autoPublish: true,
      requestSelectors: ['/data/manuscript/text', '/data/evidence/*/claim'] }),
    lane('copy', 'sequence', verdict, { group: key,
      requestSelectors: ['/data/manuscript/text', '/data/evidence/*/order'] })
  ]
  const config = normalizeTeamConfig(teamWithReview(lanes))
  assert.equal(config.extensions, undefined)
  const proof = { ...openingIssue, note: 'Only what is on-screen.' }
  let answers = { claims: pass, copy: reject(endingIssue) }
  const arrivals = []
  const communication = createCommunication(config, {
    async onRequest({ requestId, handoffId, message }) {
      arrivals.push(handoffId)
      const combined = handoffId === 'claims' ? { claim: 'Tile texture' } : { order: 1 }
      assert.deepEqual(message.data, { manuscript: { text: manuscript }, evidence: [combined] })
      const targetExecutionId = 'reading:' + requestId
      await communication.bindTargetExecution(requestId, targetExecutionId)
      if (answers[handoffId]) {
        await communication.completeTarget({ requestId, targetExecutionId, result: { typed: true, data: answers[handoffId] } })
      } else {
        await communication.failTarget({ requestId, targetExecutionId,
          error: { code: 'RP_TEAM_HANDOFF_TIMEOUT', message: 'The reader missed its deadline.' } })
      }
    }
  })
  const data = { manuscript: { text: manuscript, internal: 'not included' }, evidence: [{ claim: 'Tile texture', order: 1, secret: true }] }
  await assert.rejects(() => communication.requestMany({ from: 'author', executionId: 'author:1',
    requests: lanes.map(rule => ({ to: rule.to, handoffId: rule.id, data })) }),
  { code: 'RP_TEAM_HANDOFF_BATCH_INVALID', message: /rp_team_request/u })
  assert.deepEqual(arrivals, [])
  const request = (id, to) => communication.request({ from: 'author', to, handoffId: id, executionId: 'author:1', data })
  const opposed = await request('copy', 'sequence')
  assert.deepEqual(opposed, { ref: 'claims#1', data: reject(endingIssue), incomplete: false })
  assert.deepEqual([...arrivals].sort(), ['claims', 'copy'])
  arrivals.length = 0

  answers = { claims: reject(endingIssue, openingIssue), copy: reject(proof, openingIssue) }
  const both = await request('claims', 'assertions')
  assert.deepEqual(both, { ref: 'claims#2', incomplete: false,
    data: reject({ ...openingIssue, note: openingIssue.note + '\n' + proof.note }, endingIssue) })
  assert.deepEqual([...arrivals].sort(), ['claims', 'copy'])
  arrivals.length = 0

  answers = { claims: pass, copy: undefined }
  const late = await request('copy', 'sequence')
  assert.deepEqual(late, { ref: 'claims#3', data: reject(), incomplete: true })
  assert.deepEqual([...arrivals].sort(), ['claims', 'copy'])
})

test('group publication waits for both native verdicts and does not publish an incomplete group', async t => {
  for (const timeout of [false, true]) {
    await t.test(timeout ? 'one lane times out' : 'both lanes pass', async () => {
      const fallback = 'Only the approved text is sent.'
      const release = Promise.withResolvers()
      // The host timer is unref'ed in production, so this fixture keeps the event loop alive during the late native child.
      const keepAlive = timeout ? setTimeout(release.resolve, 1000) : undefined
      const completed = []
      const started = []
      const bothStarted = Promise.withResolvers()
      const config = teamWithReview([
        lane('claims', 'assertions', { quoteFrom: '/draft' }, { group: 'draft-reading', autoPublish: true, submitTool: true }),
        lane('copy', 'sequence', { quoteFrom: '/draft' }, { group: 'draft-reading', timeoutMs: timeout ? 100 : 2000, submitTool: true })
      ])
      const f = fixture({ defineNativeTool: defineTool, executeChild: async ({ specification, invoke, concluded }) => {
        const text = specification.prompt[0].text
        if (text.includes('(id author)')) {
          assert.doesNotMatch(text, /Claim rubric\.|Copy rubric\.|\[\[for-handoff/u)
          assert.match(text, /"group":"draft-reading"/u)
          assert.match(text, /For a verdict group, use rp_team_request with one configured handoffId/u)
          assert.doesNotMatch(text, /Use rp_team_request_many/u)
          const result = await invoke('rp_team_request', { to: 'assertions', handoffId: 'claims', publishOnPass: true,
            summary: 'Review this paragraph', data: { draft: manuscript } })
          if (timeout) {
            assert.equal(result.incomplete, true)
            assert.deepEqual(result.data, reject())
            assert.equal(concluded(), false)
            await assert.rejects(() => invoke('rp_team_publish', { bodyRef: { $ref: result.ref, side: 'request', pointer: '/draft' } }),
              { code: 'RP_TEAM_HANDOFF_REF_INVALID' })
            release.resolve()
            await invoke('rp_team_publish', { body: fallback })
          } else {
            assert.equal(result.status, 'staged')
            assert.equal(concluded(), true)
          }
          return
        }
        const first = text.includes('(id assertions)')
        assert.match(text, first ? /Claim rubric\./u : /Copy rubric\./u)
        assert.doesNotMatch(text, first ? /Copy rubric\.|\[\[for-handoff/u : /Claim rubric\.|\[\[for-handoff/u)
        started.push(first ? 'claims' : 'copy')
        if (started.length === 2) bothStarted.resolve()
        if (timeout && !first) {
          await release.promise
          return
        }
        await bothStarted.promise
        await invoke('rp_team_submit_internal', { summary: 'Reviewed', data: pass })
        completed.push(first ? 'claims' : 'copy')
      } })
      try {
        await f.configure(config)
        await f.startRootTurn()
        const expected = timeout ? fallback : manuscript
        assert.equal((await f.runLocalDelivery()).body, expected)
        assert.equal(f.stageCalls.length, 1)
        assert.equal((await f.commitRootTurn(expected)).run.phase, 'complete')
        assert.deepEqual(started.sort(), ['claims', 'copy'])
        assert.deepEqual(completed.sort(), timeout ? ['claims'] : ['claims', 'copy'])
        assert.equal(f.spawnCount, 3)
      } finally {
        bothStarted.resolve()
        release.resolve()
        clearTimeout(keepAlive)
        await f.dispose()
      }
    })
  }
})
