import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { TeamConfigStore } from '../src/host/config-store.mjs'
import { PresetLibrary } from '../src/host/preset-library.mjs'
import { fingerprint, persistedRunValue, runFilePath, writeJsonAtomic } from '../src/host/run-persistence.mjs'
import { createRun, failRun, hydrateRun } from '../src/host/run-state.mjs'
import { createTrace } from '../src/host/trace.mjs'
import { normalizeVariants } from '../src/host/trials.mjs'
import { defaultTeamConfig, exportPreset, normalizeTeamConfig, parsePreset } from '../src/shared/schema.mjs'
import { resolveAuthorParameters } from '../src/shared/author-parameters.mjs'
import { exportComponent, prepareComponentImport } from '../src/shared/components.mjs'
import { handoffMode, memberOption } from '../src/shared/extensions/lived-history.mjs'
import { CONVERSATION_ID, INPUT_ID, ROOT_SESSION_ID, fixture } from './fixtures/native-turn.mjs'

const plusFile = 'lived-history-plus.rp-team.json'
const standardFile = 'lived-history.rp-team.json'
const selected = { '运行.协作模式': 'focused-writing' }

function legacy(file = plusFile) {
  return JSON.parse(readFileSync(new URL('./fixtures/presets/' + file, import.meta.url), 'utf8'))
}

function temporaryHome(t) {
  const root = resolve(tmpdir())
  const home = mkdtempSync(join(root, 'rp-team-migration-'))
  t.after(() => {
    assert.equal(dirname(home), root)
    rmSync(home, { recursive: true, force: true })
  })
  return home
}

function agent(config, id) {
  return config.agents.find(item => item.id === id)
}

function handoff(config, sender, id) {
  return agent(config, sender).communication.handoffs.find(rule => rule.id === id)
}

function assertMigrated(config) {
  const declaration = config.extensions.livedHistory
  assert.equal(declaration.version, 1)
  assert.equal(declaration.namespace, 'shared')
  assert.equal(declaration.paths.events, '/canon/events')
  assert.equal(declaration.paths.hidden, '/canon/hidden')
  assert.equal(declaration.vocab.shown.presented, '已呈现')
  assert.ok(declaration.texts)
  for (const member of config.agents) {
    for (const key of Object.keys(member.execution)) {
      assert.doesNotMatch(key, /^(?:livedHistory|recoverSkippedDraftReview)/u)
    }
    for (const rule of member.communication.handoffs ?? []) {
      assert.equal(Object.hasOwn(rule, 'simulation'), false)
      assert.equal(Object.hasOwn(rule, 'materialPack'), false)
    }
  }
  assert.equal(agent(config, 'narrator').execution.extension.role, 'writer')
  assert.equal(agent(config, 'world').execution.extension.role, 'adjudicator')
  assert.equal(agent(config, 'world').execution.extension.options.turnTools, true)
  assert.equal(agent(config, 'world').execution.memoryAppend, true)
  assert.equal(agent(config, 'clerk').execution.extension.options.singleGroup, true)
  assert.equal(agent(config, 'sim-1').execution.extension.options.groundChoices, true)
  assert.equal(handoff(config, 'narrator', 'ask-world').extensionRole, 'adjudicate')
  assert.equal(handoff(config, 'world', 'ask-file').extensionRole, 'file')
  assert.equal(handoff(config, 'clerk', 'ask-sim-1').extensionRole, 'simulate')
  assert.equal(handoff(config, 'clerk', 'ask-sim-2').extensionRole, 'simulate')
  assert.equal(handoff(config, 'narrator', 'tick-world').extensionRole, undefined)
  if (agent(config, 'checker')) {
    assert.equal(handoff(config, 'clerk', 'check-sim').extensionRole, 'simulationReview')
    assert.equal(handoff(config, 'narrator', 'check-draft').extensionRole, 'draftReview')
    assert.equal(handoff(config, 'narrator', 'check-draft-presentation').extensionRole, 'draftReview')
  }
}

for (const file of [standardFile, plusFile]) {
  test('old preset migration round trips from ' + file + ' without leaking legacy keys', () => {
    const original = legacy(file)
    const migrated = parsePreset(original)
    assertMigrated(migrated)
    assert.equal(migrated.version, original.config.version)
    assert.equal(migrated.output.agentId, original.config.output.agentId)
    assert.deepEqual(migrated.agents.map(item => item.systemPrompt), original.config.agents.map(item => item.systemPrompt))
    assert.equal(agent(migrated, 'chronicler').execution.extension.options.chronicleProvenance, true)
    const exported = exportPreset(migrated)
    assert.equal(exported.dependencies.minimumPluginVersion, '0.8.0')
    assert.deepEqual(parsePreset(JSON.stringify(exported)), migrated)
    assert.deepEqual(normalizeTeamConfig(migrated), migrated)
  })
}

test('unused legacy chronicle and review options remain expressible after migration', () => {
  const { config } = legacy()
  agent(config, 'chronicler').execution.livedHistoryPhase = 'chronicle'
  Object.assign(agent(config, 'checker').execution, {
    livedHistoryReviewPresentation: true,
    livedHistoryPassageChoices: true
  })
  const migrated = normalizeTeamConfig(config)
  assertMigrated(migrated)
  assert.equal(agent(migrated, 'chronicler').execution.extension.options.legacyChronicle, true)
  assert.equal(agent(migrated, 'checker').execution.extension.options.reviewPresentation, true)
  assert.equal(agent(migrated, 'checker').execution.extension.options.passageChoices, true)
})

test('old author parameters keep toggling their migrated execution option', () => {
  const { config } = legacy()
  config.authorParameters.push({
    id: 'focused', name: 'Focused world', type: 'boolean', default: true,
    bindings: [{ mode: 'set', target: { kind: 'agent', agentId: 'world', path: '/execution/livedHistoryFocusedWorld' } }]
  })
  const migrated = parsePreset(exportPreset(config))
  assert.equal(migrated.authorParameters.at(-1).bindings[0].target.path, '/execution/extension/options/focused')
  for (const focused of [true, false]) {
    assert.equal(memberOption(agent(resolveAuthorParameters(migrated, { focused }).config, 'world'), 'focused'), focused)
  }
})

test('a migrated extension component round trips declared paths through existing state ports', () => {
  const config = defaultTeamConfig()
  const source = config.agents[1]
  source.execution.livedHistoryPhase = 'chronicle'
  config.state.definitions.push({ namespace: 'shared', path: '/readings', type: 'object', default: {} })
  source.statePermissions = [{ namespace: 'shared', path: '/readings', access: 'readwrite' }]
  const component = exportComponent(config, [source.id], 'Legacy chronicler')
  const target = defaultTeamConfig()
  const bindings = {
    agents: Object.fromEntries(component.ports.filter(port => port.kind === 'agent').map(port => [port.id, target.agents[0].id])),
    states: Object.fromEntries(component.ports.filter(port => port.kind === 'state').map(port =>
      [port.id, { namespace: 'shared', path: '/notes-on-books' }]))
  }
  const imported = prepareComponentImport({ config: target, component, importId: 'legacy-chronicler', bindings })
  assert.deepEqual(imported.issues, [])
  assert.equal(component.dependencies.minimumPluginVersion, '0.8.0')
  assert.equal(imported.config.extensions.livedHistory.paths.readings, '/notes-on-books')
  assert.equal(imported.config.agents.at(-1).execution.extension.options.legacyChronicle, true)
})

test('legacy simulation and material assembly can still be enabled independently', () => {
  for (const flag of ['simulation', 'materialPack']) {
    const config = defaultTeamConfig()
    config.agents[0].communication.handoffs = [{ id: 'separate-mode', to: config.agents[1].id, mode: 'await',
      references: true, terminal: true, responseSchema: { type: 'object' }, [flag]: true }]
    const migrated = parsePreset(exportPreset(config))
    const rule = migrated.agents[0].communication.handoffs[0]
    assert.equal(rule.extensionRole, 'simulate')
    assert.equal(handoffMode(rule, 'simulation'), flag === 'simulation')
    assert.equal(handoffMode(rule, 'materialPack'), flag === 'materialPack')
    assert.equal(Object.hasOwn(rule, flag), false)
  }
})

test('an on-disk conversation keeps its selection and revision when its old configuration is loaded', t => {
  const store = new TeamConfigStore(temporaryHome(t))
  const { config } = legacy()
  store.write({ version: 2, conversations: {
    [CONVERSATION_ID]: { enabled: true, revision: 4, config, parameterValues: selected }
  } })
  const record = store.get(CONVERSATION_ID)
  assertMigrated(record.config)
  assert.equal(record.enabled, true)
  assert.equal(record.revision, 4)
  assert.deepEqual(record.parameterValues, selected)
  assert.deepEqual(parsePreset(store.export(CONVERSATION_ID)), record.config)
})

test('trial variant ingress migrates old configs before any worker or model can run', () => {
  const variants = normalizeVariants([
    { id: 'first', config: legacy(standardFile).config },
    { id: 'second', label: '增强版专注续写', config: legacy().config, parameterValues: selected }
  ])
  for (const row of variants) assertMigrated(row.config)
  assert.deepEqual(variants.map(row => row.id), ['first', 'second'])
  assert.deepEqual(variants[1].parameterValues, selected)
})

test('a persisted old preset library version loads, re-exports and reimports under its existing identity', async t => {
  const library = new PresetLibrary(join(temporaryHome(t), 'presets.json'))
  const original = legacy()
  const { config, dependencies } = original
  const { id, name, version } = config
  const hash = fingerprint({ config, dependencies })
  library.write({ version: 1, presets: {
    [id]: { id, name, versions: [{ version, hash, createdAt: '2041-05-13T09:00:00.000Z', config, dependencies }] }
  } })
  const loaded = library.get(id, version)
  assertMigrated(loaded.config)
  assert.equal(loaded.hash, hash)
  assert.equal(library.export(id, version).dependencies.minimumPluginVersion, '0.8.0')
  const imported = await library.import(original)
  assert.equal(imported.hash, hash)
  assert.deepEqual(imported.config, loaded.config)
  assert.equal(library.list()[0].versions.length, 1)
})

function putLegacyRun(f, config, revision) {
  const store = f.runtime.authoring.store
  const runId = 'legacy-failed-synthetic-run'
  store.write({ version: 2, conversations: { [CONVERSATION_ID]: { enabled: true, revision, config } } })
  const run = createRun({ conversationId: CONVERSATION_ID, rootSessionId: ROOT_SESSION_ID, runId, config })
  for (const member of Object.values(run.members)) member.status = 'complete'
  run.members.narrator.status = 'failed'
  run.inputMessageId = INPUT_ID
  run.inputEventSeq = 7
  run.configStoreRevision = revision
  run.resolvedHash = 'pre-migration-config-hash'
  run.baseHash = 'world-hash-1'
  run.contextFingerprint = fingerprint({
    conversationId: CONVERSATION_ID,
    currentInput: 'Continue from the doorway.',
    history: [
      { role: 'user', content: 'Earlier scene.', attachments: [] },
      { role: 'assistant', content: 'A quiet arrival.', attachments: [] }
    ],
    baseHash: run.baseHash
  })
  run.trace = createTrace(runId, run.startedAt)
  failRun(run, 'Fixture writer stopped.')
  const old = { ...persistedRunValue(run), config, templateConfig: structuredClone(config) }
  writeJsonAtomic(runFilePath(join(dirname(store.path), 'traces'), CONVERSATION_ID, runId), old)
  return { old, retry: { conversationId: CONVERSATION_ID, runId, requestId: 'fixture-retry' } }
}

test('a previous-version saved run hydrates and retries through the mock native receipt', async () => {
  const body = '林岚把门闩拨到一边。'
  const f = fixture({ executeChild: async ({ specification, invoke }) => {
    assert.match(specification.prompt[0].text, /\(id narrator\)/u)
    await invoke('rp_team_publish', { body })
  } })
  try {
    const { old, retry } = putLegacyRun(f, legacy().config, 7)
    const hydrated = hydrateRun(old)
    assertMigrated(hydrated.config)
    assertMigrated(hydrated.templateConfig)
    assert.equal(hydrated.members.narrator.status, 'failed')
    assert.equal((await f.runtime.api.getStatus(retry)).run.retryAvailable, true)
    assert.deepEqual(await f.runtime.api.retry(retry), {
      accepted: true, sourceRunId: retry.runId, requestId: retry.requestId,
      targetEventSeq: 7, memberIds: ['narrator']
    })
    await f.startRootTurn()
    assert.equal((await f.runLocalDelivery()).body, body)
    const committed = await f.commitRootTurn(body)
    assert.equal(committed.run.phase, 'complete')
    assert.equal(committed.run.retrySourceRunId, retry.runId)
    assert.equal(committed.run.members.world.reusedFromRunId, retry.runId)
    assert.equal(f.spawnCount, 1)
  } finally {
    await f.dispose()
  }
})

test('a retry with a changed configuration reports the reason without running a member', async () => {
  const f = fixture({ executeChild: async () => assert.fail('a blocked retry must not spawn a member') })
  try {
    const { config } = legacy()
    const revision = 7
    const { retry } = putLegacyRun(f, config, revision)
    const changed = structuredClone(config)
    agent(changed, 'world').systemPrompt += '\n在新的地点开始。'
    await f.runtime.api.saveConfig({ conversationId: CONVERSATION_ID, expectedRevision: revision, enabled: true, config: changed })
    const status = (await f.runtime.api.getStatus(retry)).run
    assert.equal(status.retryAvailable, false)
    assert.equal(status.retryBlockedReason, 'config_changed')
    await assert.rejects(async () => f.runtime.api.retry(retry), {
      code: 'RP_TEAM_RETRY_CONTEXT_CHANGED',
      message: /configuration changed/u
    })
    assert.equal(f.spawnCount, 0)
  } finally {
    await f.dispose()
  }
})

test('explicit declarations bind the event and hidden collections by namespace and path', () => {
  const config = parsePreset(legacy())
  config.memory.collections.find(collection => collection.path === '/canon/events').id = 'renamed-journal'
  config.memory.collections.find(collection => collection.path === '/canon/hidden').id = 'renamed-secrets'
  const reparsed = normalizeTeamConfig(config)
  assertMigrated(reparsed)
  assert.equal(reparsed.memory.collections.find(collection => collection.path === '/canon/events').id, 'renamed-journal')
  assert.equal(reparsed.memory.collections.find(collection => collection.path === '/canon/hidden').id, 'renamed-secrets')
})

test('illegal explicit extension declarations identify the invalid field or topology', () => {
  const config = parsePreset(legacy())
  const cases = [
    ['missing declared path', /extensions\.livedHistory\.paths\.events/u, draft => {
      draft.extensions.livedHistory.paths.events = '/invalid/missing-ledger'
    }],
    ['event path without a memory collection', /extensions\.livedHistory\.paths\.events/u, draft => {
      draft.memory.collections = draft.memory.collections.filter(collection => collection.path !== '/canon/events')
    }],
    ['event value outside schema enum', /extensions\.livedHistory\.vocab\.shown\.presented/u, draft => {
      draft.extensions.livedHistory.vocab.shown.presented = '不存在的值'
    }],
    ['unknown member role', /agents\[0\]\.execution\.extension\.role/u, draft => {
      agent(draft, 'narrator').execution.extension.role = 'unknown'
    }],
    ['unknown handoff role', /agents\[0\]\.communication\.handoffs\[0\]\.extensionRole/u, draft => {
      handoff(draft, 'narrator', 'ask-world').extensionRole = 'unknown'
    }],
    ['incorrect direction', /agents\[0\]\.communication\.handoffs/u, draft => {
      handoff(draft, 'narrator', 'ask-world').extensionRole = 'simulate'
    }],
    ['missing adjudication handoff', /agents\[0\]\.communication\.handoffs/u, draft => {
      delete handoff(draft, 'narrator', 'ask-world').extensionRole
    }],
    ['duplicate adjudication handoff', /agents\[0\]\.communication\.handoffs/u, draft => {
      agent(draft, 'narrator').communication.handoffs.push({
        ...handoff(draft, 'narrator', 'ask-world'), id: 'duplicate-world-request'
      })
    }]
  ]
  for (const [label, message, mutate] of cases) {
    const draft = structuredClone(config)
    mutate(draft)
    assert.throws(() => normalizeTeamConfig(draft), { code: 'RP_TEAM_INVALID_CONFIG', message }, label)
  }
})
