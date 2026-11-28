import { declarationFor, directDraftReviewFor, directDraftSubmitSchema, extensionId, handoffHasRole, isDraftLane, memberOption, requestHasRole, reviewTransport } from '../../../shared/extensions/lived-history.mjs'
import { compileSubmitParameters } from '../../../shared/value-schema.mjs'
import { teamError } from '../../../shared/schema.mjs'
import { parsePointer, readPath } from '../../handoff-refs.mjs'
import { describeStateToolAccess } from '../../state-store.mjs'
import { mergedDraftVerdict } from '../../communication.mjs'
import { bindWriterPresentation as bindSharedWriterPresentation, presentationTarget } from '../../presentation-ledger.mjs'

export function writerPresentationParameter(declaration = declarationFor()) {
  const { required: _required, ...parameter } = compileSubmitParameters(directDraftSubmitSchema(true)).presentation
  return { ...parameter, description: declaration.texts.tool.writerPresentation }
}

export function legacyPresentationPolicy(config) {
  const policy = config?.presentation
  const declaration = config?.extensions?.[extensionId]
  if (!policy || !declaration) return undefined
  const collection = config.memory.collections.find(item => item.id === policy.collection)
  if (collection?.namespace === declaration.namespace && collection.path === declaration.paths.events) return policy
}

export function writerUsesPresentation(config, member) {
  const policy = legacyPresentationPolicy(config)
  if (!policy) return memberOption(member, 'writerPresentation')
  return policy.proof === 'writer' && member?.execution?.extension?.id === extensionId &&
    member.execution.extension.role === 'writer' && member.communication.handoffs?.some(rule =>
      handoffHasRole(rule, 'draftReview', config) && reviewTransport(rule) === 'draft')
}

export function worldPublicationOutcomes(writes, declaration = declarationFor(), policy) {
  const { namespace, paths, vocab } = declaration
  return writes.filter(write => write.namespace === namespace && write.operation === 'memory.append' &&
    isLedgerRecordPath(write.path, paths.events) && write.value?.source !== vocab.eventSource.user &&
    isPresentable(write.value, vocab.shown, policy)).map(write => write.value.id)
}

function worldForReview(run, request) {
  return run.handoffRequests.find(row => row.requestId === request.worldReviewRequestId && requestHasRole(run.config, row, 'adjudicate') &&
    row.status === 'completed' && row.from === request.from && row.sourceExecutionId === request.sourceExecutionId)
}

export function scopedDraftOutcomes(run, agent, stateStore, request) {
  if (!(request?.compactReview === 'draft' && memberOption(agent, 'reviewPresentation') &&
    directDraftReviewFor(run.config, request, agent))) return []
  const { namespace, paths, vocab } = declarationFor(run.config)
  const ledgerPath = paths.events
  const ids = worldForReview(run, request)?.publicationReview?.outcomeIds
  if (!ids?.length || !describeStateToolAccess(agent, run.config.state.definitions)
    .some(access => access.namespace === namespace && access.path === ledgerPath && access.read)) return []
  const { value: ledger } = stateStore.read({ conversationId: run.conversationId, runId: run.runId,
    agentId: agent.id, namespace, path: ledgerPath })
  const allowed = new Set(ids)
  const policy = legacyPresentationPolicy(run.config)
  return (ledger ?? []).filter(row => allowed.has(row?.id) && isPresentable(row, vocab.shown, policy) &&
    typeof row.content === 'string').map(row => ({ event: row.id, content: row.content }))
}

/** Expose only draft-eligible outcome records from the writer's completed world handoff. */
export function writerPresentationCandidates(run, writer, stateStore, world) {
  const { namespace, paths, vocab } = declarationFor(run.config)
  const ledgerPath = paths.events
  const ids = world?.publicationReview?.outcomeIds
  if (!ids?.length || !writerUsesPresentation(run.config, writer) || world.from !== writer.id ||
    !requestHasRole(run.config, world, 'adjudicate') || world.status !== 'completed' || !describeStateToolAccess(writer, run.config.state.definitions)
      .some(access => access.namespace === namespace && access.path === ledgerPath && access.read)) return []
  const { value: ledger } = stateStore.read({ conversationId: run.conversationId, runId: run.runId,
    agentId: writer.id, namespace, path: ledgerPath })
  const allowed = new Set(ids)
  const policy = legacyPresentationPolicy(run.config)
  return (ledger ?? []).filter(row => allowed.has(row?.id) && isPresentable(row, vocab.shown, policy) &&
    ![vocab.eventSource.user, vocab.eventSource.offstage].includes(row.source) && typeof row.content === 'string')
    .map(row => ({ event: row.id, content: row.content }))
}

/** Bind an exact occurrence per proof. Drop ambiguous mappings without delaying truth review. */
export function bindWriterPresentation(outcomes, draft, presentation = []) {
  return bindSharedWriterPresentation(outcomes, draft, presentation, { maxQuotes: 4 })
}

/** Split at distinct clauses without repeating draft text in the review context. */
export function draftPassageChoices(draft, outcomes) {
  const choices = []
  for (const match of draft.matchAll(/[^\r\n]+/gu)) {
    const line = match[0]
    let start = 0
    for (const boundary of line.matchAll(/[。！？!?；;]+[」』”’）》】]*|(?<=[\p{L}\p{N}])，|[」』”](?=\s*(?:[^」』”\s。！？!?；;，、：:]|$))/gu)) {
      const end = boundary.index + boundary[0].length
      add(start, end)
      start = end
    }
    add(start, line.length)

    function add(from, to) {
      const slice = line.slice(from, to)
      const text = slice.trim()
      if (!text) return
      const offset = match.index + from + slice.indexOf(text)
      choices.push({ id: choices.length + 1, start: offset, text })
    }
  }
  const exact = new Map()
  for (const { event, content } of outcomes) {
    const start = draft.indexOf(content)
    if (start < 0 || draft.indexOf(content, start + 1) !== -1) continue
    const end = start + content.length
    const parts = choices.filter(choice => choice.start >= start && choice.start + choice.text.length <= end)
    if (parts[0]?.start === start && parts.at(-1).start + parts.at(-1).text.length === end) {
      exact.set(event, parts)
    }
  }
  return { choices, exact, outcomes: outcomes.filter(row => !exact.has(row.event)) }
}

export function validateDraftPresentation(outcomes, draft, presentation, declaration = declarationFor()) {
  const { presentationError } = declaration.texts
  function invalid(message) { throw teamError('RP_TEAM_HANDOFF_RESPONSE_INVALID', message) }
  if (!Array.isArray(presentation)) invalid(presentationError.missingPassageList)
  const remaining = new Set((outcomes ?? []).map(row => row.event))
  for (const entry of presentation) {
    if (!remaining.delete(entry.event)) invalid(presentationError.outcomeNotUnique)
    if (!entry.quotes.length || entry.quotes.some(quote => !quote.trim() || !draft.includes(quote))) {
      invalid(presentationError.quoteNotVerbatim)
    }
  }
  return { presentation }
}

export function resolveDraftPassageProofs(packet, presentation, declaration = declarationFor()) {
  const { presentationError } = declaration.texts
  const fail = message => { throw teamError('RP_TEAM_HANDOFF_RESPONSE_INVALID', message) }
  if (!Array.isArray(presentation)) fail(presentationError.missingPassageList)
  if (!packet && !presentation.length) return { presentation: [] }
  if (!packet) fail(presentationError.noNumberedPassages)
  const events = new Set(packet.outcomes.map(row => row.event))
  const choices = new Map(packet.choices.map(choice => [choice.id, choice]))
  const proof = presentation.map(({ event, coverage, passages }) => {
    if (!events.delete(event)) fail(presentationError.passageOutcomeNotUnique)
    if (!passages.length || new Set(passages).size !== passages.length || passages.some(id => !choices.has(id))) {
      fail(presentationError.invalidPassageNumber)
    }
    return evidence(event, coverage, passages.map(id => choices.get(id)))
  })
  for (const [event, parts] of packet.exact) proof.push(evidence(event, 'full', parts))
  return { presentation: proof }

  function evidence(event, coverage, parts) {
    return { event, coverage, quotes: parts.map(part => part.text), starts: parts.map(part => part.start) }
  }
}

/** Narrow update of new outcome presentation status using proof from the actual publication. */
export function publicationLedgerTargets({ run, stateStore, executionId }) {
  const { namespace, paths, vocab } = declarationFor(run.config)
  const ledgerPath = paths.events
  const publisher = run.publication.agentId
  const writerMode = writerUsesPresentation(run.config, run.config.agents.find(agent => agent.id === publisher))
  const reviews = run.handoffRequests.filter(row => isDraftLane(run.config, row, 'fact') && row.compactReview === 'draft' &&
    row.from === publisher && row.sourceExecutionId === executionId && (writerMode ? row.writerPresentation !== undefined &&
      (run.publication.reviewRef === undefined || row.ref === run.publication.reviewRef) : run.config.agents.some(agent => agent.id === row.to &&
      memberOption(agent, 'reviewPresentation') && directDraftReviewFor(run.config, row, agent))))
  const review = reviews.at(-1)
  if (!review && !writerMode) return []
  const worlds = run.handoffRequests.filter(row => requestHasRole(run.config, row, 'adjudicate') && row.from === publisher &&
    row.sourceExecutionId === executionId && row.status === 'completed' && row.publicationReview?.outcomeIds?.length)
  if (!worlds.length) return []

  const scopedWorld = worlds.find(row => row.requestId === review?.worldReviewRequestId)
  const reviewed = (review?.mergedDraftReview ? !review.mergedDraftReview.incomplete : review?.status === 'completed') && scopedWorld
  const numbered = memberOption(run.config.agents.find(agent => agent.id === review?.to), 'passageChoices')
  const proof = new Map((reviewed ? (writerMode ? review.writerPresentation : review.publicationReview?.presentation) ?? [] : [])
    .map(entry => [entry.event, entry]))
  const verdict = mergedDraftVerdict(review)
  const rejected = verdict?.pass === false ? verdict.issues : []
  const draft = review?.request?.data?.draft
  const body = run.publication.body
  const ledgerSegments = parsePointer(ledgerPath)
  const input = { conversationId: run.conversationId, runId: run.runId }
  const { writes } = stateStore.status(input)
  const ledger = readPath(stateStore.snapshot(input)[namespace], ledgerSegments)
  if (!Array.isArray(ledger)) return []
  const versions = stateStore.versionsSnapshot(input)
  const fresh = new Set(writes.filter(write => write.namespace === namespace && isLedgerRecordPath(write.path, ledgerPath))
    .map(write => write.value?.id))
  const byId = new Map(ledger.map((row, index) => [row?.id, { row, index }]))
  const policy = legacyPresentationPolicy(run.config)
  const values = policy?.values ?? { full: vocab.shown.presented, partial: vocab.shown.trace, none: vocab.shown.unshown, keepPending: vocab.shown.pending }
  const downgradeIssueKinds = policy?.downgradeIssueKinds ?? (writerMode ? [vocab.issueKind.ungroundedFact] : [])
  const targets = []
  for (const world of (scopedWorld ? [scopedWorld, ...worlds.filter(row => row !== scopedWorld)] : worlds)) {
    for (const event of world.publicationReview.outcomeIds) {
      const current = byId.get(event)
      if (!fresh.delete(event) || !current || !isPresentable(current.row, vocab.shown, policy)) continue
      const { row, index } = current
      const entry = world === scopedWorld ? proof.get(event) : undefined
      const quotes = entry?.quotes ?? (!writerMode && !numbered && reviewed && world === scopedWorld && typeof row.content === 'string' &&
        draft.includes(row.content) ? [row.content] : [])
      const target = presentationTarget({
        agentId: world.to, event, content: row.content, current: presentationStatus(row, policy),
        namespace, path: ledgerPath + '/' + index + (policy?.statusField ?? '/shown')
      }, {
        body, draft, rejected, proof: entry ?? (quotes.length ? { event, coverage: 'full', quotes } : undefined),
        complete: Boolean(reviewed && world === scopedWorld),
        allowIndependent: writerMode && reviewed && world === scopedWorld && row.source !== vocab.eventSource.offstage,
        downgradeIssueKinds
      }, values, versions)
      if (target) targets.push(target)
    }
  }
  return targets
}

function presentationStatus(row, policy) {
  return policy ? readPath(row, parsePointer(policy.statusField)) : row?.shown
}

function isPresentable(row, shown, policy) {
  if (row?.active === false) return false
  const status = presentationStatus(row, policy)
  if (!policy) return status === shown.pending || status === shown.presented
  const excluded = policy.excludeSources
  return policy.candidates.statusIn.includes(status) &&
    (!excluded || !excluded.values.includes(readPath(row, parsePointer(excluded.field))))
}

function isLedgerRecordPath(path, ledgerPath) {
  return typeof path === 'string' && path.startsWith(ledgerPath + '/') && /^\d+$/u.test(path.slice(ledgerPath.length + 1))
}
