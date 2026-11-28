import assert from 'node:assert/strict'
import test from 'node:test'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { createCommunication } from '../src/host/communication.mjs'
import { createAgent, defaultTeamConfig, exportPreset, normalizeTeamConfig } from '../src/shared/schema.mjs'
import { fixture } from './fixtures/native-turn.mjs'

const input = { brief: 'Update the room inventory.', tags: ['east wing', 'quiet'] }
const issue = { kind: 'consistency', note: 'Keep the second shelf unchanged.' }
const approved = { pass: true, issues: [] }
const rejected = { pass: false, issues: [issue] }

const reviewRequest = {
  attempt: '$self',
  exact: [{ $ref: '$self', side: 'request', pointer: '/brief' }, { $ref: '$self', pointer: '/finding' }],
  literal: 'prefix-$self',
  '$self': 'key stays literal'
}

const envelope = data => ({ type: 'object', required: ['data'], properties: { data } })
const sourceResult = envelope({
  type: 'object', required: ['finding'], properties: { finding: { type: 'string' } }
})
const reviewResult = envelope({
  type: 'object', required: ['pass', 'issues'], properties: {
    pass: { type: 'boolean' }, issues: { type: 'array' }
  }
})

function configForRedo(overrides = {}) {
  const config = defaultTeamConfig()
  const targets = ['producer', 'reader']
  config.agents = [
    createAgent({ id: 'editor', name: 'Editor', outputAuthority: { user: true }, communication: {
      requestTo: targets, receiveFrom: targets, handoffs: [
        { id: 'attempt', to: 'producer', mode: 'await', terminal: true, references: true, responseSchema: sourceResult,
          requestSchema: envelope({ type: 'object', required: ['brief'], properties: { brief: { type: 'string' } } }),
          requestSelectors: ['/summary', '/data/brief', '/data/tags', '/data/review_notes'],
          redo: { retryFailed: 1, review: 'audit', reviewRequest, maxRedo: 1, issuesField: 'review_notes', ...overrides } },
        { id: 'audit', to: 'reader', mode: 'await', terminal: true, references: true, responseSchema: reviewResult,
          verdict: {} }
      ]
    } }),
    ...targets.map(id => createAgent({ id, name: id, context: { sources: [{ type: 'agent_messages', agentIds: ['editor'] }] },
      triggers: [{ type: 'requested_by_agent', from: ['editor'] }], communication: { requestFrom: ['editor'], sendTo: ['editor'] } }))
  ]
  config.output = { agentId: 'editor' }
  return config
}

function script(steps) {
  const config = normalizeTeamConfig(configForRedo())
  assert.equal(config.extensions, undefined)
  const deliveries = []
  const communication = createCommunication(config, {
    async onRequest({ requestId, handoffId, message }) {
      const index = deliveries.length
      deliveries.push({ handoffId, data: message.data, summary: message.summary, topic: message.topic })
      const step = steps[index]
      assert.equal(handoffId, step?.handoffId, 'unexpected handoff at dispatch ' + (index + 1))
      const targetExecutionId = 'activation:' + requestId
      await communication.bindTargetExecution(requestId, targetExecutionId)
      if (step.cancelled) await communication.cancelAll('Discard this turn.')
      else if (step.error) await communication.failTarget({ requestId, targetExecutionId, error: step.error })
      else await communication.completeTarget({ requestId, targetExecutionId, result: { typed: true,
        summary: step.summary ?? 'Submitted', data: step.data } })
    }
  })
  const attempt = (data = input) => communication.request({ from: 'editor', handoffId: 'attempt', to: 'producer',
    data, summary: 'Update the inventory', topic: 'room inventory', executionId: 'editor:1' })
  return { attempt, deliveries, communication }
}

const candidate = finding => ({ handoffId: 'attempt', data: { finding } })
const audit = data => ({ handoffId: 'audit', data })
const failed = (handoffId, code) => ({ handoffId, error: { code, message: 'Synthetic target failure.' } })
const expectedReview = (attempt, finding) => ({ attempt, exact: [input.brief, finding],
  literal: 'prefix-$self', '$self': 'key stays literal' })

test('a failed redo target receives one identical retry and its reviewed result is returned', async () => {
  const fixture = script([failed('attempt', 'RP_TEAM_HANDOFF_FAILED'), candidate('Inventory complete.'), audit(approved)])
  const result = await fixture.attempt({ ...input, ignored: 'Not selected' })
  assert.deepEqual(result, { ref: 'attempt#2', summary: 'Submitted', data: { finding: 'Inventory complete.' } })
  assert.equal(fixture.deliveries.length, 3)
  assert.deepEqual(fixture.deliveries[0], fixture.deliveries[1])
  assert.deepEqual(fixture.deliveries[0].data, input)
  assert.deepEqual(fixture.deliveries[2].data, expectedReview('attempt#2', 'Inventory complete.'))

  const unavailable = script([failed('attempt', 'RP_TEAM_HANDOFF_FAILED'), failed('attempt', 'FIXTURE_TARGET_UNAVAILABLE')])
  await assert.rejects(unavailable.attempt(), { code: 'FIXTURE_TARGET_UNAVAILABLE' })
  assert.equal(unavailable.deliveries.length, 2)
})

test('a negative verdict injects its issues and the redo reviews the new request and result refs', async () => {
  const fixture = script([candidate('The east shelf moved.'), audit(rejected),
    candidate('The east shelf stayed.'), audit(approved)])
  const result = await fixture.attempt()
  assert.deepEqual(result, { ref: 'attempt#2', summary: 'Submitted', data: { finding: 'The east shelf stayed.' } })
  assert.deepEqual(fixture.deliveries.map(record => record.data), [
    input, expectedReview('attempt#1', 'The east shelf moved.'),
    { ...input, review_notes: [issue] }, expectedReview('attempt#2', 'The east shelf stayed.')
  ])
  assert.deepEqual(input, { brief: 'Update the room inventory.', tags: ['east wing', 'quiet'] })
  const visibleResults = fixture.communication.messagesFor('editor').filter(message =>
    message.type === 'handoff_result' && message.handoffId === 'attempt' && message.status === 'completed')
  assert.deepEqual(visibleResults.map(message => [message.ref, message.data]), [
    ['attempt#2', { finding: 'The east shelf stayed.' }]
  ])
  const reference = $ref => fixture.communication.resolveRefs({ writer: 'editor', data: { $ref } }).data
  assert.throws(() => reference('attempt#1'), { code: 'RP_TEAM_HANDOFF_REF_INVALID' })
  assert.deepEqual(reference('attempt#2'), { finding: 'The east shelf stayed.' })
})

test('a second negative verdict exhausts maxRedo instead of returning an unapproved candidate', async () => {
  const fixture = script([candidate('Original.'), audit(rejected), candidate('Revision.'), audit(rejected)])
  await assert.rejects(fixture.attempt(), { code: 'RP_TEAM_HANDOFF_REDO_REJECTED' })
  assert.equal(fixture.deliveries.length, 4)
  assert.deepEqual(fixture.deliveries[3].data, expectedReview('attempt#2', 'Revision.'))
})

test('a review timeout fails the review without retrying the completed target or the review', async () => {
  const fixture = script([candidate('Available result.'), failed('audit', 'RP_TEAM_HANDOFF_TIMEOUT')])
  await assert.rejects(fixture.attempt(), { code: 'RP_TEAM_HANDOFF_TIMEOUT' })
  assert.deepEqual(fixture.deliveries.map(record => record.handoffId), ['attempt', 'audit'])
})

test('invalid source input and cancellation never trigger redo retries', async () => {
  const invalid = script([])
  await assert.rejects(invalid.attempt({ brief: 7 }), { code: 'RP_TEAM_HANDOFF_REQUEST_INVALID' })
  assert.deepEqual(invalid.deliveries, [])
  const cancelled = script([{ handoffId: 'attempt', cancelled: true }])
  await assert.rejects(cancelled.attempt(), { code: 'RP_TEAM_CANCELLED' })
  assert.equal(cancelled.deliveries.length, 1)
})

test('redo configuration requires await, a valid review route and a destination for issues', () => {
  const config = normalizeTeamConfig(configForRedo())
  assert.equal(exportPreset(config).dependencies.minimumPluginVersion, '0.8.0')
  for (const bad of [{ retryFailed: -1 }, { review: 'missing' }, { issuesField: undefined },
    { reviewRequest: { parameters: [undefined] } }]) {
    assert.throws(() => normalizeTeamConfig(configForRedo(bad)), { code: 'RP_TEAM_INVALID_CONFIG', message: /redo/iu })
  }
  const resume = configForRedo()
  resume.agents[0].communication.handoffs[0].mode = 'resume'
  assert.throws(() => normalizeTeamConfig(resume), { code: 'RP_TEAM_INVALID_CONFIG', message: /await/u })
  const missingReferences = configForRedo()
  missingReferences.agents[0].communication.handoffs[1].references = false
  assert.throws(() => normalizeTeamConfig(missingReferences), { code: 'RP_TEAM_INVALID_CONFIG', message: /references/u })
  for (const direct of [true, false]) {
    const cycle = configForRedo()
    const [work, review] = cycle.agents[0].communication.handoffs
    work.verdict = {}
    work.responseSchema = reviewResult
    if (direct) work.redo.review = work.id
    else review.redo = { review: work.id, reviewRequest: {} }
    assert.throws(() => normalizeTeamConfig(cycle), { code: 'RP_TEAM_INVALID_CONFIG', message: /redo cycle/u })
  }
  const retryOnly = configForRedo()
  const [handoff] = retryOnly.agents[0].communication.handoffs
  handoff.redo = { retryFailed: 1 }
  retryOnly.agents[0].communication.handoffs = [handoff]
  assert.equal(exportPreset(retryOnly).dependencies.minimumPluginVersion, '0.8.0')
})

test('a native requester receives only the approved redo result through its ordinary request tool', async () => {
  const body = 'The updated inventory is ready.'
  const visits = []
  let attempts = 0
  const f = fixture({ defineNativeTool: defineTool, executeChild: async ({ specification, invoke }) => {
    const prompt = specification.prompt[0].text
    if (prompt.includes('(id editor)')) {
      const result = await invoke('rp_team_request', { to: 'producer', handoffId: 'attempt', summary: 'Prepare inventory', data: input })
      assert.deepEqual(result, { ref: 'attempt#2', summary: 'Candidate 2', data: { finding: 'Keep the shelf.' } })
      await invoke('rp_team_publish', { body })
      return
    }
    const marker = '\n\nFiltered context packet:\n\n'
    const packet = JSON.parse(prompt.slice(prompt.indexOf(marker) + marker.length))
    const request = packet.agent_messages.filter(row => row.type === 'request').at(-1)
    visits.push([request.handoffId, request.data])
    if (request.handoffId === 'attempt') {
      const finding = ++attempts === 1 ? 'Move the shelf.' : 'Keep the shelf.'
      await invoke('rp_team_submit_internal', { summary: 'Candidate ' + attempts, data: { finding } })
      return
    }
    await invoke('rp_team_submit_internal', { summary: 'Audit', data: attempts === 1 ? rejected : approved })
  } })
  try {
    await f.configure(configForRedo())
    await f.startRootTurn()
    assert.equal((await f.runLocalDelivery()).body, body)
    assert.equal((await f.commitRootTurn(body)).run.phase, 'complete')
    assert.deepEqual(visits, [
      ['attempt', input],
      ['audit', expectedReview('attempt#1', 'Move the shelf.')],
      ['attempt', { ...input, review_notes: [issue] }],
      ['audit', expectedReview('attempt#2', 'Keep the shelf.')]
    ])
    assert.equal(f.spawnCount, 5)
  } finally {
    await f.dispose()
  }
})
