import { teamError } from '../../../shared/schema.mjs'
import { declarationFor, renderExtensionText } from '../../../shared/extensions/lived-history.mjs'
import { createMemoryRecord } from '../../memory-tools.mjs'
import { memoryAppendTarget, resolveLocalKeys } from '../../submit-batch.mjs'
import { describeStateToolAccess, versionForPath } from '../../state-store.mjs'
import { createProvenanceLedger, quoteMismatch } from '../../provenance.mjs'
import { selectPointer } from '../../context-policy.mjs'

const summaryKeys = new Set(['practices', 'readings', 'storyNotes'])
const noteKeys = new Set(['threads', 'clocks_near', 'rhythm', 'bridging', 'audit', 'style_patterns'])
function invalid(message) { throw teamError('RP_TEAM_CHRONICLE_INVALID', message) }
function isRecord(value) { return value !== null && typeof value === 'object' && !Array.isArray(value) }
function escapeSegment(value) { return value.replace(/~/gu, '~0').replace(/\//gu, '~1') }
function hasId(row) { return isRecord(row) && typeof row.id === 'string' && row.id.length > 0 }

/**
 * One message per cause. A single text for a missing sourceId and an inexact quote left a chronicler unable to tell
 * which to fix: in test Q it deleted the sourceIds while its quotes were the problem, and the batch was lost.
 */
function transcriptIssues(texts, index, mismatch) {
  const verbatim = ({ sourceId, difference }) => renderExtensionText(texts.transcriptVerbatim, { index, sourceId, difference })
  if (mismatch.kind === 'elsewhere') return [renderExtensionText(texts.transcriptElsewhere, { index, found: mismatch.found })]
  if (mismatch.kind === 'verbatim') return [verbatim(mismatch)]
  if (mismatch.kind === 'source') {
    return [renderExtensionText(texts.transcriptSource, { index, ids: mismatch.ids }), ...(mismatch.near ? [verbatim(mismatch.near)] : [])]
  }
  return [renderExtensionText(texts.transcriptQuote, { index })]
}

function stateArgs({ run, agent, namespace }) {
  return { conversationId: run.conversationId, runId: run.runId, agentId: agent.id, namespace }
}

/** Attach the ACL-filtered view once, leaving underlying event positions and versions out of the prompt. */
export function createChronicleSource({ run, agent, stateStore }) {
  const { namespace, paths: { events: eventPath, world, ...otherPaths } } = declarationFor(run.config)
  const paths = { events: eventPath, world, ...otherPaths }
  const readable = new Set(describeStateToolAccess(agent, run.config.state.definitions)
    .filter(row => row.namespace === namespace && row.read).map(row => row.path))
  const target = stateArgs({ run, agent, namespace })
  const context = {}
  for (const [key, path] of Object.entries(paths)) {
    if (!readable.has(path)) continue
    const { value } = stateStore.read({ ...target, path })
    if (value !== undefined) context[key] = value
  }
  const events = context.events ?? []
  if (Array.isArray(context.events)) {
    const active = events.filter(row => hasId(row) && row.active !== false)
    context.events = active
  }
  return { context, events, versions: stateStore.versionsSnapshot(target) }
}

/** Turn the chronologist's one submission into disjoint, CAS-checked journal writes. */
export function chronicleTargets({ source, data, run, agent, stateStore }) {
  const { namespace, paths, vocab: { shown: statuses, eventSource, eventWeight }, texts: { chronicleError } } = declarationFor(run.config)
  const eventPath = paths.events
  const visibleStatuses = new Set([statuses.presented, statuses.trace])
  const policy = agent.execution?.provenance ?? {
    sourceField: '/source', transcriptSources: [eventSource.transcript, eventSource.overreach], summarySource: eventSource.summary,
    quoteField: '/quote', sourceIdField: '/sourceId', contentFrom: 'quote', dedupeBy: ['/storyTime', '/content'], maxOps: 8,
    archive: {
      requireCoveringSummary: { coversField: '/covers' },
      forbidWhen: [{ field: '/weight', equals: eventWeight.turning }],
      requireStatusIn: { field: '/shown', values: [statuses.presented, statuses.trace] }
    }
  }
  const recordSources = new Set([...policy.transcriptSources, policy.summarySource])
  const sourceType = row => selectPointer(row, policy.sourceField)
  const quoteText = op => selectPointer(op, policy.quoteField)
  const fail = (key, values) => invalid(renderExtensionText(chronicleError[key], values))
  if (!source || !isRecord(data) || !isRecord(data.state) || !Array.isArray(data.events)) {
    fail('invalidSubmission')
  }
  if (data.events.length > 8) fail('tooManyEvents')
  if (data.events.length > policy.maxOps) invalid('Event operations exceed the configured provenance.maxOps of ' + policy.maxOps)
  if (Object.keys(data.state).some(key => !summaryKeys.has(key))) fail('summaryFields')
  const writes = []
  const target = stateArgs({ run, agent, namespace })
  const write = (path, value, versions = source.versions) => writes.push({
    namespace, path, value, expectedVersion: versionForPath(versions, namespace, path)
  })
  const newIds = new Map()
  const expand = value => resolveLocalKeys(value, newIds, { token: '$event', invalid: () => fail('unknownLocalKey') })
  const created = new Map()
  const shown = new Map()
  const archives = new Set()
  const issues = []
  const clocks = data.state.storyNotes?.clocks_near
  if (clocks !== undefined && (!Array.isArray(clocks) || clocks.some(value => typeof value !== 'string'))) {
    issues.push(chronicleError.clockList)
  }
  for (const [index, op] of data.events.entries()) {
    if (op?.op !== 'add') continue
    const row = op.record
    if (!isRecord(row) || !recordSources.has(sourceType(row)) || Object.hasOwn(row, 'active') ||
        (source.publishedSources === undefined && !visibleStatuses.has(row.shown))) {
      issues.push(renderExtensionText(chronicleError.invalidRecord, { index }))
    }
    if (source.publishedSources !== undefined && isRecord(row) && policy.transcriptSources.includes(sourceType(row))) {
      const mismatch = quoteMismatch(source.publishedSources, selectPointer(op, policy.sourceIdField), quoteText(op))
      if (mismatch) issues.push(...transcriptIssues(chronicleError, index, mismatch))
    }
  }
  if (issues.length) invalid(issues.join('; '))
  if (data.events.length) {
    if (!Array.isArray(source.context.events)) fail('unreadableEvents')
    for (const [index, op] of data.events.entries()) {
      if (!isRecord(op) || !['add', 'shown', 'archive'].includes(op.op)) fail('unknownOperation', { index })
      if (op.op === 'add') {
        const row = op.record
        const record = source.publishedSources === undefined ? row : {
          ...row,
          ...(sourceType(row) !== policy.summarySource ? { content: quoteText(op) } : {}),
          shown: statuses.presented
        }
        const item = createMemoryRecord(record)
        if (op.key !== undefined) {
          if (typeof op.key !== 'string' || !op.key.trim() || newIds.has(op.key)) fail('invalidKey', { index })
          newIds.set(op.key, item.id)
        }
        created.set(index, item)
      } else if (op.op === 'shown') {
        if (!visibleStatuses.has(op.value) || shown.has(op.id)) fail('invalidStatus', { index })
        shown.set(op.id, op.value)
      } else {
        if (archives.has(op.id)) fail('repeatedArchive', { index })
        archives.add(op.id)
      }
    }
    const latest = stateStore.read({ ...target, path: eventPath }).value
    if (!Array.isArray(latest)) fail('eventsUnavailable')
    const currentVersions = stateStore.versionsSnapshot(target)
    const patches = new Map([...shown].map(([id, value]) => [id, new Map([['/shown', value]])]))
    const messages = { inactive: 'inactiveEvent', invalidSummary: 'invalidSummary',
      duplicate: 'duplicateTranscript', archiveConditions: 'archiveConditions' }
    const ledger = createProvenanceLedger({ policy, visible: source.events, latest, archives, patches,
      sameIndexSummary: agent.execution?.provenance !== undefined, fail: code => fail(messages[code]) })
    let append = latest.length
    for (const item of created.values()) {
      const value = expand(item)
      if (sourceType(value) === policy.summarySource) {
        if (typeof value.content !== 'string' || [...value.content].length > 200) fail('invalidSummary')
      } else if (Object.hasOwn(value, 'covers')) fail('nonSummaryCovers')
      ledger.append(value, undefined, { dedupe: source.publishedSources !== undefined })
      writes.push(memoryAppendTarget({ collection: { namespace, path: eventPath }, index: append++, record: value, versions: currentVersions, operation: null }))
    }
    for (const [id, value] of shown) {
      const index = ledger.locate(id)
      if (latest[index].shown !== value) write(`${eventPath}/${index}/shown`, value)
    }
    for (const id of archives) {
      if (!policy.archive) fail('archiveConditions')
      const index = ledger.archive(id)
      write(`${eventPath}/${index}/active`, false)
    }
  }
  for (const [kind, changes] of Object.entries(data.state)) {
    if (!isRecord(changes) || !Object.hasOwn(source.context, kind)) fail('inaccessibleChanges', { kind })
    for (const [key, value] of Object.entries(changes)) {
      if (!key.trim() || /^\d+$/u.test(key) || (kind === 'storyNotes' && !noteKeys.has(key)) ||
          (kind === 'practices' && !Array.isArray(value)) || (kind === 'readings' && !isRecord(value))) {
        fail('invalidChange', { kind, key })
      }
      write(`${paths[kind]}/${escapeSegment(key)}`, expand(value))
    }
  }
  return writes
}
