import assert from 'node:assert/strict'
import test from 'node:test'
import { malformedToolCall, repairClosers, repairToolArguments } from '../src/host/submit-repair.mjs'
import { compileSubmitParameters } from '../src/shared/value-schema.mjs'

const parameters = compileSubmitParameters({
  type: 'object', required: ['summary', 'data'],
  properties: {
    summary: { type: 'string' },
    data: { type: 'object', additionalProperties: false, required: ['notes', 'items'], properties: {
      notes: { type: 'object', additionalProperties: false, properties: { threads: { type: 'array', items: { type: 'string' } } } },
      items: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['op'], properties: { op: { type: 'string' } } } }
    } }
  }
})
const intended = { summary: '记下了', data: { notes: { threads: ['一条线'] }, items: [{ op: 'add' }] } }
const exact = JSON.stringify(intended)

test('a malformed tool call yields its tool, error and the arguments text exactly', () => {
  const args = '{"summary":"x",\n"data":{}'
  assert.deepEqual(malformedToolCall(`Tool call "rp_team_submit_internal": Expected ',' or '}'\n\nReceived arguments:\n${args}`),
    { tool: 'rp_team_submit_internal', error: "Expected ',' or '}'", args })
  assert.equal(malformedToolCall('Invalid API key'), undefined)
  assert.equal(malformedToolCall(undefined), undefined)
})

test('one missing closer at the end, one extra at the end, and one missing before a trailing key are each restored once', () => {
  const missing = repairToolArguments(exact.slice(0, -1), parameters)
  assert.deepEqual(missing.value, intended)
  assert.equal(missing.kind, 'insert')
  const extra = repairToolArguments(exact + '}', parameters)
  assert.deepEqual(extra.value, intended)
  assert.equal(extra.kind, 'delete')
  const summaryLast = '{"data":{"notes":{"threads":["一条线"]},"items":[{"op":"add"}],"summary":"记下了"}'
  const beforeKey = repairToolArguments(summaryLast, parameters)
  assert.deepEqual(beforeKey.value, intended)
  assert.equal(beforeKey.at, summaryLast.indexOf(',"summary"'))
})

test('two accepted restorations, none, or two closers off are left alone', () => {
  const open = repairClosers('{"a":{"x":1,"b":2}', () => true)
  assert.deepEqual(open, { reason: 'ambiguous', candidates: 2 })
  assert.deepEqual(repairToolArguments('{"summary":"记下了","data":{"notes":{"threads":["一条线"]},"items":[]', parameters),
    { reason: 'no-candidate', candidates: 0 })
  assert.deepEqual(repairToolArguments(exact.slice(0, -2), parameters), { reason: 'no-candidate', candidates: 0 })
  assert.deepEqual(repairToolArguments('', parameters), { reason: 'no-candidate', candidates: 0 })
})

test('brackets inside strings are not counted and raw control characters are escaped as DSH does', () => {
  const text = '{"summary":"括号}]也是字","data":{"notes":{"threads":["第一行\n第二行"]},"items":[{"op":"a\\qb"}]}'
  const restored = repairToolArguments(text, parameters)
  assert.equal(restored.value.summary, '括号}]也是字')
  assert.deepEqual(restored.value.data.notes.threads, ['第一行\n第二行'])
  assert.equal(restored.value.data.items[0].op, 'a\\qb')
})

test('an over-long arguments text is not searched', () => {
  assert.deepEqual(repairClosers('{"a":"' + 'x'.repeat(200_001) + '"', () => true), { reason: 'too-large', candidates: 0 })
})

test('the six chronicler submissions that failed in probes P2 to P4 each restore one way against the chronicle contract', async () => {
  const { readFileSync } = await import('node:fs')
  const { chronicleSubmitSchema, declarationFor } = await import('../src/shared/extensions/lived-history.mjs')
  const chronicle = compileSubmitParameters(chronicleSubmitSchema(declarationFor(undefined), { eventReferences: true, recordShown: true }))
  const rows = JSON.parse(readFileSync(new URL('./fixtures/chronicle-malformed-args.json', import.meta.url), 'utf8'))
  assert.equal(rows.length, 6)
  for (const row of rows) {
    const restored = repairToolArguments(row.args, chronicle)
    assert.ok(restored.value, `${row.session}: ${restored.reason}`)
    assert.ok(Array.isArray(restored.value.data.events) && typeof restored.value.summary === 'string', row.session)
  }
})

test('the chronicle contract built with eventReferences and recordShown accepts what the prompt teaches; the default does not', async () => {
  const { validateArgs } = await import('@deepseek-ai/dsh-tools')
  const { chronicleSubmitSchema, declarationFor } = await import('../src/shared/extensions/lived-history.mjs')
  const chronicle = compileSubmitParameters(chronicleSubmitSchema(declarationFor(undefined), { eventReferences: true, recordShown: true }))
  const record = { source: '正文', storyTime: '当晚', people: [], perceivers: [], weight: '寻常' }
  const args = events => ({ summary: '记下了', data: { state: {}, events } })
  assert.deepEqual(validateArgs(chronicle, args([
    { op: 'add', key: '新事1', sourceId: 'published-1', quote: '她说会回来。', record: { ...record, shown: '待呈现' } },
    { op: 'add', sourceId: 'published-1', quote: '雨停了。', record: { ...record, because: ['e1', { $event: '新事1' }], covers: [{ $event: '新事1' }] } }
  ])), [])
  assert.notDeepEqual(validateArgs(chronicle, args([{ op: 'add', record: { ...record, because: [{ id: 'e1' }] } }])), [])
  assert.notDeepEqual(validateArgs(chronicle, args([{ op: 'add', record: { ...record, shown: '看见了' } }])), [])
  const frozen = compileSubmitParameters(chronicleSubmitSchema(declarationFor(undefined)))
  assert.notDeepEqual(validateArgs(frozen, args([{ op: 'add', record: { ...record, because: [{ $event: '新事1' }] } }])), [])
  assert.notDeepEqual(validateArgs(frozen, args([{ op: 'add', record: { ...record, shown: '待呈现' } }])), [])
})
