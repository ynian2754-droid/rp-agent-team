import { declarationFor, memberOption, renderExtensionText } from '../../../shared/extensions/lived-history.mjs'
import { legacyCollectionIds } from '../../../shared/migrations/lived-history-flags.mjs'
import { teamError } from '../../../shared/schema.mjs'
import { createMemoryRecord } from '../../memory-tools.mjs'
import { memoryAppendTarget, resolveLocalKeys } from '../../submit-batch.mjs'
import { versionForPath } from '../../state-store.mjs'

const backgroundFields = new Set(['clocks', 'agendas', 'offstage_until'])
const worldFields = new Set(['now', 'ties', 'situations', ...backgroundFields])

/** Register the user stimulus before the clerk's material packet is created. */
export function prepareLivedHistoryWorldStart({ run, member, stateStore, args, priorStimulus = [] }) {
  const { namespace, paths, vocab, texts: { worldError } } = declarationFor(run.config)
  const { user } = vocab.eventSource
  const endpoint = stateEndpoint(run, member, namespace, worldError)
  if (!Array.isArray(args?.stimuli) || (args.file !== undefined && !isRecord(args.file))) {
    invalid(worldError.needStimuliAndFile)
  }
  const { file, stimuli } = args
  if (file && (Object.hasOwn(file, 'stimulus') || Object.hasOwn(file, 'mode'))) {
    invalid(worldError.hostFileFields)
  }
  if (!file && !stimuli.length) invalid(worldError.stimulusRequired)
  const seen = new Set()
  let offset = 0
  const collection = findCollection(run.config, namespace, paths.events)
  const existing = stimuli.length ? readCollection(stateStore, endpoint, collection, legacyCollectionIds.events, worldError) : undefined
  const append = existing && appendCollection(stateStore, endpoint, collection, worldError, existing)
  const reused = memberOption(member, 'focused') && priorStimulus.length && existing
    ? reusableUserStimuli(existing, priorStimulus, user) : new Map()
  const writes = []
  const stimulus = stimuli.map(entry => {
    const { content, record } = entry ?? {}
    const position = typeof content === 'string' ? run.currentInput?.indexOf(content, offset) ?? -1 : -1
    if (position < 0 || !content.trim() || seen.has(content)) {
      invalid(worldError.stimulusOrder)
    }
    seen.add(content)
    offset = position + content.length
    if (!isRecord(record) || (record.source !== undefined && record.source !== user)) {
      invalid(renderExtensionText(worldError.stimulusSource, { user }))
    }
    const prior = reused.get(content)
    if (prior !== undefined) return { event: prior, content }
    const target = append({ ...record, source: user, content: record.content ?? content })
    writes.push(target)
    return { event: target.value.id, content }
  })
  const eventIds = stimulus.map(row => row.event)
  const independentWrites = args.settingsLog === undefined ? [] : [
    stateWrite(namespace, paths.settingsLog, args.settingsLog?.value, args.settingsLog?.expectedVersion, worldError)
  ]
  return { writes, independentWrites, data: file ? { ...file, mode: vocab.fileMode.simulate, stimulus } : undefined, eventIds, stimulus }
}

function reusableUserStimuli(events, priorStimulus, user) {
  const activeUserIds = new Set(events.filter(record => record?.active !== false && record?.source === user).map(record => record.id))
  const reused = new Map()
  for (const { event, content } of priorStimulus) {
    if (activeUserIds.has(event) && !reused.has(content)) reused.set(content, event)
  }
  return reused
}

/** Validate proposed independent outcomes before dispatch, without staging or reserving a ledger slot. */
export function validateLivedHistoryWorldBackground({ run, member, stateStore, background }) {
  if (background === undefined) return
  const declaration = declarationFor(run.config)
  const { namespace, vocab: { eventSource: { offstage, supplement } }, texts: { worldError } } = declaration
  const endpoint = stateEndpoint(run, member, namespace, worldError)
  const versions = stateStore.versionsSnapshot(endpoint)
  if (!isRecord(background) || !Object.keys(background).every(key => Object.hasOwn({ events: true, worldPatch: true }, key))) {
    invalid(worldError.backgroundShape)
  }
  const { events = [], worldPatch } = background
  if (!Array.isArray(events) || !events.every(entry => typeof entry?.key === 'string' && entry.key.trim()
    && [offstage, supplement].includes(entry.record?.source))) {
    invalid(renderExtensionText(worldError.backgroundEvent, { offstage, supplement }))
  }
  const state = patchStateWrites(worldPatch, versions, backgroundFields, declaration)
  if (events.length || state.length) {
    const { writes } = prepareLivedHistoryWorldSubmission({ run, member, stateStore, args: { data: {}, events, state } })
    stateStore.writeBatch({ ...endpoint, targets: writes, validateOnly: true })
  }
  return { versions, events: structuredClone(events), state: structuredClone(state) }
}

/** Snapshot the exact state versions for compact closing writes alongside the clerk wait. */
export function prepareLivedHistoryWorldClose({ run, member, stateStore, background }) {
  const { namespace, texts: { worldError } } = declarationFor(run.config)
  const { versions = stateStore.versionsSnapshot(stateEndpoint(run, member, namespace, worldError)), events = [], state = [] } = background ?? {}
  return { versions, events, state,
    summary: { eventKeys: events.map(entry => entry.key), statePaths: state.map(entry => entry.path) } }
}

function patchStateWrites(patch, versions, fields, { namespace, paths, texts: { worldError } }) {
  if (patch === undefined) return []
  if (!isRecord(patch) || !Object.keys(patch).every(key => fields.has(key))) {
    invalid(renderExtensionText(worldError.patchFields, { fields: [...fields].join(', ') }))
  }
  const targets = []
  function add(path, value) {
    targets.push({ path, value, expectedVersion: versionForPath(versions, namespace, path) })
  }
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'now' || key === 'situations') {
      if (!isRecord(value)) invalid(renderExtensionText(worldError.patchObject, { key }))
      if (key === 'now' && !Object.keys(value).every(field => ['storyTime', 'place', 'present', 'doing'].includes(field))) {
        invalid(worldError.patchNowFields)
      }
      for (const [field, item] of Object.entries(value)) {
        if (!field.trim()) invalid(renderExtensionText(worldError.patchEmptyKey, { key }))
        const path = key === 'now' ? `${paths.world}/now` : paths.situations
        add(`${path}/${field.replaceAll('~', '~0').replaceAll('/', '~1')}`, item)
      }
    } else {
      add(`${paths.world}/${key}`, value)
    }
  }
  return targets
}

/** Prepare all disjoint state mutations before validating and staging the terminal handoff. */
export function prepareLivedHistoryWorldSubmission({ run, member, stateStore, args, prepared }) {
  const declaration = declarationFor(run.config)
  const { namespace, paths, vocab: { eventSource }, texts: { worldError } } = declaration
  const { adjudication, userSpecified, offstage, reveal, supplement, retroactive, correction } = eventSource
  const outcomeSources = new Set([adjudication, userSpecified, offstage, reveal, supplement, retroactive, correction])
  const endpoint = stateEndpoint(run, member, namespace, worldError)
  if (!isRecord(args?.data)) invalid(worldError.resultData)
  const { events: finalEvents = [], hidden = [], state: finalState = [], worldPatch } = args
  if (![finalEvents, hidden, finalState].every(Array.isArray)) invalid(worldError.resultArrays)
  if (worldPatch !== undefined && !prepared) invalid(worldError.patchRequiresStart)
  const events = [...(prepared?.events ?? []), ...finalEvents]
  const state = [...(prepared?.state ?? []), ...patchStateWrites(worldPatch, prepared?.versions, worldFields, declaration), ...finalState]
  const established = Array.isArray(args.data.established) ? args.data.established : []
  const hasEstablishedEvent = established.some(entry => isRecord(entry) && Object.hasOwn(entry, 'event'))
  const collection = findCollection(run.config, namespace, paths.events)
  const existingEvents = events.length || hasEstablishedEvent
    ? readCollection(stateStore, endpoint, collection, legacyCollectionIds.events, worldError) : []
  const activeEventIds = new Set(hasEstablishedEvent ? existingEvents.filter(record => record?.active !== false).map(record => record?.id) : [])
  const localIds = new Map()
  const localKeys = new Set(events.map(entry => entry?.key).filter(key => typeof key === 'string'))
  const expand = value => resolveLocalKeys(value, localIds, { token: '$event', strictToken: true, invalid: () => invalid(worldError.unknownLocalKey) })
  const eventRef = value => expand(typeof value === 'string' && localKeys.has(value) ? { $event: value } : value)
  const writes = []
  if (events.length) {
    const append = appendCollection(stateStore, endpoint, collection, worldError, existingEvents)
    for (const [index, entry] of events.entries()) {
      const { key, record } = entry ?? {}
      if (!isRecord(record) || !outcomeSources.has(record.source)) {
        invalid(renderExtensionText(worldError.resultEvent, { index }))
      }
      if (key !== undefined && (typeof key !== 'string' || !key.trim() || localIds.has(key))) {
        invalid(renderExtensionText(worldError.localKey, { index }))
      }
      const value = expand(record)
      for (const field of ['because', 'covers']) {
        if (Array.isArray(record[field])) value[field] = record[field].map(eventRef)
      }
      if (Object.hasOwn(record, 'corrects')) value.corrects = eventRef(record.corrects)
      const target = append(value)
      if (key !== undefined) localIds.set(key, target.value.id)
      if (target.value.active !== false) activeEventIds.add(target.value.id)
      writes.push(target)
    }
  }
  if (hidden.length) {
    const secretCollection = findCollection(run.config, namespace, paths.hidden)
    const existing = readCollection(stateStore, endpoint, secretCollection, legacyCollectionIds.hidden, worldError)
    const append = appendCollection(stateStore, endpoint, secretCollection, worldError, existing)
    for (const entry of hidden) {
      const value = expand(entry?.record)
      if (isRecord(value) && Object.hasOwn(value, 'since')) value.since = eventRef(entry.record.since)
      writes.push(append(value))
    }
  }
  const { world, situations, settingsLog } = paths
  const allowedRoots = [world, situations, settingsLog].filter(root => root !== undefined)
  for (const entry of state) {
    const { path, value, expectedVersion } = entry ?? {}
    if (typeof path !== 'string' || !allowedRoots.some(root => path === root || path.startsWith(`${root}/`))) {
      invalid(renderExtensionText(worldError.statePath, { world, situations, settingsLog }))
    }
    writes.push(stateWrite(namespace, path, expand(value), expectedVersion, worldError))
  }
  const data = expand(args.data)
  if (hasEstablishedEvent) {
    for (const [index, entry] of established.entries()) {
      if (!isRecord(entry) || !Object.hasOwn(entry, 'event')) continue
      const id = eventRef(entry.event)
      if (typeof id !== 'string' || !activeEventIds.has(id)) {
        const keys = [...localIds.keys()]
        const availableKeys = keys.length ? renderExtensionText(worldError.availableKeys, { keys: keys.join(', ') }) : ''
        invalid(renderExtensionText(worldError.establishedRef, { index, availableKeys }))
      }
      data.established[index].event = id
    }
  }
  return { writes, data }
}

function findCollection(config, namespace, path) {
  return config.memory?.collections?.find(row => row.path === path && row.namespace === namespace)
}

function readCollection(stateStore, endpoint, collection, fallbackId, worldError) {
  if (!collection) invalid(renderExtensionText(worldError.collectionMissing, { id: fallbackId }))
  const { id, namespace, path } = collection
  const { value } = stateStore.read({ ...endpoint, namespace, path })
  if (!Array.isArray(value)) invalid(renderExtensionText(worldError.collectionUninitialized, { id }))
  return value
}

function appendCollection(stateStore, endpoint, { id, namespace, path }, worldError, value) {
  let tail = value.length
  const versions = stateStore.versionsSnapshot(endpoint)
  const seen = new Set()
  return record => {
    const item = createMemoryRecord(record)
    const identity = JSON.stringify([item.storyTime, item.content])
    if (seen.has(identity)) invalid(renderExtensionText(worldError.collectionDuplicate, { id }))
    seen.add(identity)
    return memoryAppendTarget({ collection: { namespace, path }, index: tail++, record: item, versions })
  }
}

function stateWrite(namespace, path, value, expectedVersion, worldError) {
  if (value === undefined || !Number.isSafeInteger(expectedVersion) || expectedVersion < 0) {
    invalid(renderExtensionText(worldError.stateVersion, { path }))
  }
  return { namespace, path, value, expectedVersion, operation: 'write' }
}

function stateEndpoint(run, member, namespace, worldError) {
  if (!member.outputAuthority?.state) throw teamError('RP_TEAM_OUTPUT_FORBIDDEN', worldError.stateAuthority)
  return { conversationId: run.conversationId, runId: run.runId, agentId: member.id, namespace }
}

function invalid(message) { throw teamError('RP_TEAM_WORLD_TURN_INVALID', message) }
function isRecord(value) { return value !== null && typeof value === 'object' && !Array.isArray(value) }
