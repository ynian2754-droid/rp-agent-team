import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { resolveAuthorParameters } from '../src/shared/author-parameters.mjs'
import { exportPreset, parsePreset } from '../src/shared/schema.mjs'
import { publishGuardHits } from '../src/shared/extensions/lived-history.mjs'
import { createRuntimeExtension } from '../src/host/extensions/lived-history/runtime-hooks.mjs'
import { resolveSystemPrompt } from '../src/host/extensions/lived-history/activation-context.mjs'

const presetSource = path => readFileSync(new URL('./fixtures/presets/' + path, import.meta.url), 'utf8')

function loadConfig(path = 'lived-history-plus.rp-team.json') {
  return resolveAuthorParameters(parsePreset(presetSource(path)), {}).config
}

const config = loadConfig()
const rule = (from, handoffId) => config.agents.find(agent => agent.id === from).communication.handoffs
  .find(item => item.id === handoffId)
const fileRule = rule('world', 'ask-file')
const adjudicateRule = rule('narrator', 'ask-world')

function extension(world) {
  const stateStore = { read: () => {
    if (world instanceof Error) throw world
    return { value: world }
  } }
  return createRuntimeExtension({ stateStore })
}

const run = ({ userName, currentInput = '我推开门。' } = {}) => ({
  config, conversationId: 'conversation', runId: 'run', currentInput,
  sources: userName === undefined ? {} : { character_card: { persona: { assistant_name: '裴茵', user_name: userName } } }
})

const fileRequest = (data, options, world) =>
  extension(world).prepareRequest(run(options), { from: 'world', rule: fileRule, data })

test('the host fills file.player from the user name and rejects a different name', () => {
  assert.equal(fileRequest({ mode: '推演', present: ['裴茵'] }, { userName: '杜骁' }).player, '杜骁')
  assert.equal(fileRequest({ mode: '推演', player: '杜骁', present: ['裴茵'] }, { userName: '杜骁' }).player, '杜骁')
  assert.throws(() => fileRequest({ mode: '推演', player: '裴茵', present: ['裴茵'] }, { userName: '杜骁' }),
    error => error.code === 'RP_TEAM_WORLD_TURN_INVALID' && error.message.includes('杜骁'))
})

test('a placeholder or empty user name becomes the unnamed user role, never a card character', () => {
  assert.equal(fileRequest({ present: ['岑珂'] }, { userName: '你' }).player, '用户角色')
  assert.equal(fileRequest({ present: ['岑珂'] }, { userName: '  ' }).player, '用户角色')
  assert.throws(() => fileRequest({ player: '岑珂', present: ['岑珂'] }, { userName: '你' }),
    error => error.code === 'RP_TEAM_WORLD_TURN_INVALID' && error.message.includes('用户角色'))
})

test('without a host-supplied user name the file request passes through unchanged', () => {
  const data = { mode: '推演', player: 'player', present: ['npc'] }
  assert.equal(fileRequest(data, {}), data)
})

test('an opening request is rejected once the world has people present, unless the author asks for one', () => {
  const opening = { mode: '开卷' }
  const adjudicate = (world, options) => extension(world).prepareRequest(run(options), { from: 'narrator', rule: adjudicateRule, data: opening })
  const populated = { now: { present: ['裴茵'] } }
  assert.throws(() => adjudicate(populated), error => error.code === 'RP_TEAM_WORLD_TURN_INVALID' && error.message.includes('裁定'))
  assert.equal(adjudicate(populated, { currentInput: '【开卷】换一个地方重新开始。' }), opening)
  assert.equal(adjudicate({ now: { present: [] } }), opening)
  assert.equal(adjudicate(undefined), opening)
  assert.equal(adjudicate(new Error('not readable')), opening)
  const beat = { mode: '裁定' }
  assert.equal(extension(populated).prepareRequest(run(), { from: 'narrator', rule: adjudicateRule, data: beat }), beat)
})

test('declarations written before the identity keys still load, and the added groups stay strict', () => {
  const older = loadConfig('0.9.0/lived-history-plus.rp-team.json').extensions.livedHistory
  assert.deepEqual(older.vocab.player, { placeholder: '你', label: '用户角色' })
  assert.equal(older.vocab.worldMode.opening, '开卷')
  assert.match(older.texts.worldError.playerMismatch, /\{player\}/u)
  assert.match(older.texts.worldError.openingWithWorld, /\{marker\}/u)

  const preset = JSON.parse(presetSource('0.9.0/lived-history-plus.rp-team.json'))
  preset.config.extensions.livedHistory.vocab.player = { placeholder: '你', label: 'Player' }
  assert.equal(parsePreset(JSON.stringify(preset)).extensions.livedHistory.vocab.player.label, 'Player')
  preset.config.extensions.livedHistory.vocab.player = { placeholder: '你', label: 'Player', extra: 'x' }
  assert.throws(() => parsePreset(JSON.stringify(preset)))
})

test('exports leave out default identity keys and require 0.9.4 only for customized ones', () => {
  const exported = exportPreset(config)
  const declaration = exported.config.extensions.livedHistory
  assert.equal(declaration.vocab.player, undefined)
  assert.equal(declaration.vocab.worldMode.opening, undefined)
  assert.equal(declaration.texts.worldError.playerMismatch, undefined)
  assert.notEqual(exported.dependencies.minimumPluginVersion, '0.9.4')
  assert.deepEqual(parsePreset(JSON.stringify(exported)).extensions.livedHistory, config.extensions.livedHistory)

  const custom = structuredClone(config)
  custom.extensions.livedHistory.vocab.player.label = 'Player'
  const customized = exportPreset(custom)
  assert.equal(customized.dependencies.minimumPluginVersion, '0.9.4')
  assert.deepEqual(customized.config.extensions.livedHistory.vocab.player, { label: 'Player' })
})

test('rare-case text stays unless the turn is known to be ordinary', () => {
  const agent = { systemPrompt: 'HEAD\n[[rare:【作者】,【开卷】]]\nRARE\n[[/rare]]\nTAIL', execution: { extension: { id: 'livedHistory', role: 'writer', options: {} } } }
  const prompt = turn => resolveSystemPrompt(agent, turn && { turn })
  assert.equal(prompt({ input: '我推开门。', settled: true }), 'HEAD\nTAIL')
  for (const turn of [undefined, { input: '我推开门。', settled: false }, { input: '【作者】本轮：短一点。', settled: true },
    { input: '先问一句。【开卷】重新开始。', settled: true }]) {
    assert.equal(prompt(turn), 'HEAD\nRARE\nTAIL')
  }
  const plain = { ...agent, systemPrompt: 'No blocks here.' }
  assert.equal(resolveSystemPrompt(plain, { turn: { input: '', settled: true } }), 'No blocks here.')
})

test('a role block reaches only the members whose role it lists', () => {
  const text = 'HEAD\n[[role:writer]]\nWRITER\n[[/role]]\n[[role:adjudicator, simulator]]\nOTHERS\n[[/role]]\nTAIL'
  const member = role => ({ systemPrompt: text, execution: { extension: { id: 'livedHistory', role, options: {} } } })
  assert.equal(resolveSystemPrompt(member('writer'), undefined), 'HEAD\nWRITER\nTAIL')
  assert.equal(resolveSystemPrompt(member('simulator'), undefined), 'HEAD\nOTHERS\nTAIL')
  assert.equal(resolveSystemPrompt(member('chronicler'), undefined), 'HEAD\nTAIL')
})

test('the lean and reviewAfterWorld options, turn blocks and customized 0.9.8 texts require 0.9.8; the default texts stay portable', () => {
  const exported = exportPreset(config)
  assert.equal(exported.config.extensions.livedHistory.texts.guidance.writer, undefined)
  assert.notEqual(exported.dependencies.minimumPluginVersion, '0.9.8')
  assert.match(parsePreset(JSON.stringify(exported)).extensions.livedHistory.texts.guidance.writer, /\{handoffs\}/u)
  assert.match(loadConfig('0.9.0/lived-history-plus.rp-team.json').extensions.livedHistory.texts.guidance.writer, /\{readable\}/u)

  const changes = [
    custom => { custom.agents.find(agent => agent.id === 'narrator').execution.extension.options.lean = true },
    custom => { custom.agents.find(agent => agent.id === 'narrator').systemPrompt += '\n[[rare:【开卷】]]\nx\n[[/rare]]' },
    custom => { custom.agents.find(agent => agent.id === 'clerk').systemPrompt += '\n[[clerk:single]]\nx\n[[/clerk]]' },
    custom => { custom.extensions.livedHistory.texts.guidance.writer = 'Handoffs: {handoffs}.' },
    custom => { custom.agents.find(agent => agent.id === 'narrator').execution.extension.options.reviewAfterWorld = true },
    custom => { custom.extensions.livedHistory.texts.error.reviewRequired = 'Send {handoffId} first.' },
    custom => { custom.agents.find(agent => agent.id === 'narrator').systemPrompt += '\n[[role:writer]]\nx\n[[/role]]' },
    custom => { custom.extensions.livedHistory.publishGuard = [{ pattern: '顿了顿', label: '禁用写法' }] },
    custom => { custom.extensions.livedHistory.texts.error.publishGuard = 'Fix {hits}.' }
  ]
  for (const change of changes) {
    const custom = structuredClone(config)
    change(custom)
    assert.equal(exportPreset(custom).dependencies.minimumPluginVersion, '0.9.8')
  }

  const preset = JSON.parse(presetSource('0.9.0/lived-history-plus.rp-team.json'))
  preset.config.agents.find(agent => agent.id === 'narrator').execution.extension.options.lean = 'yes'
  assert.throws(() => parsePreset(JSON.stringify(preset)))
  preset.config.agents.find(agent => agent.id === 'narrator').execution.extension.options.lean = true
  preset.config.agents.find(agent => agent.id === 'narrator').execution.extension.options.reviewAfterWorld = 1
  assert.throws(() => parsePreset(JSON.stringify(preset)))
  assert.equal(exported.config.extensions.livedHistory.texts.error?.reviewRequired, undefined, 'the default refusal text stays portable')
  assert.equal(exported.config.extensions.livedHistory.texts.error?.publishGuard, undefined, 'the default guard text stays portable')
})

test('the sourceInputs option and customized split transcript texts require 0.9.11; the default texts stay portable', () => {
  const exported = exportPreset(config)
  for (const key of ['transcriptSource', 'transcriptElsewhere', 'transcriptVerbatim']) {
    assert.equal(exported.config.extensions.livedHistory.texts.chronicleError[key], undefined, `default ${key} stays portable`)
    assert.match(parsePreset(JSON.stringify(exported)).extensions.livedHistory.texts.chronicleError[key], /\{index\}/u)
    assert.match(loadConfig('0.9.0/lived-history-plus.rp-team.json').extensions.livedHistory.texts.chronicleError[key], /\{index\}/u)
  }
  assert.notEqual(exported.dependencies.minimumPluginVersion, '0.9.11')

  const changes = [
    custom => { custom.agents.find(agent => agent.id === 'chronicler').execution.extension.options.sourceInputs = true },
    custom => { custom.extensions.livedHistory.texts.chronicleError.transcriptVerbatim = '{index} differs from {sourceId}: {difference}' },
    // bracketRepair alone asks 0.9.10; the newer key still wins.
    custom => {
      custom.agents.find(agent => agent.id === 'chronicler').execution.bracketRepair = true
      custom.extensions.livedHistory.texts.chronicleError.transcriptSource = '{index} needs one of {ids}'
    }
  ]
  for (const change of changes) {
    const custom = structuredClone(config)
    change(custom)
    assert.equal(exportPreset(custom).dependencies.minimumPluginVersion, '0.9.11')
  }

  const preset = JSON.parse(presetSource('0.9.0/lived-history-plus.rp-team.json'))
  preset.config.agents.find(agent => agent.id === 'chronicler').execution.extension.options.sourceInputs = 'yes'
  assert.throws(() => parsePreset(JSON.stringify(preset)), /sourceInputs/u)
})

test('a publish guard is validated on import, survives export and quotes what it finds', () => {
  const withGuard = guard => {
    const preset = JSON.parse(presetSource('0.9.0/lived-history-plus.rp-team.json'))
    preset.config.extensions.livedHistory.publishGuard = guard
    return preset
  }
  const rules = [{ pattern: '顿了顿|停了一下', label: '禁用写法' }, { pattern: '--', label: '推理残留' }, { pattern: 'let me', label: '推理残留', flags: 'i' }]
  const parsed = parsePreset(JSON.stringify(withGuard(rules)))
  assert.deepEqual(parsed.extensions.livedHistory.publishGuard, rules)
  assert.deepEqual(parsePreset(JSON.stringify(exportPreset(parsed))).extensions.livedHistory.publishGuard, rules)
  assert.equal(exportPreset(parsed).dependencies.minimumPluginVersion, '0.9.8')

  for (const bad of [[], [{ pattern: '(', label: 'x' }], [{ pattern: 'a', label: '' }], [{ pattern: 'a', label: 'x', flags: 'g' }],
    [{ pattern: 'a', label: 'x', extra: true }], Array.from({ length: 41 }, () => ({ pattern: 'a', label: 'x' })), { pattern: 'a', label: 'x' }]) {
    assert.throws(() => parsePreset(JSON.stringify(withGuard(bad))), /publishGuard/u)
  }

  const hits = publishGuardHits(parsed, '她停了一下？--不能写。「走廊这头凉。」Let me check.')
  assert.deepEqual(hits.map(hit => hit.label), ['禁用写法', '推理残留', '推理残留'])
  assert.ok(hits[0].quote.includes('停了一下') && hits[1].quote.includes('--'), 'each hit quotes the passage around it')
  assert.deepEqual(publishGuardHits(parsed, '岑珂把登记本翻到第一页。'), [])
  assert.deepEqual(publishGuardHits(config, '她顿了顿。'), [], 'a preset without a guard checks nothing')
  assert.equal(publishGuardHits(parsed, '停了一下'.repeat(20)).length, 10, 'at most ten hits are reported')
})
