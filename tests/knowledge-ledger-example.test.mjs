import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { exportPreset, parsePreset } from '../src/shared/schema.mjs'
import { CONVERSATION_ID, fixture } from './fixtures/native-turn.mjs'

const example = new URL('../examples/knowledge-ledger-minimal.json', import.meta.url)
const firstQuote = '柜台旁挂着借阅牌。'
const secondQuote = '阅览桌贴上归还日期。'
const draft = firstQuote + secondQuote
const subjects = ['林岚', '林哲']
const originalIds = ['older-a', 'older-b']
const sameTime = 'same-time'
const archiveId = 'archive-ready'
const local = key => ({ $local: key })
const change = (path, value, expectedVersion) => ({ namespace: 'shared', path, value, expectedVersion })
const read = (invoke, path) => invoke('rp_team_read_state', { namespace: 'shared', path })

function actorContext(specification) {
  const prompt = specification.prompt[0].text
  const marker = '\n\nFiltered context packet:\n\n'
  const start = prompt.indexOf(marker)
  assert.notEqual(start, -1)
  return {
    member: /\(id ([\w-]+)\)/u.exec(prompt)[1],
    packet: JSON.parse(prompt.slice(start + marker.length))
  }
}

test('the exported knowledge-ledger example runs all five declarations in one native mock turn', async () => {
  const serialized = readFileSync(example, 'utf8')
  const artifact = JSON.parse(serialized)
  assert.equal(Object.hasOwn(artifact.config, 'extensions'), false)
  const config = parsePreset(serialized)
  assert.equal(config.extensions, undefined)
  assert.deepEqual(config.agents.map(member => member.id), ['writer', 'archivist', 'reviewer'])
  assert.deepEqual(exportPreset(config), artifact)
  assert.equal(artifact.dependencies.minimumPluginVersion, '0.9.0')
  const initialLedger = config.state.definitions.find(item => item.namespace === 'shared' && item.path === '/ledger').default
  const archiveIndex = initialLedger.findIndex(row => row.id === archiveId)
  assert.ok(archiveIndex >= 0)
  const archivePath = '/ledger/' + archiveIndex + '/active'
  let writerKnowledge
  let collection
  let reviewerCalls = 0
  const f = fixture({
    defineNativeTool: defineTool,
    currentInput: '继续查看阅览室里已经确定的线索。',
    priorAssistant: draft,
    async executeChild({ specification, tools, invoke, concluded }) {
      const { member, packet } = actorContext(specification)
      if (member === 'writer') {
        writerKnowledge = packet.scoped_records
        assert.deepEqual(writerKnowledge.subjects, subjects)
        const visible = writerKnowledge.records
        assert.deepEqual(visible.map(row => row.id), ['older-a', 'older-b', 'archive-ready', sameTime])
        const disclosed = JSON.stringify(writerKnowledge.subjectMaps)
        assert.match(disclosed, /问一句借阅牌/u)
        assert.match(disclosed, /把阅览桌留给等候的读者/u)
        assert.doesNotMatch(disclosed, /私人便笺|已完成的旧安排/u)
        const people = Object.fromEntries(subjects.map(actor => [actor, {
          records: [...originalIds, sameTime].map(id => {
            const row = visible.find(record => record.id === id)
            return { id, time: row.storyTime }
          })
        }]))
        collection = await invoke('rp_team_request', {
          to: 'archivist', handoffId: 'collect', summary: '根据共同材料整理阅览室记录',
          data: { group: subjects, people, shared: [] }
        })
        assert.deepEqual(collection.data.beats[0].grounds.map(ground => ground.ref), originalIds)
        assert.equal(typeof collection.data.first, 'string')
        assert.equal(typeof collection.data.second, 'string')
        assert.notEqual(collection.data.first, collection.data.second)
        assert.doesNotMatch(JSON.stringify(collection), /\$local/u)
        const checked = await invoke('rp_team_request', {
          to: 'reviewer', handoffId: 'review', summary: '核验要发布的原稿', data: { draft },
          presentation: [
            { event: collection.data.first, coverage: 'full', quotes: [firstQuote] },
            { event: collection.data.second, coverage: 'full', quotes: [secondQuote] }
          ]
        })
        assert.equal(checked.data.pass, false)
        assert.equal(checked.data.issues[0].quote, secondQuote)
        await invoke('rp_team_publish', { body: firstQuote })
        return
      }

      if (member === 'reviewer') {
        reviewerCalls++
        const incoming = packet.agent_messages.filter(row => row.type === 'request').at(-1)
        assert.equal(incoming.handoffId, 'review')
        assert.equal(incoming.data.draft, draft)
        await invoke('rp_team_submit_internal', { summary: '只保留借阅牌', data: {
          pass: false, issues: [{ kind: 'scope', quote: secondQuote, note: '此拍先写借阅牌。' }]
        } })
        return
      }

      assert.equal(member, 'archivist')
      assert.deepEqual(packet.scoped_records, writerKnowledge, 'request-derived subjects and writer fixed subjects see the same authorized state')
      assert.deepEqual(packet.published_sources, [{ id: 'published-1', text: draft }])
      const catalog = packet.citation_catalog
      assert.deepEqual(catalog.map(row => row.actor), subjects)
      const entries = catalog.find(row => row.actor === subjects[0]).entries
      const selection = originalIds.map(id => entries.find(entry => entry.id === id).ref)
      const submitTool = tools.find(tool => tool.name === 'rp_team_submit_internal')
      const nativeEnum = submitTool.parameters.properties.data.properties.beats.items.properties.grounds.items.properties.ref.enum
      assert.deepEqual(nativeEnum, catalog.flatMap(row => row.entries.map(entry => entry.ref)))
      assert.deepEqual(selection, ['G1', 'G2'])
      const archive = await read(invoke, archivePath)
      const latest = await read(invoke, '/notes/latest')
      assert.equal(archive.value, true)
      const before = (await read(invoke, '/ledger')).value
      const makeExcerpt = (key, quote) => ({
        collectionId: 'ledger', key, sourceId: 'published-1', quote,
        record: { source: 'transcript', storyTime: '周三傍晚', shown: 'pending', weight: 'ordinary' }
      })
      const submission = {
        summary: '核对过共同资料与两段正文',
        data: {
          beats: [{ who: subjects[0], goal: 'continue', grounds: selection.map(ref => ({ ref })) }],
          first: local('first'), second: local('second')
        },
        appends: [
          makeExcerpt('first', firstQuote), makeExcerpt('second', secondQuote),
          { collectionId: 'ledger', key: 'archive-summary', record: {
            source: 'summary', storyTime: '周三傍晚', shown: 'shown', weight: 'ordinary',
            content: '整理旧登记页，后续使用核对过的借阅记录。', covers: [archiveId]
          } }
        ],
        writes: [change('/notes/latest', local('first'), latest.version), change(archivePath, false, archive.version)]
      }
      const submit = args => invoke('rp_team_submit_internal', args)
      const duplicateTime = entries.find(entry => entry.id === sameTime).ref
      await assert.rejects(() => submit({ ...submission, data: { ...submission.data, beats: [{
        ...submission.data.beats[0], grounds: [selection[0], duplicateTime].map(ref => ({ ref }))
      }] } }), { code: 'RP_TEAM_HANDOFF_RESPONSE_INVALID' })
      await assert.rejects(() => submit({ ...submission, writes: [
        submission.writes[0], change(archivePath, false, archive.version + 1)
      ] }), { code: 'RP_TEAM_STATE_CONFLICT' })
      assert.equal(concluded(), false)
      assert.deepEqual((await read(invoke, '/ledger')).value, before)
      assert.deepEqual(await read(invoke, '/notes/latest'), latest)
      await submit(submission)
      assert.equal(concluded(), true)
    }
  })
  try {
    await f.configure(config, { preserveConfig: true })
    await f.startRootTurn()
    assert.equal((await f.runLocalDelivery()).body, firstQuote)
    assert.equal(f.spawnCount, 3)
    assert.equal(reviewerCalls, 1)
    assert.equal(f.stageCalls.length, 1)
    const { stateStore } = f.runtime.authoring
    const turn = { conversationId: CONVERSATION_ID, runId: f.stageCalls[0].runId }
    assert.equal(stateStore.status(turn).status, 'pending')
    assert.equal(stateStore.committedSnapshot(turn).namespaces.shared, undefined)
    const result = await f.commitRootTurn(firstQuote)
    assert.equal(result.run.phase, 'complete')
    assert.equal(stateStore.status(turn).status, 'committed')
    const state = stateStore.committedSnapshot(turn).namespaces.shared
    assert.deepEqual(state.ledger.slice(0, initialLedger.length),
      initialLedger.map(row => row.id === archiveId ? { ...row, active: false } : row))
    const [first, second, summary] = state.ledger.slice(initialLedger.length)
    assert.equal(state.ledger.length, initialLedger.length + 3)
    assert.deepEqual([first, second].map(row => [row.id, row.content, row.shown]), [
      [collection.data.first, firstQuote, 'shown'], [collection.data.second, secondQuote, 'unshown']
    ])
    assert.deepEqual(summary.covers, [archiveId])
    assert.equal(summary.shown, 'shown', 'summary rows are excluded from final excerpt reconciliation')
    assert.equal(state.notes.latest, first.id)
    assert.equal(new Set(state.ledger.map(row => row.id)).size, state.ledger.length)
    assert.doesNotMatch(JSON.stringify(state), /\$local/u)
  } finally {
    await f.dispose()
  }
})
