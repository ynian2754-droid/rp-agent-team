import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { validateArgs } from '@deepseek-ai/dsh-tools'
import { normalizeSimulationSubmission, simulationParameters, simulationTargets, typedSimulationParameters } from '../src/host/extensions/lived-history/lived-history-simulation.mjs'
import { StateStore } from '../src/host/state-store.mjs'
import { defaultTeamConfig } from '../src/shared/schema.mjs'

const pack = { group: ['阿青/乙', '玩家'], player: '玩家' }
const beat = { who: '阿青/乙' }
const change = (path, value, area = 'selves', person = beat.who) => ({ person, area, path, value })

const submission = departs => ({ summary: '阿青答复。', data: { beats: [{ ...beat,
  says: ['门还开着。'], does: '她把手放在门边。', grounds: [{ ref: '此刻场面', note: '她看见门未关。' }], departs
}], stateOps: [change(['last'], { seq: 1 })] } })

test('opt-in simulation tool validates the observed optional departs forms without changing the accepted decision', () => {
  for (const departs of [undefined, null, []]) {
    const args = JSON.parse(JSON.stringify(submission(departs)))
    assert.deepEqual(validateArgs(typedSimulationParameters, args), [])
    assert.deepEqual(normalizeSimulationSubmission(args.data), JSON.parse(JSON.stringify(submission().data)))
  }
  assert.equal(normalizeSimulationSubmission(submission('此处真的背离旧习。').data).beats[0].departs, '此处真的背离旧习。')
  assert.throws(() => normalizeSimulationSubmission(submission(['保留语义，不能删掉。']).data), { code: 'RP_TEAM_SIMULATION_INVALID' })
})

test('native ground choice schema accepts only the current enum', () => {
  const parameters = simulationParameters(['G1', 'G2'])
  const params = JSON.parse(JSON.stringify(submission(null)))
  assert.deepEqual(validateArgs(typedSimulationParameters, params), [])
  assert.notDeepEqual(validateArgs(parameters, params), [])
  for (const ref of ['G9000', '时刻场面']) {
    params.data.beats[0].grounds[0].ref = ref
    assert.notDeepEqual(validateArgs(parameters, params), [])
  }
  params.data.beats[0].grounds[0].ref = 'G1'
  assert.deepEqual(validateArgs(parameters, params), [])
})

test('simulation state operations have scope and canonical path versions', () => {
  const escaped = '/selves/阿青~1乙/carrying/a~0b'
  const versions = { [JSON.stringify(['shared', escaped])]: 4 }
  const agreed = { beats: [beat], stateOps: [change(['carrying', 'a~b'], { what: '信任她', since: '今天' })] }
  const [entry] = simulationTargets(pack, agreed, versions)
  assert.equal(entry.path, escaped)
  assert.equal(entry.expectedVersion, 4)
  assert.throws(() => simulationTargets(pack, { ...agreed, beats: [{ who: '玩家' }] }, versions), { code: 'RP_TEAM_SIMULATION_FORBIDDEN' })
  assert.throws(() => simulationTargets(pack, { ...agreed, stateOps: [change(['account'], {}, 'selves', '外人')] }, versions), { code: 'RP_TEAM_SIMULATION_FORBIDDEN' })
  assert.throws(() => simulationTargets(pack, { ...agreed, stateOps: [change([], {})] }, versions), { code: 'RP_TEAM_SIMULATION_INVALID' })
  assert.throws(() => simulationTargets(pack, { beats: [beat] }, versions), { code: 'RP_TEAM_SIMULATION_INVALID' })
  assert.deepEqual(simulationTargets(pack, { beats: [beat], stateOps: [] }, versions), [])
})

test('simulation batch leaves no partial journal when any path is stale, forbidden, or invalid', t => {
  const home = mkdtempSync(join(tmpdir(), 'rp-team-sim-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const store = new StateStore(home)
  const config = defaultTeamConfig()
  config.agents[0].statePermissions = [{ namespace: 'shared', path: '/selves', access: 'readwrite' }]
  config.state.definitions = [{ namespace: 'shared', path: '/selves', type: 'object', default: {} }]
  const base = { conversationId: 'conversation', runId: 'run', agentId: config.agents[0].id }
  store.begin({ ...base, config })
  const versions = store.versionsSnapshot(base)
  const account = change(['account'], { now: { text: '先留下。' } })
  const last = change(['last'], { seq: 1 })
  const targets = (ops, snapshot = versions) => simulationTargets(pack, { beats: [beat], stateOps: ops }, snapshot)
  const [, second] = targets([account, last])
  store.write({ ...base, ...second })
  const before = store.status(base)
  assert.throws(() => store.writeBatch({ ...base, targets: targets([account, last]) }), { code: 'RP_TEAM_STATE_CONFLICT' })
  assert.deepEqual(store.status(base), before)
  assert.throws(() => store.writeBatch({ ...base, targets: targets([account, change(['m1'], {}, 'memories')]) }),
    { code: 'RP_TEAM_STATE_FORBIDDEN' })
  assert.throws(() => store.writeBatch({ ...base, targets: targets([account, account]) }), { code: 'RP_TEAM_STATE_BATCH_OVERLAP' })
  assert.deepEqual(store.status(base), before)
  const [savedAccount, savedLast] = store.writeBatch({ ...base, targets: targets([account, last], store.versionsSnapshot(base)) })
  assert.ok(savedAccount.version < savedLast.version)
  const committed = store.stage(base)
  assert.deepEqual(new Set(committed.writes.map(row => row.path)), new Set(['/selves/阿青~1乙/account', '/selves/阿青~1乙/last']))
})
