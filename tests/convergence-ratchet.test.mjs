import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { ratchetCounts, ratchetIncreases, scanConvergence } from '../scripts/check-convergence.mjs'

test('convergence ratchet rejects a new core reference and permits decreases', t => {
  const root = mkdtempSync(join(tmpdir(), 'rp-team-convergence-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const path of ['src/host/extensions/sample', 'src/shared/migrations']) {
    mkdirSync(join(root, path), { recursive: true })
  }
  const counts = () => ratchetCounts(scanConvergence(root))
  const file = join(root, 'src/host/runtime.mjs')
  writeFileSync(file, 'const worldTurn = state.worldTurn')
  const baseline = counts()
  assert.deepEqual(baseline, { 'src/host/runtime.mjs': { worldTurn: 2 } })

  writeFileSync(file, 'const worldTurn = state.worldTurn; call(state.worldTurn)')
  writeFileSync(join(root, 'src/host/extensions/sample/index.mjs'), 'call(state.worldTurn)')
  writeFileSync(join(root, 'src/shared/migrations/lived-history-flags.mjs'), 'call(state.worldTurn)')
  assert.deepEqual(ratchetIncreases(counts(), baseline), ['src/host/runtime.mjs worldTurn: 2 -> 3'])

  writeFileSync(file, 'call(state["worldTurn"])')
  assert.deepEqual(ratchetIncreases(counts(), baseline), [])
  assert.deepEqual(counts(), { 'src/host/runtime.mjs': { worldTurn: 1 } })
})
