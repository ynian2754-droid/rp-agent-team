import assert from 'node:assert/strict'
import test from 'node:test'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { createAgent, defaultTeamConfig, exportPreset, normalizeTeamConfig } from '../src/shared/schema.mjs'
import { CONVERSATION_ID, fixture } from './fixtures/native-turn.mjs'

const body = 'The reading room inventory is ready.'
const original = { id: 'older', content: 'Original ledger entry.', active: true }
const initialNotes = { latest: 'older', related: 'older', flag: false }
const response = data => ({ type: 'object', required: ['data'], properties: { data } })
const argumentsSchema = (...batchFields) => ({
  type: 'object',
  required: ['summary', 'data'],
  properties: {
    summary: { type: 'string' },
    data: { type: 'any' },
    ...Object.fromEntries(batchFields.map(field => [field, { type: 'array', items: { type: 'any' } }]))
  }
})
const idResponse = response({
  type: 'object', required: ['id'], properties: { id: { type: 'string' } }
})
const receipt = data => ({ summary: 'Collected', data })
const target = (path, value, expectedVersion = 0) => ({ namespace: 'shared', path, value, expectedVersion })
const append = (key, content, extra = {}, collectionId = 'ledger') => ({
  collectionId, key, record: { content, ...extra }
})
const local = key => ({ $local: key })

function handoff(id, to, options = {}) {
  return {
    id, to, mode: 'await', terminal: true, submitTool: true,
    submitSchema: argumentsSchema('writes', 'appends'), responseSchema: idResponse, ...options
  }
}

function makeConfig(handoffs, editorSubmitSchema) {
  const config = defaultTeamConfig()
  config.output = { agentId: 'editor' }
  config.state = { definitions: [
    { namespace: 'shared', path: '/notes', type: 'object', default: initialNotes,
      valueSchema: { type: 'object', required: ['latest', 'related', 'flag'],
        properties: { latest: { type: 'string' }, related: { type: 'string' }, flag: { type: 'boolean' } } } },
    { namespace: 'shared', path: '/ledger', type: 'array', default: [original] },
    { namespace: 'shared', path: '/locked-ledger', type: 'array', default: [] }
  ] }
  config.memory = { collections: [
    { id: 'ledger', name: 'Ledger', namespace: 'shared', path: '/ledger' },
    { id: 'locked-ledger', name: 'Locked ledger', namespace: 'shared', path: '/locked-ledger' }
  ] }
  const recipients = [...new Set(handoffs.map(rule => rule.to))]
  const permission = (path, access) => ({ namespace: 'shared', path, access })
  const readerPermissions = ['/notes', '/ledger', '/locked-ledger'].map(path => permission(path, 'read'))
  config.agents = [
    createAgent({ id: 'editor', name: 'Editor', outputAuthority: { user: true },
      execution: editorSubmitSchema ? { submitSchema: editorSubmitSchema } : {},
      statePermissions: readerPermissions,
      communication: { requestTo: recipients, receiveFrom: recipients, handoffs } }),
    ...recipients.map(id => createAgent({ id, name: id, outputAuthority: { state: id !== 'reviewer' },
      statePermissions: id === 'reviewer' ? readerPermissions : [
        permission('/notes', 'readwrite'), permission('/ledger', 'readwrite'), permission('/locked-ledger', 'read')
      ],
      context: { sources: [{ type: 'agent_messages', agentIds: ['editor'] }] },
      triggers: [{ type: 'requested_by_agent', from: ['editor'] }],
      communication: { requestFrom: ['editor'], sendTo: ['editor'] }
    }))
  ]
  return config
}

async function simulate(config, executeChild) {
  const f = fixture({ defineNativeTool: defineTool, executeChild })
  try {
    const normalized = normalizeTeamConfig(config)
    assert.equal(normalized.extensions, undefined)
    await f.configure(normalized)
    await f.startRootTurn()
    assert.equal((await f.runLocalDelivery()).body, body)
    assert.equal((await f.commitRootTurn(body)).run.phase, 'complete')
    return f.runtime.authoring.stateStore.committedSnapshot({ conversationId: CONVERSATION_ID }).namespaces.shared
  } finally {
    await f.dispose()
  }
}

const isEditor = specification => specification.prompt[0].text.includes('(id editor)')
const submit = (invoke, args) => invoke('rp_team_submit_internal', args)
const publish = invoke => invoke('rp_team_publish', { body })
const read = (invoke, path) => invoke('rp_team_read_state', { namespace: 'shared', path })
const request = (invoke, handoffId, to, data = {}) => invoke('rp_team_request', { handoffId, to, summary: 'Collect', data })

test('transactional submit requires explicit native arguments, preserves append order and resolves forward local references', async () => {
  const rules = [
    handoff('plain', 'indexer', { submitSchema: argumentsSchema() }),
    handoff('batch', 'indexer')
  ]
  const config = makeConfig(rules, argumentsSchema('writes', 'appends'))
  config.memory.collections.push({ id: 'ledger-alias', name: 'Same ledger', namespace: 'shared', path: '/ledger' })
  assert.equal(exportPreset(config).dependencies.minimumPluginVersion, '0.9.0')
  let ids
  const state = await simulate(config, async ({ specification, invoke, tools, concluded }) => {
    if (isEditor(specification)) {
      await assert.rejects(() => submit(invoke, {
        ...receipt({ id: 'forbidden' }), appends: [append('unwritten', 'No write authority.')]
      }), { code: 'RP_TEAM_OUTPUT_FORBIDDEN' })
      assert.deepEqual(await request(invoke, 'plain', 'indexer'), receipt({ id: 'no-write' }))
      const result = await request(invoke, 'batch', 'indexer')
      assert.equal(result.summary, 'Collected')
      ids = result.data
      assert.equal(typeof ids.id, 'string')
      assert.equal(typeof ids.related, 'string')
      assert.notEqual(ids.id, ids.related)
      assert.deepEqual(ids.literal, { $local: 'missing', preserve: true })
      return publish(invoke)
    }
    const parameters = tools.find(tool => tool.name === 'rp_team_submit_internal').parameters.properties
    if (!Object.hasOwn(parameters, 'writes')) {
      for (const batch of [
        { writes: [target('/notes/latest', 'undeclared write')] },
        { appends: [append('hidden', 'Undeclared append.')] }
      ]) {
        await assert.rejects(() => submit(invoke, { ...receipt({ id: 'ignored' }), ...batch }), {
          code: 'RP_TEAM_INVALID_REQUEST'
        })
        assert.equal(concluded(), false)
      }
      assert.deepEqual((await read(invoke, '/notes')).value, initialNotes)
      assert.deepEqual((await read(invoke, '/ledger')).value, [original])
      return submit(invoke, receipt({ id: 'no-write' }))
    }
    assert.equal(parameters.appends.type, 'array')
    await submit(invoke, {
      ...receipt({ id: local('first'), related: local('second'), literal: { $local: 'missing', preserve: true } }),
      writes: [target('/notes/latest', local('first')), target('/notes/related', local('second'))],
      appends: [
        append('first', 'First new entry.', { follows: local('second') }),
        append('second', 'Second new entry.', { follows: local('first') }, 'ledger-alias')
      ]
    })
    assert.equal(concluded(), true)
  })
  assert.deepEqual(state.notes, { latest: ids.id, related: ids.related, flag: false })
  assert.deepEqual(state.ledger.map(({ id, content, follows }) => ({ id, content, follows })), [
    { id: 'older', content: original.content, follows: undefined },
    { id: ids.id, content: 'First new entry.', follows: ids.related },
    { id: ids.related, content: 'Second new entry.', follows: ids.id }
  ])
  assert.deepEqual(state['locked-ledger'], [])
})

test('any invalid target or receipt rejects the whole native batch and leaves the activation open', async () => {
  const state = await simulate(makeConfig([handoff('batch', 'indexer')]), async ({ specification, invoke, concluded }) => {
    if (isEditor(specification)) {
      assert.deepEqual(await request(invoke, 'batch', 'indexer'), receipt({ id: 'no-write' }))
      return publish(invoke)
    }
    const valid = {
      ...receipt({ id: local('new') }),
      writes: [target('/notes/latest', local('new'))],
      appends: [append('new', 'This must never be staged.')]
    }
    const cases = [
      ['stale CAS', { writes: [...valid.writes, target('/notes/flag', true, 7)] }, 'RP_TEAM_STATE_CONFLICT'],
      ['overlapping paths', { writes: [...valid.writes, target('/notes', initialNotes)] }, 'RP_TEAM_STATE_BATCH_OVERLAP'],
      ['state schema', { writes: [...valid.writes, target('/notes/flag', 'not a boolean')] }, 'RP_TEAM_STATE_TYPE_MISMATCH'],
      ['write ACL', { writes: [...valid.writes, target('/locked-ledger/0', original)] }, 'RP_TEAM_STATE_FORBIDDEN'],
      ['append ACL', { appends: [...valid.appends, append('forbidden', 'Locked.', {}, 'locked-ledger')] }, 'RP_TEAM_STATE_FORBIDDEN'],
      ['duplicate temporary keys', { appends: [...valid.appends, append('new', 'Duplicate key.')] }, 'RP_TEAM_INVALID_REQUEST'],
      ['unknown temporary key', { data: { id: local('missing') } }, 'RP_TEAM_INVALID_REQUEST'],
      ['response schema', { data: { id: 42 } }, 'RP_TEAM_HANDOFF_RESPONSE_INVALID']
    ]
    for (const [label, patch, code] of cases) {
      await assert.rejects(() => submit(invoke, { ...valid, ...patch }), { code }, label)
      assert.equal(concluded(), false, label)
      assert.deepEqual((await read(invoke, '/notes')).value, initialNotes, label)
      assert.deepEqual((await read(invoke, '/ledger')).value, [original], label)
      assert.deepEqual((await read(invoke, '/locked-ledger')).value, [], label)
    }
    await submit(invoke, receipt({ id: 'no-write' }))
  })
  assert.equal(state, undefined, 'a no-write successful turn does not persist the draft defaults')
})

test('parallel native batches append to the live tail while an earlier CAS can still update an old leaf', async () => {
  const rules = [handoff('extend', 'appender', { parallel: true }), handoff('revise', 'reviser', { parallel: true })]
  const oldRead = Promise.withResolvers()
  const appended = Promise.withResolvers()
  let ids
  const state = await simulate(makeConfig(rules), async ({ specification, invoke }) => {
    if (isEditor(specification)) {
      const replies = await invoke('rp_team_request_many', { requests: rules.map(({ id, to }) => ({
        handoffId: id, to, summary: 'Work from the shared ledger'
      })) })
      assert.ok(replies.results.every(row => row.status === 'completed'), JSON.stringify(replies))
      ids = replies.results.map(row => row.data.id)
      return publish(invoke)
    }
    if (specification.prompt[0].text.includes('(id reviser)')) {
      const older = await read(invoke, '/ledger/0/content')
      oldRead.resolve()
      await appended.promise
      return submit(invoke, {
        ...receipt({ id: local('second') }),
        writes: [target('/ledger/0/content', 'Revised original.', older.version)],
        appends: [append('second', 'Second append.')]
      })
    }
    try {
      await oldRead.promise
      await submit(invoke, { ...receipt({ id: local('first') }), appends: [append('first', 'First append.')] })
    } finally {
      appended.resolve()
    }
  })
  assert.deepEqual(state.ledger.map(({ id, content }) => ({ id, content })), [
    { id: 'older', content: 'Revised original.' },
    { id: ids[0], content: 'First append.' },
    { id: ids[1], content: 'Second append.' }
  ])
})

test('native redo only stages accepted batch writes and keeps the review-visible allocated id', async () => {
  const rules = [
    handoff('batch', 'indexer', { references: true, redo: {
      retryFailed: 1, review: 'audit', reviewRequest: { candidate: { $ref: '$self' } },
      maxRedo: 1, issuesField: 'review_notes'
    } }),
    handoff('audit', 'reviewer', { verdict: {}, references: true, submitSchema: argumentsSchema(), responseSchema: response({
      type: 'object', required: ['pass', 'issues'], properties: { pass: { type: 'boolean' }, issues: { type: 'array' } }
    }) })
  ]
  let attempts = 0
  let accepted
  const reviewed = []
  const issue = { kind: 'continuity', note: 'Use the updated wording.' }
  const state = await simulate(makeConfig(rules), async ({ specification, invoke }) => {
    if (isEditor(specification)) {
      const result = await request(invoke, 'batch', 'indexer', { brief: 'Update the ledger' })
      accepted = result.data.id
      assert.equal(accepted, reviewed[1])
      return publish(invoke)
    }
    const prompt = specification.prompt[0].text
    const marker = '\n\nFiltered context packet:\n\n'
    const packet = JSON.parse(prompt.slice(prompt.indexOf(marker) + marker.length))
    const input = packet.agent_messages.filter(row => row.type === 'request').at(-1).data
    if (prompt.includes('(id indexer)')) {
      attempts++
      if (attempts === 1) {
        // A normal terminal activation with no typed result fails and uses retryFailed.
        assert.deepEqual(input, { brief: 'Update the ledger' })
        return
      }
      if (attempts === 3) assert.deepEqual(input.review_notes, [issue])
      const content = attempts === 2 ? 'Rejected candidate.' : 'Approved candidate.'
      await submit(invoke, {
        ...receipt({ id: local('candidate') }),
        writes: [target('/notes/latest', local('candidate'))],
        appends: [append('candidate', content)]
      })
      return
    }
    assert.deepEqual((await read(invoke, '/ledger')).value, [original], 'review runs before staging')
    assert.deepEqual((await read(invoke, '/notes')).value, initialNotes, 'review runs before state writes')
    reviewed.push(input.candidate.id)
    const pass = reviewed.length === 2
    await submit(invoke, receipt({ pass, issues: pass ? [] : [issue] }))
  })
  assert.equal(attempts, 3)
  assert.equal(reviewed.length, 2)
  assert.notEqual(reviewed[0], reviewed[1])
  assert.equal(state.notes.latest, accepted)
  assert.deepEqual(state.ledger.map(({ id, content }) => ({ id, content })), [
    { id: original.id, content: original.content },
    { id: accepted, content: 'Approved candidate.' }
  ])
})
