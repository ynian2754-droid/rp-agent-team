import { declarationFor, directDraftReviewFor, isDraftLane, memberOption, renderExtensionText, requestHasRole } from '../../../shared/extensions/lived-history.mjs'
import { teamError } from '../../../shared/schema.mjs'
import { MISSING, parsePointer, readPath } from '../../handoff-refs.mjs'
import { describeStateToolAccess, projectStateValueForAgent } from '../../state-store.mjs'
import { validateVerdict } from '../../verdicts.mjs'
import { evaluateCitationActor } from '../../citations.mjs'
import { proposedSimulationCitations, simulationCitationOptions, simulationEvidenceIndex } from './lived-history-sim-evidence.mjs'
const actorFields = ['who', 'says', 'does', 'withheld', 'if_then']
const worldFields = ['tier', 'now', 'refusal', 'established', 'perceivable', 'surface', 'not_reveal', 'open']
const reviewSections = /\[\[review:(simulation|draft)\]\]\s*([\s\S]*?)\[\[\/review\]\]/gu
const directDraftSection = /\[\[review:draft-direct\]\]\s*([\s\S]*?)\[\[\/review\]\](?:\r?\n){0,2}/u
const choiceInstructions = /\[\[review-presentation:(quotes|passages)\]\]\s*([\s\S]*?)\[\[\/review-presentation\]\]/gu
const premiseInstructions = /\[\[review-premises:(legacy|independent)\]\]\s*([\s\S]*?)\[\[\/review-premises\]\]/gu
const draftLaneSections = /\[\[review-lane:(fact|presentation)\]\]\s*([\s\S]*?)\[\[\/review-lane\]\]/gu
const draftSettings = /\[\[review-setting:(shared|fact|presentation)\]\]\s*([\s\S]*?)\[\[\/review-setting\]\]/gu
export function scopedReviewPrompt(prompt, kind, { directDraftReview = false, passageChoices = false, independentPremises = false, draftLane } = {}) {
  const lane = kind === 'draft' && directDraftReview ? draftLane : undefined
  let lanePrompt
  const rules = prompt.replace(draftLaneSections, (_section, mode, body) => {
    if (mode === lane) lanePrompt = body.trim()
    return ''
  }).replace(draftSettings, (_section, mode, body) => !lane || mode === lane ? body.trim() : '')
  const authored = directDraftSection.exec(rules)
  const direct = lanePrompt ?? (kind === 'draft' && directDraftReview ? authored?.[1].trim()
    .replace(choiceInstructions, (_section, mode, body) =>
      !independentPremises && mode === (passageChoices ? 'passages' : 'quotes') ? body.trim() : '')
    .replace(premiseInstructions, (_section, mode, body) => mode === (independentPremises ? 'independent' : 'legacy') ? body.trim() : '') : undefined)
  return rules.replace(directDraftSection, '')
    .replace(reviewSections, (_section, sectionKind, body) => sectionKind === kind ? direct || body.trim() : '')
}

export function scopedDraftLane(request, agent, config) {
  if (request?.compactReview !== 'draft' || !directDraftReviewFor(config, request, agent)) return undefined
  if (isDraftLane(config, request, 'fact') && (request.group || memberOption(agent, 'draftFactLane'))) return 'fact'
  if (isDraftLane(config, request, 'presentation') && (request.group || memberOption(agent, 'draftPresentationLane'))) return 'presentation'
}

export function projectDraftLaneMessage(message, lane) {
  if (!isRecord(message?.data) || !lane) return message
  const fields = lane === 'fact' ? ['draft', 'current_input'] : ['draft']
  const data = select(message.data, fields)
  const world = message.data.world_return
  if (isRecord(world)) {
    if (lane === 'fact') {
      data.world_return = select(world, ['now', 'refusal', 'established', 'perceivable', 'surface', 'open', 'attempts'])
      if (Array.isArray(world.attempts)) data.world_return.attempts = world.attempts.filter(isRecord).map(group => ({
        ...select(group, ['slot', 'people']),
        beats: Array.isArray(group.beats) ? group.beats.filter(isRecord).map(beat => select(beat, ['who', 'says', 'does', 'if_then'])) : []
      }))
    } else data.world_return = select(world, ['now', 'established', 'perceivable', 'surface', 'not_reveal'])
  }
  return { ...message, data }
}

export function prepareReviewData(kind, data, currentInput, config, evidence) {
  if (!isRecord(data)) return data
  if (kind === 'draft') {
    if (!isRecord(data.world_return)) return data
    const worldReturn = select(data.world_return, worldFields)
    if (Array.isArray(data.world_return.attempts)) {
      worldReturn.attempts = data.world_return.attempts.flat().filter(isRecord).map(group => ({
        ...select(group, ['slot', 'people']),
        beats: Array.isArray(group.beats) ? group.beats.filter(isRecord).map(beat => select(beat, actorFields)) : []
      }))
    }
    return { ...data, world_return: worldReturn, ...(typeof currentInput === 'string' ? { current_input: currentInput } : {}) }
  }

  const { packs, beats } = data
  const declaration = declarationFor(config)
  if (!Array.isArray(packs) || !Array.isArray(beats)) return data
  if (packs.length !== beats.length || packs.some((pack, index) => !isRecord(pack) || !Array.isArray(beats[index]))) {
    throw teamError('RP_TEAM_HANDOFF_REQUEST_INVALID', declaration.texts.reviewError.packBeatMismatch)
  }
  return {
    ...data,
    precheck: packs.flatMap((pack, index) => {
      const options = reviewSimulationCitations(config, evidence, index)
      return simulationFindings(pack, beats[index], declaration, options)
    }),
    packs: packs.map(pack => select(pack, ['slot', 'player', 'group', 'now', 'stimulus', 'relay', 'facing'])),
    beats: beats.map(group => group.map(beat => isRecord(beat) ? select(beat, [...actorFields, 'self_explanation']) : beat))
  }
}

function reviewSimulationCitations(config, evidence, index) {
  const material = evidence?.references?.find(ref => ref.side === 'request' && !ref.pointer && ref.at === '/packs/' + index)
  const result = evidence?.references?.find(ref => ref.side === 'result' && ref.pointer === '/beats' && ref.at === '/beats/' + index)
  if (!material || material.ref !== result?.ref) return undefined
  const row = evidence.rows.find(row => row.ref === material.ref && row.from === evidence.from && row.status === 'completed' &&
    row.sourceExecutionId === String(evidence.executionId ?? ''))
  return simulationCitationOptions(config, row)
}

/** Attach metadata for the exact facts under review, plus direct authorized causes for dialogue checks. */
export function scopedReviewEvidence(kind, message, { run, agent, stateStore }) {
  if (!isRecord(message?.data)) return []
  const facts = kind === 'draft' ? message.data.world_return?.established :
    (Array.isArray(message.data.packs) ? message.data.packs.flatMap(pack => Array.isArray(pack?.stimulus) ? pack.stimulus : []) : [])
  const ids = new Set((Array.isArray(facts) ? facts : []).map(fact => fact?.event).filter(id => typeof id === 'string' && id))
  if (!ids.size) return []
  const { namespace, paths, vocab } = declarationFor(run.config)
  const path = run.config.memory?.collections?.find(collection => collection.path === paths.events && collection.namespace === namespace)?.path
  if (!describeStateToolAccess(agent, run.config.state.definitions).some(access =>
    access.namespace === namespace && access.path === path && access.read)) return []
  const { value } = stateStore.read({ conversationId: run.conversationId, runId: run.runId, agentId: agent.id, namespace, path })
  const events = Array.isArray(value) ? value : []
  const matches = events.filter(event => event?.active !== false && ids.has(event?.id))
  const evidence = matches.map(event => ({
    ...select(event, ['id', 'storyTime', 'source', 'shown']),
    ...(Array.isArray(event.perceivers) ? { perceivers: event.perceivers.filter(isRecord)
      .map(perceiver => select(perceiver, ['who', 'how'])) } : {})
  }))
  if (kind !== 'draft' || !memberOption(agent, 'dialoguePremises') || memberOption(agent, 'independentPremises')) return evidence
  const causalRefs = new Set(matches.flatMap(event => Array.isArray(event.because) ? event.because : []))
  for (const event of events) {
    if (event?.active === false || !causalRefs.has(event?.id) || ids.has(event.id) ||
      event.shown !== vocab.shown.presented || typeof event.content !== 'string') continue
    evidence.push({ ...select(event, ['id', 'storyTime', 'source', 'shown', 'content']), relation: 'cause',
      ...(Array.isArray(event.perceivers) ? { perceivers: event.perceivers.filter(isRecord)
        .map(perceiver => select(perceiver, ['who', 'how'])) } : {}) })
  }
  return evidence
}

/** Facts from the ledger before this turn, confined to current references and their direct causes. */
export function scopedDraftPremiseEvidence(message, { run, agent, stateStore }) {
  if (!memberOption(agent, 'independentPremises')) return []
  const rows = message?.data?.world_return?.established
  const ids = new Set((Array.isArray(rows) ? rows : []).map(fact => fact?.event).filter(id => typeof id === 'string' && id))
  if (!ids.size) return []
  const { namespace, paths, vocab } = declarationFor(run.config)
  const path = run.config.memory?.collections?.find(collection => collection.path === paths.events && collection.namespace === namespace)?.path
  if (!path || !describeStateToolAccess(agent, run.config.state.definitions).some(access =>
    access.namespace === namespace && access.path === path && access.read)) return []
  const { state } = stateStore.status({ conversationId: run.conversationId, runId: run.runId })
  const baseValue = readPath(state?.[namespace], parsePointer(path) ?? [])
  if (baseValue === MISSING) return []
  const ledger = projectStateValueForAgent(agent, namespace, path, baseValue)
  if (!Array.isArray(ledger)) return []
  const eligible = event => isRecord(event) && event.active !== false && typeof event.content === 'string' &&
    ![vocab.eventSource.overreach, vocab.eventSource.summary].includes(event.source) &&
    (event.shown === vocab.shown.presented || (event.source === vocab.eventSource.opening && event.shown === vocab.shown.unshown &&
      event.perceivers?.some(person => person?.how === vocab.perception.firsthand || person?.how === vocab.perception.witnessed)))
  const causes = new Set(ledger.filter(event => ids.has(event?.id) && eligible(event))
    .flatMap(event => Array.isArray(event.because) ? event.because : []))
  return ledger.filter(event => (ids.has(event?.id) || causes.has(event?.id)) && eligible(event)).map(event => ({
    ...select(event, ['id', 'storyTime', 'source', 'content', 'shown']),
    ...(Array.isArray(event.perceivers) ? { perceivers: event.perceivers.filter(isRecord)
      .map(perceiver => select(perceiver, ['who', 'how', 'what'])) } : {})
  }))
}

/** Only project cues from the file request used by the exact world result forwarded to this draft review. */
export function scopedDraftSceneEvidence(request, run) {
  if (request?.compactReview !== 'draft' || !request.worldReviewRequestId) return []
  const rows = run.handoffRequests ?? []
  const world = rows.find(row => row.requestId === request.worldReviewRequestId && requestHasRole(run.config, row, 'adjudicate') &&
    row.status === 'completed' && row.from === request.from && row.sourceExecutionId === request.sourceExecutionId)
  if (!world?.targetExecutionId) return []
  const files = rows.filter(row => requestHasRole(run.config, row, 'file') && row.status === 'completed' && row.from === world.to &&
    (world.worldReviewFileRequestId ? row.requestId === world.worldReviewFileRequestId : row.sourceExecutionId === world.targetExecutionId))
  if (files.length !== 1) return []
  const cues = files[0].request?.data?.sceneCues
  if (!Array.isArray(cues)) return []
  return cues.filter(cue => typeof cue?.content === 'string' && Array.isArray(cue.perceivers))
    .map(cue => ({ content: cue.content, perceivers: [...cue.perceivers] }))
}

/** A scoped negative verdict must identify a real problem and refer to the original draft. */
export function validateScopedReviewVerdict(request, verdict, declaration = declarationFor()) {
  validateVerdict(verdict, {
    quoteText: request.request?.data?.draft, requireQuote: request.compactReview === 'draft', messages: declaration.texts.reviewError
  })
}

export function simulationFindings(pack, beats, declaration = declarationFor(), options) {
  const { vocab: { issueKind }, texts: { review } } = declaration
  if (!isRecord(pack) || !Array.isArray(beats)) return []
  if (options) return proposedSimulationCitations(pack, beats, options, declaration).findings
    .map(item => simulationFinding(item, issueKind, review))
  const sharedOrigins = new Set((Array.isArray(pack.stimulus) ? pack.stimulus : [])
    .filter(isRecord).map(item => item.event).filter(event => typeof event === 'string'))
  return beats.filter(isRecord).flatMap(beat => {
    const { who } = beat
    if (typeof who !== 'string') return []
    // Actor control is still checked before any citation diagnostics, including older beats with no grounds array.
    if (who !== pack.player && !Array.isArray(beat.grounds)) return []
    const actor = isRecord(pack.people) && Object.hasOwn(pack.people, who) ? pack.people[who] : {}
    const sourceIndex = simulationEvidenceIndex(actor, { includeSelf: Array.isArray(actor?.ground_refs), stimulus: pack.stimulus, declaration })
    const refs = Array.isArray(beat.grounds) ? beat.grounds.flatMap(ground => typeof ground?.ref === 'string' ? [{ ref: ground.ref }] : []) : []
    const rules = typeof beat.departs === 'string' && beat.departs.trim() ? [{
      count: 2, historicalOnly: true, excludeShared: true, issueKind: issueKind.departureGrounds, note: review.departureGroundsNote
    }] : []
    return evaluateCitationActor({ who, sourceIndex, refs, sharedOrigins, forbiddenActor: pack.player,
      forbiddenKind: issueKind.playerControl, rules, countUndated: true }).map(item => simulationFinding(item, issueKind, review))
  })
}

function simulationFinding({ who, kind, note, reason, ref }, issueKind, review) {
  if (reason === 'forbidden-actor') return { who, kind, note: review.playerControlNote }
  if (reason === 'min-distinct-times') return { who, kind, note }
  return { who, kind: issueKind.missingGround, note: renderExtensionText(review.missingGroundNote, { ref, who }) }
}

export function validateSimulationEvidence(pack, beats, declaration = declarationFor()) {
  rejectInvalidSimulationEvidence(simulationFindings(pack, beats, declaration), declaration)
}

export function submitDeclaredSimulation(pack, beats, options, declaration, restoreChoices) {
  const { data, findings } = proposedSimulationCitations(pack, beats, options, declaration, restoreChoices)
  const { vocab: { issueKind }, texts: { review } } = declaration
  rejectInvalidSimulationEvidence(findings.map(item => simulationFinding(item, issueKind, review)), declaration)
  return data.beats
}

function rejectInvalidSimulationEvidence(findings, declaration) {
  if (findings.length) {
    throw teamError('RP_TEAM_SIMULATION_EVIDENCE_INVALID',
      renderExtensionText(declaration.texts.review.simulationCorrection, { notes: findings.map(item => item.note).join(' ') }))
  }
}

export function enforceSimulationReview(data, findings) {
  if (!isRecord(data) || typeof data.pass !== 'boolean' || !Array.isArray(data.issues) || !findings?.length) return data
  const fixes = [...findings]
  for (const issue of data.issues) {
    if (!findings.some(item => issue?.kind === item.kind && issue?.who === item.who)) fixes.push(issue)
  }
  return { ...data, pass: false, issues: fixes }
}

function select(record, fields) {
  return Object.fromEntries(fields.filter(field => Object.hasOwn(record, field)).map(field => [field, record[field]]))
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
