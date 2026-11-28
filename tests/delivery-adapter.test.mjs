import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createTeamDeliveryAdapter, TEAM_DELIVERY_MODEL, TEAM_DELIVERY_PROVIDER
} from '../src/host/delivery-adapter.mjs'

test('local delivery returns one assistant body without provider usage or a network route', async () => {
  const calls = []
  const adapter = createTeamDeliveryAdapter(async options => {
    calls.push(options)
    return 'One published answer.'
  })
  const options = {
    provider: TEAM_DELIVERY_PROVIDER,
    model: TEAM_DELIVERY_MODEL,
    sessionId: 'stable-root-session',
    messages: []
  }
  const chunks = []
  for await (const chunk of adapter.stream(options)) chunks.push(chunk)

  assert.equal(calls.length, 1)
  assert.equal(calls[0], options)
  assert.deepEqual(chunks, [
    { type: 'text-delta', index: 0, text: 'One published answer.' },
    { type: 'finish', reason: { kind: 'stop' } }
  ])
  assert.equal(chunks.some(chunk => chunk.type === 'usage'), false)
  assert.equal((await adapter.listModels(TEAM_DELIVERY_PROVIDER)).length, 0)
  const modelInfo = await adapter.resolveModel(TEAM_DELIVERY_PROVIDER, TEAM_DELIVERY_MODEL)
  assert.deepEqual(modelInfo, {
    provider: TEAM_DELIVERY_PROVIDER,
    id: TEAM_DELIVERY_MODEL,
    name: 'RP Team local delivery',
    context: { contextWindow: Number.MAX_SAFE_INTEGER }
  })
  const prepared = await adapter.prepareCall(TEAM_DELIVERY_PROVIDER, TEAM_DELIVERY_MODEL)
  assert.deepEqual(prepared.model, modelInfo)
  const preparedChunks = []
  for await (const chunk of prepared.stream(options)) preparedChunks.push(chunk)
  assert.deepEqual(preparedChunks, chunks)
})

test('local delivery rejects a missing body and never claims it as model output', async () => {
  const adapter = createTeamDeliveryAdapter(async () => '  ')
  await assert.rejects(async () => {
    for await (const _chunk of adapter.stream({
      provider: TEAM_DELIVERY_PROVIDER,
      model: TEAM_DELIVERY_MODEL
    })) {}
  }, /one non-empty assistant body/u)
})

test('a released body reaches the reader before the turn settles, and the stream finishes with the turn', async () => {
  let settle
  const order = []
  const adapter = createTeamDeliveryAdapter((_options, release) => {
    release('The writer is done.')
    return new Promise(resolve => { settle = resolve })
  })
  const stream = adapter.stream({ provider: TEAM_DELIVERY_PROVIDER, model: TEAM_DELIVERY_MODEL })
  order.push(await stream.next())
  const finishing = stream.next().then(chunk => order.push(chunk))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(order.length, 1, 'the stream stays open while background members work')
  settle('The writer is done.')
  await finishing
  assert.deepEqual(order.map(chunk => chunk.value), [
    { type: 'text-delta', index: 0, text: 'The writer is done.' },
    { type: 'finish', reason: { kind: 'stop' } }
  ])
})

test('a failure or a changed body after release fails the stream instead of finishing it', async () => {
  const drain = async adapter => { for await (const _chunk of adapter.stream({ provider: TEAM_DELIVERY_PROVIDER, model: TEAM_DELIVERY_MODEL })) {} }
  await assert.rejects(drain(createTeamDeliveryAdapter(async (_options, release) => { release('Shown.'); throw new Error('a member failed') })), /a member failed/u)
  await assert.rejects(drain(createTeamDeliveryAdapter(async (_options, release) => { release('Shown.'); return 'Different.' })), /changed its body/u)
})
