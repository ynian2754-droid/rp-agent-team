import assert from 'node:assert/strict'
import test from 'node:test'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { createAgent, defaultTeamConfig, exportPreset, normalizeTeamConfig, parsePreset } from '../src/shared/schema.mjs'
import { CONVERSATION_ID, ROOT_SESSION_ID, fixture } from './fixtures/native-turn.mjs'

const exactQuote = 'The teal notice curls.'
const duplicateQuote = 'The evening clock chimed.'
const publishedText = exactQuote + '\n\n' + duplicateQuote
const hiddenPassage = 'An older passage outside the selected history window.'
const draftOnly = 'A private draft inventory is not yet published.'
const nonSurface = 'A non-surface assistant projection.'
const userOnly = 'This is the current user text.'
const lateAssistant = 'This newer text was not in the activation source snapshot.'
const finalBody = 'The reading room entries have been checked.'
const text = { type: 'string' }
const array = items => ({ type: 'array', items })
const object = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required })
const status = { type: 'string', enum: ['pending', 'shown', 'trace'] }
const sourceKind = { type: 'string', enum: ['transcript', 'retelling', 'summary', 'event'] }
const permission = (path, access) => ({ namespace: 'shared', path, access })
const record = (id, fields = {}) => ({
  id, content: 'Stored record ' + id, source: 'event', storyTime: 'first evening',
  shown: 'shown', weight: 'routine', active: true, ...fields
})
const original = [
  record('earlier-archived', { active: false }),
  record('eligible-after-status', { shown: 'pending' }),
  record('turning', { weight: 'turning' }),
  record('no-cover'),
  record('existing-transcript', { source: 'transcript', content: duplicateQuote }),
  record('cover-of-turning', { source: 'summary', covers: ['turning'] }),
  record('earlier-summary', { source: 'summary', covers: ['no-cover'], active: false }),
  record('hidden-record'),
  record('sole-cover', { source: 'summary', covers: ['existing-transcript'] })
]
const marker = { latest: 'not yet set' }
const policy = {
  sourceField: '/source', transcriptSources: ['transcript', 'retelling'], summarySource: 'summary',
  quoteField: '/quote', sourceIdField: '/sourceId', contentFrom: 'quote', dedupeBy: ['/storyTime', '/content'],
  maxOps: 4,
  archive: { requireCoveringSummary: { coversField: '/covers' }, forbidWhen: [{ field: '/weight', equals: 'turning' }],
    requireStatusIn: { field: '/shown', values: ['shown', 'trace'] } }
}
const argumentsSchema = object({
  summary: text, data: { type: 'object' }, writes: array({ type: 'any' }), appends: array(object({
    collectionId: text, key: text, record: { type: 'object' }, sourceId: text, quote: text
  }, ['collectionId', 'record']))
}, ['summary', 'data'])
const history = { type: 'recent_history', limit: 1 }
const drafts = { type: 'drafts', agentIds: ['writer'] }

function configForProvenance() {
  const config = defaultTeamConfig()
  config.state = { definitions: [
    { namespace: 'shared', path: '/ledger', type: 'array', default: original, valueSchema: array(object({
      content: text, source: sourceKind, storyTime: text, shown: status, weight: text,
      active: { type: 'boolean' }, covers: array(text), relatedTranscript: text
    }, ['content', 'source', 'storyTime', 'shown', 'active'])) },
    { namespace: 'shared', path: '/marker', type: 'object', default: marker },
    { namespace: 'shared', path: '/forbidden', type: 'string', default: 'private' }
  ] }
  config.memory = { collections: [{ id: 'ledger', name: 'Reading ledger', namespace: 'shared', path: '/ledger' }] }
  config.agents = [
    createAgent({ id: 'writer', name: 'Writer', outputAuthority: { user: true }, communication: {
      requestTo: ['recorder'], sendTo: ['recorder'], receiveFrom: ['recorder'], handoffs: [{
        id: 'archive', to: 'recorder', mode: 'await', terminal: true, submitTool: true, submitSchema: argumentsSchema,
        responseSchema: object({ data: object({ transcript: text, summary: text }) }), provenance: policy
      }]
    } }),
    createAgent({ id: 'recorder', name: 'Recorder', outputAuthority: { state: true },
      statePermissions: [permission('/ledger', 'readwrite'), permission('/ledger/7', 'none'), permission('/marker', 'readwrite')],
      context: { sources: [history, drafts, { type: 'agent_messages', agentIds: ['writer'] }] },
      triggers: [{ type: 'requested_by_agent', from: ['writer'] }],
      communication: { requestFrom: ['writer'], sendTo: ['writer'], receiveFrom: ['writer'] }
    })
  ]
  config.output = { agentId: 'writer' }
  return config
}

const local = key => ({ $local: key })
const change = (path, value, expectedVersion = 0) => ({ namespace: 'shared', path, value, expectedVersion })
const append = (key, record, extra) => ({ collectionId: 'ledger', key, record, ...extra })
const transcript = (key, quote, storyTime, sourceId = 'published-1', fields = {}) => append(key, {
  source: 'transcript', storyTime, shown: 'shown', weight: 'routine', ...fields
}, { sourceId, quote })
const covering = (key, ids, extra = {}) => append(key, {
  source: 'summary', storyTime: 'next morning', content: 'The recorder condenses checked events.', shown: 'trace', covers: ids, ...extra
})
const submit = (invoke, args) => invoke('rp_team_submit_internal', { summary: 'Recorded', ...args })
const read = (invoke, path) => invoke('rp_team_read_state', { namespace: 'shared', path })
const invalid = (message = undefined) => ({ code: 'RP_TEAM_INVALID_REQUEST', ...(message ? { message } : {}) })

function packetOf(specification) {
  const policy = specification.prompt[0].text
  const marker = '\n\nFiltered context packet:\n\n'
  return JSON.parse(policy.slice(policy.indexOf(marker) + marker.length))
}

test('a native provenance submission verifies frozen selected publication text and archives using the batch overlay', async () => {
  const config = configForProvenance()
  assert.equal(normalizeTeamConfig(config).extensions, undefined)
  assert.deepEqual(parsePreset(exportPreset(config)), normalizeTeamConfig(config))
  let returned
  let draftId
  const f = fixture({
    defineNativeTool: defineTool, currentInput: userOnly, priorAssistant: publishedText,
    executeChild: async ({ specification, tools, invoke, concluded }) => {
      const packet = packetOf(specification)
      if (specification.prompt[0].text.includes('(id writer)')) {
        const draft = await invoke('rp_team_save_draft', { text: draftOnly, visibleTo: ['recorder'] })
        draftId = draft.draftId
        returned = await invoke('rp_team_request', { to: 'recorder', handoffId: 'archive', summary: 'Check excerpts' })
        assert.equal(returned.summary, 'Recorded')
        await invoke('rp_team_publish', { body: finalBody })
        return
      }

      assert.deepEqual(packet.published_sources, [{ id: 'published-1', text: publishedText }])
      assert.match(JSON.stringify(packet.drafts), /private draft inventory/u)
      assert.doesNotMatch(JSON.stringify(packet.published_sources), /private draft|older passage|non-surface|current user text/u)
      const appends = tools.find(tool => tool.name === 'rp_team_submit_internal').parameters.properties.appends
      assert.deepEqual(appends.items.required, ['collectionId', 'record'])
      assert.equal(appends.items.properties.sourceId.type, 'string')

      // Make the root Session receive a newer assistant event only after this activation began.
      await f.rootAgent.session.append('assistant/message', { turn: 1, message: {
        id: 'late-uncommitted', role: 'assistant', content: [{ type: 'text', text: lateAssistant }]
      } })
      const prior = (await read(invoke, '/ledger')).value
      const assertIntact = async label => {
        assert.equal(concluded(), false, label)
        assert.deepEqual((await read(invoke, '/marker')).value, marker, label)
        assert.deepEqual((await read(invoke, '/ledger')).value, prior, label)
      }
      const validExcerpt = transcript('excerpt', exactQuote, 'next morning', 'published-1', {
        content: 'Submitted paraphrase must be replaced by the host.'
      })
      const updateMarker = change('/marker/latest', 'Do not stage a rejected batch.')
      const reject = async (label, batch, expected = invalid()) => {
        await assert.rejects(() => submit(invoke, { data: { transcript: 'unused', summary: 'unused' },
          writes: [updateMarker], ...batch }), expected, label)
        await assertIntact(label)
      }
      for (const [label, excerpt] of [
        ['unknown ID', transcript('bad', exactQuote, 'next morning', 'published-999')],
        ['hidden old history', transcript('bad', hiddenPassage, 'next morning')],
        ['user input', transcript('bad', userOnly, 'next morning')],
        ['non-surface history', transcript('bad', nonSurface, 'next morning')],
        ['private draft text', transcript('bad', draftOnly, 'next morning')],
        ['private draft ID', transcript('bad', draftOnly, 'next morning', draftId)],
        ['late unpublished text', transcript('bad', lateAssistant, 'next morning')],
        ['late ID', transcript('bad', lateAssistant, 'next morning', 'published-2')],
        ['modified quote', transcript('bad', 'The teal NOTICE curls.', 'next morning')],
        ['empty quote', transcript('bad', '  ', 'next morning')],
        ['duplicate prior record', transcript('bad', duplicateQuote, 'first evening')]
      ]) {
        await reject(label, { appends: [transcript('first', exactQuote, 'other time'), excerpt] }, invalid(/\/appends\/1/u))
      }
      await reject('duplicate inside the batch', { appends: [validExcerpt, transcript('dup', exactQuote, 'next morning')] },
        invalid(/\/appends\/1/u))
      await reject('too many operations', {
        appends: Array.from({ length: 5 }, (_, index) => transcript('new-' + index, exactQuote, 'date ' + index))
      }, invalid(/(?:maxOps|at most|more than|operation)/iu))
      await reject('record writes count towards the same limit as appends', {
        writes: [updateMarker, change('/ledger/1/shown', 'trace')],
        appends: Array.from({ length: 4 }, (_, index) => transcript('new-' + index, exactQuote, 'date ' + index))
      }, invalid(/(?:maxOps|at most|more than|operation)/iu))

      await reject('protected event', { writes: [updateMarker, change('/ledger/2/active', false)], appends: [validExcerpt] }, invalid(/\/writes\/1/u))
      await reject('status outside allowed range', {
        writes: [updateMarker, change('/ledger/1/active', false)],
        appends: [validExcerpt, covering('cover', ['eligible-after-status'])]
      }, invalid(/\/writes\/1/u))
      await reject('absence of a surviving covering summary', { writes: [updateMarker, change('/ledger/3/active', false)], appends: [validExcerpt] },
        invalid(/\/writes\/1/u))
      await reject('a newly appended inactive summary cannot authorize archive', {
        writes: [updateMarker, change('/ledger/3/active', false)],
        appends: [validExcerpt, covering('inactive-cover', ['no-cover'], { active: false })]
      }, invalid(/\/appends\/1\/record\/active/u))
      await reject('an archived covering summary cannot authorize another archive in the same batch', {
        writes: [updateMarker, change('/ledger/4/active', false), change('/ledger/8/active', false)],
        appends: [covering('replacement-cover', ['sole-cover'])]
      }, invalid(/\/writes\/1/u))
      await reject('summary cannot cover a hidden record', { appends: [validExcerpt, covering('bad', ['hidden-record'])] },
        invalid(/\/appends\/1/u))
      await reject('a whole row cannot bypass archive checks', { writes: [updateMarker, change('/ledger/2', { ...original[2], active: false })], appends: [validExcerpt] },
        invalid(/\/writes\/1/u))
      await reject('a whole collection cannot bypass archive checks', { writes: [updateMarker, change('/ledger', [original[0]])] },
        invalid(/\/writes\/1/u))
      await reject('provenance cannot grant permission to an unrelated state path', { writes: [updateMarker, change('/forbidden', 'changed')], appends: [validExcerpt] },
        { code: 'RP_TEAM_STATE_FORBIDDEN' })
      await reject('archive compares the exact physical leaf version', {
        writes: [updateMarker, change('/ledger/1/shown', 'trace'), change('/ledger/1/active', false, 42)],
        appends: [validExcerpt, covering('cover', ['eligible-after-status'])]
      }, { code: 'RP_TEAM_STATE_CONFLICT' })

      const shown = await read(invoke, '/ledger/1/shown')
      const active = await read(invoke, '/ledger/1/active')
      assert.equal(shown.value, 'pending')
      assert.equal(active.value, true)
      await submit(invoke, {
        data: { transcript: local('excerpt'), summary: local('cover') },
        writes: [change('/marker/latest', local('excerpt')), change('/ledger/1/shown', 'trace', shown.version),
          change('/ledger/1/active', false, active.version)],
        appends: [validExcerpt, covering('cover', ['eligible-after-status'], { relatedTranscript: local('excerpt') })]
      })
      assert.equal(concluded(), true)
    }
  })
  try {
    const rootEvents = f.sessionEvents.get(ROOT_SESSION_ID)
    rootEvents.unshift({ type: 'assistant/message', seq: 0, data: { turn: 0, message: {
      id: 'old-hidden', role: 'assistant', content: [{ type: 'text', text: hiddenPassage }]
    } } })
    rootEvents.push({ type: 'assistant/message', seq: 5, surfaceOp: 'replace', data: { turn: 0, message: {
      id: 'not-on-surface', role: 'assistant', content: [{ type: 'text', text: nonSurface }]
    } } })
    await f.configure(config)
    await f.startRootTurn()
    assert.equal((await f.runLocalDelivery()).body, finalBody)
    assert.equal(f.stageCalls.length, 1)
    const { stateStore } = f.runtime.authoring
    const target = { conversationId: CONVERSATION_ID, runId: f.stageCalls[0].runId }
    assert.equal(stateStore.status(target).status, 'pending')
    assert.equal(stateStore.committedSnapshot(target).namespaces.shared, undefined)
    assert.equal((await f.commitRootTurn(finalBody)).run.phase, 'complete')
    assert.equal(stateStore.status(target).status, 'committed')
    const committed = stateStore.committedSnapshot(target).namespaces.shared
    assert.deepEqual(committed.ledger.slice(0, original.length), [
      original[0], { ...original[1], shown: 'trace', active: false }, ...original.slice(2)
    ])
    const appended = committed.ledger.slice(original.length)
    assert.deepEqual(appended.map(row => row.id), [returned.data.transcript, returned.data.summary])
    assert.equal(appended[0].content, exactQuote)
    assert.deepEqual(appended[1].covers, ['eligible-after-status'])
    assert.equal(appended[1].relatedTranscript, appended[0].id)
    assert.deepEqual(committed.marker, { latest: appended[0].id })
  } finally {
    await f.dispose()
  }
})

test('a standalone native provenance submit uses the member’s full-history selection', async () => {
  const config = configForProvenance()
  const [writer] = config.agents
  config.agents = [writer]
  writer.communication = {}
  writer.context.sources = [{ type: 'full_history' }]
  writer.outputAuthority.state = true
  writer.statePermissions = [permission('/ledger', 'readwrite')]
  writer.execution = { submitSchema: argumentsSchema, provenance: policy }
  const f = fixture({ defineNativeTool: defineTool, priorAssistant: publishedText,
    executeChild: async ({ specification, invoke, concluded }) => {
      assert.deepEqual(packetOf(specification).published_sources, [{ id: 'published-1', text: publishedText }])
      await submit(invoke, { data: {}, appends: [transcript('excerpt', exactQuote, 'another day')] })
      assert.equal(concluded(), false, 'a standalone internal receipt leaves the publisher active')
      await invoke('rp_team_publish', { body: finalBody })
    }
  })
  try {
    await f.configure(config)
    await f.startRootTurn()
    assert.equal((await f.runLocalDelivery()).body, finalBody)
    assert.equal((await f.commitRootTurn(finalBody)).run.phase, 'complete')
    const ledger = f.runtime.authoring.stateStore.committedSnapshot({ conversationId: CONVERSATION_ID }).namespaces.shared.ledger
    assert.equal(ledger.length, original.length + 1)
    assert.equal(ledger.at(-1).content, exactQuote)
  } finally {
    await f.dispose()
  }
})

test('generic provenance declarations round-trip, require typed-submit opt-in and locate invalid fields', () => {
  const config = configForProvenance()
  const authored = config.agents[0].communication.handoffs[0]
  const legacyTarget = structuredClone(config)
  delete legacyTarget.agents[0].communication.handoffs[0].provenance
  const published = exportPreset(config)
  assert.equal(published.dependencies.minimumPluginVersion, '0.9.0')
  assert.deepEqual(parsePreset(published).agents[0].communication.handoffs[0].provenance, authored.provenance)
  for (const [path, update] of [
    ['provenance', rule => { rule.submitTool = false; delete rule.submitSchema }],
    ['appends', rule => { delete rule.submitSchema.properties.appends }],
    ['quoteField', rule => { rule.provenance.quoteField = 'quote.path' }],
    ['transcriptSources', rule => { rule.provenance.transcriptSources.push('summary') }],
    ['contentFrom', rule => { rule.provenance.contentFrom = 'summary' }],
    ['maxOps', rule => { rule.provenance.maxOps = 0 }],
    ['requireStatusIn', rule => { rule.provenance.archive.requireStatusIn.values = [] }]
  ]) {
    const candidate = structuredClone(config)
    update(candidate.agents[0].communication.handoffs[0])
    assert.throws(() => normalizeTeamConfig(candidate), {
      code: 'RP_TEAM_INVALID_CONFIG', message: new RegExp(RegExp.escape(path), 'u')
    }, path)
  }
  assert.equal(normalizeTeamConfig(legacyTarget).agents[0].communication.handoffs[0].provenance, undefined)
})
