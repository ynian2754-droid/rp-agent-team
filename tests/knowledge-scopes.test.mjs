import assert from 'node:assert/strict'
import test from 'node:test'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { createAuthorToolsApi } from '../src/host/author-tools.mjs'
import { resolveAuthorParameters } from '../src/shared/author-parameters.mjs'
import { exportComponent } from '../src/shared/components.mjs'
import { createAgent, defaultTeamConfig, exportPreset, normalizeTeamConfig, parsePreset } from '../src/shared/schema.mjs'
import { CONVERSATION_ID, fixture } from './fixtures/native-turn.mjs'

const body = 'The reading room notices are in order.'
const members = ['Aster', 'Bryn']
const seen = (who, what, how = 'witnessed') => ({ who, how, ...(what === undefined ? {} : { what }) })
const event = (id, content, data) => ({ id, content, active: true, status: 'open', ...data })
const ledger = [
  event('listed', 'The reading room is open.', { known_to: ['Aster', 'Bryn', 'Cora'] }),
  event('mixed', 'The desk has a bell.', { known_to: ['Aster'], perceivers: [seen('Bryn')] }),
  event('fallback', 'The lamp is on.', { perceivers: [seen('Aster'), seen('Bryn', 'The lamp is on.')] }),
  event('conditional', 'Unseen cause of the creak.', { perceivers: [
    seen('Aster', 'The door creaked.', 'detectable'), seen('Bryn', 'The door creaked.', 'detectable'), seen('Cora', 'Third person’s private view.')
  ] }),
  event('missing-view', 'The chair moved.', { perceivers: [seen('Aster', undefined, 'detectable'), seen('Bryn', undefined, 'detectable')] }),
  event('divergent', 'Unseen cause of the movement.', { perceivers: [seen('Aster', 'An envelope moved.'), seen('Bryn', 'A sheet slipped.')] }),
  event('wrong-status', 'A closed note.', { known_to: members, status: 'closed' }),
  event('archived', 'An old archived note.', { known_to: members, active: false }),
  event('single', 'Aster knows the shelf number.', { known_to: ['Aster'] }),
  event('redacted-knowers', 'A protected item.', { known_to: members }),
  event('wrong-mode', 'An unguessed label.', { perceivers: [seen('Aster', undefined, 'guessed'), seen('Bryn', undefined, 'guessed')] }),
  event('blank-view', 'An empty clue.', { perceivers: [seen('Aster', ' ', 'detectable'), seen('Bryn', ' ', 'detectable')] }),
  event('redacted-view', 'Unseen cause of the noise.', { perceivers: [seen('Aster', 'Private source text.'), seen('Bryn')] })
]
const selves = {
  Aster: {
    plans: [{ text: 'Aster public note.' }, { private: true, text: 'Aster private note.' },
      { done: true, text: 'Completed note.' }, { done: true, text: 'Completed note with protected marker.' }]
  },
  Bryn: {
    nested: { public: { text: 'Bryn public note.' }, private: { private: true, text: 'Bryn private note.' } }
  },
  Cora: { text: 'Unselected person’s notes.' }
}
const commonIds = ['listed', 'mixed', 'fallback', 'conditional']
const scopeId = 'filtered-ledger'
const scopeSource = subjects => ({ type: 'scoped_records', scope: scopeId, subjects })
const permission = (path, access) => ({ namespace: 'shared', path, access })
const acl = [
  permission('/ledger', 'read'), permission('/ledger/9/known_to', 'none'), permission('/ledger/12/perceivers/0/what', 'none'),
  permission('/selves', 'read'), permission('/selves/Aster/plans/3/done', 'none')
]
const withGroup = 'group'
const withoutGroup = 'no-group'

function configForScopes() {
  const config = defaultTeamConfig()
  config.state = { definitions: [
    { namespace: 'shared', path: '/ledger', type: 'array', default: ledger },
    { namespace: 'shared', path: '/selves', type: 'object', default: selves }
  ] }
  config.memory = { collections: [{ id: 'ledger', name: 'Ledger', namespace: 'shared', path: '/ledger' }] }
  config.knowledge = {
    scopes: [{ id: scopeId, collection: 'ledger', knowers: [
      { list: '/known_to' }, { list: '/perceivers', who: '/who', mode: '/how', view: '/what' }
    ], knowingModes: ['witnessed'], conditionalModes: [{ mode: 'detectable', requires: 'view' }],
    activeWhen: { '/status': 'open' }, sameView: true,
    subjectMaps: [{ path: '/selves', privateField: '/private', doneField: '/done' }] }]
  }
  config.agents = [
    createAgent({ id: 'writer', name: 'Writer', outputAuthority: { user: true }, statePermissions: acl,
      context: { sources: [scopeSource({ fixed: ['Aster', 'Bryn', 'Aster'] })] },
      communication: { requestTo: ['reader'], receiveFrom: ['reader'], handoffs: [withGroup, withoutGroup].map(id => ({
        id, to: 'reader', mode: 'await', requestSelectors: id === withGroup ? ['/data/group'] : ['/summary']
      })) } }),
    createAgent({ id: 'reader', name: 'Reader', statePermissions: acl,
      context: { sources: [scopeSource({ fromRequest: '/group' })] },
      triggers: [{ type: 'requested_by_agent', from: ['writer'] }],
      communication: { requestFrom: ['writer'], sendTo: ['writer'] } })
  ]
  config.output = { agentId: 'writer' }
  return config
}

function assertGroupView(view, additional = []) {
  assert.equal(view.scope, scopeId)
  assert.deepEqual(view.subjects, members)
  assert.deepEqual(view.records.map(row => row.id), [...commonIds, ...additional])
  assert.equal(view.records.find(row => row.id === 'conditional').content, 'The door creaked.')
  const text = JSON.stringify(view)
  for (const forbidden of ['Cora', 'private view', 'Unseen cause', 'private note', 'Completed note', 'Unselected person', 'protected item', 'known_to', 'perceivers']) {
    assert.ok(!text.includes(forbidden), forbidden)
  }
  assert.match(JSON.stringify(view.subjectMaps), /Aster public note\./u)
  assert.match(JSON.stringify(view.subjectMaps), /Bryn public note\./u)
}

function nativeContext(specification) {
  const policy = specification.prompt[0].text
  const marker = '\n\nFiltered context packet:\n\n'
  return JSON.parse(policy.slice(policy.indexOf(marker) + marker.length))
}

test('native scoped records use group intersection, exact shared views, subject maps, and the projected active request', async () => {
  const config = configForScopes()
  assert.equal(exportPreset(config).dependencies.minimumPluginVersion, '0.9.0')
  assert.equal(normalizeTeamConfig(config).extensions, undefined)
  let fixedView
  let requested = 0
  const f = fixture({ defineNativeTool: defineTool, executeChild: async ({ specification, invoke }) => {
    const view = nativeContext(specification).scoped_records
    if (specification.prompt[0].text.includes('(id writer)')) {
      fixedView = view
      assertGroupView(fixedView)
      const send = (handoffId, group) => invoke('rp_team_request', { to: 'reader', handoffId, summary: 'Inspect', data: { group, privateHint: 'Do not send this.' } })
      assert.equal((await send(withGroup, ['Aster', 'Bryn', 'Bryn'])).summary, 'Read')
      assert.equal((await send(withGroup, ['Aster', 'Unknown person'])).summary, 'Read')
      assert.equal((await send(withoutGroup, members)).summary, 'Read')
      await invoke('rp_team_publish', { body })
      return
    }
    requested++
    if (requested === 1) assert.deepEqual(view, fixedView)
    else if (requested === 2) assert.deepEqual(view.records, [], 'an unknown group subject must not match other people’s records')
    else assert.equal(view, undefined, 'fromRequest must not recover a field removed by projection')
    await invoke('rp_team_submit_internal', { summary: 'Read' })
  } })
  try {
    await f.configure(config)
    await f.startRootTurn()
    assert.equal((await f.runLocalDelivery()).body, body)
    assert.equal((await f.commitRootTurn(body)).run.phase, 'complete')
    assert.equal(requested, 3)
  } finally {
    await f.dispose()
  }
})

function offlinePreview() {
  const saved = [...ledger, event('saved', 'A committed notice.', { known_to: members })]
  const staged = [...saved, event('staged', 'An unpublished notice.', { known_to: members })]
  const ctx = {
    eleckoiConversationsApi: {
      async details() { return { runtimeSessionId: 'local-preview', metadata: { characterName: 'Aster' } } },
      async authorState() { return { currentVariableStateJson: '{}', settingLibrary: { groups: [], entries: [] } } }
    },
    sessionQuery: { async observeSession() {
      return { events: [{ type: 'user/message', seq: 1, data: { id: 'user', role: 'user',
        content: 'Read the notice.', source: { kind: 'user' } } }], [Symbol.dispose]() {} }
    } },
    get llm() { throw new Error('Offline knowledge preview must not access model services') }
  }
  const preview = createAuthorToolsApi({
    ctx,
    getOptions() { throw new Error('Offline preview must not open native preset scopes') },
    readState: async () => ({ revision: 1, values: [
      { namespace: 'shared', path: '/ledger', value: saved, stagedValue: staged },
      { namespace: 'shared', path: '/selves', value: selves }
    ] })
  }).previewConfig
  const run = (config, incoming) => preview({ conversationId: 'local-conversation', config, inputText: 'Check.', incoming })
  return run
}

test('offline knowledge preview uses committed ACL-selected state and validates a supplied incoming example', async () => {
  const config = configForScopes()
  const preview = offlinePreview()
  const sample = { from: 'writer', to: 'reader', handoffId: withGroup, summary: 'Inspect', data: { group: members } }
  const unavailable = member => {
    assert.equal(member.context.scoped_records, undefined)
    assert.ok(member.missingSelections.some(row => row.type === 'scoped_records' && row.scope === scopeId))
  }
  const unsupplied = await preview(config)
  assertGroupView(unsupplied.members[0].context.scoped_records, ['saved'])
  unavailable(unsupplied.members[1])

  const authorized = await preview(config, sample)
  assert.deepEqual(authorized.members[1].context.scoped_records, authorized.members[0].context.scoped_records)
  const trimmed = await preview(config, { ...sample, handoffId: withoutGroup })
  unavailable(trimmed.members[1])
  const unauthorized = structuredClone(config)
  unauthorized.agents[0].communication.requestTo = []
  const rejected = await preview(unauthorized, sample)
  unavailable(rejected.members[1])
  assert.ok(rejected.issues.some(row => row.code === 'incoming-handoff-invalid'), 'an ACL-invalid example is reported')

  const withReferences = structuredClone(config)
  withReferences.agents[0].communication.handoffs[0].references = true
  const unresolved = await preview(withReferences, { ...sample, data: { group: { $ref: 'earlier#1' } } })
  unavailable(unresolved.members[1])
  assert.ok(unresolved.issues.some(row => row.code === 'incoming-handoff-unresolved'), 'an unavailable run reference is not fabricated in preview')

  const noAccess = structuredClone(config)
  noAccess.agents[1].statePermissions = [permission('/selves', 'read')]
  unavailable((await preview(noAccess, sample)).members[1])
})

test('character subjects keep their own private notes while sameView false can return distinct authorized views', async () => {
  const config = configForScopes()
  const preview = offlinePreview()
  config.agents[0].context.sources = [scopeSource({ character: true })]
  const single = (await preview(config)).members[0].context.scoped_records
  assert.deepEqual(single.subjects, ['Aster'])
  assert.deepEqual(single.records.map(row => row.id), [
    ...commonIds, 'divergent', 'single', 'saved'
  ])
  assert.equal(single.records.find(row => row.id === 'divergent').content, 'An envelope moved.')
  const privateView = JSON.stringify(single.subjectMaps)
  assert.match(privateView, /Aster private note\./u)
  assert.doesNotMatch(privateView, /Bryn|Cora|Completed note/u)

  config.agents[0].context.sources = [scopeSource({ fixed: members })]
  config.knowledge.scopes[0].sameView = false
  const different = (await preview(config)).members[0].context.scoped_records.records.find(row => row.id === 'divergent')
  assert.ok(different)
  const rendered = JSON.stringify(different)
  assert.match(rendered, /An envelope moved\./u)
  assert.match(rendered, /A sheet slipped\./u)
  assert.doesNotMatch(rendered, /Unseen cause/u)
})

test('knowledge declarations reject bad collection, pointers, knowing modes and subject choices with field diagnostics', () => {
  const cases = [
    ['collection', (config, scope) => { scope.collection = 'unregistered' }],
    ['list', (config, scope) => { scope.knowers[0].list = 'known.to' }],
    ['view', (config, scope) => { scope.knowers[1].view = '/wrong~pointer' }],
    ['requires', (config, scope) => { scope.conditionalModes[0].requires = 'label' }],
    ['conditionalModes', (config, scope) => { scope.conditionalModes[0].mode = 'witnessed' }],
    ['activeWhen', (config, scope) => { scope.activeWhen = { 'event.status': 'open' } }],
    ['subjectMaps', (config, scope) => { scope.subjectMaps[0].path = '/ledger' }],
    ['id', (config, scope) => { config.knowledge.scopes.push(structuredClone(scope)) }],
    ['scope', config => { config.agents[0].context.sources[0].scope = 'unregistered' }],
    ['subjects', config => { config.agents[0].context.sources[0].subjects.character = true }],
    ['fromRequest', config => { config.agents[1].context.sources[0].subjects.fromRequest = 'data.group' }]
  ]
  for (const [path, edit] of cases) {
    const config = configForScopes()
    edit(config, config.knowledge.scopes[0])
    assert.throws(() => normalizeTeamConfig(config), {
      code: 'RP_TEAM_INVALID_CONFIG', message: new RegExp(RegExp.escape(path), 'u')
    }, path)
  }
})

test('knowledge scopes round-trip in the full preset and follow excluded private backings', () => {
  const config = configForScopes()
  const namespace = 'private:reader'
  config.state.definitions = config.state.definitions.map(definition => ({ ...definition, namespace }))
  config.memory.collections[0].namespace = namespace
  config.authorParameters = [{
    id: 'roster', name: 'Roster', type: 'choice', default: 'full', bindings: [], options: [
      { value: 'full', label: 'Full' },
      { value: 'writer', label: 'Writer only', structure: { excludeAgents: ['reader'] } }
    ]
  }]
  const preset = exportPreset(config)
  assert.deepEqual(parsePreset(JSON.stringify(preset)), normalizeTeamConfig(config))
  assert.throws(() => exportComponent(config, ['writer'], 'Writer'), {
    code: 'RP_TEAM_COMPONENT_INVALID', message: /full team preset.*writer/u
  })
  const { config: effective } = resolveAuthorParameters(config, { roster: 'writer' })
  assert.deepEqual(effective.knowledge.scopes, [])
  assert.deepEqual(effective.memory.collections, [])
  assert.deepEqual(effective.agents[0].context.sources, [])
})
