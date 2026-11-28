import { declarationFor, handoffMode, renderExtensionText } from '../../../shared/extensions/lived-history.mjs'
import { teamError } from '../../../shared/schema.mjs'
import { buildCitationCatalog, evaluateCitations, indexCitationSources, restoreCitationChoice } from '../../citations.mjs'
import { parsePointer, readPath } from '../../handoff-refs.mjs'

const evidenceSections = Object.entries({
  knows: ['/id', '/when'], precedents: ['/id', '/when'], memories: ['/key', '/when'], practices: ['/key', '/last']
}).map(([section, [id, time]]) => ({ from: '/' + section, id, time }))
const at = (value, pointer) => readPath(value, parsePointer(pointer) ?? [])

export function simulationCitationOptions(config, request) {
  const source = config?.agents?.find(member => member.id === request?.from)
  return source?.communication.handoffs?.find(rule => rule.id === request.handoffId && rule.to === request.to &&
    handoffMode(rule, 'simulation') && handoffMode(rule, 'materialPack'))?.citations
}

export function declaredSimulationCatalog(pack, options) {
  return buildCitationCatalog(options, pack, {
    indexForActor: (actor, shared, fixed) => simulationEvidenceIndex(actor, {
      includeSelf: true, declaredEntries: options.catalog.entries, shared, fixed
    })
  })
}

export function proposedSimulationCitations(pack, beats, options, declaration, restoreChoices = false) {
  const catalog = declaredSimulationCatalog(pack, { ...options, choices: false })
  if (restoreChoices) {
    // A repeat keeps the original aliases even when it carries a different relay.
    for (const [actor, index] of catalog.actors) {
      const material = Object.hasOwn(pack.people, actor) ? pack.people[actor] : undefined
      index.choices = new Map(Object.entries(material?.ground_choices ?? {}))
    }
  }
  const evaluated = evaluateCitations({ beats }, options, catalog, { restoreChoices, countUndated: true })
  const invalidChoice = restoreChoices && evaluated.findings.find(item => item.reason === 'unknown' || item.reason === 'cross-actor')
  if (invalidChoice) {
    throw teamError('RP_TEAM_SIMULATION_EVIDENCE_INVALID',
      renderExtensionText(declaration.texts.error.invalidGroundChoice, invalidChoice))
  }
  return evaluated
}
const personalSections = ['commitments', 'carrying', 'wants']

/** Catalog the refs available to one actor in their already-filtered material packet. */
export function simulationEvidenceCatalog(actor, options) {
  return simulationEvidenceIndex(actor, options).sources
}

export function simulationEvidenceIndex(actor, { includeSelf = false, stimulus = [], declaration = declarationFor(),
  declaredEntries, shared, fixed } = {}) {
  const items = []
  const add = (ref, source) => items.push([ref, source])

  for (const spec of declaredEntries ?? evidenceSections) {
    const legacy = evidenceSections.find(item => item.from === spec.from)
    for (const item of rows(at(actor, spec.from))) {
      if (!isRecord(item)) continue
      const ref = spec.id === legacy?.id ? item.id ?? item.key : at(item, spec.id)
      const origin = typeof item.event === 'string' && item.event ? item.event : ref
      const time = spec.time === undefined ? undefined : spec.time === legacy?.time
        ? item.when ?? item.storyTime ?? item.last : at(item, spec.time)
      add(ref, { origin, time: text(time), historical: spec.historical ?? !declaredEntries })
    }
  }
  if (includeSelf && isRecord(actor?.self)) {
    for (const section of personalSections) {
      for (const [key, item] of entries(actor.self[section])) {
        if (!isRecord(item) || item.done || item.archived) continue
        const ref = `self.${section}.${key}`
        add(ref, { origin: ref, time: text(item.since ?? item.by), historical: false, personal: true })
      }
    }
    for (const [key, item] of entries(actor.self.account)) {
      if (!['now', 'before'].includes(key) || !isRecord(item) || !text(item.text)) continue
      const ref = `self.account.${key}`
      add(ref, { origin: ref, time: text(item.when), historical: false, personal: true })
    }
  }
  if (shared) items.push(...shared)
  else for (const item of Array.isArray(stimulus) ? stimulus : []) {
    const ref = item?.event
    add(ref, { origin: ref, time: text(item?.when), historical: false })
  }
  const index = indexCitationSources(items)
  const { scene, situation } = declaration.vocab.fixedRef
  for (const [ref, source] of fixed ?? [scene, situation].map(ref => [ref, { origin: ref, historical: false }])) {
    index.sources.set(ref, source)
  }
  return index
}

export function simulationGroundRefs(actor, stimulus, declaration) {
  return [...simulationEvidenceCatalog(actor, { includeSelf: true, stimulus, declaration }).keys()]
}

export function simulationGroundChoiceIds(pack) {
  return Object.values(pack?.people ?? {}).flatMap(actor => Object.keys(actor?.ground_choices ?? {}))
}

/** The short option is local to this packet and must also belong to the beat's actor. */
export function restoreSimulationGroundRefs(pack, beats, declaration = declarationFor()) {
  return beats.map(beat => {
    const actor = Object.hasOwn(pack.people, beat.who) ? pack.people[beat.who] : undefined
    const choices = new Map(Object.entries(actor?.ground_choices ?? {}))
    return { ...beat, grounds: beat.grounds.map(ground => {
      const ref = restoreCitationChoice(choices, ground.ref)
      if (ref === undefined) {
        throw teamError('RP_TEAM_SIMULATION_EVIDENCE_INVALID',
          renderExtensionText(declaration.texts.error.invalidGroundChoice, { ref: ground.ref, who: beat.who }))
      }
      return { ...ground, ref }
    }) }
  })
}

function rows(value) {
  return Array.isArray(value) ? value : Object.values(isRecord(value) ? value : {})
}

function entries(value) {
  return Object.entries(isRecord(value) ? value : {})
}

function text(value) {
  return typeof value === 'string' && value.trim() ? value : undefined
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
