import { declarationFor, handoffMode, memberPhase, renderExtensionText } from '../../../shared/extensions/lived-history.mjs'
import { teamError } from '../../../shared/schema.mjs'
import { describeStateToolAccess, projectStateValueForAgent, versionForPath } from '../../state-store.mjs'
import { filterKnowledgePersonal, knowledgeRecordActive, knowledgeViews, knowledgeViewsMatch } from '../../knowledge-scopes.mjs'
import { escapePointer } from '../../context-world-adapter.mjs'
import { parsePointer, readPath } from '../../handoff-refs.mjs'
import { declaredSimulationCatalog, simulationGroundRefs } from './lived-history-sim-evidence.mjs'
import { assignCitationChoices } from '../../citations.mjs'

const preparedByRun = new WeakMap()

const list = value => Array.isArray(value) ? value : []
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const own = (value, key) => value && Object.hasOwn(value, key) ? value[key] : undefined
const fields = (value, keys) => Object.fromEntries(keys.filter(key => Object.hasOwn(value, key)).map(key => [key, value[key]]))
const hiddenKnowledge = { knowers: [{ list: '/known_to' }] }
const personalKnowledge = { privateField: '/private', doneField: '/done' }

function eventKnowledge({ firsthand, witnessed, hearsay, perceptible }) {
  return {
    knowers: [{ list: '/perceivers', who: '/who', mode: '/how', view: '/what' }],
    knowingModes: [firsthand, witnessed, hearsay],
    conditionalModes: [{ mode: perceptible, requires: 'view' }]
  }
}

function scopedKnowledge(config, { namespace, paths }, kind) {
  return config.knowledge?.scopes?.find(scope => config.memory?.collections?.some(collection =>
    collection.id === scope.collection && collection.namespace === namespace && collection.path === paths[kind]))
}

function packViews(readField, row, subjects, scope, content) {
  const isReadable = readField && (path => readField(row, path))
  return knowledgeViews(row, subjects, scope, { content, isReadable, allowBlankView: true })
}

function invalid(message) {
  throw teamError('RP_TEAM_MATERIAL_PACK_INVALID', message)
}

/** Prepare the clerk's own ACL projections while the adjudicator prepares the current beat. */
export function primeLivedHistoryPackReaders({ run, agent, stateStore, versions }) {
  if (memberPhase(agent) !== 'world') return
  const targets = new Set(agent.communication.handoffs?.filter(rule => rule.mode === 'await').map(rule => rule.to))
  for (const clerk of run.config.agents ?? []) {
    if (targets.has(clerk.id) && clerk.communication.handoffs?.some(rule => handoffMode(rule, 'materialPack'))) {
      preparePackReads({ run, agent: clerk, stateStore, versions })
    }
  }
}

function preparePackReads({ run, agent, stateStore, versions }) {
  const declaration = declarationFor(run.config)
  const { namespace, paths, vocab } = declaration
  const { world, events, hidden, situations, selves, memories, practices, packs: log } = paths
  const sources = { world, events, hidden, situations, selves, memories, practices, log }
  const authorized = new Set(describeStateToolAccess(agent, run.config.state.definitions)
    .filter(item => item.namespace === namespace && item.read).map(item => item.path))
  let prepared = preparedByRun.get(run)
  if (!prepared) {
    prepared = new Map()
    preparedByRun.set(run, prepared)
  }
  const previous = prepared.get(agent.id)
  const reads = Object.fromEntries(Object.entries(sources).map(([key, path]) => {
    if (!authorized.has(path)) return [key, {}]
    const prior = previous?.[key]
    if (prior && versions && prior.version === versionForPath(versions, namespace, path)) return [key, prior]
    const read = stateStore.read({ conversationId: run.conversationId, runId: run.runId, agentId: agent.id, namespace, path })
    if (path === events || path === hidden) {
      const scope = scopedKnowledge(run.config, declaration, key)
      const indexes = new Map(list(read.value).map((row, index) => [row, index]))
      const readField = (row, field) => projectStateValueForAgent(agent, namespace, path + '/' + indexes.get(row) + field, true) === true
      const fallback = path === hidden ? { activeWhen: { '/status': vocab.hiddenStatus.hidden } } : {}
      const rows = list(read.value).filter(row => typeof row?.id === 'string' &&
        knowledgeRecordActive(row, scope ?? fallback, scope && (field => readField(row, field))))
      const byId = new Map(rows.map(row => [row.id, row]))
      const byPerson = new Map()
      for (const row of rows) {
        const names = new Set([...list(row.people), ...list(row.known_to), ...list(row.perceivers).map(item => item?.who)])
        for (const rule of scope?.knowers ?? []) {
          for (const entry of list(readPath(row, parsePointer(rule.list)))) {
            names.add(rule.who === undefined ? entry : readPath(entry, parsePointer(rule.who)))
          }
        }
        for (const person of names) {
          if (!byPerson.has(person)) byPerson.set(person, [])
          byPerson.get(person).push(row)
        }
      }
      return [key, { ...read, rows, byId, byPerson, readField, scope }]
    }
    return [key, read]
  }))
  prepared.set(agent.id, reads)
  return reads
}

/** Reuse prepared projections only if that path is current, including fresh stimuli written by world. */
export function createLivedHistoryPackSource({ run, agent, stateStore, activation, versions }) {
  if (!agent.communication.handoffs?.some(rule => handoffMode(rule, 'materialPack')) || !activation?.requestId || activation.resumeFromRequestId) return
  const row = run.communication.getRequest(activation.requestId)
  const input = row?.to === agent.id && row.request?.data
  if (!record(input) || !Array.isArray(input.present) || typeof input.player !== 'string') return
  const declaration = declarationFor(run.config)
  const reads = preparePackReads({ run, agent, stateStore, versions })
  const world = reads.world.value ?? {}
  const present = [...new Set(input.present)].filter(person => typeof person === 'string' && person !== input.player)
  const events = reads.events.rows ?? []
  const selectionRows = read => {
    const relevant = new Set(present.flatMap(person => read.byPerson?.get(person) ?? []))
    return read.rows?.filter(row => relevant.has(row)) ?? []
  }
  const log = list(reads.log.value)
  const seq = (log.at(-1)?.seq ?? 0) + 1
  const state = Object.fromEntries(['situations', 'selves', 'memories', 'practices'].map(key => [key, reads[key].value ?? {}]))
  const selection = {
    present,
    world,
    ...(list(input.sceneCues).length ? { sceneCues: input.sceneCues } : {}),
    events: selectionRows(reads.events),
    hidden: selectionRows(reads.hidden),
    people: Object.fromEntries(present.map(person => [person, {
      situation: own(state.situations, person), last: own(state.selves, person)?.last,
      memories: Object.fromEntries(Object.entries(own(state.memories, person) ?? {})
        .filter(([, value]) => record(value) && !value.archived && !value.done)),
      practices: own(state.practices, person)
    }]))
  }
  return { input, originalInput: run.currentInput, world, present, events, eventById: reads.events.byId ?? new Map(),
    hiddenById: reads.hidden.byId ?? new Map(), state, seq, log, logVersion: reads.log.version, selection,
    readEventField: reads.events.readField, readHiddenField: reads.hidden.readField,
    eventScope: reads.events.scope, hiddenScope: reads.hidden.scope,
    readPersonalField: (kind, person, path) => projectStateValueForAgent(agent, declaration.namespace,
      declaration.paths[kind] + '/' + escapePointer(person) + path, true) === true,
    declaration }
}

export function buildLivedHistoryPack(source, data, requests = [], { groundRefs = false, groundChoices = false, citations } = {}) {
  const declaration = source?.declaration ?? declarationFor()
  const { vocab, texts: { pack, packError } } = declaration
  if (!source || !record(data)) invalid(packError.missingPacket)
  if (![1, 2].includes(data.slot)) invalid(packError.unknownSlot)
  if (data.repeat !== undefined) return repeatPack(source, data, requests, declaration)
  const group = list(data.group)
  if (!group.length || new Set(group).size !== group.length || group.some(person => !source.present.includes(person))) {
    invalid(packError.invalidGroup)
  }
  if (requests.some(row => {
    const prior = row.request.data
    return prior.slot === data.slot ? !sameGroup(prior.group, group) : prior.group.some(person => group.includes(person))
  })) invalid(packError.changedGroup)

  const material = list(source.input.material).filter(row => group.includes(row.who)).map(row => fields(row, ['who', 'text']))
  const selected = data.evidence ?? {}
  if (!record(selected) || Object.keys(selected).some(person => !group.includes(person))) invalid(packError.foreignEvidence)
  const eventScope = source.eventScope ?? eventKnowledge(vocab.perception)
  const stimulus = selectStimulus(source, group, data.stimulus, data.midbeat, vocab, packError, eventScope)
  const people = Object.fromEntries(group.map(person =>
    [person, personMaterial(source, group, person, own(selected, person), declaration, eventScope)]))
  const mode = source.input.mode
  const packet = {
    seq: source.seq, slot: data.slot, mode, player: source.input.player, group,
    now: [source.world.now?.storyTime, source.world.now?.place, ...group].filter(Boolean).join('，'),
    stimulus, relay: selectRelay(data.relay, data.slot, requests, packError), people,
    facing: mode === vocab.fileMode.dossier ? pack.firstDossier : stimulus.filter(item => item.timing !== vocab.stimulusTiming.now)
      .map(item => item.content).join('\n'),
    ...(material.length ? { material } : {}),
    ...(list(source.input.notes).length && group.length === 1 && source.present.length === 1 ? { notes: source.input.notes } : {}),
    ...(Array.isArray(data.check_issues) ? { check_issues: data.check_issues } : {})
  }
  const catalog = citations && declaredSimulationCatalog(packet, citations)
  let nextChoice = 1
  for (const [person, actor] of Object.entries(people)) {
    const indexed = catalog?.actors.get(person)
    if (citations) {
      actor.ground_refs = [...(indexed?.sources.keys() ?? [])]
      if (citations.choices) actor.ground_choices = Object.fromEntries(indexed?.choices ?? [])
    } else if (groundRefs || groundChoices) {
      actor.ground_refs = simulationGroundRefs(actor, stimulus, declaration)
      if (groundChoices) {
        const choices = assignCitationChoices(actor.ground_refs, { start: nextChoice })
        nextChoice += choices.size
        actor.ground_choices = Object.fromEntries(choices)
      }
    }
  }
  return packet
}

function sameGroup(left, right) {
  return left.length === right.length && left.every(person => right.includes(person))
}

function repeatPack(source, data, requests, { vocab, texts: { packError } }) {
  const previous = requests.find(row => row.ref === data.repeat)?.request?.data
  if (!previous || previous.seq !== source.seq || previous.slot !== data.slot) {
    invalid(packError.repeatUnknown)
  }
  if (data.group !== undefined && !sameGroup(previous.group, list(data.group))) invalid(packError.repeatGroup)
  if (data.mode !== undefined && data.mode !== vocab.fileMode.relay) invalid(packError.repeatMode)
  return {
    ...previous,
    ...(data.mode ? { mode: data.mode } : {}),
    ...(data.relay !== undefined ? { relay: selectRelay(data.relay, data.slot, requests, packError) } : {}),
    ...(Array.isArray(data.check_issues) ? { check_issues: data.check_issues } : {})
  }
}

function indexed(items, indexes, title, packError) {
  if (indexes === undefined) return []
  if (!Array.isArray(indexes) || indexes.some(index => !Number.isSafeInteger(index) || !Object.hasOwn(items, index))) {
    invalid(renderExtensionText(packError.invalidIndices, { title }))
  }
  return [...new Set(indexes)].map(index => items[index])
}

function selectStimulus(source, group, indexes, midbeat, vocab, packError, eventScope) {
  const inputs = list(source.input.stimulus)
  const selected = indexes === undefined ? new Set() : new Set(indexed(inputs, indexes, 'stimulus', packError))
  const candidates = inputs.flatMap(item => {
    const event = item.event && source.eventById.get(item.event)
    if (item.event && !event) return []
    if (!item.event && !selected.has(item) && !sameGroup(group, source.present)) return []
    if (event) {
      const visible = packViews(source.readEventField, event, group, { ...eventScope, sameView: false }, item.content)
      if (!visible) return []
      const audience = visible.map(row => row.entry ?? { who: row.subject })
      const speech = firsthandSpeech(item.content, source.originalInput, event, audience, vocab)
      if (!speech && !knowledgeViewsMatch(visible)) return []
      return [{ event: item.event, content: speech ?? visible[0].text, when: event.storyTime,
        perceivers: audience.map(row => fields(row, ['who', 'how'])) }]
    }
    return [{ content: item.content }]
  })
  for (const cue of list(source.input.sceneCues)) {
    if (typeof cue?.content === 'string' && cue.content.trim() && group.every(person => list(cue.perceivers).includes(person))) {
      candidates.push({ content: cue.content, timing: vocab.stimulusTiming.now })
    }
  }
  for (const item of indexed(list(source.input.midbeat), midbeat, 'midbeat', packError)) {
    candidates.push({ content: item.content, when: item.when, timing: vocab.stimulusTiming.later })
  }
  return candidates
}

function firsthandSpeech(content, originalInput, event, audience, { eventSource, perception }) {
  if (event.source !== eventSource.user || !originalInput || audience.some(row => ![perception.firsthand, perception.witnessed].includes(row.how))) return
  const quotes = [...content.matchAll(/“([^”]+)”|「([^」]+)」/gu)].map(match => match[1] ?? match[2])
  if (quotes.length && quotes.every(quote => originalInput.includes(quote)
      && audience.every(row => row.what === undefined || row.what.includes(quote)))) return content
}

function selectRelay(spec, slot, requests, packError) {
  if (spec === undefined || (Array.isArray(spec) && !spec.length)) return []
  if (!record(spec) || !Array.isArray(spec.speakers)) invalid(packError.relaySelection)
  const peer = requests.find(row => row.ref === spec.ref && row.status === 'completed' && row.request.data.slot !== slot)
  if (!peer) invalid(packError.relayPeer)
  const beats = list(peer.result?.data?.beats)
  return spec.speakers.map(selection => {
    const beat = record(selection) && beats.find(row => row.who === selection.who)
    if (!beat) invalid(packError.relaySpeaker)
    return {
      who: beat.who,
      says: indexed(list(beat.says), selection.says, 'spoken-line', packError),
      ...(selection.does === true ? { does: beat.does } : {})
    }
  })
}

function personMaterial(source, group, person, evidence, { paths, texts: { pack, packError } }, eventScope) {
  if (evidence !== undefined && !record(evidence)) invalid(packError.evidenceShape)
  const { state, events, eventById, hiddenById } = source
  const multi = group.length > 1
  let omitted = 0
  const visiblePersonal = kind => filterKnowledgePersonal(own(state[kind], person),
    source.eventScope?.subjectMaps?.find(spec => spec.path === paths[kind]) ?? personalKnowledge, {
    multi, onPrivate: () => { omitted++ },
    isReadable: source.readPersonalField && (path => source.readPersonalField(kind, person, path))
  })
  const self = visiblePersonal('selves')
  const visibleMemories = visiblePersonal('memories')
  const practiceRows = list(own(state.practices, person))
  const collect = ids => [...new Set(list(ids))].flatMap(id => {
    const event = eventById.get(id)
    const audience = packViews(source.readEventField, event, group, eventScope)
    if (audience) {
      if (eventScope.sameView !== false && !knowledgeViewsMatch(audience)) return []
      const view = audience.find(item => item.subject === person)
      return [{ id, what: view.text, how: view.entry?.how, when: event.storyTime }]
    }
    const secret = hiddenById.get(id)
    return packViews(source.readHiddenField, secret, group, source.hiddenScope ?? hiddenKnowledge)
      ? [{ id, what: secret.content, ...(secret.since ? { event: secret.since } : {}) }] : []
  })
  const stimulusIds = new Set(list(source.input.stimulus).map(item => item.event))
  const recent = events.filter(event => !stimulusIds.has(event.id) &&
    list(event.people).includes(person) &&
    event.storyTime === source.world.now?.storyTime && packViews(source.readEventField, event, group, eventScope))
    .slice(-2).map(event => event.id)
  const knows = collect([...list(evidence?.knows), ...recent])
  const precedents = collect(evidence?.precedents)
  const memories = [...new Set(list(evidence?.memories))].flatMap(key => {
    const memory = own(visibleMemories, key)
    return record(memory) && !memory.archived ? [{ ...memory, key }] : []
  })
  const practices = [...new Set(list(evidence?.practices))].flatMap(key => {
    const practice = Number.isSafeInteger(key) && practiceRows[key]
    return record(practice) ? [{ ...practice, key: `practice:${key}` }] : []
  })
  const visiblePeople = new Set([...group, source.input.player])
  const toward = Object.fromEntries(Object.entries(self?.toward ?? {}).filter(([other]) => visiblePeople.has(other)))
  if (record(self)) delete self.toward
  return {
    knows, situation: own(state.situations, person) ?? '',
    self: self ?? pack.noSelf, toward, memories, practices, precedents,
    ...(practices.length ? { practices_note: pack.practiceNote } : {}),
    ...(omitted ? { omitted } : {})
  }
}

export function livedHistoryPackLog(source, requests, relayCount) {
  if (!source || source.logVersion === undefined || !requests.length) return
  const { namespace, paths } = source.declaration ?? declarationFor()
  const groups = new Map()
  for (const row of requests) {
    const pack = row.request.data
    const slot = groups.get(pack.slot) ?? { slot: pack.slot, people: pack.group, ids: [], omitted: {} }
    for (const [person, data] of Object.entries(pack.people)) {
      for (const evidence of [...data.knows, ...data.precedents]) slot.ids.push(evidence.id)
      if (data.omitted) Object.defineProperty(slot.omitted, person, {
        enumerable: true, configurable: true, value: Math.max(own(slot.omitted, person) ?? 0, data.omitted)
      })
    }
    for (const item of pack.stimulus) if (item.event) slot.ids.push(item.event)
    groups.set(pack.slot, slot)
  }
  const entry = { seq: source.seq, storyTime: source.world.now?.storyTime ?? '', relays: relayCount, groups:
    [...groups.values()].map(group => ({ ...group, ids: [...new Set(group.ids)] })) }
  return { namespace, path: paths.packs, expectedVersion: source.logVersion, value: [...source.log, entry].slice(-10) }
}
