import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { StateStore } from '../src/host/state-store.mjs'
import { defaultTeamConfig } from '../src/shared/schema.mjs'

const conversationId = 'conversation-1'

function notesConfig() {
  const config = defaultTeamConfig()
  config.state.definitions.push(
    {
      namespace: 'shared', path: '/notes', type: 'object',
      valueSchema: { type: 'object', properties: { threads: { type: 'array' }, audit: { type: 'array' } }, required: ['threads', 'audit'] },
      default: { threads: [], audit: [] }
    },
    { namespace: 'shared', path: '/chapter', type: 'number' }
  )
  const agent = config.agents[0]
  agent.statePermissions.push(
    { namespace: 'shared', path: '/notes', access: 'readwrite' },
    { namespace: 'shared', path: '/chapter', access: 'readwrite' }
  )
  return { config, agentId: agent.id }
}

function withStore(run) {
  const home = mkdtempSync(join(tmpdir(), 'rp-state-defaults-'))
  try {
    return run(new StateStore(home), home)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}

function commitRun(store, config, runId, writes) {
  store.begin({ conversationId, runId, config })
  for (const write of writes) store.write({ conversationId, runId, ...write })
  const staged = store.stage({ conversationId, runId })
  store.commit({ conversationId, runId, receipt: { outcome: 'committed', receiptKey: staged.receiptKey } })
}

test('a field write below a path seen only as its default commits the whole default', () => withStore(store => {
  const { config, agentId } = notesConfig()
  // An older preset version created the namespace before /notes was declared.
  const older = structuredClone(config)
  older.state.definitions = older.state.definitions.filter(definition => definition.path !== '/notes')
  older.agents[0].statePermissions = older.agents[0].statePermissions.filter(permission => permission.path !== '/notes')
  commitRun(store, older, 'run-1', [{ agentId, namespace: 'shared', path: '/chapter', value: 1, expectedVersion: 0 }])
  assert.equal(store.committedSnapshot({ conversationId }).namespaces.shared.notes, undefined)

  commitRun(store, config, 'run-2', [{ agentId, namespace: 'shared', path: '/notes/threads', value: ['open door'], expectedVersion: 0 }])
  assert.deepEqual(store.committedSnapshot({ conversationId }).namespaces.shared.notes, { threads: ['open door'], audit: [] })

  // The next run opens without a schema failure.
  store.begin({ conversationId, runId: 'run-3', config })
  assert.deepEqual(store.read({ conversationId, runId: 'run-3', agentId, namespace: 'shared', path: '/notes' }).value,
    { threads: ['open door'], audit: [] })
}))

test('an object already committed without a required defaulted key is repaired on the next run', () => withStore((store, home) => {
  const { config, agentId } = notesConfig()
  commitRun(store, config, 'run-1', [{ agentId, namespace: 'shared', path: '/chapter', value: 1, expectedVersion: 0 }])
  const file = join(home, 'plugins', 'rp-agent-team', 'state.json')
  const document = JSON.parse(readFileSync(file, 'utf8'))
  document.conversations[conversationId].namespaces.shared.notes = { threads: ['kept'] }
  writeFileSync(file, JSON.stringify(document))

  store.begin({ conversationId, runId: 'run-2', config })
  assert.deepEqual(store.read({ conversationId, runId: 'run-2', agentId, namespace: 'shared', path: '/notes' }).value,
    { threads: ['kept'], audit: [] })
  store.write({ conversationId, runId: 'run-2', agentId, namespace: 'shared', path: '/chapter', value: 2, expectedVersion: 1 })
  const staged = store.stage({ conversationId, runId: 'run-2' })
  store.commit({ conversationId, runId: 'run-2', receipt: { outcome: 'committed', receiptKey: staged.receiptKey } })
  assert.deepEqual(store.committedSnapshot({ conversationId }).namespaces.shared.notes, { threads: ['kept'], audit: [] },
    'the repair is persisted with the next commit')
}))
