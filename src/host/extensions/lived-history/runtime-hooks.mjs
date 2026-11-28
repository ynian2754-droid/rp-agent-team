import { declarationFor, directDraftReviewFor, extensionId, extensionText, handoffHasRole, legacyHandoffId, memberOption, memberPhase,
  publishGuardHits, renderExtensionText, requestHasRole, reviewTransport, scopedReviewTransport, simulationSlot } from '../../../shared/extensions/lived-history.mjs'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { teamError } from '../../../shared/schema.mjs'
import { stableJson } from '../../context-world-adapter.mjs'
import { observeStatePath } from '../../execution-trace.mjs'
import { isAppendedSurfaceEvent } from '../../session-event-policy.mjs'
import { offeredTools } from './activation-tools.mjs'
import { isLegacyDraftGroup, parallelDraftReviewLanes } from './handoff-hooks.mjs'
import { simulationParameters, simulationTargets } from './lived-history-simulation.mjs'
import { restoreSimulationGroundRefs, simulationCitationOptions, simulationGroundChoiceIds } from './lived-history-sim-evidence.mjs'
import { finishSingleGroupClerk } from './lived-history-clerk-turn.mjs'
import { prepareLivedHistoryWorldClose, prepareLivedHistoryWorldStart, prepareLivedHistoryWorldSubmission,
  validateLivedHistoryWorldBackground } from './lived-history-world-turn.mjs'
import { enforceSimulationReview, submitDeclaredSimulation, validateScopedReviewVerdict, validateSimulationEvidence } from './lived-history-review.mjs'
import { bindWriterPresentation, legacyPresentationPolicy, publicationLedgerTargets, resolveDraftPassageProofs, validateDraftPresentation, worldPublicationOutcomes,
  writerPresentationCandidates, writerUsesPresentation } from './lived-history-publication.mjs'
import { createChronicleSource, chronicleTargets } from './lived-history-chronicle.mjs'
import { buildLivedHistoryPack, livedHistoryPackLog } from './lived-history-pack.mjs'

export { legacyPresentationPolicy }

export function chooseRecoveryReview(run, member) {
  return memberOption(member, 'recoverDraftReview') && member.id === run.outputAgentId
    && member.outputAuthority.internal && member.outputAuthority.user && member.communication.handoffs?.find(rule =>
      handoffHasRole(rule, 'draftReview', run.config) && rule.mode === 'await' && rule.autoPublish && scopedReviewTransport(rule) && reviewTransport(rule) === 'draft')
}

export function prepareToolActivation(run, member, binding) {
  const { simulation, scopedReview } = binding ?? {}
  const incoming = scopedReview === 'draft' && run.communication.getRequest(binding.requestId)
  if (simulation) {
    const request = run.communication.getRequest(binding.requestId)
    const citations = simulationCitationOptions(run.config, request)
    const choices = (citations?.choices ?? memberOption(member, 'groundChoices')) ? simulationGroundChoiceIds(request?.request.data) : []
    if (choices.length) binding.simulationSubmitParameters = simulationParameters(
      choices, declarationFor(run.config), binding.submissionParameters, citations?.field)
  }
  const pending = run.pendingChildren.get(binding?.marker)
  const packSource = pending?.packSource
  const singleGroup = memberOption(member, 'singleGroup') && packSource?.present.length === 1
  const adjudication = memberOption(member, 'turnTools') && run.communication.getRequest(binding?.requestId)
  const worldTurn = requestHasRole(run.config, adjudication, 'adjudicate') &&
    adjudication.request.data?.mode === declarationFor(run.config).vocab.worldMode.adjudicate
  return { packSource, singleGroup, worldTurn, directDraftReview: scopedReview === 'draft' && directDraftReviewFor(run.config, incoming, member), writerPresentationReview: incoming?.writerPresentation !== undefined,
    writerPresentation: writerUsesPresentation(run.config, member) && member.id === run.outputAgentId,
    offered: offeredTools(member, { worldTurn, attachments: Boolean(pending?.attachments?.length) }) }
}

export function bindPublicationRef(member, approved, publication, bodyRef, config) {
  if (approved && writerUsesPresentation(config, member)) publication.reviewRef = bodyRef.$ref
}

/** The card's user name, unless it is the host placeholder; then the declared user-role label. */
/** The user's name when the host supplies one; a placeholder name means the unnamed user role. */
export function playerName(run, vocab) {
  const name = run.sources?.character_card?.persona?.user_name
  if (typeof name !== 'string') return
  const trimmed = name.trim()
  return !trimmed || trimmed === vocab.player.placeholder ? vocab.player.label : trimmed
}

function isRecord(value) { return value !== null && typeof value === 'object' && !Array.isArray(value) }

export function validateMemoryAppend(config, worldTurn, args) {
  if (!worldTurn) return
  const { namespace, paths, vocab, texts } = declarationFor(config)
  const eventCollection = config?.memory?.collections?.some(collection => collection.id === args.collectionId &&
    collection.namespace === namespace && collection.path === paths.events)
  if (eventCollection && args.record?.source === vocab.eventSource.user) {
    throw teamError('RP_TEAM_WORLD_START_INVALID', texts.error.registerUserStimulus)
  }
}

export function createRuntimeExtension({ stateStore, agentById, record, stageInternalWrites,
  submitInternal, assertInternalAuthority, requestWithPublication, sessionMessage, assistantText, childBindings }) {
  function createMaterialPack(run, { from, to, executionId, data, citations }) {
    const source = [...run.pendingChildren.values()].find(child => child.agentId === from && child.executionId === executionId)?.packSource
    if (!source) throw teamError('RP_TEAM_MATERIAL_PACK_INVALID', extensionText(run.config, 'error.materialSelectionMissing'))
    const rows = run.handoffRequests.filter(row => row.sourceExecutionId === executionId && row.materialPack)
    const simulator = agentById(run.config, to)
    const pack = buildLivedHistoryPack(source, data, rows, {
      groundRefs: memberOption(simulator, 'groundRefs') === true, groundChoices: memberOption(simulator, 'groundChoices') === true, citations
    })
    if (simulationSlot(simulator) !== pack.slot) throw teamError('RP_TEAM_MATERIAL_PACK_INVALID', extensionText(run.config, 'error.materialSlotMismatch'))
    return pack
  }

  /** The host owns who the user role is and when a turn may open a new story. */
  function prepareRequest(run, { from, rule, data }) {
    if (!run.config.extensions?.[extensionId] || !isRecord(data)) return data
    const { namespace, paths, vocab, texts } = declarationFor(run.config)
    if (handoffHasRole(rule, 'file', run.config)) {
      const player = playerName(run, vocab)
      if (player === undefined) return data
      if (data.player !== undefined && data.player !== player) {
        throw teamError('RP_TEAM_WORLD_TURN_INVALID', renderExtensionText(texts.worldError.playerMismatch, { player }))
      }
      return { ...data, player }
    }
    if (handoffHasRole(rule, 'adjudicate', run.config) && data.mode === vocab.worldMode.opening
      && !run.currentInput?.includes(vocab.marker.opening) && worldHasPeople(run, from, namespace, paths.world)) {
      throw teamError('RP_TEAM_WORLD_TURN_INVALID', renderExtensionText(texts.worldError.openingWithWorld,
        { adjudicate: vocab.worldMode.adjudicate, marker: vocab.marker.opening }))
    }
    return data
  }

  function worldHasPeople(run, agentId, namespace, path) {
    let world
    try {
      world = stateStore.read({ conversationId: run.conversationId, runId: run.runId, agentId, namespace, path }).value
    } catch {
      return false
    }
    const present = world?.now?.present
    return Array.isArray(present) ? present.length > 0 : typeof present === 'string' && present.trim() !== ''
  }

  function attachChronicleContext(run, agent, childData) {
    const chroniclePhase = memberPhase(agent)
    const chronicleSource = ['chronicle', 'chronicleProvenance'].includes(chroniclePhase)
      ? createChronicleSource({ run, agent, stateStore }) : undefined
    if (chronicleSource) {
      childData.agentContext.sources.chronicle_material = chronicleSource.context
      if (chroniclePhase === 'chronicleProvenance') chronicleSource.publishedSources = childData.chronicleSources ?? []
    }
    return chronicleSource
  }

  function finishMaterialPack(run, member, binding, data) {
    const source = run.pendingChildren.get(binding?.marker)?.packSource
    if (!source) return
    const rows = run.handoffRequests.filter(row => row.sourceExecutionId === binding.executionId && row.materialPack)
    const update = livedHistoryPackLog(source, rows, data?.relays ?? 0)
    if (!update) return
    const target = { conversationId: run.conversationId, runId: run.runId, agentId: member.id, ...update }
    const before = observeStatePath(stateStore, run, target.namespace, target.path)
    stateStore.write(target)
    run.stateTransaction = stateStore.status({ conversationId: run.conversationId, runId: run.runId })
    record(run, { type: 'state.operation', agentId: member.id, data: {
      namespace: target.namespace, path: target.path, operation: 'write',
      version: stateStore.version(target).version, ...before, after: target.value, valuesRecorded: true
    } })
  }

  async function startWorldTurn(run, member, binding, args, exec) {
    assertInternalAuthority(member)
    const declaration = declarationFor(run.config)
    if (!member.outputAuthority.state || binding.worldStarted) {
      throw teamError('RP_TEAM_WORLD_START_INVALID', extensionText(run.config, 'error.worldStartAuthority'))
    }
    const failedAdjudications = new Set(memberOption(member, 'focused') ? run.handoffRequests
      .filter(row => requestHasRole(run.config, row, 'adjudicate') && row.to === member.id && row.status === 'failed' && row.request?.data?.mode === declaration.vocab.worldMode.adjudicate)
      .map(row => row.targetExecutionId) : [])
    const previousFiles = run.handoffRequests.filter(row => requestHasRole(run.config, row, 'file') && row.from === member.id &&
      failedAdjudications.has(row.sourceExecutionId))
    const priorStimulus = previousFiles.flatMap(row => row.request?.data?.stimulus ?? [])
    const { writes, independentWrites, data, stimulus } = prepareLivedHistoryWorldStart({ run, member, stateStore, args, priorStimulus })
    const usePrepared = memberOption(member, 'preparedWorldClose')
    const background = usePrepared && validateLivedHistoryWorldBackground({ run, member, stateStore, background: args.background })
    function prepareClose() {
      if (!usePrepared) return {}
      const prepared = prepareLivedHistoryWorldClose({ run, member, stateStore, background })
      binding.preparedWorldClose = prepared
      record(run, { type: 'world.close_prepared', agentId: member.id, data: { ...prepared.summary,
        executionId: binding.executionId, hasClerk: Boolean(data) } })
      return { prepared: prepared.summary }
    }
    if (!data) {
      const notifications = stageInternalWrites(run, member, [...writes, ...independentWrites])
      binding.worldStarted = true
      const close = prepareClose()
      if (notifications.length) await run.notifyStateChanged(notifications)
      return { stimulus, ...close }
    }
    const rule = member.communication.handoffs.find(rule => handoffHasRole(rule, 'file', run.config))
    const input = { from: member.id, to: rule?.to, handoffId: rule?.id ?? legacyHandoffId('file'), data, summary: args.summary,
      depth: binding.depth, executionId: binding.executionId }
    run.communication.validateRequest(input)
    const notifications = stageInternalWrites(run, member, [...writes, ...independentWrites])
    binding.worldStarted = true
    const reusable = previousFiles.findLast(row => row.status === 'completed' && stableJson(row.request.data) === stableJson(data))
    if (reusable) {
      run.communication.bindWorldReviewFile(binding.requestId, reusable.requestId, binding.executionId)
      record(run, { type: 'handoff.target_reused', agentId: member.id, data: {
        requestId: reusable.requestId, handoffId: reusable.handoffId, reusedFromRunId: run.runId,
        reusedFromRequestId: reusable.requestId, sourceExecutionId: binding.executionId
      } })
      const close = prepareClose()
      if (notifications.length) await run.notifyStateChanged(notifications)
      return { ...structuredClone(reusable.result), ref: reusable.ref, stimulus, ...close }
    }
    const [result, close] = await Promise.all([
      run.communication.request(input),
      Promise.resolve().then(prepareClose),
      notifications.length ? run.notifyStateChanged(notifications) : undefined
    ])
    exec.signal?.throwIfAborted()
    return { ...result, stimulus, ...close }
  }

  function submitWorldTurn(run, member, binding, args, exec) {
    if (!member.outputAuthority.state || !exec?.concludeTurn) {
      throw teamError('RP_TEAM_OUTPUT_FORBIDDEN', extensionText(run.config, 'error.worldSubmitAuthority'))
    }
    const { writes, data } = prepareLivedHistoryWorldSubmission({ run, member, stateStore, args, prepared: binding.preparedWorldClose })
    return submitInternal(run, member, { summary: args.summary, data }, exec, writes)
  }

  async function runSingleGroupClerk(run, member, binding, source, args, exec) {
    assertInternalAuthority(member)
    if (binding.deferredSimulationWrites || !exec?.concludeTurn) {
      throw teamError('RP_TEAM_CLERK_TURN_INVALID', extensionText(run.config, 'error.clerkTerminalCall'))
    }
    const writesByRequest = new Map()
    binding.deferredSimulationWrites = writesByRequest
    const simulations = () => run.handoffRequests.filter(row => row.sourceExecutionId === binding.executionId && row.simulation)
    try {
      return await finishSingleGroupClerk({ source, member, config: run.config, args,
        request: input => run.communication.requestOnce({ ...input, from: member.id, depth: binding.depth, executionId: binding.executionId }),
        latestSimulation: () => simulations().at(-1),
        acceptSimulation: ({ ref }) => {
          const row = simulations().find(row => row.ref === ref && row.status === 'completed')
          if (!row || !writesByRequest.has(row.requestId)) throw teamError('RP_TEAM_HANDOFF_FAILED', extensionText(run.config, 'error.noSimulationWrites'))
          return writesByRequest.get(row.requestId)
        },
        submit: (args, accepted) => submitInternal(run, member, args, exec, [], accepted)
      })
    } finally {
      delete binding.deferredSimulationWrites
    }
  }

  function prepareSubmission({ run, member, binding, request, batchWrites, submitted, args, exec, executionId }) {
    const declaration = declarationFor(run.config)
    if (request?.scopedReview && !request.verdict) validateScopedReviewVerdict(request, submitted, declaration)
    let publicationReview
    if (request?.compactReview === 'draft' && request.writerPresentation === undefined &&
      directDraftReviewFor(run.config, request, member) && memberOption(member, 'reviewPresentation')) {
      const pending = run.pendingChildren.get(binding.marker)
      const outcomes = pending?.agentContext?.sources?.review_outcomes
      publicationReview = memberOption(member, 'passageChoices')
        ? resolveDraftPassageProofs(pending?.draftPassages, args.presentation, declaration)
        : validateDraftPresentation(outcomes, request.request.data.draft, args.presentation, declaration)
    } else if (requestHasRole(run.config, request, 'adjudicate') && batchWrites.length &&
      (writerUsesPresentation(run.config, agentById(run.config, request.from)) ||
        run.config.agents.some(agent => memberOption(agent, 'reviewPresentation')))) {
      publicationReview = { outcomeIds: worldPublicationOutcomes(batchWrites, declaration, legacyPresentationPolicy(run.config)) }
    }
    let writes = batchWrites
    let data = enforceSimulationReview(submitted, request?.compactReview === 'simulation' ? request.request?.data?.precheck : undefined)
    if (binding?.simulation) {
      if (request?.status !== 'running' || request.targetExecutionId !== executionId || !exec?.concludeTurn) {
        throw teamError('RP_TEAM_HANDOFF_FAILED', extensionText(run.config, 'error.simulationInactive'))
      }
      const pending = run.pendingChildren.get(binding.marker)
      writes = simulationTargets(request.request?.data, submitted, pending.activationVersions, declaration)
      const pack = request.request.data
      const citations = simulationCitationOptions(run.config, request)
      const encoded = Boolean(binding.simulationSubmitParameters)
      const beats = citations ? submitDeclaredSimulation(pack, submitted.beats, citations, declaration, encoded)
        : encoded ? restoreSimulationGroundRefs(pack, submitted.beats, declaration) : submitted.beats
      if (!citations && (memberOption(member, 'groundRefs') || encoded)) validateSimulationEvidence(pack, beats, declaration)
      if (writes.length && !member.outputAuthority.state) {
        throw teamError('RP_TEAM_OUTPUT_FORBIDDEN', extensionText(run.config, 'error.simulationWriteAuthority'))
      }
      data = { beats: beats.map(beat => ({ ...beat,
        wrote: writes.filter(item => item.person === beat.who).map(item => item.path)
      })) }
    }
    if (binding?.chronicle) {
      if (!member.outputAuthority.state || !exec?.concludeTurn) {
        throw teamError('RP_TEAM_OUTPUT_FORBIDDEN', extensionText(run.config, 'error.chronicleWriteAuthority'))
      }
      const pending = run.pendingChildren.get(binding.marker)
      writes = chronicleTargets({ source: pending.chronicleSource, data: submitted, run, agent: member, stateStore })
      data = { changes: writes.length }
    }
    return { writes, data, publicationReview }
  }

  async function recoverDraftReview(run, member, binding, review, { agent, turn, signal }) {
    if (run.publication || signal.aborted) return
    const fromThisExecution = row => row.sourceExecutionId === binding.executionId && row.from === member.id
    const isDraftReview = row => fromThisExecution(row) && row.handoffId === review.id
    if (run.handoffRequests.some(isDraftReview)) return
    const event = agent.session.snapshotEvents().findLast(item =>
      item.type === 'assistant/message' && item.data?.turn === turn && isAppendedSurfaceEvent(item))
    const message = sessionMessage(event)
    const finish = event?.data.stream?.findLast(item => item.type === 'chunk' && item.chunk?.type === 'finish')
    if (finish?.chunk.reason?.kind !== 'stop' || message?.role !== 'assistant' ||
      (Array.isArray(message.content) && message.content.some(part => part.type === 'tool-call'))) return
    const draft = assistantText(message)
    if (!draft.trim()) return

    const world = run.handoffRequests.findLast(row => fromThisExecution(row) && requestHasRole(run.config, row, 'adjudicate') && row.status === 'completed')
    record(run, { type: 'publication.draft_review_recovered', agentId: member.id, data: {
      sessionId: binding.sessionId, assistantSeq: event.seq, bodyCharacters: draft.length
    } })
    let result
    try {
      result = await requestWithPublication(run, member, { to: review.to, handoffId: review.id,
        data: { draft, world_return: world ? { $ref: world.ref } : {} }
      }, { agent, signal })
    } catch (error) {
      // Only a failed dispatched review may use the preset's existing explicit publication fallback.
      if (signal.aborted || review.onFailure !== 'return_error' ||
        !run.handoffRequests.some(row => isDraftReview(row) && (row.status === 'failed' || row.mergedDraftReview?.incomplete))) throw error
    }
    if (run.publication) return
    const { review: feedback } = declarationFor(run.config).texts
    const text = result?.data?.pass === false
      ? extensionText(run.config, 'review.recoverRevision', { issues: JSON.stringify(result.data.issues) })
      : feedback.recoverUnanswered
    agent.steer(createUserMessage({ content: [{ type: 'text', text }],
      source: { kind: 'rp-agent-team', form: 'notice', summary: feedback.recoveryReceipt } }))
  }

  async function requestWorldWithPresentation(run, member, args, exec) {
    const binding = childBindings.get(String(exec?.agent?.session?.id ?? ''))
    const result = await run.communication.request({
      from: member.id, to: args.to, handoffId: args.handoffId, summary: args.summary, data: args.data, body: args.body,
      topic: args.topic, reason: args.reason, depth: binding?.depth ?? 0, executionId: binding?.executionId
    })
    const world = run.handoffRequests.find(row => row.handoffId === args.handoffId && row.from === member.id &&
      row.sourceExecutionId === binding?.executionId && row.ref === result.ref)
    const presentationCandidates = writerPresentationCandidates(run, member, stateStore, world)
    return presentationCandidates.length ? { ...result, presentationCandidates } : result
  }

  function validateUnapprovedDraft(run, member, executionId, body) {
    if (memberOption(member, 'reviewAfterWorld')) requireReviewAfterWorld(run, member, executionId)
    const [primary] = parallelDraftReviewLanes(member, run.config) ?? []
    if (primary) {
      const review = run.handoffRequests.findLast(row => row.from === member.id && row.sourceExecutionId === executionId &&
        row.handoffId === primary.id && row.mergedDraftReview)
      if (review?.mergedDraftReview.verdict.issues.some(issue => body.includes(issue.quote))) {
        throw teamError('RP_TEAM_DRAFT_REVIEW_REJECTED', extensionText(run.config, 'error.draftRejected'))
      }
    }
    const hits = guardPublication(run, member, executionId, body)
    if (hits) throw teamError('RP_TEAM_PUBLISH_GUARD', extensionText(run.config, 'error.publishGuard', { hits: formatGuardHits(hits) }))
  }

  /**
   * The author's publish guard runs before any body reaches the user. It sends a body back once per activation; a body
   * that still matches afterwards is published and recorded, so the writer is never caught in a loop.
   */
  function guardPublication(run, member, executionId, body) {
    const hits = publishGuardHits(run.config, body)
    if (!hits.length) return undefined
    const key = executionId ?? member.id
    run.publishGuardRejected ??= new Set()
    const action = run.publishGuardRejected.has(key) ? 'allowed' : 'rejected'
    run.publishGuardRejected.add(key)
    record(run, { type: 'publication.guard', agentId: member.id, data: { hits, action } })
    return action === 'rejected' ? hits : undefined
  }

  /** An approved draft the guard sends back reaches the writer as a failed review, so its existing fallback applies. */
  function guardApprovedDraft(run, member, executionId, body, result) {
    const hits = guardPublication(run, member, executionId, body)
    if (!hits) return undefined
    const issues = hits.map(hit => ({ kind: 'publish_guard', quote: hit.quote, note: hit.label }))
    return { ...result, data: { ...result.data, pass: false, issues: [...(result.data?.issues ?? []), ...issues] } }
  }

  const formatGuardHits = hits => hits.map(hit => `「${hit.quote}」（${hit.label}）`).join('、')

  /**
   * After a completed adjudication in this activation, the writer's own body must first go to draft review. Publishing it
   * directly is allowed again once any draft review was sent, whatever its outcome, so a failed or rejected review keeps its fallback.
   */
  function requireReviewAfterWorld(run, member, executionId) {
    const review = member.communication?.handoffs?.find(rule => handoffHasRole(rule, 'draftReview', run.config))
    const mine = row => row.from === member.id && row.sourceExecutionId === executionId
    if (!review || !run.handoffRequests.some(row => mine(row) && requestHasRole(run.config, row, 'adjudicate') && row.status === 'completed')) return
    if (run.handoffRequests.some(row => mine(row) && requestHasRole(run.config, row, 'draftReview'))) return
    throw teamError('RP_TEAM_DRAFT_REVIEW_REQUIRED', extensionText(run.config, 'error.reviewRequired', { handoffId: review.id }))
  }

  function requireLegacyReviewReceipt(config, rule, result) {
    if (isLegacyDraftGroup(rule) && result.incomplete && !result.data.issues.length) {
      throw teamError('RP_TEAM_DRAFT_REVIEW_INCOMPLETE', extensionText(config, 'error.reviewIncomplete'))
    }
  }

  return { requireLegacyReviewReceipt, createMaterialPack, prepareRequest, attachChronicleContext, finishMaterialPack, startWorldTurn, submitWorldTurn,
    runSingleGroupClerk, prepareSubmission, recoverDraftReview, requestWorldWithPresentation, validateUnapprovedDraft, guardApprovedDraft,
    prepareWriterPresentation: ({ writer, world, draft, presentation }, run) =>
      bindWriterPresentation(writerPresentationCandidates(run, writer, stateStore, world), draft, presentation),
    publicationLedgerTargets: run => publicationLedgerTargets({ run, stateStore, executionId: run.publication.executionId }) }
}
