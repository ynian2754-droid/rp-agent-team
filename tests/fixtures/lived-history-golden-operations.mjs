import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createChildContextData } from '../../src/host/agent-context.mjs'
import { chronicleTargets, createChronicleSource } from '../../src/host/extensions/lived-history/lived-history-chronicle.mjs'
import {
  prepareLivedHistoryWorldClose, prepareLivedHistoryWorldStart, prepareLivedHistoryWorldSubmission,
  validateLivedHistoryWorldBackground
} from '../../src/host/extensions/lived-history/lived-history-world-turn.mjs'
import { StateStore } from '../../src/host/state-store.mjs'

const currentInput = '我把空白标签推过去，说：「你想贴在哪？」'
const published = '林哲把标签贴在了盒盖上。然后他把盒子挪到右手边。'
const player = '林岚'
const partner = '林哲'
const now = { storyTime: '2041-05-13 09:20', place: '社区工作间', present: [player, partner], doing: '整理工具盒' }

function event(content, { storyTime = now.storyTime, source = '裁定', shown = '待呈现' } = {}) {
  return { content, storyTime, people: [player, partner], source,
    perceivers: [{ who: partner, how: '目击', what: content }], weight: '寻常', shown }
}

function rejection(action) {
  try {
    action()
  } catch (error) {
    assert.equal(typeof error.code, 'string')
    return { code: error.code, message: error.message }
  }
  assert.fail('Expected fixture submission to be rejected')
}

export function captureOperations(config) {
  const tempRoot = resolve(tmpdir())
  const home = mkdtempSync(join(tempRoot, 'rp-team-golden-operations-'))
  const transaction = { conversationId: 'golden-operations-conversation', runId: 'golden-operations-run' }
  const stateStore = new StateStore(home)
  const run = {
    ...transaction, config, currentInput, attachments: [], drafts: [],
    communication: { allMessages: () => [] },
    sources: { recent_history: [{ role: 'assistant', content: published }] }
  }
  const initialState = {
    shared: {
      canon: {
        world: { now, clocks: [], ties: [], agendas: [], offstage_until: '2041-05-13 09:19' },
        events: [
          { id: 'old-note', ...event('林哲把笔放回盒里。', { storyTime: '2041-05-13 09:17', source: '正文', shown: '已呈现' }) },
          { id: 'old-label', ...event('林岚翻到了一张没有写过的标签。', { storyTime: '2041-05-13 09:19' }) }
        ]
      }
    }
  }
  try {
    stateStore.begin({ ...transaction, config, initialState })
    const member = config.agents.find(agent => agent.execution?.livedHistoryPhase === 'world' || agent.execution?.extension?.role === 'adjudicator')
    assert.ok(member, 'the fixture must have a world member')
    const chronicler = config.agents.find(agent => agent.execution?.livedHistoryPhase === 'chronicleProvenance' || agent.execution?.extension?.role === 'chronicler')
    // Read before world appends, as when both activations prepare against the same ledger.
    const chronicleSource = chronicler && createChronicleSource({ run, agent: chronicler, stateStore })
    const world = captureWorld({ run, member, stateStore }, transaction)
    const chronicle = chronicler
      ? captureChronicle({ run, agent: chronicler, stateStore, source: chronicleSource }, transaction)
      : { skipped: 'no active chronicler in this configuration' }
    const staged = stateStore.stage(transaction)
    const result = stateStore.commit({ ...transaction, receipt: {
      outcome: 'committed', receiptKey: transaction.runId, assistantMessageId: 'golden-assistant-message'
    } })
    assert.equal(staged.status, 'pending')
    assert.equal(result.status, 'committed')
    return {
      world, chronicle,
      commit: { status: result.status, receipt: result.receipt, ...stateStore.committedSnapshot(transaction) }
    }
  } finally {
    // mkdtemp creates this directory for this call, outside any saved chat or profile.
    assert.equal(resolve(home, '..'), tempRoot)
    rmSync(home, { recursive: true, force: true })
  }
}

function captureWorld(deps, transaction) {
  const { member, stateStore } = deps
  const endpoint = { ...transaction, agentId: member.id }
  const file = member.communication.handoffs.find(handoff => handoff.id === 'ask-file' || handoff.extensionRole === 'file')
  assert.ok(file, 'the fixture must have a file handoff')
  const startArgs = {
    stimuli: ['我把空白标签推过去', '你想贴在哪？'].map(content => ({ content, record: event(content, { source: '用户' }) })),
    file: { player, present: [player, partner], sceneCues: [{ content: '盒身带有一道竖纹。', perceivers: [partner] }] },
    settingsLog: { expectedVersion: 0, value: [{ from: now.storyTime, realism: '普通', refusal: '保留', cowrite: '关' }] }
  }
  const invalidStart = rejection(() => prepareLivedHistoryWorldStart({ ...deps, args: { ...startArgs, stimuli: [...startArgs.stimuli].reverse() } }))
  const started = prepareLivedHistoryWorldStart({ ...deps, args: startArgs })
  assert.equal(started.writes.length, 2)
  stateStore.writeBatch({ ...endpoint, targets: started.writes })
  stateStore.writeBatch({ ...endpoint, targets: started.independentWrites })
  const retry = prepareLivedHistoryWorldStart({ ...deps, args: { ...startArgs, settingsLog: undefined }, priorStimulus: started.stimulus })
  assert.equal(retry.writes.length, 0)
  assert.deepEqual(retry.stimulus, started.stimulus)

  const independent = {
    events: [{ key: 'hallway', record: event('门外的壁钟响了一声。', { source: '幕外' }) }],
    worldPatch: { offstage_until: now.storyTime }
  }
  const invalidBackground = rejection(() => validateLivedHistoryWorldBackground({ ...deps, background: {
    ...independent, worldPatch: { now: { doing: '无效改动' } }
  } }))
  const background = validateLivedHistoryWorldBackground({ ...deps, background: independent })
  const prepared = prepareLivedHistoryWorldClose({ ...deps, background })
  const closeArgs = {
    data: {
      established: [{ event: 'answer', content: '林哲把标签贴在了盒盖上。' }],
      attempts: { $ref: `${file.id}#1`, pointer: '/groups' }, tier: '中', now: now.storyTime
    },
    events: [{ key: 'answer', record: { ...event('林哲把标签贴在了盒盖上。'), because: ['hallway', ...started.eventIds] } }],
    hidden: [{ record: {
      content: '盒盖背面留着另一张标签。', known_to: [partner], surface: ['盒盖内侧稍厚'],
      ways_out: ['翻起盒盖'], since: 'answer', status: '隐'
    } }],
    worldPatch: { now: { doing: '贴好工具盒标签' }, situations: { [partner]: { location: '工作台旁' } } }
  }
  const invalidEstablished = rejection(() => prepareLivedHistoryWorldSubmission({ ...deps, prepared, args: {
    ...closeArgs, data: { ...closeArgs.data, established: [{ event: 'no-such-event' }] }
  } }))
  const beforeClose = stateStore.snapshot(transaction)
  const invalidBatch = prepareLivedHistoryWorldSubmission({ ...deps, prepared, args: {
    ...closeArgs, worldPatch: { ...closeArgs.worldPatch, now: { doing: [] } }
  } })
  const invalidState = rejection(() => stateStore.writeBatch({ ...endpoint, targets: invalidBatch.writes }))
  assert.deepEqual(stateStore.snapshot(transaction), beforeClose, 'world batch wrote state despite rejection')
  const closed = prepareLivedHistoryWorldSubmission({ ...deps, prepared, args: closeArgs })
  const accepted = stateStore.writeBatch({ ...endpoint, targets: closed.writes })
  return { started, retry, prepared, closed, accepted, errors: { invalidStart, invalidBackground, invalidEstablished, invalidState } }
}

function captureChronicle(deps, transaction) {
  const { run, agent, stateStore, source } = deps
  const endpoint = { ...transaction, agentId: agent.id }
  const packet = createChildContextData({ run, agent, stateStore })
  assert.equal(packet.chronicleSources.length, 1)
  source.publishedSources = packet.chronicleSources
  const transcript = {
    op: 'add', key: 'logged', sourceId: source.publishedSources[0].id,
    quote: '然后他把盒子挪到右手边。', record: event('摘录内容由宿主赋值。', { source: '正文' })
  }
  const summary = { op: 'add', record: {
    ...event('工作间里先收好笔，随后处理盒上的标签。', { source: '摘要' }), covers: ['old-note']
  } }
  const archive = { op: 'archive', id: 'old-note' }
  const invalidQuote = rejection(() => chronicleTargets({ ...deps, data: {
    state: {}, events: [{ ...transcript, quote: '他把盒子挪到了左手边。' }]
  } }))
  const invalidArchive = rejection(() => chronicleTargets({ ...deps, data: { state: {}, events: [archive] } }))
  const writes = chronicleTargets({ ...deps, data: {
    events: [transcript, summary, { op: 'shown', id: 'old-label', value: '仅痕迹' }, archive],
    state: { storyNotes: { audit: [{ event: { $event: 'logged' }, note: '记录盒子现在的位置。' }] } }
  } })
  const accepted = stateStore.writeBatch({ ...endpoint, targets: writes })
  const duplicateTranscript = rejection(() => chronicleTargets({ ...deps, data: { state: {}, events: [transcript] } }))
  return { source, writes, accepted, errors: { invalidQuote, invalidArchive, duplicateTranscript } }
}
