import assert from 'node:assert/strict'
import test from 'node:test'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { createAgent, defaultTeamConfig, exportPreset, normalizeTeamConfig, parsePreset } from '../src/shared/schema.mjs'
import { CONVERSATION_ID, fixture } from './fixtures/native-turn.mjs'

const status = { full: 'shown', partial: 'trace', none: 'unshown', keepPending: 'pending' }
const historical = { id: 'old-record', content: 'The old notice still hangs.', shown: 'pending', source: 'event', active: true }
const replacement = { id: 'direct-state', content: 'This row was inserted with a plain write.', shown: 'pending', source: 'event', active: true }
const text = { type: 'string' }
const object = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required })
const array = items => ({ type: 'array', items })
const proofEntry = object({ event: text, coverage: { type: 'string', enum: ['full', 'partial'] }, quotes: array(text) })
const reviewData = withProof => object({
  pass: { type: 'boolean' }, issues: array(object({ kind: text, quote: text, note: text }, ['kind', 'quote'])),
  ...(withProof ? { presentation: array(proofEntry) } : {})
}, ['pass', 'issues'])
const submitSchema = object({ summary: text, data: { type: 'any' }, appends: array({ type: 'any' }) }, ['summary', 'data'])
const permission = (path, access) => ({ namespace: 'shared', path, access })
const readLedger = [permission('/ledger', 'read')]

function configuration(proof = 'writer', { group = false, restrictWriter = [] } = {}) {
  const config = defaultTeamConfig()
  const reviewers = group ? ['checker', 'copy-checker'] : ['checker']
  const neighbors = ['recorder', ...reviewers]
  config.state = { definitions: [{
    namespace: 'shared', path: '/ledger', type: 'array', default: [historical],
    valueSchema: array(object({ shown: { type: 'string', enum: Object.values(status) } }, ['shown']))
  }] }
  config.memory = { collections: [{ id: 'ledger', name: 'Review ledger', namespace: 'shared', path: '/ledger' }] }
  config.presentation = {
    collection: 'ledger', statusField: '/shown', candidates: { statusIn: ['pending', 'shown'] },
    values: status, excludeSources: { field: '/source', values: ['internal'] }, proof,
    downgradeIssueKinds: ['unsupported-fact']
  }
  config.agents = [
    createAgent({ id: 'writer', name: 'Writer', outputAuthority: { user: true },
      statePermissions: [...readLedger, ...restrictWriter], communication: {
        requestTo: neighbors, receiveFrom: neighbors,
        handoffs: [
          { id: 'collect', to: 'recorder', mode: 'await', terminal: true, submitTool: true, submitSchema,
            responseSchema: object({ data: object({ ids: { type: 'object' } }) }) },
          ...reviewers.map(id => ({
            id: id === 'checker' ? 'review' : 'copy-review', to: id, mode: 'await', terminal: true,
            references: true, submitTool: true, verdict: { quoteFrom: '/draft' },
            responseSchema: object({ data: reviewData(proof === 'review') }),
            ...(group ? { group: 'draft-verdicts' } : {})
          }))
        ]
      }
    }),
    ...neighbors.map(id => createAgent({ id, name: id, outputAuthority: { state: id === 'recorder' },
      statePermissions: id === 'recorder' ? [permission('/ledger', 'readwrite')] : readLedger,
      context: { sources: [{ type: 'agent_messages', agentIds: ['writer'] }] },
      triggers: [{ type: 'requested_by_agent', from: ['writer'] }],
      communication: { requestFrom: ['writer'], sendTo: ['writer'] }
    }))
  ]
  config.output = { agentId: 'writer' }
  return config
}

const fact = (content, overrides = {}) => ({ content, shown: 'pending', source: 'event', ...overrides })
const submitReview = (invoke, data) => invoke('rp_team_submit_internal', { summary: 'Reviewed', data })
const proofFor = (event, quotes, coverage = 'full') => ({ event, quotes, coverage })
const review = (invoke, draft, presentation) => invoke('rp_team_request', {
  handoffId: 'review', to: 'checker', summary: 'Check this draft', data: { draft },
  ...(presentation ? { presentation } : {})
})
const publishText = (invoke, body) => invoke('rp_team_publish', { body })
const publishRef = (invoke, result) => invoke('rp_team_publish', {
  bodyRef: { $ref: result.ref, side: 'request', pointer: '/draft' }
})
const childId = specification => /\(id ([\w-]+)\)/u.exec(specification.prompt[0].text)[1]

async function nativePublication(config, { facts, writePlain = false, afterCollect, write, inspect, body, failReceipt = false }) {
  const f = fixture({ defineNativeTool: defineTool, executeChild: async ({ specification, invoke, tools, concluded }) => {
    const id = childId(specification)
    if (id === 'writer') {
      const result = await invoke('rp_team_request', { to: 'recorder', handoffId: 'collect', summary: 'Gather records' })
      return write(invoke, result.data.ids, tools)
    }
    if (id === 'recorder') {
      if (writePlain) await invoke('rp_team_write_state', {
        namespace: 'shared', path: '/ledger/1', value: replacement, expectedVersion: 0
      })
      await invoke('rp_team_submit_internal', {
        summary: 'Collected', data: { ids: Object.fromEntries(Object.keys(facts).map(key => [key, { $local: key }])) },
        appends: Object.entries(facts).map(([key, record]) => ({ collectionId: 'ledger', key, record }))
      })
      if (afterCollect) {
        assert.equal(concluded(), false)
        await afterCollect(invoke)
      } else assert.equal(concluded(), true)
      return
    }
    return inspect(invoke, id, specification)
  } })
  try {
    const normalized = normalizeTeamConfig(config)
    assert.equal(normalized.extensions, undefined)
    await f.configure(normalized)
    await f.startRootTurn()
    assert.equal((await f.runLocalDelivery()).body, body)
    assert.equal(f.stageCalls.length, 1)
    const [stage] = f.stageCalls
    const context = { conversationId: CONVERSATION_ID, runId: stage.runId }
    const { stateStore } = f.runtime.authoring
    const pending = stateStore.status(context)
    assert.equal(pending.status, 'pending')
    for (const target of pending.writes.filter(write => /\/ledger\/\d+\/shown$/u.test(write.path))) {
      assert.equal(target.agentId, 'recorder', 'status writes use the authority of the original append')
    }
    assert.equal(stateStore.committedSnapshot(context).namespaces.shared, undefined, 'the product receipt controls persistence')
    const staged = stateStore.snapshot(context).shared.ledger
    if (failReceipt) {
      f.setReceipt({ ...context, operationId: stage.operationId, outcome: 'failed', error: 'Publication was not committed.' })
      await f.runtime.authoring.reconcileBranch(CONVERSATION_ID)
      assert.equal((await f.runtime.api.getStatus({ conversationId: CONVERSATION_ID })).run.phase, 'failed')
      assert.equal(stateStore.status(context).status, 'rolled_back')
      assert.equal(stateStore.committedSnapshot(context).namespaces.shared, undefined)
      return staged
    }
    assert.equal((await f.commitRootTurn(body)).run.phase, 'complete')
    assert.equal(stateStore.status(context).status, 'committed')
    const committed = stateStore.committedSnapshot(context).namespaces.shared.ledger
    assert.deepEqual(committed, staged, 'the receipt commits exactly the terminal-body ledger overlay')
    return committed
  } finally {
    await f.dispose()
  }
}

test('writer proofs reconcile full, partial, deleted and rejected text against the body committed by the host', async () => {
  const source = configuration('writer', { restrictWriter: [permission('/ledger/11', 'none')] })
  const exported = exportPreset(source)
  assert.deepEqual(parsePreset(exported), normalizeTeamConfig(source))
  const presentationOnly = structuredClone(source)
  delete presentationOnly.agents[0].communication.handoffs[0].submitSchema.properties.appends
  assert.equal(exportPreset(presentationOnly).dependencies.minimumPluginVersion, '0.9.0')
  assert.throws(() => normalizeTeamConfig({ ...source, presentation: { ...source.presentation, statusField: '/missing' } }),
    { code: 'RP_TEAM_INVALID_CONFIG', message: /presentation\.statusField/u })
  assert.throws(() => normalizeTeamConfig({ ...source, presentation: { ...source.presentation, values: { ...status, none: 'missing' } } }),
    { code: 'RP_TEAM_INVALID_CONFIG', message: /presentation\.values\.none/u })
  const exact = 'A bell rings.'
  const retained = 'A green card sits by the window.'
  const lost = 'The cork board is empty.'
  const removed = 'An old ticket cracked.'
  const rejected = 'The navy envelope bears an unknown signature.'
  const keptFragment = 'The navy envelope'
  const weaker = 'A yellow slip is pinned here.'
  const unsupported = 'The counter was broken last week.'
  const internal = 'An internal fact printed exactly.'
  const inactive = 'An inactive old fact printed exactly.'
  const unproven = 'Only an invented quote is associated with this entry.'
  const unreadable = 'An unauthorized ledger candidate.'
  const clauses = [exact, retained, lost, removed, rejected, weaker, unsupported, historical.content, replacement.content, internal, inactive, unreadable]
  const draft = clauses.join(' ')
  const body = [exact, retained, keptFragment + ' is sealed.', weaker, historical.content, replacement.content, internal, inactive, unreadable].join(' ')
  let ids
  const cases = {
    exact: fact(exact), part: fact('The window card and board are detailed.'), removed: fact('A ticket was damaged.'),
    overlap: fact('The submitted envelope carries a questionable mark.'), weaker: fact('A differently described yellow slip.'),
    internal: fact(internal, { source: 'internal' }), inactive: fact(inactive, { active: false }), badProof: fact(unproven),
    outside: fact('Already partially covered.', { shown: 'trace' }), unreadable: fact(unreadable)
  }
  const results = await nativePublication(source, {
    facts: cases, writePlain: true, body,
    async write(invoke, allocated, tools) {
      ids = allocated
      assert.ok(tools.find(tool => tool.name === 'rp_team_request').parameters.properties.presentation)
      const evidence = [
        proofFor(ids.part, [retained, lost]),
        proofFor(ids.removed, [removed]),
        proofFor(ids.overlap, [keptFragment]),
        proofFor(ids.weaker, [weaker])
      ]
      for (const invalid of [
        proofFor(historical.id, [historical.content]),
        proofFor(ids.unreadable, [unreadable]),
        proofFor(ids.badProof, ['This quote was never in the draft.'])
      ]) {
        await assert.rejects(() => review(invoke, draft, [invalid]), { code: 'RP_TEAM_HANDOFF_REQUEST_INVALID' })
      }
      const verdict = await review(invoke, draft, evidence)
      assert.equal(verdict.data.pass, false)
      await publishText(invoke, body)
    },
    async inspect(invoke) {
      await submitReview(invoke, { pass: false, issues: [
        { kind: 'bad-signature', quote: rejected },
        { kind: 'unsupported-fact', quote: unsupported }
      ] })
    }
  })
  assert.deepEqual(results.slice(0, 2), [historical, replacement])
  assert.deepEqual(results.slice(2).map(row => row.id), Object.keys(cases).map(key => ids[key]))
  assert.deepEqual(results.slice(2).map(row => row.shown), [
    'shown', 'trace', 'unshown', 'unshown', 'trace', 'pending', 'pending', 'unshown', 'trace', 'pending'
  ])
})

test('review proof binds to the explicitly published draft, with immutable checked quotes and current candidate IDs', async () => {
  const quote = 'The stamp is on the table.'
  const other = 'The slip is by the door.'
  const body = [quote, other].join(' ')
  let ids
  let checks = 0
  const results = await nativePublication(configuration('review'), {
    facts: { stamp: fact('A stamp is set out for patrons.'), slip: fact('A note is put within reach.') }, body,
    async write(invoke, allocated) {
      ids = allocated
      const first = await review(invoke, body)
      await review(invoke, other)
      await publishRef(invoke, first)
    },
    async inspect(invoke) {
      checks++
      if (checks === 1) {
        const invalid = presentation => submitReview(invoke, { pass: true, issues: [], presentation })
        await assert.rejects(() => invalid([proofFor(ids.stamp, ['no such quotation'])]), { code: 'RP_TEAM_HANDOFF_RESPONSE_INVALID' })
        await assert.rejects(() => invalid([proofFor(historical.id, [quote])]), { code: 'RP_TEAM_HANDOFF_RESPONSE_INVALID' })
        return invalid([proofFor(ids.stamp, [quote])])
      }
      await submitReview(invoke, { pass: true, issues: [], presentation: [proofFor(ids.slip, [other])] })
    }
  })
  assert.equal(checks, 2)
  assert.deepEqual(results.map(row => row.shown), ['pending', 'shown', 'unshown'])
})

test('an incomplete verdict group keeps fresh candidates pending even if the published body matches exactly', async () => {
  const body = 'A copied map lies near the window.'
  const results = await nativePublication(configuration('writer', { group: true }), {
    facts: { map: fact(body) }, body,
    async write(invoke, ids) {
      const verdict = await review(invoke, body, [proofFor(ids.map, [body])])
      assert.equal(verdict.incomplete, true)
      assert.equal(verdict.data.pass, false)
      await publishText(invoke, body)
    },
    async inspect(invoke, id) {
      // Ending the second native child without its typed reply produces a stable incomplete group.
      if (id === 'checker') await submitReview(invoke, { pass: true, issues: [] })
    }
  })
  assert.deepEqual(results.map(row => row.shown), ['pending', 'pending'])
})

test('publication does not borrow a completed review from another member’s execution', async () => {
  const config = configuration('review')
  const [writer, recorder, checker] = config.agents
  writer.communication.handoffs[0].terminal = false
  recorder.communication.requestTo = ['checker']
  recorder.communication.receiveFrom = ['checker']
  recorder.communication.handoffs = [{ ...writer.communication.handoffs[1], id: 'desk-review' }]
  checker.communication.requestFrom = ['writer', 'recorder']
  checker.communication.sendTo = ['writer', 'recorder']
  checker.context.sources[0].agentIds.push('recorder')
  checker.triggers[0].from.push('recorder')
  const body = 'The old cabinet key was returned.'
  const results = await nativePublication(config, {
    facts: { key: fact(body) }, body,
    async afterCollect(invoke) {
      const other = await invoke('rp_team_request', {
        handoffId: 'desk-review', to: 'checker', summary: 'The clerk checks a notice', data: { draft: body }
      })
      assert.equal(other.data.pass, true)
    },
    async write(invoke) { await publishText(invoke, body) },
    async inspect(invoke) { await submitReview(invoke, { pass: true, issues: [] }) }
  })
  assert.deepEqual(results.map(row => row.shown), ['pending', 'pending'])
})

test('a rejected product receipt rolls back both the fresh record and its staged presentation status', async () => {
  const body = 'The librarian locks the side door.'
  const staged = await nativePublication(configuration(), {
    facts: { exact: fact(body) }, body, failReceipt: true,
    async write(invoke) { await publishRef(invoke, await review(invoke, body)) },
    async inspect(invoke) { await submitReview(invoke, { pass: true, issues: [] }) }
  })
  assert.deepEqual(staged.map(row => row.shown), ['pending', 'shown'])
})
