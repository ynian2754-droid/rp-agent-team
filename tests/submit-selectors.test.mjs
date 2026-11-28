import assert from 'node:assert/strict'
import test from 'node:test'
import { defineTool, parameterSchemaSpecToJsonSchema, validateArgs } from '@deepseek-ai/dsh-tools'
import { createCommunication } from '../src/host/communication.mjs'
import { exportComponent } from '../src/shared/components.mjs'
import { createAgent, defaultTeamConfig, exportPreset, normalizeTeamConfig } from '../src/shared/schema.mjs'
import { compileSubmitParameters, normalizeValueSchema, submitParameterSchema, validateValueSchema } from '../src/shared/value-schema.mjs'
import { fixture } from './fixtures/native-turn.mjs'

function configWithHandoffs(...handoffs) {
  const config = defaultTeamConfig()
  config.agents = [
    createAgent({ id: 'requester', name: 'Requester', outputAuthority: { user: true },
      communication: { requestTo: ['indexer'], receiveFrom: ['indexer'],
        handoffs: handoffs.map(rule => ({ id: 'index', to: 'indexer', mode: 'await', ...rule })) } }),
    createAgent({ id: 'indexer', name: 'Indexer',
      triggers: [{ type: 'requested_by_agent', from: ['requester'] }],
      communication: { requestFrom: ['requester'], sendTo: ['requester'] } })
  ]
  config.output = { agentId: 'requester' }
  return config
}

test('wildcard selectors keep nested array positions and union overlapping selectors in request and response', async () => {
  const rows = [{ who: 'Lin', hidden: true }, , { who: 'Xu', hidden: true }, { hidden: true }]
  const groups = [{ rows, details: { kind: 'public', note: 'selected as a whole' } }, { rows: [] }, { unrelated: true }, , {}]
  const data = { groups, dictionary: { '*': { name: 'literal key', hidden: true }, another: { name: 'unselected' } },
    'slash/key': { '~tilde': true, sibling: false } }
  const expectedRows = [{ who: 'Lin' }, , { who: 'Xu' }]
  expectedRows.length = 4
  const expectedGroups = [{ rows: expectedRows, details: { kind: 'public', note: 'selected as a whole' } }, { rows: [] }]
  expectedGroups.length = 5
  const expected = { groups: expectedGroups, dictionary: { '*': { name: 'literal key' } }, 'slash/key': { '~tilde': true } }
  const selectors = [
    '/data/groups/0/details', '/data/groups/*/details/kind', '/data/groups/*/rows/*/who',
    '/data/dictionary/*/name', '/data/slash~1key/~0tilde'
  ]
  const config = normalizeTeamConfig(configWithHandoffs({ requestSelectors: selectors,
    responseSelectors: [...selectors].reverse() }))
  assert.equal(exportPreset(config).dependencies.minimumPluginVersion, '0.8.0')
  const communication = createCommunication(config, {
    async onRequest({ requestId, message }) {
      assert.deepEqual(message.data, expected)
      assert.equal(message.summary, '')
      await communication.bindTargetExecution(requestId, 'indexer:1')
      await communication.completeTarget({ requestId, targetExecutionId: 'indexer:1', result: { summary: 'discarded', data } })
    }
  })
  const result = await communication.request({ from: 'requester', to: 'indexer', handoffId: 'index', summary: 'discarded', data })
  assert.deepEqual(result, { data: expected })
  assert.equal(data.groups[0].rows[0].hidden, true, 'projection must not mutate its source')
})

function response(data) {
  return { type: 'object', required: ['data'], properties: { data } }
}

const integerEntry = { type: 'object', additionalProperties: false, required: ['ordinal'],
  properties: { ordinal: { type: 'integer', description: 'Position in the ordered index.' } } }
const indexSchema = { type: 'object', additionalProperties: false, required: ['entries'],
  properties: { entries: { type: 'array', items: integerEntry } } }

test('native submit schema follows the active handoff and raw input may be stricter than the projected response', async () => {
  const explicitData = { type: 'object', additionalProperties: false, required: ['total', 'origin'],
    properties: { total: { type: 'integer' }, origin: { type: 'any', description: 'Raw input-only evidence.' } } }
  const submitSchema = { type: 'object', required: ['summary', 'data'],
    properties: { summary: { type: 'string' }, data: explicitData } }
  const config = configWithHandoffs(
    { id: 'records', terminal: true, submitTool: true, responseSchema: response(indexSchema) },
    { id: 'count', terminal: true, submitTool: true, submitSchema, responseSelectors: ['/data/total'],
      responseSchema: response({ type: 'object', additionalProperties: false, required: ['total'],
        properties: { total: { type: 'integer', minimum: 0 } } }) }
  )
  const body = 'The index was updated.'
  const f = fixture({ defineNativeTool: defineTool, executeChild: async ({ agent, invoke, tools, concluded }) => {
    if (agent.session.id === 'native-child-1') {
      const request = handoffId => invoke('rp_team_request', { to: 'indexer', handoffId, summary: 'Read the index' })
      assert.deepEqual(await request('records'), { summary: 'Selected records', data: { entries: [{ ordinal: 2 }] } })
      assert.deepEqual(await request('count'), { data: { total: 1 } })
      await invoke('rp_team_publish', { body })
      return
    }
    const submit = args => invoke('rp_team_submit_internal', args)
    const parameters = tools.find(tool => tool.name === 'rp_team_submit_internal').parameters
    assert.deepEqual(parameters.required, ['summary', 'data'])
    const fields = parameters.properties.data
    assert.equal(fields.additionalProperties, false)
    if (Object.hasOwn(fields.properties, 'entries')) {
      const entry = fields.properties.entries.items
      assert.deepEqual(entry.required, ['ordinal'])
      assert.equal(entry.additionalProperties, false)
      assert.deepEqual(entry.properties.ordinal, { type: 'integer', description: 'Position in the ordered index.' })
      await assert.rejects(() => submit({ summary: 'Invalid', data: { entries: [{ ordinal: 1.5, private: true }] } }), {
        code: 'INVALID_ARGS', message: /(?=.*ordinal.*integer)(?=.*private.*not a declared property)/u
      })
      assert.equal(concluded(), false)
      await submit({ summary: 'Selected records', data: { entries: [{ ordinal: 2 }] } })
    } else {
      assert.deepEqual(fields.required, ['total', 'origin'])
      assert.deepEqual(fields.properties.origin, { description: 'Raw input-only evidence.' })
      await assert.rejects(() => submit({ summary: 'Missing evidence', data: { total: 1 } }), {
        code: 'INVALID_ARGS', message: /origin/u
      })
      await assert.rejects(() => submit({ summary: 'Wrong count', data: { total: -1, origin: {} } }), {
        code: 'RP_TEAM_HANDOFF_RESPONSE_INVALID', message: /\/data\/total must be at least 0/u
      })
      assert.equal(concluded(), false)
      await submit({ summary: 'Counted records', data: { total: 1, origin: { cursor: 'opaque-1' } } })
    }
    assert.equal(concluded(), true)
  } })
  try {
    const normalized = normalizeTeamConfig(config)
    assert.equal(normalized.extensions, undefined)
    await f.configure(normalized)
    await f.startRootTurn()
    assert.equal((await f.runLocalDelivery()).body, body)
    assert.equal((await f.commitRootTurn(body)).run.phase, 'complete')
    assert.equal(f.spawnCount, 3)
  } finally {
    await f.dispose()
  }
})

test('shared and native submit schemas agree on exact-one alternatives and closed typed arguments', () => {
  const schema = { type: 'object', required: ['data'], properties: {
    data: { type: 'object', additionalProperties: false, required: ['value'],
      properties: { value: { description: 'The parsed reading.', oneOf: [{ type: 'number' }, { type: 'integer' }] },
        source: { type: 'any' } } }
  } }
  const parameters = compileSubmitParameters(normalizeValueSchema(schema))
  const native = parameterSchemaSpecToJsonSchema(parameters)
  assert.deepEqual(native.properties.data.properties.value, {
    description: 'The parsed reading.', oneOf: [{ type: 'number' }, { type: 'integer' }]
  })
  const cases = [
    [{ data: { value: 1.5, source: ['opaque', 2] } }, true],
    [{ data: { value: 2 } }, false],
    [{ data: { value: 'other' } }, false],
    [{ data: { value: 1.5, extra: true } }, false],
    [{ data: {} }, false]
  ]
  for (const [args, pass] of cases) {
    assert.equal(validateValueSchema(args, schema).length === 0, pass, JSON.stringify(args))
    assert.equal(validateArgs(parameters, args).length === 0, pass, JSON.stringify(args))
  }
})

test('submit declarations require a typed handoff response and explicit schemas require opt-in', () => {
  assert.throws(() => normalizeTeamConfig(configWithHandoffs({ submitTool: true })), {
    code: 'RP_TEAM_INVALID_CONFIG', message: /responseSchema/u
  })
  assert.throws(() => normalizeTeamConfig(configWithHandoffs({ responseSchema: response(indexSchema),
    submitSchema: { type: 'object', properties: { data: indexSchema } } })), {
    code: 'RP_TEAM_INVALID_CONFIG', message: /submitTool/u
  })
  assert.throws(() => normalizeTeamConfig(configWithHandoffs({ submitTool: true, responseSchema: response(indexSchema),
    submitSchema: { type: 'object', properties: { data: indexSchema } } })), {
    code: 'RP_TEAM_INVALID_CONFIG', message: /index\.submitSchema must declare summary as a required string/u
  })
  assert.throws(() => normalizeTeamConfig(configWithHandoffs({ submitTool: true,
    responseSchema: response({ type: 'number', minimum: 1 }) })), {
    code: 'RP_TEAM_INVALID_CONFIG', message: /index\.submitSchema\.properties\.data minimum\/maximum/u
  })
  const standalone = configWithHandoffs()
  standalone.agents[1].execution.submitSchema = { type: 'object', required: ['summary'], properties: { summary: { type: 'number' } } }
  assert.throws(() => normalizeTeamConfig(standalone), {
    code: 'RP_TEAM_INVALID_CONFIG', message: /execution\.submitSchema must declare summary as a required string/u
  })
  const summaryOnly = normalizeTeamConfig(configWithHandoffs({ submitTool: true, responseSchema: {
    type: 'object', required: ['summary'], properties: { summary: { type: 'string' } }
  } })).agents[0].communication.handoffs[0]
  assert.deepEqual(compileSubmitParameters(submitParameterSchema(summaryOnly)).data, { type: 'json', required: true })

  const component = configWithHandoffs()
  component.state.definitions = [{ namespace: 'shared', path: '/index', type: 'object', valueSchema: indexSchema }]
  component.agents[1].statePermissions = [{ namespace: 'shared', path: '/index', access: 'read' }]
  assert.equal(exportComponent(component, ['indexer'], 'Typed state port').dependencies.minimumPluginVersion, '0.8.0')
})

test('a member can declare a native submit schema for its non-handoff activation', async () => {
  const config = configWithHandoffs()
  config.agents.splice(1)
  const [member] = config.agents
  member.communication = {}
  member.execution.submitSchema = { type: 'object', required: ['summary', 'data'],
    properties: { summary: { type: 'string' }, data: indexSchema } }
  const body = 'The lookup needed no handoff.'
  const f = fixture({ defineNativeTool: defineTool, executeChild: async ({ invoke, tools, concluded }) => {
    const parameters = tools.find(tool => tool.name === 'rp_team_submit_internal').parameters
    assert.equal(parameters.properties.data.properties.entries.items.properties.ordinal.type, 'integer')
    await assert.rejects(() => invoke('rp_team_submit_internal', { summary: 'Missing rows', data: {} }), {
      code: 'INVALID_ARGS', message: /entries/u
    })
    await invoke('rp_team_submit_internal', { summary: 'Found nothing', data: { entries: [] } })
    assert.equal(concluded(), false)
    await invoke('rp_team_publish', { body })
  } })
  try {
    await f.configure(config)
    await f.startRootTurn()
    assert.equal((await f.runLocalDelivery()).body, body)
    assert.equal((await f.commitRootTurn(body)).run.phase, 'complete')
    assert.equal(f.spawnCount, 1)
  } finally {
    await f.dispose()
  }
})
