import { parsePointer, readPath } from './handoff-refs.mjs'

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const isText = value => typeof value === 'string' && Boolean(value.trim())
const pointerParts = pointer => parsePointer(pointer) ?? []
const at = (value, pointer) => readPath(value, pointerParts(pointer))
const pointer = parts => parts.map(part => '/' + String(part).replace(/~/gu, '~0').replace(/\//gu, '~1')).join('')

/** Keep source order, de-duplicate compatible aliases and retain ambiguous IDs for rejection. */
export function indexCitationSources(entries, { strictTime = false } = {}) {
  const sources = new Map()
  const ambiguous = new Set()
  for (const [ref, source] of entries) {
    if (typeof ref !== 'string' || !ref || ambiguous.has(ref)) continue
    const earlier = sources.get(ref)
    if (earlier && (earlier.origin !== source.origin || earlier.personal !== source.personal ||
      (strictTime && earlier.shared === source.shared && earlier.time && source.time && earlier.time !== source.time))) {
      sources.delete(ref)
      ambiguous.add(ref)
    } else if (!earlier || (earlier.historical && !source.historical) || (!earlier.time && source.time)) {
      sources.set(ref, source)
    }
  }
  return { sources, ambiguous }
}

export function assignCitationChoices(refs, { start = 1 } = {}) {
  const choices = new Map()
  let index = start
  for (const ref of refs) choices.set(`G${index++}`, ref)
  return choices
}

export function restoreCitationChoice(choices, encoded) {
  return choices?.get(encoded)
}

export function buildCitationCatalog(options, requestData, { indexForActor } = {}) {
  const { catalog } = options
  const actorPath = pointerParts(catalog.perActor)
  const actorIndex = actorPath.indexOf('{actor}')
  const actorValues = readPath(requestData, actorPath.slice(0, actorIndex))
  const shared = extractSources(requestData, catalog.shared ?? []).map(([ref, source]) => [ref, { ...source, shared: true }])
  const sharedOrigins = new Set(shared.map(([, source]) => source.origin))
  const fixed = (catalog.fixed ?? []).map(ref => [ref, { origin: ref, historical: false }])
  const actors = new Map()
  let nextChoice = 1
  for (const [actor, root] of Object.entries(isRecord(actorValues) ? actorValues : {})) {
    if (!isText(actor)) continue
    const value = readPath(root, actorPath.slice(actorIndex + 1))
    const sourceIndex = indexForActor ? indexForActor(value, shared, fixed)
      : indexCitationSources([...extractSources(value, catalog.entries), ...shared, ...fixed], { strictTime: true })
    const choices = options.choices ? assignCitationChoices(sourceIndex.sources.keys(), { start: nextChoice }) : new Map()
    nextChoice += choices.size
    actors.set(actor, { ...sourceIndex, choices })
  }
  const forbiddenActor = options.forbidActor ? at(requestData, options.forbidActor.field) : undefined
  return { actors, forbiddenActor, sharedOrigins, choices: options.choices === true }
}

function extractSources(value, declarations) {
  return declarations.flatMap(spec => {
    const rows = at(value, spec.from)
    if (!Array.isArray(rows)) return []
    return rows.flatMap(row => {
      const ref = at(row, spec.id)
      if (!isText(ref)) return []
      const time = spec.time === undefined ? undefined : at(row, spec.time)
      return [[ref, { origin: ref, ...(isText(time) ? { time } : {}), historical: spec.historical === true }]]
    })
  })
}

export function citationCatalogContext(catalog) {
  return [...catalog.actors].map(([actor, { sources, choices }]) => ({
    actor,
    entries: (catalog.choices ? [...choices] : [...sources.keys()].map(id => [id, id])).map(([ref, id]) => {
      const source = sources.get(id)
      return { ref, id, ...(source.time ? { time: source.time } : {}), historical: source.historical,
        shared: catalog.sharedOrigins.has(source.origin) }
    })
  }))
}

export function compileCitationChoices(parameters, options, catalog) {
  if (!options?.choices) return parameters
  const ids = [...catalog.actors.values()].flatMap(actor => [...actor.choices.keys()])
  return compileNativeCitationEnum(parameters, options.field, ids)
}

export function compileNativeCitationEnum(parameters, path, ids) {
  if (!ids.length) return parameters
  const compiled = structuredClone(parameters)
  let field = compiled.data
  for (const part of pointerParts(path)) field = part === '*' ? field.items : field.properties[part]
  field.enum = ids
  return compiled
}

/** Shared actor check for model submissions and review prechecks. Legacy callers can count undated origins. */
export function evaluateCitationActor({
  who, sourceIndex, refs, sharedOrigins = new Set(), forbiddenActor, forbiddenKind,
  rules = [], countUndated = false, actorPath = ''
}) {
  if (typeof who === 'string' && who === forbiddenActor) {
    return [{ who, kind: forbiddenKind, note: 'The submitted actor is reserved for the user.', path: actorPath, reason: 'forbidden-actor' }]
  }
  const findings = []
  const references = new Map()
  const seen = new Set()
  for (const { ref, path, reason } of refs) {
    if (seen.has(ref)) continue
    seen.add(ref)
    const source = !reason && sourceIndex?.sources.get(ref)
    if (source) {
      references.set(ref, source)
      continue
    }
    const cause = reason ?? (sourceIndex?.ambiguous?.has(ref) ? 'ambiguous' : 'unknown')
    findings.push({ who, kind: 'invalid-citation', note: citationNote(cause, ref), path, reason: cause, ref })
  }
  for (const rule of rules) {
    const origins = new Map()
    for (const source of references.values()) {
      if ((rule.historicalOnly && !source.historical) || (rule.excludeShared && sharedOrigins.has(source.origin))) continue
      if (!origins.has(source.origin) || !origins.get(source.origin)) origins.set(source.origin, source.time)
    }
    const dated = new Set([...origins.values()].filter(Boolean)).size
    const undated = countUndated ? [...origins.values()].filter(time => !time).length : 0
    if (dated + undated < rule.count) findings.push({ who, kind: rule.issueKind, note: rule.note, path: rule.path,
      reason: 'min-distinct-times' })
  }
  return findings
}

function citationNote(reason, ref) {
  const label = typeof ref === 'string' ? JSON.stringify(ref) : 'The submitted citation'
  if (reason === 'ambiguous') return `${label} names conflicting sources for this actor.`
  if (reason === 'cross-actor') return `${label} belongs to another actor.`
  return `${label} is unavailable for this actor.`
}

export function evaluateCitations(data, options, catalog, { restoreChoices = false, countUndated = false } = {}) {
  const result = restoreChoices ? structuredClone(data) : data
  const actorParts = pointerParts(options.actor)
  const actorDepth = actorParts.filter(part => part === '*').length
  const groups = new Map(matchesAt(result, actorParts).map(match => [match.indices.join('/'), {
    who: match.value, actorPath: pointer(match.parts), refs: [], rules: []
  }]))
  const unmatched = []
  for (const match of matchesAt(result, pointerParts(options.field))) {
    const group = groups.get(match.indices.slice(0, actorDepth).join('/'))
    const path = pointer(match.parts)
    const submitted = match.value
    if (!isText(group?.who)) {
      unmatched.push({ kind: 'invalid-citation', note: 'This citation has no valid actor at the configured path.', path, reason: 'unknown' })
      continue
    }
    const actor = catalog.actors.get(group.who)
    const ref = restoreChoices ? restoreCitationChoice(actor?.choices, submitted) : submitted
    let reason
    if (!restoreChoices && actor?.ambiguous.has(ref)) reason = 'ambiguous'
    else if ((restoreChoices && ref === undefined) || (!restoreChoices && !actor?.sources.has(ref))) {
      const foreign = [...catalog.actors].some(([name, index]) => name !== group.who &&
        (restoreChoices ? index.choices.has(submitted) : index.sources.has(submitted)))
      reason = foreign ? 'cross-actor' : 'unknown'
    }
    if (restoreChoices && ref !== undefined) match.parent[match.key] = ref
    group.refs.push({ ref: reason ? submitted : ref, path, reason })
  }
  for (const rule of options.rules ?? []) {
    for (const match of matchesAt(data, pointerParts(rule.when))) {
      if (match.value !== true && !isText(match.value)) continue
      const group = groups.get(match.indices.join('/'))
      const path = pointer(match.parts)
      if (isText(group?.who)) group.rules.push({ ...rule, path })
      else unmatched.push({ kind: 'invalid-citation', note: 'This citation rule has no valid actor at the configured path.', path, reason: 'unknown' })
    }
  }
  const findings = [...groups.values()].flatMap(group => evaluateCitationActor({
    ...group, sourceIndex: catalog.actors.get(group.who), sharedOrigins: catalog.sharedOrigins,
    forbiddenActor: catalog.forbiddenActor, forbiddenKind: options.forbidActor?.issueKind, countUndated
  }))
  return { data: result, findings: [...findings, ...unmatched] }
}

function matchesAt(value, segments) {
  const matches = []
  function visit(current, offset, parts, indices, parent, key) {
    if (offset === segments.length) {
      matches.push({ value: current, parts, indices, parent, key })
      return
    }
    const segment = segments[offset]
    if (segment === '*') {
      if (Array.isArray(current)) current.forEach((item, index) => visit(item, offset + 1, [...parts, index], [...indices, index], current, index))
      return
    }
    if (current !== null && typeof current === 'object' && Object.hasOwn(current, segment)) {
      visit(current[segment], offset + 1, [...parts, segment], indices, current, segment)
    }
  }
  visit(value, 0, [], [])
  return matches
}
