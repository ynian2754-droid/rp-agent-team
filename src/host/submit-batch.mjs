import { declaresSubmitBatchField, isJsonValue } from '../shared/value-schema.mjs'
import { allocateMemoryRecordIdentity, createMemoryRecord, readCollection, requireCollection } from './memory-tools.mjs'
import { prepareProvenanceRecord, validateProvenanceBatch } from './provenance.mjs'
import { teamError } from './run-state.mjs'
import { versionForPath } from './state-store.mjs'

const fields = ['writes', 'appends']
const invalid = message => teamError('RP_TEAM_INVALID_REQUEST', message)

/** Allocate all record identities before resolving values. The returned plan can be staged later without changing those identities. */
export function prepareSubmitBatch({ schema, args, data, provenance, sources }) {
  for (const name of fields) {
    if (!Object.hasOwn(args, name)) continue
    if (!declaresSubmitBatchField(schema, name)) throw invalid(`/${name} is not declared by this submission`)
    if (!Array.isArray(args[name])) throw invalid(`/${name} must be an array`)
  }
  if (!fields.some(name => declaresSubmitBatchField(schema, name))) return { writes: [], appends: [], data }
  if (provenance && args.appends?.length > provenance.maxOps) {
    throw invalid(`/submission exceeds the maximum of ${provenance.maxOps} provenance operations`)
  }

  const ids = new Map()
  const records = (args.appends ?? []).map((item, index) => {
    const path = `/appends/${index}`
    if (!isRecord(item) || typeof item.collectionId !== 'string' || !item.collectionId.trim() || !isRecord(item.record)) {
      throw invalid(`${path} must declare a collectionId and record`)
    }
    if (!isJsonValue(item.record)) throw invalid(`${path}/record must be JSON`)
    const identity = allocateMemoryRecordIdentity()
    if (Object.hasOwn(item, 'key')) {
      if (typeof item.key !== 'string' || !item.key.trim() || ids.has(item.key)) {
        throw invalid(`${path}/key must be nonempty and unique within this submission`)
      }
      ids.set(item.key, identity.id)
    }
    return { ...item, identity }
  })
  const appends = records.map((operation, index) => {
    const { collectionId, record, identity } = operation
    const location = `/appends/${index}`
    const resolved = resolveLocalKeys(record, ids, { path: `${location}/record` })
    const prepared = provenance ? prepareProvenanceRecord(provenance, operation, resolved, sources, location) : resolved
    return { collectionId, record: createMemoryRecord(prepared, identity) }
  })
  const writes = (args.writes ?? []).map((item, index) => {
    const path = `/writes/${index}`
    if (!isRecord(item) || typeof item.namespace !== 'string' || typeof item.path !== 'string' || !isJsonValue(item.value)) {
      throw invalid(`${path} must declare namespace, path and a JSON value`)
    }
    const { namespace, expectedVersion } = item
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0) {
      throw teamError('RP_TEAM_STATE_VERSION_REQUIRED', `${path}/expectedVersion must be a nonnegative safe integer`)
    }
    return { namespace, path: item.path, value: resolveLocalKeys(item.value, ids, { path: `${path}/value` }), expectedVersion }
  })
  return { writes, appends, data: resolveLocalKeys(data, ids, { path: '/data' }), ...(provenance && { provenance }) }
}

/** Resolve only exact one-key objects. Legacy world tools may elect to reject extra keys. */
export function resolveLocalKeys(value, ids, {
  token = '$local', strictToken = false, path = '',
  invalid: fail = (key, at) => {
    const name = typeof key === 'string' ? JSON.stringify(key) : 'expected a string key'
    throw invalid(`${at || '/'} does not name a key in this submission: ${name}`)
  }
} = {}) {
  function walk(current, at) {
    if (Array.isArray(current)) return current.map((item, index) => walk(item, `${at}/${index}`))
    if (!isRecord(current)) return current
    if (Object.hasOwn(current, token)) {
      if (Object.keys(current).length === 1) {
        if (ids.has(current[token])) return ids.get(current[token])
        return fail(current[token], at)
      }
      if (strictToken) return fail(current[token], at)
    }
    return Object.fromEntries(Object.entries(current).map(([key, item]) =>
      [key, walk(item, `${at}/${key.replace(/~/gu, '~0').replace(/\//gu, '~1')}`)]))
  }
  return walk(value, path)
}

export function memoryAppendTarget({ collection, index, record, versions, operation = 'memory.append' }) {
  const { namespace } = collection
  const path = `${collection.path}/${index}`
  return { namespace, path, value: record, expectedVersion: versionForPath(versions, namespace, path),
    ...(operation ? { operation } : {}) }
}

/** Keep existing CAS on explicit writes but derive fresh leaf positions for ordered appends. */
export function materializeSubmitBatch({ writes, appends, provenance }, { stateStore, run, member, provenanceState }) {
  if ((writes.length || appends.length) && !member.outputAuthority.state) {
    throw teamError('RP_TEAM_OUTPUT_FORBIDDEN', `Agent ${member.id} has no state-write authority`)
  }
  if (provenance) validateProvenanceBatch({ policy: provenance, writes, appends, provenanceState, stateStore, run, member })
  if (!appends.length) return writes
  const versions = stateStore.versionsSnapshot({ conversationId: run.conversationId, runId: run.runId })
  const collectionTails = new Map()
  const appended = appends.map(({ collectionId, record }) => {
    const collection = requireCollection(run.config.memory?.collections ?? [], collectionId)
    const address = JSON.stringify([collection.namespace, collection.path])
    let index = collectionTails.get(address)
    if (index === undefined) {
      const { value } = readCollection(stateStore, run, member, collection)
      if (!Array.isArray(value)) throw teamError('RP_TEAM_MEMORY_UNAVAILABLE', 'Memory collection must be initialized as an array before adding records')
      index = value.length
    }
    collectionTails.set(address, index + 1)
    return memoryAppendTarget({ collection, index, record, versions })
  })
  return [...writes, ...appended]
}

function isRecord(value) { return value !== null && typeof value === 'object' && !Array.isArray(value) }
