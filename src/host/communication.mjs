import { executeHandoffRedo } from './handoff-redo.mjs'
import { mergeVerdicts, validateVerdict, verdictQuoteText } from './verdicts.mjs'
import { randomUUID } from 'node:crypto'
import { teamError } from './run-state.mjs'
import { formatValueIssues, validateValueSchema, valueSchemaAtPath } from '../shared/value-schema.mjs'
import { buildCitationCatalog, citationCatalogContext, evaluateCitations } from './citations.mjs'
import { validatePresentationProof } from './presentation-ledger.mjs'
import { createRequestPersistence } from './request-persistence.mjs'
import { stableJson } from './context-world-adapter.mjs'
import { isHandoffRef, MISSING, nextHandoffRef, parsePointer, readPath, requesterFacingError, resolveHandoffRefs } from './handoff-refs.mjs'
import { extensions } from './extensions/index.mjs'

export function parallelDraftReviewPeer(member) { return extensions.handoffs.parallelDraftReviewPeer(member) }

export function mergedGroupVerdict(row) {
  return row?.mergedVerdictGroup ?? row?.mergedDraftReview
}

export function mergedDraftVerdict(row) {
  return mergedGroupVerdict(row)?.verdict ?? row?.result?.data
}

/** ACL-checked messages and durable, execution-correlated handoff requests. */
export function createCommunication(config, {
  run = {}, onRequest = async () => undefined, onAwait = async ({ promise }) => await promise,
  onResume = async () => undefined, onFailure = async () => undefined, onCancelTarget = async () => undefined,
  onTrace = () => {}, onChange = async () => undefined, onMessage = async () => undefined, onMaterialPack, onWriterPresentation, onPresentationRequest,
  onPrepareRequest,
  onPersistRequests = () => {}, initialMessages = [],
  initialRequests = [], reusableRequests = [], requestTraceRoot,
  now = () => new Date(), setTimer = setTimeout, clearTimer = clearTimeout
} = {}) {
  const agents = new Map(config.agents.map(agent => [agent.id, agent]))
  const maxDepth = config.execution.maxDepth
  const mailbox = structuredClone(initialMessages)
  run.handoffRequests = structuredClone(initialRequests.length ? initialRequests : run.handoffRequests ?? [])
  let sequence = mailbox.reduce((max, message) => Math.max(max, Number(message.sequence) || 0), 0)
  const waiters = new Map()
  const timers = new Map()
  const verdictTexts = new Map()
  const citationBindings = new Map()
  const presentationBindings = new Map()
  const deferredStop = new Set()
  const heldSubmissions = new Map()
  let cancellation
  const awaitingByAgent = new Map()
  // Members that may write handoff references see the ref of each result they receive; everyone else keeps the
  // plain {summary, data} result. A member writes references when one of its own handoffs allows them, or when it
  // answers one that does and has requests of its own to forward.
  const referenceWriters = new Set(config.agents.flatMap(agent => (agent.communication?.handoffs ?? [])
    .filter(rule => rule.references).flatMap(rule => [agent.id, rule.to]))
    .filter(id => agents.get(id)?.communication?.handoffs?.length))
  const requests = createRequestPersistence(run, {
    traceRoot: requestTraceRoot, persist: onPersistRequests,
    onTrace: (type, row, data) => onTrace({ type, agentId: row.from, data: { requestId: row.requestId, handoffId: row.handoffId, from: row.from, to: row.to, mode: row.mode, ...data } })
  })

  async function send({ from, to, body, handoffId, summary, data, topic }) {
    const sender = requireAgent(from)
    const recipients = to === '*'
      ? config.agents.filter(agent => canSend(sender, agent))
      : [requireAgent(to)]
    if (!recipients.length) throw teamError('RP_TEAM_MESSAGE_NOT_ALLOWED', `Agent ${from} has no authorized recipients`)
    if (to !== '*' && !canSend(sender, recipients[0])) {
      throw teamError('RP_TEAM_MESSAGE_NOT_ALLOWED', `Message from ${from} to ${to} is not authorized`)
    }

    let payload = normalizeEnvelope({ body, summary, data })
    let rule
    if (handoffId !== undefined) {
      if (to === '*') throw teamError('RP_TEAM_HANDOFF_TARGET_MISMATCH', 'A handoff message must have one configured target')
      rule = handoffFor(sender, handoffId, recipients[0])
      if (rule.mode !== 'notify') throw teamError('RP_TEAM_HANDOFF_REQUEST_REQUIRED', `Use rp_team_request for ${rule.mode} handoff ${rule.id}`)
      const resolved = rule.references ? resolveHandoffRefs(data, { rows: referenceRows(), writer: from }) : undefined
      if (resolved) payload = normalizeEnvelope({ body, summary, data: resolved.value })
      payload = projectEnvelope(payload, rule.requestSelectors)
      validateEnvelope(payload, rule.requestSchema, 'request')
      traceResolvedRefs(from, rule.id, 'request', resolved)
    } else {
      const configuredTargets = new Set((sender.communication.handoffs ?? []).map(item => item.to))
      const bypassed = recipients.find(recipient => configuredTargets.has(recipient.id))
      if (bypassed) throw teamError('RP_TEAM_HANDOFF_REQUIRED', `Use handoffId for the configured message to ${bypassed.id}`)
    }

    const messageId = randomUUID()
    const createdAt = now().toISOString()
    const delivered = []
    for (const recipient of recipients) {
      const message = {
        id: messageId, sequence: ++sequence, type: 'message', from, to: recipient.id,
        body: payload.summary ?? '', summary: payload.summary ?? '',
        ...(payload.data === undefined ? {} : { data: structuredClone(payload.data) }),
        ...(handoffId ? { handoffId } : {}), ...(topic === undefined ? {} : { topic: String(topic) }), createdAt
      }
      mailbox.push(message)
      delivered.push(message)
      onTrace({ type: 'message.sent', agentId: from, data: {
        id: message.id, sequence: message.sequence, from, to: recipient.id,
        body: message.body, ...(handoffId ? { handoffId } : {})
      } })
    }
    await onChange()
    for (const message of delivered) await onMessage(structuredClone(message))
    return { id: messageId, recipients: recipients.map(agent => agent.id) }
  }

  async function request(input) {
    const prepared = prepareRequest(input)
    if (prepared.rule?.redo) return requestWithRedo(input, prepared)
    return requestOnce(input, prepared)
  }

  async function requestOnce(input, prepared = prepareRequest(input), candidateRef) {
    if (prepared.rule?.group) {
      const rules = requireAgent(prepared.from).communication.handoffs.filter(rule => rule.group === prepared.rule.group)
      const anchor = rules.find(rule => rule.autoPublish) ?? rules[0]
      const lanes = rules.map(rule => rule.id === prepared.rule.id ? prepared : prepareRequest({
        ...input, to: rule.to, handoffId: rule.id, presentation: rule === anchor ? input.presentation : undefined
      }, candidateRef))
      const { review } = await dispatchBatch(prepared.from, lanes, {
        anchor: anchor.id, legacyDraft: extensions.handoffs.isLegacyDraftGroup(anchor),
        quoteText: lanes.find(lane => typeof lane.quoteText === 'string')?.quoteText
      })
      return review
    }
    if (prepared.rule?.mode !== 'await') return dispatchRequest(prepared)
    return withWaitTargets(prepared.from, new Set([prepared.to]), () => dispatchRequest(prepared))
  }

  function holdRedoSubmission(requestId, commit) {
    if (cancellation) throw cancellation
    if (commit) heldSubmissions.set(requestId, commit)
    else heldSubmissions.delete(requestId)
  }

  async function requestWithRedo(input, initial) {
    const { redo: policy } = initial.rule
    const reviewRule = policy.review && requireAgent(initial.from).communication.handoffs.find(rule => rule.id === policy.review)
    let candidate
    const releaseCandidate = () => {
      if (!candidate) return
      heldSubmissions.delete(candidate.requestId)
      if (candidate.redoApproved === false) citationBindings.delete(candidate.requestId)
    }
    async function stopOnFailure(row, error) {
      if (row?.status === 'failed' && row.onFailure === 'stop') {
        await onFailure({ request: structuredClone(row), error })
      }
    }
    try {
      const outcome = await executeHandoffRedo({
        policy, data: input.data,
        attempt: async data => {
          releaseCandidate()
          const prepared = data === input.data ? initial : prepareRequest({ ...input, data })
          let requestId
          try {
            const result = await requestOnce(input, {
              ...prepared, redoAttempt: true, holdResult: Boolean(reviewRule), captureRequest: id => { requestId = id }
            })
            candidate = requests.get(requestId)
            return { ref: candidate.ref, result, requestId }
          } catch (error) {
            const row = requestId && requests.get(requestId)
            const targetFailed = row?.status === 'failed' && row.targetExecutionId &&
              (row.targetActivationComplete || row.error?.code === 'RP_TEAM_HANDOFF_TIMEOUT')
            if (!targetFailed || error?.code === 'RP_TEAM_CANCELLED') {
              await stopOnFailure(row, error)
              throw error
            }
            return { ref: row.ref, requestId, failed: true, error }
          } finally {
            deferredStop.delete(requestId)
          }
        },
        review: reviewRule ? data => {
          const reviewInput = { from: initial.from, to: reviewRule.to, handoffId: reviewRule.id, data,
            summary: input.summary, body: input.body, topic: input.topic,
            depth: initial.depth, executionId: initial.executionId, reason: initial.reason }
          return requestOnce(reviewInput, prepareRequest(reviewInput, candidate.ref), candidate.ref)
        } : undefined
      })
      if (outcome.status === 'target-failed') {
        await stopOnFailure(requests.get(outcome.attempt.requestId), outcome.error)
        throw outcome.error
      }
      if (outcome.status === 'review-failed') {
        if (outcome.error) throw outcome.error
        throw teamError('RP_TEAM_HANDOFF_REDO_REVIEW_FAILED', 'The handoff review did not complete')
      }
      if (outcome.status === 'review-rejected') {
        throw teamError('RP_TEAM_HANDOFF_REDO_REJECTED', 'The handoff result did not pass review')
      }
      if (cancellation) throw cancellation
      if (candidate.redoApproved === false) {
        const notify = heldSubmissions.get(candidate.requestId)?.()
        requests.update(candidate.requestId, row => { row.redoApproved = true })
        await deliverResultMessage(candidate, { status: 'completed', ...candidate.result })
        await notify?.()
        await onChange()
      }
      return outcome.attempt.result
    } finally {
      releaseCandidate()
    }
  }

  async function requestMany({ from, requests: inputs, depth = 0, executionId, draftReview = false }) {
    if (!Array.isArray(inputs) || inputs.length < 2) {
      throw teamError('RP_TEAM_HANDOFF_BATCH_INVALID', 'A handoff batch needs at least two independent await requests')
    }
    const prepared = inputs.map(input => {
      if (!input || typeof input !== 'object' || Array.isArray(input)) {
        throw teamError('RP_TEAM_HANDOFF_BATCH_INVALID', 'Each handoff batch entry must be a request object')
      }
      const entry = prepareRequest({ ...input, from, depth, executionId })
      if (entry.rule?.redo) throw teamError('RP_TEAM_HANDOFF_BATCH_INVALID', 'Request a handoff with a redo policy using rp_team_request')
      if (entry.rule?.group) throw teamError('RP_TEAM_HANDOFF_BATCH_INVALID', 'Request a verdict group with rp_team_request using any member rule')
      if (entry.rule?.mode !== 'await' || entry.rule.parallel !== true) {
        throw teamError('RP_TEAM_HANDOFF_BATCH_INVALID', `Handoff ${entry.handoffId ?? entry.to} is not configured for parallel await`)
      }
      return entry
    })
    let review
    if (draftReview) {
      const [primary, peer] = extensions.handoffs.parallelDraftReviewLanes(requireAgent(from), config) ?? []
      if (!primary || prepared.length !== 2 || prepared[0].rule.id !== primary.id || prepared[1].rule.id !== peer.id ||
        prepared[0].worldReviewRequestId !== prepared[1].worldReviewRequestId ||
        stableJson(prepared[0].projected.data) !== stableJson(prepared[1].projected.data)) {
        throw teamError('RP_TEAM_HANDOFF_BATCH_INVALID', extensions.handoffs.batchErrorText(config, 'draftLaneMismatch'))
      }
      review = { anchor: primary.id, legacyDraft: true, quoteText: prepared[0].projected.data.draft }
    }
    return dispatchBatch(from, prepared, review)
  }

  async function dispatchBatch(from, prepared, review) {
    const targetIds = prepared.map(entry => entry.to)
    const targets = new Set(targetIds)
    if (targets.size !== targetIds.length
      || targetIds.some(target => targetIds.some(peer => target !== peer && createsWaitCycle(peer, target)))) {
      throw teamError('RP_TEAM_HANDOFF_BATCH_INVALID', 'A handoff batch requires distinct targets that do not depend on each other')
    }
    const people = prepared.filter(entry => entry.materialPack).flatMap(entry => entry.projected.data.group)
    if (new Set(people).size !== people.length) {
      throw teamError('RP_TEAM_HANDOFF_BATCH_INVALID', extensions.handoffs.batchErrorText(config, 'materialGroupsOverlap'))
    }
    const batchId = review ? randomUUID() : undefined

    return withWaitTargets(from, targets, async () => {
      const requestId = batchId ?? randomUUID()
      const resumed = []
      const promise = Promise.all(prepared.map(async entry => {
        try {
          const result = await dispatchRequest(entry, resumed, batchId, review?.legacyDraft)
          return { handoffId: entry.rule.id, status: 'completed', ...result }
        } catch (error) {
          return { handoffId: entry.rule.id, status: 'failed', error: requesterFacingError(error, entry) }
        } finally {
          targets.delete(entry.to)
        }
      }))
      const results = await onAwait({ from, requestId, promise })
      for (const event of resumed) onTrace(event)
      if (!batchId) return { results }
      const lanes = prepared.map(({ rule }, index) => run.handoffRequests.find(row =>
        (row.verdictGroupBatchId ?? row.draftReviewBatchId) === batchId && row.handoffId === rule.id) ??
        { handoffId: rule.id, status: results[index].status })
      const primary = lanes.find(lane => lane.handoffId === review.anchor)
      const merged = {
        ...mergeVerdicts(lanes.map(row => row.status === 'completed' ? row.result?.data : undefined), {
          quoteText: review.quoteText, requireQuote: review.legacyDraft, expectedCount: prepared.length
        }),
        lanes: lanes.map(({ requestId, ref, handoffId, status }) => ({ requestId, ref, handoffId, status }))
      }
      if (primary.requestId) requests.update(primary.requestId, row => {
        row[review.legacyDraft ? 'mergedDraftReview' : 'mergedVerdictGroup'] = merged
      })
      onTrace({ type: review.legacyDraft ? 'publication.draft_review_merged' : 'handoff.verdict_group_merged', agentId: from, data: {
        requestId: primary.requestId, batchId, lanes: merged.lanes, pass: merged.verdict.pass, issues: merged.verdict.issues.length
      } })
      return { results, review: { ref: primary.ref, data: merged.verdict, incomplete: merged.incomplete } }
    })
  }

  async function withWaitTargets(from, targets, runWait) {
    if (awaitingByAgent.has(from)) {
      throw teamError('RP_TEAM_HANDOFF_EXECUTION_INACTIVE', `Agent ${from} is already waiting for a handoff`)
    }
    awaitingByAgent.set(from, targets)
    try {
      return await runWait()
    } finally {
      if (awaitingByAgent.get(from) === targets) awaitingByAgent.delete(from)
    }
  }

  function prepareRequest({ from, to, body = '', summary, data, handoffId, topic, depth = 0, reason = 'agent request', executionId, presentation }, candidateRef, preview = false) {
    const sender = requireAgent(from)
    const recipient = requireAgent(to)
    const status = requestStatus(sender, recipient)
    if (status === 'acl' || status === 'trigger') {
      throw teamError('RP_TEAM_REQUEST_NOT_ALLOWED', `Activation request from ${from} to ${to} is not authorized`)
    }
    if (status === 'not-requestable') {
      throw teamError('RP_TEAM_AGENT_NOT_REQUESTABLE', `Agent ${to} does not accept requested activations`)
    }
    if (!Number.isInteger(depth) || depth < 0 || depth + 1 > maxDepth) {
      throw teamError('RP_TEAM_ACTIVATION_DEPTH', `Agent activation depth cannot exceed ${maxDepth}`)
    }

    const rule = handoffId === undefined ? undefined : handoffFor(sender, handoffId, recipient)
    if (handoffId === undefined && sender.communication.handoffs?.some(item => item.to === recipient.id)) {
      throw teamError('RP_TEAM_HANDOFF_REQUIRED', `Use handoffId for the configured request to ${recipient.id}`)
    }
    if (rule?.mode === 'notify') {
      throw teamError('RP_TEAM_HANDOFF_MESSAGE_REQUIRED', `Use rp_team_send for notify handoff ${rule.id}; it does not schedule an activation`)
    }
    if (rule && !canSend(recipient, sender)) {
      throw teamError('RP_TEAM_MESSAGE_NOT_ALLOWED', `Handoff result from ${to} to ${from} is not authorized`)
    }
    if (rule && ['await', 'resume'].includes(rule.mode)) {
      if (from === to) throw teamError('RP_TEAM_HANDOFF_CYCLE', 'An agent cannot wait for or resume itself')
      if (createsWaitCycle(from, to)) throw teamError('RP_TEAM_HANDOFF_CYCLE', `Handoff ${from} -> ${to} would create a wait or dependency cycle`)
    }

    // Expand handoff references first, so selectors and the request schema see the exact forwarded originals.
    const resolved = rule?.references ? resolveHandoffRefs(data, { rows: referenceRows(candidateRef), writer: from }) : undefined
    const { writerPresentationMode, world, worldReviewRequestId } = extensions.handoffs.reviewReference({
      rule, sender, recipient, resolved, run, executionId
    })
    let preparedData = resolved ? resolved.value : data
    const simulation = extensions.handoffs.handoffMode(rule, 'simulation')
    const materialPack = extensions.handoffs.handoffMode(rule, 'materialPack')
    const legacyCitationPolicy = simulation && materialPack ? rule?.citations : undefined
    if (materialPack) {
      if (preview) throw teamError('RP_TEAM_PREVIEW_HANDOFF_UNRESOLVED', 'This handoff needs a material pack created during an active run.')
      preparedData = onMaterialPack({ from, to, executionId, data: preparedData, citations: legacyCitationPolicy })
    }
    // Host-owned request fields and guards apply before selectors and the request schema.
    if (rule && onPrepareRequest && !preview) preparedData = onPrepareRequest({ from, to, rule, data: preparedData }) ?? preparedData
    const compactReview = extensions.handoffs.reviewTransport(rule)
    const scopedReview = extensions.handoffs.scopedReviewTransport(rule)
    const quoteText = verdictQuoteText(rule?.verdict, preparedData)
    if (compactReview) {
      preparedData = extensions.handoffs.prepareReviewData(compactReview, preparedData, run.currentInput, config,
        { references: resolved?.refs, rows: referenceRows(candidateRef), from, executionId })
    } else if (rule?.verdict) {
      preparedData = applyCitationPrecheck(rule, sender, preparedData, resolved, executionId, candidateRef)
    }
    const payload = normalizeEnvelope({ body, summary, data: preparedData })
    const projected = rule ? projectEnvelope(payload, rule.requestSelectors) : payload
    if (rule) validateEnvelope(extensions.handoffs.migratedDraftProjection(rule) ? payload : projected, rule.requestSchema, 'request')
    const writerPresentation = extensions.handoffs.writerPresentationForReview({
      config, writerPresentationMode, rule, projected, onWriterPresentation, sender, world, presentation
    })
    const presentationBinding = onPresentationRequest?.({ sender, recipient, rule, draft: projected.data?.draft, proof: presentation })
    const citations = !legacyCitationPolicy && rule?.citations && { options: rule.citations, catalog: buildCitationCatalog(rule.citations, projected.data) }
    return { from: sender.id, to: recipient.id, handoffId, topic, depth, reason, executionId, rule, resolved, projected,
      worldReviewRequestId, writerPresentation, materialPack, simulation, quoteText, compactReview, scopedReview, citations, presentationBinding }
  }

  function applyCitationPrecheck(rule, sender, data, resolved, executionId, candidateRef) {
    if (data !== undefined && (data === null || typeof data !== 'object' || Array.isArray(data))) return data
    const citationHandoffs = new Set(sender.communication.handoffs.filter(handoff => handoff.citations).map(handoff => handoff.id))
    if (!citationHandoffs.size) return data
    const mentions = new Map()
    const references = resolved?.refs ?? []
    if (references.length) {
      const records = referenceRows(candidateRef)
      const visibleData = rule.requestSelectors === undefined ? data : projectEnvelope({ data }, rule.requestSelectors).data
      for (const reference of references) {
        const row = records.find(item => item.ref === reference.ref && item.from === sender.id)
        if (!row || !citationHandoffs.has(row.handoffId)) continue
        const value = readPath(visibleData, parsePointer(reference.at === '/' ? '' : reference.at) ?? [])
        const sourceRemains = reference.at !== '/precheck' && !reference.at.startsWith('/precheck/')
        const wholeResult = sourceRemains && reference.side === 'result' && reference.pointer === undefined && value !== MISSING &&
          stableJson(value) === stableJson(row.result?.data)
        if (wholeResult || !mentions.has(row)) mentions.set(row, wholeResult)
      }
    }
    const authored = valueSchemaAtPath(rule.requestSchema, ['data', 'precheck']) !== undefined ||
      rule.requestSelectors?.some(path => path === '/data/precheck' || path.startsWith('/data/precheck/'))
    if (!mentions.size && !authored) return data
    const findings = []
    let checked = 0
    for (const [row, wholeResult] of mentions) {
      const binding = citationBindings.get(row.requestId)
      if (!wholeResult || row.status !== 'completed' || row.sourceExecutionId !== String(executionId ?? '') ||
          !binding || !Object.hasOwn(binding, 'acceptedData')) continue
      findings.push(...evaluateCitations(binding.acceptedData, binding.options, binding.catalog).findings)
      checked++
    }
    return { ...data, precheck: { status: checked > 0 && checked === mentions.size ? 'checked' : 'unresolved', findings } }
  }

  async function dispatchRequest({ from, to, handoffId, topic, depth, reason, executionId, rule, resolved, projected,
    worldReviewRequestId, writerPresentation, materialPack, simulation, quoteText, compactReview, scopedReview, citations, presentationBinding,
    redoAttempt = false, holdResult = false, captureRequest }, batchResumeEvents, groupBatchId, legacyDraft = false) {
    if (rule) traceResolvedRefs(from, rule.id, 'request', resolved)
    const reusable = rule && !redoAttempt && !simulation && !scopedReview && !rule.verdict && !citations && ['await', 'resume'].includes(rule.mode)
      ? reusableRequests.find(previous => previous.status === 'completed' && previous.redoApproved !== false
        && previous.mode === rule.mode && previous.handoffId === rule.id
        && previous.from === from && previous.to === to && previous.topic === topic && previous.targetExecutionId
        && previous.result && stableJson(previous.request) === stableJson(projected)
        && Boolean(previous.terminal) === Boolean(rule.terminal)
        && stableJson(previous.responseSchema ?? null) === stableJson(rule.responseSchema ?? null)
        && stableJson(previous.responseSelectors ?? null) === stableJson(rule.responseSelectors ?? null))
      : undefined
    const requestId = randomUUID()
    captureRequest?.(requestId)
    if (redoAttempt) deferredStop.add(requestId)
    const createdAt = now().toISOString()
    const message = {
      id: requestId, requestId, sequence: ++sequence, type: 'request', from, to,
      body: projected.summary ?? '', summary: projected.summary ?? '',
      ...(projected.data === undefined ? {} : { data: structuredClone(projected.data) }),
      depth: depth + 1, createdAt,
      ...(handoffId ? { handoffId } : {}), ...(rule ? { mode: rule.mode } : {}),
      ...(topic === undefined ? {} : { topic: String(topic) })
    }
    mailbox.push(message)
    if (rule) {
      if (quoteText !== undefined) verdictTexts.set(requestId, quoteText)
      if (citations) citationBindings.set(requestId, citations)
      if (presentationBinding) presentationBindings.set(requestId, presentationBinding)
      requests.create({
        requestId, ref: nextHandoffRef(run.handoffRequests, { from, handoffId: rule.id }),
        handoffId: rule.id, mode: rule.mode, from, to, sourceExecutionId: String(executionId ?? ''),
        ...(rule.references ? { references: true } : {}),
        ...(rule.terminal ? { terminal: true } : {}),
        ...(simulation ? { simulation: true } : {}),
        ...(materialPack ? { materialPack: true } : {}),
        ...(compactReview ? { compactReview } : {}),
        ...(scopedReview ? { scopedReview: true } : {}),
        ...(rule.verdict ? { verdict: rule.verdict } : {}),
        ...(rule.group ? { group: rule.group } : {}),
        ...(holdResult ? { redoApproved: false } : {}),
        ...(groupBatchId ? { [legacyDraft ? 'draftReviewBatchId' : 'verdictGroupBatchId']: groupBatchId } : {}),
        ...(worldReviewRequestId ? { worldReviewRequestId } : {}),
        ...(writerPresentation === undefined ? {} : { writerPresentation: structuredClone(writerPresentation) }),
        request: structuredClone(projected), responseSelectors: rule.responseSelectors,
        responseSchema: rule.responseSchema, onFailure: rule.onFailure, timeoutMs: rule.timeoutMs,
        depth: depth + 1, ...(topic === undefined ? {} : { topic: String(topic) }), ...(reusable ? { reusedFromRunId: reusable.sourceRunId,
          reusedFromRequestId: reusable.requestId } : {})
      })
      if (rule.mode === 'await') {
        const waiter = deferred()
        void waiter.promise.catch(() => {})
        waiters.set(requestId, waiter)
      }
      if (!reusable && !simulation) startRequestTimer(requests.get(requestId))
    }

    onTrace({ type: rule ? 'handoff.request_queued' : 'message.requested', agentId: from, data: {
      id: message.id, requestId, sequence: message.sequence, from, to, body: message.body, depth: message.depth,
      ...(handoffId ? { handoffId } : {}), ...(rule ? { mode: rule.mode, sourceExecutionId: executionId } : {})
    } })
    await onChange()
    let activation
    try {
      const queued = rule && requests.get(requestId)
      if (isTerminal(queued?.status)) {
        throw teamError(queued.error.code, queued.error.message)
      }
      if (reusable) {
        validateEnvelope(reusable.result, rule.responseSchema, 'response')
        if (rule.mode === 'resume') {
          // The scheduler takes the requester's depth and adds the hop itself; message.depth is already the target depth.
          activation = await onRequest({
            from, to, depth, reason, messageId: message.id, message: structuredClone(message), reuseTarget: true,
            requestId, handoffId: rule.id, mode: rule.mode,
            fromExecutionId: String(executionId ?? ''), reserveResume: true
          })
        } else activation = { reused: true, targetExecutionId: reusable.targetExecutionId }
        requests.update(requestId, row => {
          row.activation = structuredClone(activation)
          row.targetExecutionId = String(reusable.targetExecutionId)
          row.targetActivationStatus = 'reused'
          if (reusable.publicationReview) row.publicationReview = structuredClone(reusable.publicationReview)
          row.status = 'running'
        })
        requests.complete(requestId, { targetExecutionId: reusable.targetExecutionId, result: reusable.result })
        clearRequestTimer(requestId)
        await deliverResultMessage(requests.get(requestId), { status: 'completed', ...structuredClone(reusable.result) })
        waiters.get(requestId)?.resolve(withRef(requests.get(requestId), reusable.result, referenceWriters))
        onTrace({ type: 'handoff.target_reused', agentId: from, data: {
          requestId, handoffId: rule.id, reusedFromRunId: reusable.sourceRunId,
          reusedFromRequestId: reusable.requestId, targetExecutionId: reusable.targetExecutionId
        } })
      } else {
        activation = await onRequest({
          from, to, depth, reason, messageId: message.id, message: structuredClone(message),
          ...(rule ? { requestId, handoffId: rule.id, mode: rule.mode, fromExecutionId: String(executionId ?? ''), reserveResume: rule.mode === 'resume' } : {})
        })
        if (rule) requests.update(requestId, row => { row.activation = structuredClone(activation) })
      }
      await onChange()
    } catch (error) {
      if (rule) await failRequest(requestId, error, { targetComplete: true })
      waiters.delete(requestId)
      throw batchResumeEvents ? handoffFailure(requests.get(requestId), error) : error
    }

    if (!rule || rule.mode !== 'await') return { id: requestId, activation, ...(rule ? { handoffId: rule.id, mode: rule.mode } : {}) }
    const resultPromise = waiters.get(requestId).promise
    onTrace({ type: 'handoff.waiting', agentId: from, data: { requestId, handoffId: rule.id, from, to, sourceExecutionId: executionId, targetActivation: activation } })
    await onChange()
    try {
      const result = batchResumeEvents ? await resultPromise : await onAwait({ from, requestId, promise: resultPromise })
      const resumed = { type: 'handoff.resumed', agentId: from, data: {
        requestId, handoffId: rule.id, sourceExecutionId: executionId, targetExecutionId: requests.get(requestId)?.targetExecutionId
      } }
      if (batchResumeEvents) batchResumeEvents.push(resumed)
      else onTrace(resumed)
      return result
    } catch (error) {
      if (!isTerminal(requests.get(requestId)?.status)) await failRequest(requestId, error)
      throw handoffFailure(requests.get(requestId), error)
    } finally {
      waiters.delete(requestId)
    }
  }

  async function bindTargetExecution(requestId, executionId) {
    const row = requests.get(requestId)
    if (!row || isTerminal(row.status)) return false
    const bound = requests.bindTarget(requestId, String(executionId))
    if (bound && row.simulation && !timers.has(row.requestId)) startRequestTimer(row)
    await onChange()
    return bound
  }

  function bindWorldReviewFile(worldRequestId, fileRequestId, worldExecutionId) {
    const world = requests.get(worldRequestId)
    const file = requests.get(fileRequestId)
    if (!extensions.handoffs.matchesWorldReviewFile(config, world, file, worldExecutionId)) return
    requests.update(worldRequestId, row => { row.worldReviewFileRequestId = fileRequestId })
  }

  // Check a target's submission against its incoming handoff contract when it is made, so the target can fix it
  // in the same activation. completeTarget still validates the final result after the activation ends.
  function checkTargetResult({ requestId, agentId, result, validateNotify = false }) {
    const row = requests.get(requestId)
    if (!row || isTerminal(row.status) || (row.mode === 'notify' && !validateNotify) || (!row.responseSchema && !row.verdict) || row.to !== agentId) return false
    projectHandoffResult(row, result)
    return true
  }

  function validateRequestVerdict(row, value) {
    if (row.verdict) validateVerdict(value, {
      quoteText: verdictTexts.get(row.requestId) ?? verdictQuoteText(row.verdict, row.request.data),
      requireQuote: row.verdict.quoteFrom !== undefined,
      messages: extensions.handoffs.legacyReviewMessages(config, row)
    })
  }

  function projectHandoffResult(row, result) {
    const answer = normalizeEnvelope(result)
    validateRequestVerdict(row, answer.data)
    const presentation = presentationBindings.get(row.requestId)
    if (presentation?.kind === 'review' && Object.hasOwn(answer.data ?? {}, 'presentation')) {
      validatePresentationProof(presentation.candidates, presentation.draft, answer.data.presentation)
    }
    const projected = projectEnvelope(answer, row.responseSelectors)
    // A grouped reply must retain the verdict fields used by the group merger.
    if (row.group && row.responseSelectors !== undefined) validateRequestVerdict(row, projected.data)
    validateEnvelope(projected, row.responseSchema, 'response')
    if (presentation?.kind === 'review' && Object.hasOwn(projected.data ?? {}, 'presentation')) {
      validatePresentationProof(presentation.candidates, presentation.draft, projected.data.presentation)
    }
    return projected
  }

  function sealTargetResult(requestId) {
    // The response was accepted before the deadline. The native turn/end still decides delivery.
    clearRequestTimer(requestId)
  }

  async function completeTarget({ requestId, targetExecutionId, result }) {
    const row = requests.get(requestId)
    if (!row || isTerminal(row.status)) return false
    if (row.mode === 'notify') {
      if (requests.complete(requestId, { targetExecutionId, result: {} })) {
        clearRequestTimer(requestId)
        await onChange()
        return true
      }
      return false
    }
    const projected = projectHandoffResult(row, result)
    if ((row.responseSchema || row.verdict) && result?.typed !== true) {
      throw teamError('RP_TEAM_HANDOFF_RESULT_REQUIRED', `Handoff ${row.handoffId} requires rp_team_submit_internal with typed data`)
    }
    if (requests.complete(requestId, { targetExecutionId, result: projected, publicationReview: result?.publicationReview })) {
      verdictTexts.delete(requestId)
      clearRequestTimer(requestId)
      if (row.redoApproved !== false) await deliverResultMessage(row, { status: 'completed', ...projected })
      waiters.get(requestId)?.resolve(withRef(row, projected, referenceWriters))
      await onChange()
      return true
    }
    return false
  }

  async function failTarget({ requestId, targetExecutionId, error, targetComplete = true }) {
    return await failRequest(requestId, error ?? teamError('RP_TEAM_HANDOFF_FAILED', 'Requested target failed'), {
      targetExecutionId, targetComplete
    })
  }

  async function activationFinished({ agentId, executionId, status, error, requestId }) {
    const completedRows = requests.finishSource(executionId, status, error)
    if (requestId) requests.finishTarget(requestId, executionId, status)
    for (const row of completedRows) await maybeQueueResume(row)
    if (requestId) await maybeQueueResume(requests.get(requestId))
    await onChange()
  }

  async function maybeQueueResume(row) {
    if (!row || row.mode !== 'resume' || row.resumeQueued || !row.sourceActivationComplete) return false
    if (row.sourceActivationStatus !== 'complete') {
      requests.update(row.requestId, current => { current.resumeQueued = true })
      await onResume({
        requestId: row.requestId, from: row.from, to: row.to, sourceExecutionId: row.sourceExecutionId,
        targetExecutionId: row.targetExecutionId, depth: row.depth, succeeded: false, releaseOnly: true
      })
      return false
    }
    if (!row.targetActivationComplete) return false
    if (row.status !== 'completed' && row.onFailure === 'stop') return false
    requests.update(row.requestId, current => { current.resumeQueued = true })
    await onResume({
      requestId: row.requestId, from: row.from, to: row.to, sourceExecutionId: row.sourceExecutionId,
      targetExecutionId: row.targetExecutionId, depth: row.depth, succeeded: row.status === 'completed'
    })
    onTrace({ type: 'handoff.resume_queued', agentId: row.from, data: {
      requestId: row.requestId, handoffId: row.handoffId, sourceExecutionId: row.sourceExecutionId,
      targetExecutionId: row.targetExecutionId, succeeded: row.status === 'completed'
    } })
    await onChange()
    return true
  }

  async function failRequest(requestId, error, { targetExecutionId, targetComplete = false, cancelled = false } = {}) {
    const row = requests.get(requestId)
    if (!row || isTerminal(row.status)) return false
    const targetWasNotStarted = !row.targetExecutionId
    const stopFailure = row.onFailure === 'stop' && !cancelled && !deferredStop.has(requestId)
    const changed = requests.fail(requestId, error, { targetExecutionId, targetComplete, cancelled })
    if (!changed) return false
    heldSubmissions.delete(requestId)
    citationBindings.delete(requestId)
    verdictTexts.delete(requestId)
    clearRequestTimer(requestId)
    // Requesters get a cleaned message; the request row and the trace keep the full upstream text.
    const errorValue = requesterFacingError(requests.get(requestId).error, row)
    if (row.mode !== 'notify') await deliverResultMessage(row, { status: cancelled ? 'cancelled' : 'failed', error: errorValue })
    waiters.get(requestId)?.reject(handoffFailure(row, error))
    if (!cancelled && (targetWasNotStarted || error?.code === 'RP_TEAM_HANDOFF_TIMEOUT')) {
      const removed = await onCancelTarget({ requestId, request: structuredClone(row), error })
      if (targetWasNotStarted && removed) requests.update(requestId, current => { current.targetActivationComplete = true })
    }
    await onChange()
    if (row.mode === 'resume') {
      if (cancelled) {
        requests.update(requestId, current => { current.resumeQueued = true })
        await onResume({ requestId, from: row.from, to: row.to, releaseOnly: true, succeeded: false })
      } else await maybeQueueResume(requests.get(requestId))
    }
    if (stopFailure) await onFailure({ request: structuredClone(row), error: handoffFailure(row, error) })
    return true
  }

  async function cancelAll(reason = 'Run cancelled') {
    const error = teamError('RP_TEAM_CANCELLED', String(reason?.message ?? reason))
    cancellation = error
    heldSubmissions.clear()
    citationBindings.clear()
    for (const row of requests.pending()) await failRequest(row.requestId, error, { cancelled: true, targetComplete: true })
    for (const requestId of [...timers.keys()]) clearRequestTimer(requestId)
    awaitingByAgent.clear()
    await onChange()
  }

  async function deliverResultMessage(row, result) {
    const message = {
      id: `${row.requestId}:result`, requestId: row.requestId, sequence: ++sequence,
      type: 'handoff_result', from: row.to, to: row.from, handoffId: row.handoffId,
      ...(row.ref && referenceWriters.has(row.from) ? { ref: row.ref } : {}),
      status: result.status, body: result.summary ?? result.error?.message ?? '',
      summary: result.summary ?? '',
      ...(result.data === undefined ? {} : { data: structuredClone(result.data) }),
      ...(result.error ? { error: structuredClone(result.error) } : {}),
      ...(row.topic === undefined ? {} : { topic: String(row.topic) }), createdAt: now().toISOString()
    }
    mailbox.push(message)
    onTrace({ type: result.status === 'completed' ? 'handoff.result_delivered' : 'handoff.error_delivered',
      agentId: row.to, data: { requestId: row.requestId, handoffId: row.handoffId, from: row.to, to: row.from, status: result.status } })
    await onMessage(structuredClone(message))
  }

  function referenceRows(candidateRef) {
    return run.handoffRequests.filter(row => row.redoApproved !== false || row.ref === candidateRef)
  }

  /** Expand handoff references in data `writer` sends or submits; `trace()` records which ones were used. */
  function resolveRefs({ writer, data, handoffId, direction = 'response' }) {
    const resolved = resolveHandoffRefs(data, { rows: referenceRows(), writer })
    return { data: resolved.value, refs: resolved.refs, trace: () => traceResolvedRefs(writer, handoffId, direction, resolved) }
  }

  /**
   * Expand references in an answer to an incoming handoff, when that handoff allows them. The answering member
   * forwards what it received from its own requests, so the requester gets the exact originals.
   */
  function resolveAnswerRefs({ requestId, agentId, data }) {
    const row = requests.get(requestId)
    if (!row?.references || row.to !== agentId || data === undefined) return { data, refs: [], trace() {} }
    return resolveRefs({ writer: agentId, data, handoffId: row.handoffId, direction: 'response' })
  }

  function resolveApprovedBody({ writer, bodyRef }) {
    if (!isHandoffRef(bodyRef) || bodyRef.side !== 'request' || bodyRef.pointer !== '/draft') {
      throw teamError('RP_TEAM_HANDOFF_REF_INVALID', 'Publication bodyRef must reference /draft of an approved handoff request with side: "request"')
    }
    const row = run.handoffRequests.find(item => item.from === writer && item.ref === bodyRef.$ref)
    const [primary] = extensions.handoffs.parallelDraftReviewLanes(requireAgent(writer), config) ?? []
    const groupVerdict = mergedGroupVerdict(row)
    const approved = row?.group || primary ? groupVerdict?.incomplete === false && groupVerdict.verdict.pass === true
      : !extensions.handoffs.isPresentationReview(config, row) && row?.result?.data?.pass === true
    if (!row?.terminal || !row.references || row.status !== 'completed' || row.redoApproved === false || !approved) {
      throw teamError('RP_TEAM_HANDOFF_REF_INVALID', 'Publication bodyRef needs your completed terminal handoff with references enabled and data.pass equal to true')
    }
    const resolved = resolveRefs({ writer, data: bodyRef, handoffId: row.handoffId, direction: 'publication' })
    if (typeof resolved.data !== 'string' || !resolved.data.trim()) {
      throw teamError('RP_TEAM_EMPTY_PUBLICATION', 'Publication bodyRef must resolve to non-empty text')
    }
    return resolved
  }

  function traceResolvedRefs(agentId, handoffId, direction, resolved) {
    if (!resolved?.refs.length) return
    onTrace({ type: 'handoff.refs_resolved', agentId, data: { handoffId, direction, refs: structuredClone(resolved.refs) } })
  }

  function clearRequestTimer(requestId) {
    const timer = timers.get(requestId)
    if (timer !== undefined) clearTimer(timer)
    timers.delete(requestId)
  }

  function startRequestTimer(row) {
    const timer = setTimer(() => {
      void failRequest(row.requestId, teamError('RP_TEAM_HANDOFF_TIMEOUT', `Handoff ${row.handoffId} timed out after ${row.timeoutMs} ms`), { targetComplete: false })
    }, row.timeoutMs)
    timer?.unref?.()
    timers.set(row.requestId, timer)
  }

  function messagesFor(agentId, senderIds) {
    const receiver = requireAgent(agentId)
    const selected = senderIds === undefined ? receiver.communication.receiveFrom : senderIds
    const senders = new Set(selected)
    return mailbox.filter(message => {
      if (message.to !== agentId) return false
      if (message.type === 'request') {
        return (senderIds === undefined || allows(senders, message.from)) && receiver.triggers.some(trigger => trigger.type === 'requested_by_agent'
          && (!trigger.from?.length || allows(trigger.from, message.from)))
      }
      return allows(senders, message.from) && allows(receiver.communication.receiveFrom, message.from)
    }).map(message => structuredClone(message))
  }

  function allMessages() { return structuredClone(mailbox) }

  function targetsFor(agentId) {
    const sender = requireAgent(agentId)
    const handoffs = (sender.communication.handoffs ?? []).map(rule => structuredClone(rule))
    const incomingHandoffs = config.agents.flatMap(agent => (agent.communication.handoffs ?? [])
      .filter(rule => rule.to === agentId)
      .map(rule => ({ from: agent.id, ...structuredClone(rule) })))
    return {
      sendTo: config.agents.filter(agent => canSend(sender, agent)).map(agent => agent.id),
      requestTo: config.agents.filter(agent => requestStatus(sender, agent) === 'allowed').map(agent => agent.id),
      ...(handoffs.length ? { handoffs } : {}),
      ...(incomingHandoffs.length ? { incomingHandoffs } : {})
    }
  }

  function canSend(sender, recipient) {
    return recipient.id !== sender.id && allows(sender.communication.sendTo, recipient.id)
      && allows(recipient.communication.receiveFrom, sender.id)
  }

  function requestStatus(sender, recipient) {
    if (!allows(sender.communication.requestTo, recipient.id) || !allows(recipient.communication.requestFrom, sender.id)) return 'acl'
    const triggers = recipient.triggers.filter(item => item.type === 'requested_by_agent')
    if (!triggers.length) return 'not-requestable'
    if (!triggers.some(trigger => !trigger.from?.length || allows(trigger.from, sender.id))) return 'trigger'
    return 'allowed'
  }

  function handoffFor(sender, id, recipient) {
    const rule = (sender.communication.handoffs ?? []).find(item => item.id === String(id))
    if (!rule) throw teamError('RP_TEAM_HANDOFF_NOT_FOUND', `Agent ${sender.id} has no handoff ${id}`)
    if (rule.to !== recipient.id) throw teamError('RP_TEAM_HANDOFF_TARGET_MISMATCH', `Handoff ${id} is configured for ${rule.to}, not ${recipient.id}`)
    return rule
  }

  function createsWaitCycle(from, to) {
    const visited = new Set()
    const reachesSource = agentId => {
      if (agentId === from) return true
      if (visited.has(agentId)) return false
      visited.add(agentId)
      const agent = agents.get(agentId)
      if (!agent) return false
      for (const dependency of agent.execution.after) if (reachesSource(dependency)) return true
      for (const target of awaitingByAgent.get(agentId) ?? []) if (reachesSource(target)) return true
      return false
    }
    return reachesSource(to)
  }

  function requireAgent(id) {
    const agent = agents.get(String(id))
    if (!agent) throw teamError('RP_TEAM_AGENT_NOT_FOUND', `Unknown agent ${id}`)
    return agent
  }

  return {
    send, request, requestOnce, requestMany, validateRequest: input => { prepareRequest(input) }, messagesFor, allMessages, targetsFor,
    bindTargetExecution, bindWorldReviewFile, checkTargetResult, validateRequestVerdict, holdRedoSubmission, sealTargetResult, completeTarget, failTarget, activationFinished, cancelAll, resolveRefs, resolveAnswerRefs, resolveApprovedBody,
    presentationBindingFor: requestId => presentationBindings.get(requestId),
    citationBindingFor: requestId => citationBindings.get(requestId),
    captureCitationResult(requestId, data) {
      const binding = citationBindings.get(requestId)
      if (binding) binding.acceptedData = data
    },
    previewRequest(input) {
      const { from, to, handoffId, projected, citations } = prepareRequest(input, undefined, true)
      return {
        from, to, handoffId, request: projected,
        ...(citations ? { citationCatalog: citationCatalogContext(citations.catalog) } : {})
      }
    },
    getRequest: requestId => requests.get(requestId), pendingRequests: () => requests.pending()
  }
}

export function mergeDraftReviewIssues(draft, verdicts) { return extensions.handoffs.mergeDraftReviewIssues(draft, verdicts) }

function normalizeEnvelope({ body, summary, data }) {
  const value = summary === undefined ? body === undefined ? '' : String(body) : String(summary)
  return { summary: value, ...(data === undefined ? {} : { data: structuredClone(data) }) }
}

function projectEnvelope(envelope, selectors) {
  if (selectors === undefined) return structuredClone(envelope)
  const projected = {}
  for (const selector of selectors) {
    const segments = parsePointer(selector)
    if (segments === null) return structuredClone(envelope)
    if (segments.includes('*')) {
      projectWildcardPath(envelope, projected, segments, [])
      continue
    }
    const value = readPath(envelope, segments)
    if (value === MISSING) continue
    writePath(projected, segments, structuredClone(value))
  }
  return projected
}

function projectWildcardPath(source, target, [segment, ...rest], path) {
  if (segment === undefined) {
    writePath(target, path, structuredClone(source))
    return
  }
  if (segment === '*' && Array.isArray(source)) {
    const selected = readPath(target, path)
    if (Array.isArray(selected)) selected.length = Math.max(selected.length, source.length)
    else writePath(target, path, new Array(source.length))
    // Keep original indices, including holes and empty nested arrays.
    source.forEach((item, index) => {
      if (Object.hasOwn(source, index)) projectWildcardPath(item, target, rest, [...path, String(index)])
    })
    return
  }
  if (source && typeof source === 'object' && Object.hasOwn(source, segment)) {
    projectWildcardPath(source[segment], target, rest, [...path, segment])
  }
}

function validateEnvelope(envelope, schema, label) {
  const issues = validateValueSchema(envelope, schema)
  if (issues.length) {
    throw teamError(`RP_TEAM_HANDOFF_${label.toUpperCase()}_INVALID`, `Handoff ${label} ${formatValueIssues(issues, { emptyPath: '/' })}`)
  }
}

function writePath(target, segments, value) {
  if (!segments.length) return
  let current = target
  for (let index = 0; index < segments.length - 1; index += 1) {
    const segment = segments[index]
    const next = segments[index + 1]
    if (!Object.hasOwn(current, segment)) Object.defineProperty(current, segment, {
      value: /^(?:0|[1-9]\d*)$/u.test(next) ? [] : {}, enumerable: true, configurable: true, writable: true
    })
    current = current[segment]
    if (current === null || typeof current !== 'object') return
  }
  Object.defineProperty(current, segments.at(-1), { value, enumerable: true, configurable: true, writable: true })
}

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function isTerminal(status) { return ['completed', 'failed', 'cancelled'].includes(status) }

function handoffFailure(request, error) {
  if (request?.onFailure === 'stop' || request?.error?.code === 'RP_TEAM_CANCELLED') return error
  const issue = requesterFacingError(request?.error ?? error, request)
  return teamError(issue.code, issue.message)
}

/** An await result as the requester receives it: the projected envelope, plus its reference for a member that can use one. */
function withRef(row, envelope, referenceWriters) {
  return { ...(row?.ref && referenceWriters.has(row.from) ? { ref: row.ref } : {}), ...structuredClone(envelope) }
}

function allows(configured, value) {
  return configured instanceof Set
    ? configured.has('*') || configured.has(value)
    : configured.includes('*') || configured.includes(value)
}
