import { stableJson } from './context-world-adapter.mjs'
import { MISSING, parsePointer, readPath } from './handoff-refs.mjs'
import { readCollection, requireCollection } from './memory-tools.mjs'
import { teamError } from './run-state.mjs'
import { projectStateValueForAgent } from './state-store.mjs'

const failBatch = (message, path) => { throw teamError('RP_TEAM_INVALID_REQUEST', `${path} ${message}`) }

/**
 * The published assistant passages a member may quote, numbered in order. With inputs, a passage also carries the user
 * message right before it, so a reviewer can tell what the user wrote from what the prose added on her behalf.
 */
export function publishedSourceCatalog(messages, { inputs = false } = {}) {
  const list = Array.isArray(messages) ? messages : []
  const catalog = []
  list.forEach((message, position) => {
    if (message?.role !== 'assistant' || typeof message.content !== 'string' || !message.content.trim()) return
    const before = list[position - 1]
    const input = inputs && before?.role === 'user' && typeof before.content === 'string' && before.content.trim() ? before.content : undefined
    catalog.push({ id: `published-${catalog.length + 1}`, ...(input === undefined ? {} : { user_input: input }), text: message.content })
  })
  return catalog
}

export function publishedQuote(sources, sourceId, quote) {
  return typeof quote === 'string' && Boolean(quote.trim()) &&
    (sources ?? []).some(passage => passage.id === sourceId && passage.text.includes(quote))
}

const shownAround = 12
const shownAfter = 6
const visible = text => text.replace(/\r?\n/gu, '\\n')

/** The longest opening of quote found in text. includes() holds for every shorter opening, so a binary search finds it. */
function matchedOpening(text, chars) {
  let low = 0
  let high = chars.length
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (text.includes(chars.slice(0, mid).join(''))) low = mid
    else high = mid - 1
  }
  return low
}

function difference(text, chars, length) {
  const quoteNext = visible(chars.slice(length, length + shownAfter).join(''))
  if (!length) return `its opening “${quoteNext}” does not occur there`
  const matched = chars.slice(0, length).join('')
  const sourceNext = visible([...text.slice(text.indexOf(matched) + matched.length)].slice(0, shownAfter).join(''))
  const tail = (length > shownAround ? '…' : '') + visible(chars.slice(Math.max(0, length - shownAround), length).join(''))
  return sourceNext
    ? `it matches up to “${tail}”, then the quote has “${quoteNext}” where the source has “${sourceNext}”`
    : `it matches up to “${tail}”, then the quote goes on with “${quoteNext}” but the source ends there`
}

/**
 * Why a transcript quote is not a verbatim passage of the source it names, so a member can fix it in one try:
 * the quote is empty, it sits in another source, the sourceId names nothing, or where it first departs from the source.
 * Undefined when the quote is verbatim.
 */
export function quoteMismatch(sources, sourceId, quote) {
  const list = sources ?? []
  if (typeof quote !== 'string' || !quote.trim()) return { kind: 'quote' }
  const named = list.find(passage => passage.id === sourceId)
  if (named?.text.includes(quote)) return undefined
  const elsewhere = list.find(passage => passage.text.includes(quote))
  if (elsewhere) return { kind: 'elsewhere', found: elsewhere.id }
  const chars = [...quote]
  if (named) return { kind: 'verbatim', sourceId: named.id, difference: difference(named.text, chars, matchedOpening(named.text, chars)) }
  const nearest = list.map(passage => ({ passage, length: matchedOpening(passage.text, chars) }))
    .reduce((best, item) => item.length > (best?.length ?? 0) ? item : best, undefined)
  return { kind: 'source', ids: list.map(passage => passage.id).join(', ') || 'none',
    ...(nearest && nearest.length >= 4 ? { near: { sourceId: nearest.passage.id, difference: difference(nearest.passage.text, chars, nearest.length) } } : {}) }
}

/** Fill a transcript from the exact published quote before the host assigns record metadata. */
export function prepareProvenanceRecord(policy, operation, record, sources, location) {
  if (policy.archive && record.active === false) {
    failBatch('may only archive an existing visible record through its active leaf', `${location}/record/active`)
  }
  const source = field(record, policy.sourceField)
  if (source === policy.summarySource) return record
  if (!policy.transcriptSources.includes(source)) failBatch('must use a declared transcript or summary source', `${location}/record`)
  const sourceId = field(operation, policy.sourceIdField)
  const quote = field(operation, policy.quoteField)
  if (!publishedQuote(sources, sourceId, quote)) failBatch('must quote the named published source verbatim', `${location}${policy.quoteField}`)
  return { ...record, content: quote }
}

/** Bind the original writable collection view to this activation before receiving model output. */
export function captureProvenanceState({ policy, stateStore, run, member }) {
  if (!policy) return undefined
  return new Map((run.config.memory?.collections ?? []).filter(collection =>
    canRead(member, collection.namespace, collection.path))
    .map(collection => [collectionKey(collection), visibleRecords(member, collection, readCollection(stateStore, run, member, collection).value)]))
}

/** Validate provenance over the current journal and this submission's candidate memory operations. */
export function validateProvenanceBatch({ policy, writes, appends, provenanceState, stateStore, run, member }) {
  const collections = run.config.memory?.collections ?? []
  const groups = new Map()
  const groupFor = collection => {
    const key = collectionKey(collection)
    if (!groups.has(key)) groups.set(key, { collection, appends: [], changes: [] })
    return groups.get(key)
  }
  for (const [index, item] of appends.entries()) {
    const collection = requireCollection(collections, item.collectionId)
    groupFor(collection).appends.push({ record: item.record, location: `/appends/${index}` })
  }
  let count = appends.length
  for (const [index, write] of writes.entries()) {
    const location = `/writes/${index}`
    const touched = new Set()
    for (const collection of collections) {
      if (write.namespace !== collection.namespace || !pathsOverlap(write.path, collection.path)) continue
      const key = collectionKey(collection)
      if (touched.has(key)) continue
      touched.add(key)
      const row = write.path.slice(collection.path.length + 1).match(/^(0|[1-9]\d*)(\/.*)$/u)
      if (!write.path.startsWith(`${collection.path}/`) || !row) {
        failBatch('must address a specific memory record leaf; collection and record replacement are forbidden', location)
      }
      const archive = row[2] === '/active' && write.value === false && Boolean(policy.archive)
      if (!archive && row[2] !== policy.archive?.requireStatusIn.field) {
        failBatch('may only update the declared memory status or archive a visible record', location)
      }
      groupFor(collection).changes.push({ index: Number(row[1]), path: row[2], value: write.value, archive, location })
    }
    if (touched.size) count++
  }
  if (count > policy.maxOps) failBatch(`exceeds the maximum of ${policy.maxOps} provenance operations`, '/submission')

  for (const { collection, appends: entries, changes } of groups.values()) {
    const old = provenanceState?.get(collectionKey(collection))
    const latest = visibleRecords(member, collection, readCollection(stateStore, run, member, collection).value)
    if (!Array.isArray(latest)) throw teamError('RP_TEAM_MEMORY_UNAVAILABLE', 'Memory collection must be initialized as an array before adding records')
    const visible = Array.isArray(old) ? old : []
    const patches = new Map()
    const archives = new Set()
    const fail = (code, location) => failBatch(provenanceErrors[code], location)
    const required = ['/id', '/active', ...(policy.archive ? [policy.archive.requireStatusIn.field,
      ...policy.archive.forbidWhen.map(rule => rule.field)] : [])]
    for (const change of changes) {
      const root = `${collection.path}/${change.index}`
      if (!hasId(visible[change.index]) || !required.every(path => canRead(member, collection.namespace, root + path))) {
        fail('inactive', change.location)
      }
      change.id = visible[change.index].id
      if (change.archive) archives.add(change.id)
      else patches.set(change.id, new Map([[change.path, change.value]]))
    }
    const ledger = createProvenanceLedger({ policy, visible, latest, archives, patches, fail })
    for (const change of changes) {
      if (ledger.locate(change.id, change.location) !== change.index) fail('inactive', change.location)
    }
    for (const entry of entries) ledger.append(entry.record, entry.location)
    for (const change of changes) {
      if (change.archive) ledger.archive(change.id, change.location)
    }
  }
}

const provenanceErrors = {
  inactive: 'must address an active record visible at the same index in this activation',
  invalidSummary: 'must provide distinct active records covered by the summary',
  duplicate: 'duplicates a transcript with the same dedupe fields',
  archiveConditions: 'cannot archive without an allowed status, a retained covering summary, and no forbidden record markers'
}

/** The generic and legacy adapters use the same ordered dedupe and archive rules over visible rows. */
export function createProvenanceLedger({ policy, visible, latest, archives, patches, fail, sameIndexSummary = true }) {
  const { archive, sourceField, summarySource, dedupeBy } = policy
  const coversField = archive?.requireCoveringSummary.coversField
  const active = row => hasId(row) && row.active !== false
  const signature = record => stableJson(dedupeBy.map(path => field(record, path) ?? null))
  const used = new Set(latest.filter(active).map(signature))
  const covering = new Set()
  if (coversField) for (const [index, row] of visible.entries()) {
    if (!active(row) || archives.has(row.id) || field(row, sourceField) !== summarySource) continue
    const covers = field(row, coversField)
    const retainsCoverage = current => active(current) && current.id === row.id && field(current, sourceField) === summarySource &&
      stableJson(covers) === stableJson(field(current, coversField))
    if (Array.isArray(covers) && (sameIndexSummary ? retainsCoverage(latest[index]) : latest.some(retainsCoverage))) {
      for (const id of covers) covering.add(id)
    }
  }

  function locate(id, location) {
    const matches = visible.flatMap((row, index) => active(row) && row.id === id ? [index] : [])
    const [index] = matches
    if (matches.length !== 1 || latest[index]?.id !== id || !active(latest[index])) fail('inactive', location)
    return index
  }

  function append(record, location, { dedupe = true } = {}) {
    if (field(record, sourceField) === summarySource) {
      if (!coversField) return
      const covers = field(record, coversField)
      if (!Array.isArray(covers) || !covers.length || new Set(covers).size !== covers.length) fail('invalidSummary', location)
      for (const id of covers) {
        locate(id, location)
        covering.add(id)
      }
    } else {
      const key = signature(record)
      if (dedupe && used.has(key)) fail('duplicate', location)
      used.add(key)
    }
  }

  function checkArchive(id, location) {
    const index = locate(id, location)
    const row = latest[index]
    const { field: status, values } = archive.requireStatusIn
    const changed = patches.get(id)
    const effective = path => changed?.has(path) ? changed.get(path) : field(row, path)
    if (archive.forbidWhen.some(rule => stableJson(rule.equals) === stableJson(effective(rule.field))) ||
      !values.includes(effective(status)) || !covering.has(id)) fail('archiveConditions', location)
    return index
  }

  return { locate, append, archive: checkArchive }
}

function field(value, path) {
  const found = readPath(value, parsePointer(path))
  return found === MISSING ? undefined : found
}

function collectionKey({ namespace, path }) { return JSON.stringify([namespace, path]) }
function canRead(member, namespace, path) { return projectStateValueForAgent(member, namespace, path, true) === true }
function visibleRecords(member, { namespace, path }, rows) {
  if (!Array.isArray(rows)) return rows
  return rows.map((row, index) => row && canRead(member, namespace, `${path}/${index}/id`) &&
    canRead(member, namespace, `${path}/${index}/active`) ? row : null)
}
function hasId(row) { return typeof row?.id === 'string' && row.id.length > 0 }
function pathsOverlap(left, right) { return left === right || left.startsWith(`${right}/`) || right.startsWith(`${left}/`) }
