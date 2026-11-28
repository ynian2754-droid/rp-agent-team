import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { resolveAuthorParameters } from '../src/shared/author-parameters.mjs'
import { parsePreset } from '../src/shared/schema.mjs'
import { legacyExecutionKeys, legacyHandoffKeys } from '../src/shared/extensions/lived-history.mjs'
import { StateStore } from '../src/host/state-store.mjs'
import { captureOperations } from './fixtures/lived-history-golden-operations.mjs'
import { CONVERSATION_ID, fixture } from './fixtures/native-turn.mjs'

const regularInput = '我推开阅览室的门。'
const openingInput = '【开卷】故事从沿河的阅览室开始。'
const body = '林岚把水壶往桌边挪了挪。'
const rejectedQuote = '借阅卡早已登记在你名下。'
const guardHit = '她顿了顿。'
const guardSecondHit = '她停了一下。'
const sceneCue = '书架旁留着一张潮湿的便签。'
const storyTime = '午后四点'
const player = '小许'
const present = ['林岚', '林哲', '陈宁']
const oldPassage = '林岚刚把借阅卡搁在窗台上。'
const agentContextDivider = '\n\nFiltered context packet:\n\n'

const presets = [
  ['standard', 'lived-history.rp-team.json', '0.3.17', {}, [
    'narrator', 'world', 'clerk', 'sim-1', 'sim-2', 'chronicler'
  ]],
  ['plus-full', 'lived-history-plus.rp-team.json', '0.3.19', {}, [
    'narrator', 'world', 'clerk', 'sim-1', 'sim-2', 'chronicler', 'checker', 'checker-presentation'
  ]],
  ['plus-focused', 'lived-history-plus.rp-team.json', '0.3.19', {
    '运行.协作模式': 'focused-writing',
    '运行.剧情主动性': 'autonomous',
    '运行.情节去套路': 'causal-variation'
  }, ['narrator', 'world', 'clerk', 'sim-1', 'sim-2', 'checker', 'checker-presentation']]
]

const eventRecord = (content, source = '裁定') => ({
  content, source, storyTime, weight: '寻常', shown: source === '用户' ? '已呈现' : '待呈现',
  people: ['林岚'], perceivers: [{ who: '林岚', how: '目击' }]
})

function primeState(state, config, memberId) {
  const endpoint = { conversationId: CONVERSATION_ID, runId: 'synthetic-seed' }
  state.begin({ ...endpoint, config, initialState: { shared: {
    canon: {
      world: { now: { storyTime, place: '空阅览室', present, doing: '借阅' }, clocks: [], ties: [], agendas: [], offstage_until: '' },
      events: [{ ...eventRecord(oldPassage, '正文'), id: 'old-event', shown: '已呈现' }],
      hidden: [{ id: 'old-secret', content: '便签的背面写着书架编号。', known_to: ['林岚'],
        surface: ['纸角打了折'], ways_out: [], since: 'old-event', status: '隐' }]
    },
    situations: { 林岚: { location: '窗边' } },
    memories: { 林岚: { prior: { content: '上周在这里借过书。', time: '上周' } } },
    selves: { 林岚: { carrying: { key: { what: '一张私人便签', private: true } } } }
  } } })
  state.write({ ...endpoint, agentId: memberId('world'), namespace: 'shared', path: '/canon/world/now/place',
    expectedVersion: 0, value: '沿河的阅览室' })
  state.stage(endpoint)
  state.commit({ ...endpoint, receipt: { outcome: 'committed', assistantMessageId: 'seed-result' } })
}

async function captureNativeTurn(template, config, parameterValues, opening, aliases, { historicalDeparture, expectedStatuses, malformedDraft, publishBeforeReview, guard, chronicle } = {}) {
  const finalBody = guard === 'twice' ? body + guardSecondHit : body
  const memberId = id => aliases?.members.get(id) ?? id
  const handoffId = id => aliases?.handoffs.get(id) ?? id
  const canonicalId = id => aliases?.originals.get(id) ?? id
  const currentInput = opening ? openingInput : regularInput
  const activations = {}
  const receipts = {}
  const rejected = {}
  const hasReview = config.agents.some(agent => agent.id === memberId('checker'))
  const hasChronicle = config.agents.some(agent => agent.id === memberId('chronicler'))
  const chronicleReady = Promise.withResolvers()
  const published = Promise.withResolvers()
  const f = fixture({
    currentInput, priorAssistant: oldPassage, defineNativeTool: defineTool,
    persona: { assistant_name: '林岚', user_name: player, description: '沿河阅览室的值班员。' },
    executeChild: async ({ specification, tools, invoke, concluded, startStep, failRequest, endWithFailure }) => {
      const text = specification.prompt[0].text
      const offset = text.indexOf(agentContextDivider)
      assert.ok(offset > 0, 'capture the actual child policy and context packet')
      const policy = text.slice(0, offset)
      const sources = JSON.parse(text.slice(offset + agentContextDivider.length))
      const [, activeMemberId, activation] = /^You are configured agent .+ \(id ([^)]+)\) for run .+, activation (\d+)\./u.exec(policy) ?? []
      assert.ok(activeMemberId, 'capture the actual configured member id')
      const member = canonicalId(activeMemberId)
      const messages = sources.agent_messages ?? []
      const request = messages.filter(message => message.type === 'request' || (!message.type && message.requestId)).at(-1)
      const data = request?.data
      const key = member + '/' + (canonicalId(request?.handoffId) ?? 'trigger') + '/' + activation
      activations[key] = { policy, categories: Object.keys(sources), sources,
        tools: tools.map(({ name, description, parameters }) => ({ name, description, parameters })) }

      async function expectRejection(name, call, code) {
        await assert.rejects(call, error => {
          assert.equal(error.code, code)
          rejected[name] = { code, message: error.message }
          return true
        })
      }
      async function sendRequest(target, handoff, data, extras) {
        const id = handoffId(handoff)
        return await invoke('rp_team_request', { to: memberId(target), handoffId: id, summary: id, data, ...extras })
      }
      async function submit(data) {
        return await invoke('rp_team_submit_internal', { summary: activeMemberId, data })
      }
      if (member === 'chronicler' && chronicle) {
        // DSH reports the malformed call to request-error listeners, then ends the turn with that error unless one retries.
        if (chronicle.late) await published.promise
        const error = chronicle.error ?? 'Expected a comma or a closing brace after property value in JSON'
        const message = 'Tool call "rp_team_submit_internal": ' + error + '\n\nReceived arguments:\n' + chronicle.args
        await startStep(1)
        const outcome = await failRequest(1, 'MALFORMED_RESPONSE', message)
        receipts.chronicleRequestError = outcome ?? null
        if (outcome?.kind === 'retry') receipts.chronicle = await submit({ state: {}, events: [] })
        else endWithFailure(message)
        chronicleReady.resolve()
        return
      }
      if (member === 'chronicler') {
        receipts.chronicle = await submit({ state: {}, events: [] })
        assert.equal(concluded(), true)
        chronicleReady.resolve()
        return
      }
      if (member === 'narrator') {
        const malformed = (step, tool = 'rp_team_request_many') =>
          failRequest(step, 'MALFORMED_RESPONSE', `Tool call "${tool}": Expected valid JSON`)
        if (hasChronicle && !chronicle?.late) await chronicleReady.promise
        receipts.world = await sendRequest('world', 'ask-world', { mode: opening ? '开卷' : '裁定',
          input: currentInput, question: '眼前的人如何回应？' })
        if (hasReview && !opening) {
          if (malformedDraft) {
            await startStep(2)
            assert.deepEqual(await malformed(2), { kind: 'retry' })
            assert.equal(tools.some(tool => tool.name === 'rp_team_request_many'), false, 'group configured lanes use rp_team_request')
            if (malformedDraft === 'exhaust') {
              assert.equal(await malformed(2, 'rp_team_request'), undefined)
              endWithFailure('Malformed draft request after the retry limit')
              return
            }
          }
          if (publishBeforeReview) {
            await expectRejection('publishBeforeReview', () => invoke('rp_team_publish', { body }), 'RP_TEAM_DRAFT_REVIEW_REQUIRED')
          }
          const draft = body + (guard === 'approved' ? guardHit : rejectedQuote)
          receipts.draftReview = await sendRequest('checker', 'check-draft',
            { draft, world_return: { $ref: receipts.world.ref }, current_input: currentInput }, { publishOnPass: true })
          assert.equal(receipts.draftReview.data.pass, false)
          if (guard === 'approved') {
            assert.deepEqual(receipts.draftReview.data.issues.map(issue => issue.kind), ['publish_guard'])
          } else assert.equal(receipts.draftReview.data.issues.length, 2)
        }
        if (guard === 'direct' || guard === 'twice') {
          await expectRejection('guard', () => invoke('rp_team_publish', { body: body + guardHit }), 'RP_TEAM_PUBLISH_GUARD')
        }
        receipts.publication = await invoke('rp_team_publish', { body: finalBody })
        published.resolve()
        return
      }
      if (member === 'world') {
        if (opening) {
          receipts.openFile = await sendRequest('clerk', 'ask-file', { mode: '建档', player, present, stimulus: [],
            sceneCues: [{ content: sceneCue, perceivers: ['林岚', '林哲'] }] })
          await submit({ established: [], attempts: { $ref: receipts.openFile.ref, pointer: '/groups' }, now: storyTime, tier: '中' })
          return
        }
        const args = {
          summary: '登记当拍输入',
          stimuli: [{ content: currentInput, record: eventRecord(currentInput, '用户') }],
          file: { player, present: ['林岚'], sceneCues: [{ content: sceneCue, perceivers: ['林岚'] }] }
        }
        await expectRejection('worldStart', () => invoke('rp_team_world_start', {
          ...args, stimuli: [{ ...args.stimuli[0], content: '不存在的用户输入' }]
        }), 'RP_TEAM_WORLD_TURN_INVALID')
        receipts.worldStart = await invoke('rp_team_world_start', args)
        const submission = {
          summary: '裁定当拍后果',
          data: { established: [{ event: 'visible', content: body }, { event: 'deleted', content: rejectedQuote }],
            attempts: { $ref: receipts.worldStart.ref, pointer: '/groups' }, now: storyTime, tier: '中' },
          events: [
            { key: 'visible', record: { ...eventRecord(body), because: [receipts.worldStart.stimulus[0].event] } },
            { key: 'deleted', record: { ...eventRecord(rejectedQuote), because: [{ $event: 'visible' }] } }
          ],
          worldPatch: { now: { doing: '等待读者回应' } }
        }
        receipts.worldClose = await invoke('rp_team_world_submit', submission)
        assert.equal(concluded(), true)
        return
      }
      if (member === 'clerk') {
        if (!opening) {
          const selection = { slot: 1, group: ['林岚'], evidence: { 林岚: { knows: ['old-event', 'old-secret'], memories: ['prior'] } } }
          await expectRejection('singleGroup', () => invoke('rp_team_clerk_single_group', {
            summary: '非法分组', selection: { ...selection, group: [player] }
          }), 'RP_TEAM_MATERIAL_PACK_INVALID')
          receipts.singleGroup = await invoke('rp_team_clerk_single_group', { summary: '合规选材', selection })
          assert.equal(concluded(), true)
          return
        }
        await expectRejection('materialGroup', () => sendRequest('sim-1', 'ask-sim-1', {
          slot: 1, group: [player]
        }), 'RP_TEAM_MATERIAL_PACK_INVALID')
        const first = await sendRequest('sim-1', 'ask-sim-1', { slot: 1, group: present.slice(0, 2),
          evidence: { 林岚: { knows: ['old-event', 'old-secret'], memories: ['prior'] } } })
        const second = await sendRequest('sim-2', 'ask-sim-2', { slot: 2, group: ['陈宁'], relay: {
          ref: first.ref, speakers: [{ who: '林岚', says: [0], does: true }]
        } })
        receipts.multiGroup = { first, second }
        await submit({ groups: [
          { slot: 1, people: present.slice(0, 2), beats: { $ref: first.ref, pointer: '/beats' } },
          { slot: 2, people: ['陈宁'], beats: { $ref: second.ref, pointer: '/beats' } }
        ], relays: 1, untreated: [] })
        return
      }
      if (member.startsWith('sim-')) {
        const beats = data.group.map(who => ({
          who, says: ['书架还开着。'], does: opening ? '把一册书翻到扉页。' : '把水壶往桌边挪了挪。',
          if_then: ['如果来访者想借书，就指向登记台。'], departs: null,
          grounds: [{ ref: Object.keys(data.people[who].ground_choices).find(id =>
            data.people[who].ground_choices[id] === '此刻场面'), note: '可见的当拍场面。' }]
        }))
        let submittedBeats = beats
        if (!opening && !data.check_issues) {
          await expectRejection('simulationDeparture', () => submit({
            beats: [{ ...beats[0], departs: ['格式不合规'] }], stateOps: []
          }), 'RP_TEAM_SIMULATION_INVALID')
          await expectRejection('simulationScope', () => submit({ beats, stateOps: [{
            person: player, area: 'memories', path: ['visit'], value: { content: '不能写给来访者' }
          }] }), 'RP_TEAM_SIMULATION_FORBIDDEN')
          await expectRejection('simulationEvidence', () => submit({
            beats: [{ ...beats[0], departs: '改掉之前的习惯。' }], stateOps: []
          }), 'RP_TEAM_SIMULATION_EVIDENCE_INVALID')
          if (historicalDeparture) {
            const [first] = beats
            const ref = Object.keys(data.people[first.who].ground_choices).find(id =>
              data.people[first.who].ground_choices[id] === 'old-event')
            assert.ok(ref, 'the historical source must actually appear in the native citation options')
            const departure = [{ ...first, departs: '参照上次登记改用新的做法。', grounds: [{ ref, note: '证据来自已给出的旧事。' }] }]
            if (historicalDeparture === 'reject') {
              await expectRejection('singleHistoricalDeparture', () => submit({ beats: departure, stateOps: [] }),
                'RP_TEAM_SIMULATION_EVIDENCE_INVALID')
            } else submittedBeats = departure
          }
        }
        receipts[key] = await submit({ beats: submittedBeats, stateOps: [{
          person: beats[0].who, area: 'memories', path: ['visit'], value: { content: data.check_issues ? '复核后保留' : '本拍初次记录' }
        }] })
        assert.equal(concluded(), true)
        return
      }
      assert.ok(hasReview)
      if (request.handoffId === handoffId('check-sim')) {
        const pass = Number(activation) > 1
        const issues = pass ? [] : [{ who: '林岚', kind: '读心', note: '只保留可见反应。' }]
        receipts[key] = await submit({ pass, issues })
      } else {
        const kind = member === 'checker' ? '未确立的事' : '知情越界'
        if (member === 'checker') {
          await expectRejection('draftQuote', () => invoke('rp_team_submit_internal', {
            pass: false, issues: [{ kind, quote: '这句话不在原稿。', note: '校验逐字摘录。' }]
          }), 'RP_TEAM_HANDOFF_RESPONSE_INVALID')
        }
        receipts[key] = await invoke('rp_team_submit_internal', guard === 'approved' ? { pass: true, issues: [] } : { pass: false,
          issues: [{ kind, quote: rejectedQuote, note: '修订稿应删除该说法。' }] })
      }
      assert.equal(concluded(), true)
    }
  })
  try {
    const state = new StateStore(undefined, { filePath: join(dirname(f.runtime.authoring.store.path), 'state.json') })
    primeState(state, config, memberId)
    await f.configure(template, { parameterValues, preserveConfig: true })
    await f.startRootTurn()
    if (malformedDraft === 'exhaust') {
      await assert.rejects(() => f.runLocalDelivery())
      const { run } = await f.runtime.api.getStatus({ conversationId: CONVERSATION_ID })
      assert.equal(run.phase, 'failed')
      assert.equal(f.stageCalls.length, 0)
      assert.equal(state.status({ conversationId: CONVERSATION_ID, runId: run.runId }).status, 'rolled_back')
      const trace = await f.runtime.api.getTrace({ conversationId: CONVERSATION_ID, runId: run.runId })
      assert.equal(trace.events.filter(event => event.type === 'activation.malformed_retry_exhausted').length, 1)
      assert.equal(trace.events.filter(event => event.type === 'publication.committed').length, 0)
      assert.equal(Object.keys(activations).filter(key => key.startsWith('world/ask-world/')).length, 1)
      assert.equal(Object.keys(activations).filter(key => key.includes('/check-draft')).length, 0)
      return
    }
    assert.equal((await f.runLocalDelivery()).body, finalBody)
    const committed = await f.commitRootTurn(finalBody)
    assert.equal(committed.run.phase, 'complete')
    const sortedKeys = Object.keys(activations).sort()
    for (const member of ['narrator', 'world', 'clerk', ...(opening ? ['sim-1', 'sim-2'] : ['sim-1'])]) {
      assert.ok(sortedKeys.some(key => key.startsWith(member + '/')), member)
    }
    assert.equal(sortedKeys.some(key => key.startsWith('chronicler/')), hasChronicle)
    if (hasReview && !opening) {
      assert.ok(sortedKeys.some(key => key.startsWith('checker/check-sim/')))
      assert.ok(sortedKeys.some(key => key.startsWith('checker/check-draft/')))
      assert.ok(sortedKeys.some(key => key.startsWith('checker-presentation/check-draft-presentation/')))
      assert.ok(sortedKeys.some(key => key === 'sim-1/ask-sim-1/2'))
    }
    const endpoint = { conversationId: CONVERSATION_ID, runId: committed.run.runId }
    if (malformedDraft) {
      const trace = await f.runtime.api.getTrace({ conversationId: CONVERSATION_ID, runId: committed.run.runId })
      assert.equal(trace.events.filter(event => event.type === 'activation.malformed_retry').length, 1)
      assert.equal(trace.events.filter(event => event.type === 'publication.committed').length, 1)
      assert.equal(sortedKeys.filter(key => key.startsWith('world/ask-world/')).length, 1)
      assert.equal(sortedKeys.filter(key => key.includes('/check-draft')).length, 2)
    }
    const actual = state.committedSnapshot(endpoint)
    const journal = state.status(endpoint)
    assert.equal(journal.status, 'committed')
    if (!opening) {
      const statuses = actual.namespaces.shared.canon.events.map(row => row.shown)
      assert.deepEqual(statuses, expectedStatuses ?? ['已呈现', '已呈现', hasReview ? '已呈现' : '待呈现', hasReview ? '未呈现' : '待呈现'])
    }
    return {
      activations: Object.fromEntries(sortedKeys.map(key => [key, activations[key]])),
      rejected: Object.fromEntries(Object.entries(rejected).sort(([left], [right]) => left.localeCompare(right))),
      receipts: Object.fromEntries(Object.entries(receipts).sort(([left], [right]) => left.localeCompare(right))),
      publication: { body: finalBody, phase: committed.run.phase },
      ...(guard ? { guardEvents: (await f.runtime.api.getTrace(endpoint)).events.filter(event => event.type === 'publication.guard').map(event => event.data) } : {}),
      ...(chronicle ? { chronicleEvents: (await f.runtime.api.getTrace(endpoint)).events
        .filter(event => event.agentId === memberId('chronicler') && /^activation\.(?:submit_repair|native_|failed|completed|malformed_retry)/u.test(event.type))
        .map(event => ({ type: event.type, ...event.data })) } : {}),
      journal: journal.writes,
      committed: actual.namespaces.shared
    }
  } finally {
    await f.dispose()
  }
}

function normalizedGolden(value, aliases) {
  const ids = new Map()
  const normalized = restoreIds(JSON.stringify(value, null, 2), aliases)
    .replace(/\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b/giu, id => {
      if (!ids.has(id)) ids.set(id, ids.size + 1)
      return '<id:' + ids.get(id) + '>'
    })
    .replace(/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z\b/gu, '<time>')
  return normalized + '\n'
}

async function captureGoldenRow(template, config, parameterValues, aliases) {
  return {
    members: config.agents.map(agent => agent.id), parameterValues,
    adjudication: await captureNativeTurn(template, config, parameterValues, false, aliases),
    opening: await captureNativeTurn(template, config, parameterValues, true, aliases),
    operations: captureOperations(config)
  }
}

test('Lived History golden captures native model inputs, tool contracts, receipts and state behavior', async t => {
  for (const [id, file, version, parameterValues, members] of presets) {
    await t.test(id, async () => {
      const template = parsePreset(readFileSync(new URL('./fixtures/presets/' + file, import.meta.url), 'utf8'))
      assert.equal(template.version, version)
      const { config } = resolveAuthorParameters(template, parameterValues)
      assert.deepEqual(config.agents.map(agent => agent.id), members)
      const observed = await captureGoldenRow(template, config, parameterValues)
      const snapshot = new URL('./golden/lived-history/' + id + '.json', import.meta.url)
      const source = normalizedGolden(observed)
      if (process.env.UPDATE_GOLDEN === '1') {
        mkdirSync(new URL('./golden/lived-history/', import.meta.url), { recursive: true })
        writeFileSync(snapshot, source, 'utf8')
      } else {
        assert.deepEqual(JSON.parse(source), JSON.parse(readFileSync(snapshot, 'utf8')))
      }
    })
  }
})

function assertCurrentPreset(source, version, minimumPluginVersion, enhanced) {
  const document = JSON.parse(source)
  assert.equal(document.dependencies.minimumPluginVersion, minimumPluginVersion)
  assert.equal(document.config.version, version)
  assert.equal(document.config.extensions.livedHistory.version, 1)
  assert.doesNotMatch(source, /\[\[\/?review(?:[:\-]|\]\])/u)
  for (const agent of document.config.agents) {
    assert.equal(legacyExecutionKeys.some(key => Object.hasOwn(agent.execution, key)), false, agent.id)
    for (const handoff of agent.communication.handoffs ?? []) {
      assert.equal(legacyHandoffKeys.some(key => Object.hasOwn(handoff, key)), false, handoff.id)
    }
  }
  if (enhanced) {
    const reviews = document.config.agents.flatMap(agent => agent.communication.handoffs ?? [])
      .filter(handoff => handoff.extensionRole === 'draftReview')
    assert.equal(reviews.length, 2)
    assert.ok(reviews.every(handoff => handoff.group && handoff.verdict))
    assert.match(source, /\[\[for-handoff:/u)
  }
  if (minimumPluginVersion === '0.9.0') {
    for (const agent of document.config.agents) {
      const options = agent.execution.extension?.options ?? {}
      assert.equal(['writerPresentation', 'groundRefs', 'groundChoices'].some(key => Object.hasOwn(options, key)), false, agent.id)
    }
    assert.equal(document.config.knowledge.scopes.length, 2)
    const simulations = document.config.agents.flatMap(agent => agent.communication.handoffs ?? [])
      .filter(handoff => handoff.extensionRole === 'simulate')
    assert.equal(simulations.length, 2)
    assert.ok(simulations.every(rule => rule.citations?.choices && rule.citations.rules.length))
    const chronicler = document.config.agents.find(agent => agent.execution.extension?.role === 'chronicler')
    assert.ok(chronicler.execution.provenance)
    assert.equal(document.config.presentation.proof, 'writer')
  }
}

function collapsePromptBlankLines(row) {
  for (const scenario of ['adjudication', 'opening']) {
    for (const active of Object.values(row[scenario].activations)) {
      active.policy = active.policy.replace(/\n{3,}/gu, '\n\n')
    }
  }
  return row
}

const modelRoutes = config => config.agents.map(({ id, modelRef, presetId, parameters }) => ({ id, modelRef, presetId, parameters }))
const canonicalArtifactText = bytes => bytes.toString('utf8').replaceAll('\r\n', '\n')
const artifactHash = text => createHash('sha256').update(text).digest('hex')

// The two historical enhanced fixtures redact prompt examples only. A supplied original
// release must match its immutable digest and the redacted fixture must match its own.
const redactedArtifacts = {
  '0.8.0': [
    'e6da2128e956fff1a2f720118c85abfdd4fcb71a0c95d027341c2de223c38f14',
    'd826fbbfe8a88a419c4336acd6f9fe6e2345d656e9fa88d9a5f7a17887fc3841'
  ],
  '0.9.0': [
    'f714f84486c025d7468e0fdce82df900c0ab31d8ec9c14fda8c4e7547ebbc209',
    'dd30b0d479a7db68e0f85d21f9c901fbb99b194e798fb676f28dc017d0fb4760'
  ]
}

function differenceCounts(actual, expected) {
  let promptWhitespace = 0
  let toolKeyOrder = 0
  for (const scenario of ['adjudication', 'opening']) {
    for (const [key, active] of Object.entries(actual[scenario].activations)) {
      const prior = expected[scenario].activations[key]
      if (!prior) continue
      if (active.policy !== prior.policy) promptWhitespace++
      for (const [index, tool] of active.tools.entries()) {
        if (JSON.stringify(tool.parameters) !== JSON.stringify(prior.tools[index]?.parameters)) toolKeyOrder++
      }
    }
  }
  return { promptWhitespace, toolKeyOrder }
}

const publishedFormats = [
  { format: '0.8.0', standard: '0.3.18', enhanced: '0.3.20', sourceEnv: 'RP_TEAM_PRESET_SOURCE' },
  { format: '0.9.0', standard: '0.3.19', enhanced: '0.3.21', sourceEnv: 'RP_TEAM_PRESET_SOURCE_09' }
]

function publishedFixture(format, file) {
  return readFileSync(new URL('./fixtures/presets/' + format + '/' + file, import.meta.url))
}

for (const malformedDraft of ['retry', 'exhaust']) {
  test(`late malformed grouped draft submission (${malformedDraft}) preserves completed world and requires both reviews`, async () => {
    const template = parsePreset(publishedFixture('0.9.0', 'lived-history-plus.rp-team.json').toString('utf8'))
    template.agents.find(agent => agent.id === 'narrator').execution.malformedRetries = 1
    await captureNativeTurn(template, resolveAuthorParameters(template).config, {}, false, undefined, { malformedDraft })
  })
}

for (const { format, standard, enhanced, sourceEnv } of publishedFormats) {
  test('published-format ' + format + ' presets retain the frozen Lived History behavior in mode ii', async t => {
    const generatedRoot = process.env[sourceEnv]
    for (const [id, file, previousVersion, parameterValues, members] of presets) {
      await t.test(id, async () => {
        const isEnhanced = previousVersion === '0.3.19'
        const artifact = publishedFixture(format, file)
        // Standalone checkouts replay the committed artifact. Compare with the generated file
        // when requested, folding physical CRLF without touching escaped prompt line endings.
        if (generatedRoot) {
          const generated = canonicalArtifactText(readFileSync(join(generatedRoot, file)))
          const fixtureText = canonicalArtifactText(artifact)
          if (isEnhanced && fixtureText !== generated) {
            assert.deepEqual([artifactHash(generated), artifactHash(fixtureText)], redactedArtifacts[format],
              file + ' differs beyond the approved prompt examples')
          } else {
            assert.equal(fixtureText, generated, file + ' differs from the generated preset')
          }
        }
        const source = artifact.toString('utf8')
        assertCurrentPreset(source, isEnhanced ? enhanced : standard, format, isEnhanced)
        const template = parsePreset(source)
        const { config } = resolveAuthorParameters(template, parameterValues)
        assert.deepEqual(config.agents.map(agent => agent.id), members)
        const previous = parsePreset(readFileSync(new URL('./fixtures/presets/' + file, import.meta.url), 'utf8'))
        assert.deepEqual(modelRoutes(config), modelRoutes(resolveAuthorParameters(previous, parameterValues).config))

        const observed = JSON.parse(normalizedGolden(await captureGoldenRow(template, config, parameterValues)))
        const expected = JSON.parse(readFileSync(new URL('./golden/lived-history/' + id + '.json', import.meta.url), 'utf8'))
        const differences = generatedRoot ? differenceCounts(observed, expected) : null
        // D2 is limited to prompt blank-line runs. Deep equality ignores object key order (D3),
        // while still comparing array order, tools, contexts, receipts and committed state exactly.
        assert.deepEqual(collapsePromptBlankLines(observed), collapsePromptBlankLines(expected))
        if (differences) t.diagnostic('D2 prompt differences ' + differences.promptWhitespace + ', D3 tool key-order differences ' + differences.toolKeyOrder)
      })
    }
  })
}

test('the authored 0.9.0 knowledge, citations and presentation declarations change native results', async t => {
  const enhanced = parsePreset(publishedFixture('0.9.0', 'lived-history-plus.rp-team.json').toString('utf8'))
  const run = (template, options) => captureNativeTurn(template, resolveAuthorParameters(template).config, {}, false, undefined, options)
  const control = await run(enhanced, { historicalDeparture: 'reject' })
  const known = result => result.activations['sim-1/ask-sim-1/1'].sources.agent_messages
    .filter(message => message.type === 'request' || (!message.type && message.requestId)).at(-1).data.people.林岚.knows
    .map(record => record.id)
  await t.test('changing opted-in knowing modes drops the event from the material packet', async () => {
    const changed = structuredClone(enhanced)
    const eventPath = changed.extensions.livedHistory.paths.events
    const collection = changed.memory.collections.find(row => row.path === eventPath)
    const scope = changed.knowledge.scopes.find(row => row.collection === collection.id)
    assert.ok(scope.knowingModes.includes('目击'))
    scope.knowingModes = scope.knowingModes.filter(mode => mode !== '目击')
    assert.ok(known(control).includes('old-event'))
    assert.ok(known(control).includes('old-secret'))
    assert.deepEqual(known(await run(changed)), known(control).filter(id => id !== 'old-event'))
  })
  await t.test('changing the historical evidence count accepts the same actor and source', async () => {
    const changed = structuredClone(enhanced)
    const simulation = changed.agents.flatMap(agent => agent.communication.handoffs ?? []).find(rule => rule.id === 'ask-sim-1')
    assert.equal(simulation.citations.rules[0].count, 2)
    simulation.citations.rules[0].count = 1
    assert.equal(control.rejected.singleHistoricalDeparture.code, 'RP_TEAM_SIMULATION_EVIDENCE_INVALID')
    assert.ok(control.rejected.singleHistoricalDeparture.message.includes(simulation.citations.rules[0].note))
    await run(changed, { historicalDeparture: 'accept' })
  })
  await t.test('changing presentation eligibility makes the same reviewed final text leave those records pending', async () => {
    const changed = structuredClone(enhanced)
    changed.presentation.candidates.statusIn = ['已呈现']
    const expectedStatuses = ['已呈现', '已呈现', '待呈现', '待呈现']
    const observed = await run(changed, { expectedStatuses })
    assert.equal(observed.publication.body, control.publication.body)
    assert.equal(observed.receipts.draftReview.data.pass, control.receipts.draftReview.data.pass)
    assert.deepEqual(observed.committed.canon.events.map(row => row.shown), expectedStatuses)
  })
})

function idTokens(ids, flags = 'gu') {
  return new RegExp('(?<![A-Za-z0-9_-])(?:' + [...ids].map(RegExp.escape).join('|') + ')(?![A-Za-z0-9_-])', flags)
}

function renameTemplate(template) {
  const renamed = structuredClone(template)
  // m1 is already used as a worked example of a memory key. Pick unused ids
  // so stripping the D4 difference cannot rewrite an unrelated literal.
  const members = new Map(renamed.agents.map((agent, index) => [agent.id, 'm' + (901 + index)]))
  const allHandoffs = renamed.agents.flatMap(agent => agent.communication.handoffs ?? [])
  const handoffs = new Map(allHandoffs.map((rule, index) => [rule.id, 'h' + (901 + index)]))
  const originals = new Map([...members, ...handoffs].map(([old, alias]) => [alias, old]))
  const memberId = id => members.get(id) ?? id
  const promptHandoffs = idTokens(handoffs.keys())
  // These are the only authored occurrences of member ids in the two frozen
  // presets. "world" in a state path or data field is unrelated to the id.
  const authoredMemberTokens = idTokens(['checker', 'sim-1', 'sim-2'])
  const prompt = value => value.replace(promptHandoffs, id => handoffs.get(id))
    .replace(authoredMemberTokens, memberId)
  renamed.output.agentId = memberId(renamed.output.agentId)
  for (const agent of renamed.agents) {
    agent.id = memberId(agent.id)
    agent.systemPrompt = prompt(agent.systemPrompt)
    agent.execution.after = agent.execution.after.map(memberId)
    for (const key of ['sendTo', 'receiveFrom', 'requestTo', 'requestFrom']) {
      if (agent.communication[key]) agent.communication[key] = agent.communication[key].map(memberId)
    }
    for (const rule of agent.communication.handoffs ?? []) {
      rule.id = handoffs.get(rule.id)
      rule.to = memberId(rule.to)
    }
    for (const trigger of agent.triggers) {
      if (trigger.from) trigger.from = trigger.from.map(memberId)
    }
    for (const source of agent.context.sources) {
      if (source.agentIds) source.agentIds = source.agentIds.map(memberId)
    }
  }
  for (const parameter of renamed.authorParameters ?? []) {
    for (const binding of parameter.bindings) {
      if (binding.target.kind === 'agent') binding.target.agentId = memberId(binding.target.agentId)
    }
    for (const { structure } of parameter.options ?? []) {
      if (structure?.excludeAgents) structure.excludeAgents = structure.excludeAgents.map(memberId)
      if (structure?.prompts) {
        structure.prompts = Object.fromEntries(Object.entries(structure.prompts).map(([id, value]) => [memberId(id), prompt(value)]))
      }
    }
  }
  return { template: renamed, aliases: { members, handoffs, originals } }
}

function restoreIds(value, aliases) {
  if (!aliases) return value
  return value.replace(idTokens(aliases.originals.keys(), 'giu'), alias => {
    const original = aliases.originals.get(alias.toLowerCase())
    return alias[0] === alias[0].toUpperCase() ? original[0].toUpperCase() + original.slice(1) : original
  })
}

function assertNoOldMemberIds(value, oldMembers) {
  if (value === null || typeof value !== 'object') return
  for (const [key, child] of Object.entries(value)) {
    if (['agentId', 'memberId', 'from', 'to', 'writerId'].includes(key)) {
      assert.equal(oldMembers.has(child), false, 'unexpected old member identity on ' + key + ': ' + child)
    }
    assertNoOldMemberIds(child, oldMembers)
  }
}

function assertRenamedRuntime(observed, golden, aliases) {
  const oldHandoffs = idTokens(aliases.handoffs.keys(), 'iu')
  const oldMembers = new Set(aliases.members.keys())
  const oldMemberTokens = idTokens(oldMembers, 'u')
  const identityTokens = new RegExp(
    '(?:output agent |Team tools for |"(?:from|to)":"|(?:向|发给|to: ) ?)' +
    '(?:' + [...oldMembers].map(RegExp.escape).join('|') + ')(?![A-Za-z0-9_-])', 'u')
  for (const scenario of ['adjudication', 'opening']) {
    const { activations, receipts, journal } = observed[scenario]
    for (const [key, active] of Object.entries(activations)) {
      const { policy, sources, tools } = active
      const [member, handoff] = key.split('/')
      assert.ok(policy.includes('(id ' + aliases.members.get(member) + ')'), key)
      if (handoff !== 'trigger') {
        const request = sources.agent_messages?.find(message => message.handoffId === aliases.handoffs.get(handoff))
        assert.ok(request, 'active request carries its renamed handoff id: ' + key)
      }

      // The model-visible generic reference example is an exact exception to
      // the stale-id check. Its prefix still names the active handoffs.
      const genericTail = text => text.match(/^Handoff references \([^\n]*?\)(: every handoff result[^\n]*)$/mu)?.[1]
      const actualExample = genericTail(policy)
      assert.equal(actualExample, genericTail(golden[scenario].activations[key].policy), key)
      const withoutExample = actualExample ? policy.replace(actualExample, '') : policy
      assert.doesNotMatch(JSON.stringify({ policy: withoutExample, sources, tools }), oldHandoffs, key)
      assertNoOldMemberIds(sources, oldMembers)
      assert.doesNotMatch(policy, identityTokens, key)
      for (const line of policy.split('\n').filter(text => /^You may (?:send with|queue legacy) rp_team_/u.test(text))) {
        assert.doesNotMatch(line, oldMemberTokens, key)
      }
    }
    assert.doesNotMatch(JSON.stringify(Object.values(receipts)), oldHandoffs, scenario)
    assertNoOldMemberIds(receipts, oldMembers)
    assertNoOldMemberIds(journal, oldMembers)
  }
  assert.doesNotMatch(JSON.stringify(observed.operations), oldHandoffs)
}

test('renaming migrated members and handoffs changes only D4 identities', async t => {
  for (const [id, file, , parameterValues, members] of presets) {
    await t.test(id, async () => {
      const original = parsePreset(readFileSync(new URL('./fixtures/presets/' + file, import.meta.url), 'utf8'))
      const { template, aliases } = renameTemplate(original)
      const { config } = resolveAuthorParameters(template, parameterValues)
      const renamedMembers = config.agents.map(agent => agent.id)
      assert.deepEqual(renamedMembers, members.map(id => aliases.members.get(id)))
      const observed = await captureGoldenRow(template, config, parameterValues, aliases)
      const golden = JSON.parse(readFileSync(new URL('./golden/lived-history/' + id + '.json', import.meta.url), 'utf8'))
      assertRenamedRuntime(observed, golden, aliases)
      assert.deepEqual(JSON.parse(normalizedGolden(observed, aliases)), golden)
    })
  }
})

test('world tools honor the declared namespace, state and collection paths, vocabulary and text', async () => {
  const config = parsePreset(readFileSync(new URL('./fixtures/presets/lived-history.rp-team.json', import.meta.url), 'utf8'))
  const declaration = config.extensions.livedHistory
  const newPaths = new Map([
    [declaration.paths.world, '/room/timeline'],
    [declaration.paths.events, '/ledger/entries'],
    [declaration.paths.hidden, '/ledger/secrets']
  ])
  declaration.namespace = 'private:world'
  for (const key of Object.keys(declaration.paths)) declaration.paths[key] = newPaths.get(declaration.paths[key]) ?? declaration.paths[key]
  for (const row of [...config.state.definitions, ...config.agents.flatMap(agent => agent.statePermissions), ...config.memory.collections]) {
    row.namespace = declaration.namespace
    row.path = newPaths.get(row.path) ?? row.path
  }
  const eventCollection = config.memory.collections.find(collection => collection.path === declaration.paths.events)
  eventCollection.id = 'timeline-records'
  config.memory.collections.find(collection => collection.path === declaration.paths.hidden).id = 'unseen-records'
  const events = config.state.definitions.find(definition => definition.path === declaration.paths.events)
  const pending = '待收录'
  const seen = '看见'
  events.valueSchema.items.properties.shown.enum = events.valueSchema.items.properties.shown.enum.map(
    value => value === declaration.vocab.shown.pending ? pending : value)
  events.valueSchema.items.properties.perceivers.items.properties.how.enum =
    events.valueSchema.items.properties.perceivers.items.properties.how.enum.map(
      value => value === declaration.vocab.perception.witnessed ? seen : value)
  declaration.vocab.shown.pending = pending
  declaration.vocab.perception.witnessed = seen
  const narrator = config.agents.find(agent => agent.id === 'narrator')
  const adjudication = narrator.communication.handoffs.find(rule => rule.extensionRole === 'adjudicate')
  const generic = structuredClone(adjudication)
  delete generic.extensionRole
  adjudication.id = 'arbitrary-adjudication'
  narrator.communication.handoffs.push(generic)

  const contextInstruction = '先读社区工作间的候选记录。'
  const invalidStimulus = '只登记真实的当前输入。'
  declaration.texts.guidance.focusContext = contextInstruction
  declaration.texts.worldError.stimulusOrder = invalidStimulus

  const record = content => ({
    ...eventRecord(content), shown: pending, perceivers: [{ who: '林岚', how: seen }]
  })
  const f = fixture({
    currentInput: regularInput, defineNativeTool: defineTool,
    executeChild: async ({ specification, tools, invoke }) => {
      const policy = specification.prompt[0].text
      if (policy.includes('(id narrator)')) {
        const request = { to: 'world', summary: '裁定', data: { mode: '裁定', input: regularInput, question: '门边发生什么？' } }
        const ordinary = await invoke('rp_team_request', { ...request, handoffId: generic.id })
        assert.deepEqual(ordinary.data, { established: [], attempts: [], now: storyTime, tier: '无' })
        await invoke('rp_team_request', { ...request, handoffId: adjudication.id })
        await invoke('rp_team_publish', { body })
      } else if (policy.includes('(id world)')) {
        const prompt = specification.prompt[0].text
        const offset = prompt.indexOf(agentContextDivider)
        const { agent_messages: messages } = JSON.parse(prompt.slice(offset + agentContextDivider.length))
        const request = messages.filter(message => message.type === 'request' || (!message.type && message.requestId)).at(-1)
        const start = tools.find(tool => tool.name === 'rp_team_world_start')
        if (request.handoffId === generic.id) {
          assert.equal(start, undefined)
          assert.ok(!policy.includes(contextInstruction))
          await invoke('rp_team_submit_internal', {
            summary: '普通交接', data: { established: [], attempts: [], now: storyTime, tier: '无' }
          })
          return
        }
        assert.equal(request.handoffId, adjudication.id)
        assert.ok(policy.includes(contextInstruction))
        const schema = start.parameters.properties.stimuli.items.properties.record.properties
        assert.deepEqual(schema.shown.enum, Object.values(declaration.vocab.shown))
        assert.deepEqual(schema.perceivers.items.properties.how.enum, Object.values(declaration.vocab.perception))
        const stimulus = { content: regularInput, record: { ...record(regularInput), source: '用户' } }
        const args = { summary: '登记', stimuli: [stimulus] }
        await assert.rejects(() => invoke('rp_team_world_start',
          { ...args, stimuli: [{ ...stimulus, content: '并未输入的话' }] }),
        { code: 'RP_TEAM_WORLD_TURN_INVALID', message: invalidStimulus })
        await invoke('rp_team_world_start', args)
        await invoke('rp_team_world_submit', {
          summary: '结束裁定',
          data: { established: [{ event: 'outcome', content: body }], attempts: [], now: storyTime, tier: '中' },
          events: [{ key: 'outcome', record: record(body) }],
          hidden: [{ record: { content: '工作台下有纸签。', known_to: ['林岚'], surface: [], ways_out: [], since: 'outcome', status: '隐' } }],
          worldPatch: { now: { doing: '等一句答复' } }
        })
      } else {
        assert.ok(policy.includes('(id chronicler)'))
        await invoke('rp_team_submit_internal', { summary: '无新增摘录', data: { state: {}, events: [] } })
      }
    }
  })
  try {
    await f.configure(config, { preserveConfig: true })
    await f.startRootTurn()
    assert.equal((await f.runLocalDelivery()).body, body)
    const committed = await f.commitRootTurn(body)
    assert.equal(committed.run.phase, 'complete')
    const store = new StateStore(undefined, { filePath: join(dirname(f.runtime.authoring.store.path), 'state.json') })
    const { namespaces } = store.committedSnapshot({ conversationId: CONVERSATION_ID, runId: committed.run.runId })
    const draft = namespaces[declaration.namespace]
    assert.deepEqual(draft.ledger.entries.map(row => row.content), [regularInput, body])
    assert.equal(draft.ledger.entries[1].shown, pending)
    assert.equal(draft.ledger.secrets[0].since, draft.ledger.entries[1].id)
    assert.equal(draft.room.timeline.now.doing, '等一句答复')
    assert.equal(draft.canon, undefined)
    assert.equal(namespaces.shared, undefined)
  } finally {
    await f.dispose()
  }
})

test('a lean writer and adjudicator get short guidance, the tools they use and the text for this turn', async () => {
  const template = parsePreset(publishedFixture('0.9.0', 'lived-history-plus.rp-team.json').toString('utf8'))
  const member = id => template.agents.find(agent => agent.id === id)
  member('narrator').execution.extension.options.lean = true
  member('narrator').systemPrompt += '\n[[rare:【作者】,【开卷】]]\nRARE-CASE-TEXT\n[[/rare]]\nAFTER-RARE'
  member('world').execution.extension.options.lean = true
  member('clerk').systemPrompt += '\n[[clerk:single]]\nCLERK-SINGLE\n[[/clerk]]\n[[clerk:groups]]\nCLERK-GROUPS\n[[/clerk]]'
  const config = resolveAuthorParameters(template).config
  const activation = (row, prefix) => Object.entries(row.activations).find(([key]) => key.startsWith(prefix))[1]
  const names = item => item.tools.map(tool => tool.name).sort()

  const regular = await captureNativeTurn(template, config, {}, false)
  const narrator = activation(regular, 'narrator/')
  assert.deepEqual(names(narrator), ['rp_team_memory_search', 'rp_team_publish', 'rp_team_read_context', 'rp_team_read_state',
    'rp_team_request', 'rp_team_search_context', 'rp_team_send', 'rp_team_state_version', 'rp_team_write_state'])
  assert.match(narrator.policy, /Handoffs: ask-world → world, tick-world → world \(rp_team_send\), check-draft → checker\. /u,
    'one request runs the whole review group, so its second lane is not listed')
  assert.match(narrator.policy, /rp_team_read_state reads: shared:\/[^.]+\. rp_team_write_state writes: shared:\//u)
  assert.doesNotMatch(narrator.policy, /Team tools for|requestSchema|\{(?:handoffs|readable|writable|collections)\}/u)
  assert.doesNotMatch(narrator.policy, /RARE-CASE-TEXT|\[\[\/?rare/u, 'an ordinary turn in a populated world drops the rare-case text')
  assert.match(narrator.policy, /AFTER-RARE/u)
  assert.deepEqual(names(activation(regular, 'world/')), ['rp_team_memory_search', 'rp_team_read_context', 'rp_team_read_state',
    'rp_team_search_context', 'rp_team_state_version', 'rp_team_world_start', 'rp_team_world_submit'])
  const single = activation(regular, 'clerk/')
  assert.match(single.policy, /CLERK-SINGLE/u)
  assert.doesNotMatch(single.policy, /CLERK-GROUPS|\[\[\/?clerk/u)

  const opened = await captureNativeTurn(template, config, {}, true)
  assert.match(activation(opened, 'narrator/').policy, /RARE-CASE-TEXT\nAFTER-RARE/u, 'an opening turn keeps the rare-case text')
  assert.doesNotMatch(activation(opened, 'narrator/').policy, /\[\[\/?rare/u)
  assert.ok(names(activation(opened, 'world/')).includes('rp_team_submit_internal'), 'outside adjudication the adjudicator keeps every tool')
  const groups = activation(opened, 'clerk/')
  assert.match(groups.policy, /CLERK-GROUPS/u)
  assert.doesNotMatch(groups.policy, /CLERK-SINGLE|\[\[\/?clerk/u)
})

test('a writer with reviewAfterWorld cannot publish its own body after a world turn until it has sent draft review', async () => {
  const template = parsePreset(publishedFixture('0.9.0', 'lived-history-plus.rp-team.json').toString('utf8'))
  template.agents.find(agent => agent.id === 'narrator').execution.extension.options.reviewAfterWorld = true
  const config = resolveAuthorParameters(template).config
  const turn = await captureNativeTurn(template, config, {}, false, undefined, { publishBeforeReview: true })
  assert.match(turn.rejected.publishBeforeReview.message, /先用 rp_team_request 送 check-draft/u)
  assert.equal(turn.receipts.draftReview.data.pass, false, 'the review still runs after the refusal')
  assert.equal(turn.publication.phase, 'complete', 'after a rejected review the writer publishes its revision')
})

function guardedTemplate() {
  const template = parsePreset(publishedFixture('0.9.0', 'lived-history-plus.rp-team.json').toString('utf8'))
  template.extensions.livedHistory.publishGuard = [{ pattern: '顿了顿', label: '禁用写法' }, { pattern: '停了一下', label: '禁用写法' }]
  return template
}

test('the publish guard sends a direct body back once with the passage it found, then the clean body publishes', async () => {
  const template = guardedTemplate()
  const turn = await captureNativeTurn(template, resolveAuthorParameters(template).config, {}, false, undefined, { guard: 'direct' })
  assert.match(turn.rejected.guard.message, /「[^」]*顿了顿[^」]*」（禁用写法）/u)
  assert.equal(turn.publication.phase, 'complete')
  assert.deepEqual(turn.guardEvents.map(event => event.action), ['rejected'])
  assert.equal(turn.guardEvents[0].hits[0].label, '禁用写法')
})

test('the publish guard sends a body back only once per activation; a second match is published and recorded', async () => {
  const template = guardedTemplate()
  const turn = await captureNativeTurn(template, resolveAuthorParameters(template).config, {}, false, undefined, { guard: 'twice' })
  assert.equal(turn.rejected.guard.code, 'RP_TEAM_PUBLISH_GUARD')
  assert.equal(turn.publication.phase, 'complete')
  assert.equal(turn.publication.body, body + guardSecondHit)
  assert.deepEqual(turn.guardEvents.map(event => event.action), ['rejected', 'allowed'])
})

test('an approved draft the publish guard matches comes back to the writer as a failed review instead of being published', async () => {
  const template = guardedTemplate()
  const turn = await captureNativeTurn(template, resolveAuthorParameters(template).config, {}, false, undefined, { guard: 'approved' })
  assert.equal(turn.receipts.draftReview.data.pass, false)
  assert.match(turn.receipts.draftReview.data.issues[0].quote, /顿了顿/u)
  assert.equal(turn.receipts.draftReview.data.issues[0].note, '禁用写法')
  assert.equal(turn.publication.phase, 'complete', 'the writer publishes its revision through the failed-review fallback')
  assert.equal(turn.publication.body, body)
  assert.deepEqual(turn.guardEvents.map(event => event.action), ['rejected'])
})

// A chronicler's one large submission sometimes ends with one closing bracket too few or too many. bracketRepair lets the
// host submit the arguments when exactly one restoration passes the tool contract; otherwise the failure stands.
function chronicleTemplate({ repair = true, retries } = {}) {
  const template = parsePreset(publishedFixture('0.9.0', 'lived-history-plus.rp-team.json').toString('utf8'))
  const chronicler = template.agents.find(agent => agent.id === 'chronicler')
  if (repair) chronicler.execution.bracketRepair = true
  if (retries) chronicler.execution.malformedRetries = retries
  return template
}

const chronicleThread = '借阅卡的事还没说开。'
const chronicleNotes = JSON.stringify({ storyNotes: { threads: [chronicleThread] } })
const malformedChronicle = {
  missingAtEnd: `{"summary":"编年","data":{"state":${chronicleNotes},"events":[]}`,
  extraAtEnd: `{"summary":"编年","data":{"state":${chronicleNotes},"events":[]}}}`,
  missingBeforeSummary: `{"data":{"events":[],"state":${chronicleNotes},"summary":"编年"}`,
  ambiguous: '{"summary":"编年","data":{"events":[],"state":{"practices":{"林岚":{"x":1,"林哲":2}}}}',
  rejected: '{"summary":"编年","data":{"state":{},"events":[{"op":"shown","id":"no-such-event","value":"已呈现"}]}'
}

async function malformedChronicleTurn(args, { late, ...options } = {}) {
  const template = chronicleTemplate(options)
  return await captureNativeTurn(template, resolveAuthorParameters(template).config, {}, false, undefined, { chronicle: { args, late } })
}

const chronicleEventTypes = turn => turn.chronicleEvents.map(event => event.type)

for (const [name, kind, late] of [['missingAtEnd', 'insert'], ['extraAtEnd', 'delete'], ['missingBeforeSummary', 'insert'], ['missingAtEnd', 'insert', true]]) {
  test(`bracketRepair restores a chronicler submission (${name}${late ? ', after the body is published' : ''}) and the turn commits it`, async () => {
    const args = malformedChronicle[name]
    const turn = await malformedChronicleTurn(args, { late })
    assert.equal(turn.receipts.chronicleRequestError, null, 'a restored submission is not retried')
    assert.deepEqual(turn.committed.story.notes.threads, [chronicleThread])
    const repaired = turn.chronicleEvents.find(event => event.type === 'activation.submit_repaired')
    assert.equal(repaired.kind, kind)
    assert.equal(repaired.length, args.length)
    if (name === 'missingBeforeSummary') assert.ok(repaired.at < args.indexOf(',"summary"') + 1, 'the closer goes before the trailing key')
    assert.equal(turn.chronicleEvents.find(event => event.type === 'activation.native_completed').repaired, true)
    assert.equal(chronicleEventTypes(turn).includes('activation.native_failed'), false)
    assert.equal(chronicleEventTypes(turn).includes('activation.failed'), false)
    assert.doesNotMatch(JSON.stringify(turn.chronicleEvents), /借阅卡/u, 'trace events carry no argument text')
    assert.equal(turn.publication.phase, 'complete')
  })
}

for (const [name, reason] of [['ambiguous', 'ambiguous'], ['rejected', 'rejected']]) {
  test(`bracketRepair leaves a ${name} chronicler submission failed as before`, async () => {
    const turn = await malformedChronicleTurn(malformedChronicle[name])
    const skipped = turn.chronicleEvents.find(event => event.type === 'activation.submit_repair_skipped')
    assert.equal(skipped.reason, reason)
    if (name === 'ambiguous') assert.equal(skipped.candidates, 2)
    assert.equal(chronicleEventTypes(turn).includes('activation.submit_repaired'), false)
    assert.equal(chronicleEventTypes(turn).includes('activation.native_failed'), true)
    assert.deepEqual(turn.committed.story.notes.threads, [])
    assert.equal(turn.publication.phase, 'complete', 'a failed background chronicler does not stop the turn')
  })
}

test('without bracketRepair a malformed chronicler submission fails as before', async () => {
  const turn = await malformedChronicleTurn(malformedChronicle.missingAtEnd, { repair: false })
  assert.equal(chronicleEventTypes(turn).some(type => type.startsWith('activation.submit_repair')), false)
  assert.equal(chronicleEventTypes(turn).includes('activation.native_failed'), true)
  assert.deepEqual(turn.committed.story.notes.threads, [])
})

test('a submission bracketRepair cannot restore still reaches malformedRetries; a restored one is not retried', async () => {
  const retried = await malformedChronicleTurn(malformedChronicle.ambiguous, { retries: 1 })
  assert.deepEqual(retried.receipts.chronicleRequestError, { kind: 'retry' })
  assert.deepEqual(chronicleEventTypes(retried).filter(type => type.startsWith('activation.submit_repair') || type.startsWith('activation.malformed')),
    ['activation.submit_repair_skipped', 'activation.malformed_retry'])
  const restored = await malformedChronicleTurn(malformedChronicle.missingAtEnd, { retries: 1 })
  assert.equal(restored.receipts.chronicleRequestError, null)
  assert.equal(chronicleEventTypes(restored).includes('activation.malformed_retry'), false)
  assert.deepEqual(restored.committed.story.notes.threads, [chronicleThread])
})
