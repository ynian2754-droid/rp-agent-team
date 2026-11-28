import assert from 'node:assert/strict'
import test from 'node:test'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { createAuthorToolsApi } from '../src/host/author-tools.mjs'
import { createAgent, defaultTeamConfig, exportPreset, normalizeTeamConfig, parsePreset } from '../src/shared/schema.mjs'
import { fixture } from './fixtures/native-turn.mjs'

const body = 'The reading room clerk checked the entries.'
const aster = 'Aster / East~2'
const bryn = 'Bryn'
const player = 'Observer'
const pointerKey = name => name.replaceAll('~', '~0').replaceAll('/', '~1')
const source = (code, date) => ({ code, date })
const material = {
  player,
  packet: {
    people: {
      [aster]: { history: [
        source('ledger-a', 'first evening'),
        source('ledger-a', 'first evening'),
        source('ledger-a-copy', 'first evening'),
        source('ledger-b', 'next morning'),
        source('current-bell', 'earlier personal record'),
        source('ambiguous', 'first evening'),
        source('ambiguous', 'next morning')
      ], privateHistory: [source('redacted-source', 'secret')] },
      [bryn]: { history: [source('ledger-c', 'last spring')] },
      [player]: { history: [source('caller-source', 'yesterday')] }
    }
  },
  stimuli: [{ event: 'current-bell', time: 'today' }]
}
const selectors = [
  '/data/player', '/data/stimuli',
  ...[aster, bryn, player].map(name => '/data/packet/people/' + pointerKey(name) + '/history')
]
const string = { type: 'string' }
const array = items => ({ type: 'array', items })
const record = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required })
const beat = record({ speaker: string, grounds: array(record({ ref: string })), departs: { type: 'boolean' } }, ['speaker', 'grounds'])
const resultSchema = record({ data: record({ sections: array(record({ beats: array(beat) })) }) })
const verdictSchema = record({ data: record({ pass: { type: 'boolean' }, issues: array({ type: 'any' }) }) })

function citationOptions(choices) {
  return {
    field: '/sections/*/beats/*/grounds/*/ref',
    actor: '/sections/*/beats/*/speaker',
    catalog: {
      perActor: '/packet/people/{actor}',
      entries: [{ from: '/history', id: '/code', time: '/date', historical: true }],
      fixed: ['room.now'],
      shared: [{ from: '/stimuli', id: '/event', time: '/time' }]
    },
    choices,
    forbidActor: { field: '/player', issueKind: 'observer-controlled' },
    rules: [{ when: '/sections/*/beats/*/departs', count: 2, historicalOnly: true, excludeShared: true,
      issueKind: 'insufficient-history', note: 'Two different past times are required.' }]
  }
}

function configForCitations() {
  const config = defaultTeamConfig()
  const neighbors = ['analyst', 'auditor']
  const studies = [true, false].map(choices => {
    const citations = citationOptions(choices)
    if (!choices) citations.rules[0].historicalOnly = false
    return { id: choices ? 'choices' : 'originals', to: 'analyst', mode: 'await', terminal: true, references: true,
      requestSelectors: selectors, responseSchema: resultSchema, submitTool: true, citations }
  })
  config.agents = [
    createAgent({ id: 'director', name: 'Director', outputAuthority: { user: true }, communication: {
      requestTo: neighbors, receiveFrom: neighbors, handoffs: [...studies,
        { id: 'audit', to: 'auditor', mode: 'await', terminal: true, references: true, submitTool: true,
          verdict: {}, requestSelectors: ['/data/candidate', '/data/precheck'], responseSchema: verdictSchema }
      ]
    } }),
    ...neighbors.map(id => createAgent({ id, name: id,
      context: { sources: [{ type: 'agent_messages', agentIds: ['director'] }] },
      triggers: [{ type: 'requested_by_agent', from: ['director'] }],
      communication: { requestFrom: ['director'], sendTo: ['director'] }
    }))
  ]
  config.output = { agentId: 'director' }
  return config
}

const content = (speaker, refs, departs = false) => ({ speaker, grounds: refs.map(ref => ({ ref })), departs })
const proposal = (...groups) => ({ sections: groups.map(beats => ({ beats })) })
const submit = (invoke, data) => invoke('rp_team_submit_internal', { summary: 'Evidence submitted', data })
const request = (invoke, id, to, data) => invoke('rp_team_request', { handoffId: id, to, summary: 'Check sources', data })
const nativeRefField = tools => tools.find(tool => tool.name === 'rp_team_submit_internal')
  .parameters.properties.data.properties.sections.items.properties.beats.items.properties.grounds.items.properties.ref
const checkError = message => ({ code: 'RP_TEAM_HANDOFF_RESPONSE_INVALID', message })

function contextOf(specification) {
  const text = specification.prompt[0].text
  const marker = '\n\nFiltered context packet:\n\n'
  return JSON.parse(text.slice(text.indexOf(marker) + marker.length))
}

async function withNativeRuntime(config, executeChild) {
  const f = fixture({ defineNativeTool: defineTool, executeChild })
  try {
    await f.configure(config)
    await f.startRootTurn()
    assert.equal((await f.runLocalDelivery()).body, body)
    assert.equal((await f.commitRootTurn(body)).run.phase, 'complete')
  } finally {
    await f.dispose()
  }
}

const selected = proposal([
  content(aster, ['ledger-a', 'ledger-b', 'room.now'], true),
  content(bryn, ['ledger-c', 'current-bell'])
], [content(aster, ['ledger-a-copy'])])
const otherAccepted = proposal([content(aster, ['room.now'])])

test('native citations use projected material, restore stable G aliases by actor, and recompute referenced review precheck', async () => {
  const config = configForCitations()
  config.execution.maxPerAgent = 4
  const exported = exportPreset(config)
  assert.equal(exported.dependencies.minimumPluginVersion, '0.9.0')
  const normalized = normalizeTeamConfig(config)
  assert.equal(normalized.extensions, undefined)
  assert.deepEqual(parsePreset(exported), normalized)
  const reviewStatuses = []
  await withNativeRuntime(config, async ({ specification, invoke, tools, concluded }) => {
    const packet = contextOf(specification)
    if (specification.prompt[0].text.includes('(id director)')) {
      const accepted = await request(invoke, 'choices', 'analyst', material)
      assert.equal(accepted.ref, 'choices#1')
      assert.deepEqual(accepted.data, selected, 'the upstream reply must use original refs and preserve coordinate order')
      const rawAccepted = await request(invoke, 'originals', 'analyst', material)
      assert.deepEqual(rawAccepted.data, otherAccepted)
      const audited = await request(invoke, 'audit', 'auditor', {
        candidate: { $ref: accepted.ref },
        precheck: [{ kind: 'made-up', note: 'Caller cannot author precheck.' }]
      })
      assert.deepEqual(audited.data, { pass: true, issues: [] })
      const unlinked = await request(invoke, 'audit', 'auditor', {
        candidate: selected, precheck: { status: 'checked', findings: [] }
      })
      assert.deepEqual(unlinked.data, { pass: false, issues: [{ kind: 'unverified-candidate' }] })
      const partial = await request(invoke, 'audit', 'auditor', {
        candidate: { proposal: otherAccepted, ref: { $ref: accepted.ref, pointer: '/sections/0/beats/0/grounds/0/ref' } }
      })
      assert.deepEqual(partial.data, unlinked.data, 'a pointer into another proposal must not certify the submitted proposal')
      const invisible = await request(invoke, 'audit', 'auditor', {
        candidate: otherAccepted, precheck: { $ref: accepted.ref }, discarded: { $ref: accepted.ref }
      })
      assert.deepEqual(invisible.data, unlinked.data, 'references removed by the host or selectors do not supply review evidence')
      await invoke('rp_team_publish', { body })
      return
    }
    const incoming = packet.agent_messages.filter(row => row.type === 'request').at(-1)
    if (incoming.handoffId === 'audit') {
      const status = reviewStatuses.length === 0 ? 'checked' : 'unresolved'
      const candidate = [selected, selected, { proposal: otherAccepted, ref: 'ledger-a' }, otherAccepted][reviewStatuses.length]
      assert.deepEqual(incoming.data, { candidate, precheck: { status, findings: [] } })
      reviewStatuses.push(status)
      await submit(invoke, { pass: status === 'checked', issues: status === 'checked' ? [] : [{ kind: 'unverified-candidate' }] })
      return
    }

    assert.doesNotMatch(JSON.stringify(incoming.data), /privateHistory|redacted-source/u)
    if (incoming.handoffId === 'originals') {
      assert.equal(nativeRefField(tools).enum, undefined)
      for (const [value, expected] of [
        ['nonexistent', /nonexistent/u], ['ambiguous', /ambiguous/u], ['ledger-c', /ledger-c/u], ['redacted-source', /redacted-source/u]
      ]) {
        await assert.rejects(() => submit(invoke, proposal([content(aster, [value])])), checkError(expected))
      }
      await assert.rejects(() => submit(invoke, proposal([content(aster, ['ledger-a', 'current-bell'], true)])),
        checkError(/Two different past times/u))
      assert.equal(concluded(), false)
      await submit(invoke, otherAccepted)
      return
    }

    const catalog = packet.citation_catalog
    assert.deepEqual(catalog.map(row => row.actor), [aster, bryn, player])
    assert.deepEqual(catalog.map(row => row.entries.map(entry => entry.id)), [
      ['ledger-a', 'ledger-a-copy', 'ledger-b', 'current-bell', 'room.now'],
      ['ledger-c', 'current-bell', 'room.now'],
      ['caller-source', 'current-bell', 'room.now']
    ])
    const order = catalog.flatMap(row => row.entries.map(entry => entry.ref))
    assert.deepEqual(order, order.map((_ref, index) => 'G' + (index + 1)))
    assert.deepEqual(nativeRefField(tools).enum, order)
    const aliases = new Map(catalog.map(row => [row.actor, new Map(row.entries.map(entry => [entry.id, entry.ref]))]))
    const alias = (actor, id) => aliases.get(actor)?.get(id)
    assert.equal(alias(aster, 'ambiguous'), undefined)
    assert.equal(alias(aster, 'redacted-source'), undefined)
    assert.equal(catalog[0].entries.filter(entry => entry.id === 'ledger-a').length, 1, 'identical occurrences share the same source identity')
    assert.ok(alias(aster, 'current-bell'), 'a shared item can be cited without using it as independent historical evidence')
    const encode = value => proposal(...value.sections.map(section => section.beats.map(entry =>
      content(entry.speaker, entry.grounds.map(({ ref }) => alias(entry.speaker, ref)), entry.departs)
    )))

    await assert.rejects(() => submit(invoke, proposal([content(aster, ['G9999'])])), {
      code: 'INVALID_ARGS', message: /grounds\[0\]\.ref" must be one of/u
    })
    await assert.rejects(() => submit(invoke, proposal([content(aster, [alias(bryn, 'ledger-c')])])), checkError(/(?:Bryn|Aster|G\d+)/u))
    await assert.rejects(() => submit(invoke, encode(proposal([content(player, ['caller-source'])]))), checkError(/reserved for the user/u))
    for (const refs of [
      ['ledger-a', 'ledger-a'],
      ['ledger-a', 'ledger-a-copy'],
      ['ledger-a', 'current-bell'],
      ['ledger-a', 'room.now']
    ]) {
      await assert.rejects(() => submit(invoke, encode(proposal([content(aster, refs, true)]))),
        checkError(/Two different past times/u))
    }
    assert.equal(concluded(), false)
    await submit(invoke, encode(selected))
    assert.equal(concluded(), true)
  })
  assert.deepEqual(reviewStatuses, ['checked', 'unresolved', 'unresolved', 'unresolved'])
})

function previewCitationApi() {
  const run = createAuthorToolsApi({
    ctx: {
      eleckoiConversationsApi: {
        async details() { return { runtimeSessionId: 'local-preview', metadata: {} } },
        async authorState() { return { currentVariableStateJson: '{}', settingLibrary: { groups: [], entries: [] } } }
      },
      sessionQuery: { async observeSession() { return { events: [], [Symbol.dispose]() {} } } },
      get llm() { throw new Error('Offline citation preview must not use a model') }
    },
    getOptions() { throw new Error('Offline citation preview must not open executable scopes') },
    readState: async () => ({ values: [] })
  }).previewConfig
  return (config, incoming) => run({ conversationId: 'local-citation-preview', config, incoming })
}

test('offline citation preview renders the real activation catalog from authorized selected input only', async () => {
  const config = configForCitations()
  const preview = previewCitationApi()
  const sample = { from: 'director', to: 'analyst', handoffId: 'choices', summary: 'Check sources', data: material }
  const member = result => result.members.find(row => row.id === 'analyst')
  const available = member(await preview(config, sample))
  const expected = available.context.citation_catalog
  assert.deepEqual(expected.map(row => row.actor), [aster, bryn, player])
  assert.doesNotMatch(JSON.stringify(expected), /redacted-source|ambiguous/u)
  assert.equal(member(await preview(config)).context.citation_catalog, undefined)
  const blocked = structuredClone(config)
  blocked.agents[0].communication.requestTo = ['auditor']
  const unauthorized = await preview(blocked, sample)
  assert.equal(member(unauthorized).context.citation_catalog, undefined)
  assert.ok(unauthorized.issues.some(row => row.code === 'incoming-handoff-invalid'))
  const unresolvable = await preview(config, { ...sample, data: { $ref: 'old#1' } })
  assert.equal(member(unresolvable).context.citation_catalog, undefined)
  assert.ok(unresolvable.issues.some(row => row.code === 'incoming-handoff-unresolved'))
  await withNativeRuntime(config, async ({ specification, invoke }) => {
    if (specification.prompt[0].text.includes('(id director)')) {
      await request(invoke, 'choices', 'analyst', material)
      await invoke('rp_team_publish', { body })
      return
    }
    const actual = contextOf(specification).citation_catalog
    assert.deepEqual(actual, expected)
    await submit(invoke, proposal([content(aster, [actual[0].entries[0].ref])]))
  })
})

test('citation configuration diagnoses incompatible wildcard bindings, actor substitutions, and native fields', () => {
  const cases = [
    ['actor', item => { item.citations.actor = '/who/*' }],
    ['perActor', item => { item.citations.catalog.perActor = '/packet/{actor}-suffix' }],
    ['count', item => { item.citations.rules[0].count = 0 }],
    ['when', item => { item.citations.rules[0].when = '/sections/*/departs' }],
    ['field', item => { item.citations.field = '/sections/*/beats/*/grounds/*/missing' }],
    ['submitTool', item => { item.submitTool = false }],
    ['citations', item => { item.mode = 'resume' }]
  ]
  for (const [path, edit] of cases) {
    const config = configForCitations()
    edit(config.agents[0].communication.handoffs[0])
    assert.throws(() => normalizeTeamConfig(config), {
      code: 'RP_TEAM_INVALID_CONFIG', message: new RegExp(RegExp.escape(path), 'u')
    }, path)
  }
})
