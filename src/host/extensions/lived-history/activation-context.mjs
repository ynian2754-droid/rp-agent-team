import { declarationFor, directDraftReviewFor, handoffHasRole, legacyHandoffId, memberOption, memberPhase,
  migratedDraftProjectionFor, renderExtensionText, requestHasRole } from '../../../shared/extensions/lived-history.mjs'
import { buildAgentContext } from '../../context-policy.mjs'
import { publishedSourceCatalog } from '../../provenance.mjs'
import { projectDraftLaneMessage, scopedDraftLane, scopedDraftPremiseEvidence, scopedDraftSceneEvidence, scopedReviewEvidence, scopedReviewPrompt } from './lived-history-review.mjs'
import { draftPassageChoices, scopedDraftOutcomes } from './lived-history-publication.mjs'
import { createLivedHistoryPackSource, primeLivedHistoryPackReaders } from './lived-history-pack.mjs'
import { simulationCitationOptions, simulationGroundChoiceIds } from './lived-history-sim-evidence.mjs'
import { createLivedHistoryWorldFacts, focusLivedHistoryWorldContext, focusedWorldPrompt } from './lived-history-world.mjs'

export function scopedContext({ run, agent, stateStore, request, requestId, activationState, activationVersions, scopedRecords }) {
  if (request?.to === agent.id && request.scopedReview) {
    const messages = run.communication.allMessages().filter(message =>
      message.type === 'request' && message.requestId === requestId && message.to === agent.id)
    const reviewer = { ...agent, context: { sources: agent.context.sources.filter(source => source.type === 'agent_messages' || source.type === 'scoped_records') } }
    const agentContext = buildAgentContext(reviewer, {}, { messages, scopedRecords })
    const currentMessage = Array.isArray(agentContext.sources.agent_messages)
      ? agentContext.sources.agent_messages.find(message => message?.requestId === requestId)
      : undefined
    const draftLane = scopedDraftLane(request, agent, run.config)
    const directDraftReview = directDraftReviewFor(run.config, request, agent)
    if (currentMessage && draftLane && !migratedDraftProjectionFor(run.config, request)) agentContext.sources.agent_messages = [projectDraftLaneMessage(currentMessage, draftLane)]
    const evidence = draftLane === 'fact' ? [] : scopedReviewEvidence(request.compactReview, currentMessage, { run, agent, stateStore })
    if (evidence.length) {
      agentContext.sources.review_evidence = evidence
      agentContext.categories.push('review_evidence')
    }
    if (currentMessage && (draftLane || memberOption(agent, 'dialoguePremises'))) {
      const cues = scopedDraftSceneEvidence(request, run)
      if (cues.length) {
        agentContext.sources.review_scene_cues = cues
        agentContext.categories.push('review_scene_cues')
      }
    }
    if (currentMessage && request.compactReview === 'draft' && draftLane !== 'presentation' && memberOption(agent, 'independentPremises')) {
      agentContext.sources.review_independent_facts = scopedDraftPremiseEvidence(currentMessage, { run, agent, stateStore })
      agentContext.categories.push('review_independent_facts')
    }
    let draftPassages
    if (currentMessage && request.compactReview === 'draft' && !draftLane && request.writerPresentation === undefined && memberOption(agent, 'reviewPresentation')) {
      const outcomes = scopedDraftOutcomes(run, agent, stateStore, request)
      const draft = currentMessage.data?.draft
      if (memberOption(agent, 'passageChoices') && directDraftReview && typeof draft === 'string') {
        draftPassages = draftPassageChoices(draft, outcomes)
        const { draft: _draft, ...data } = currentMessage.data
        agentContext.sources.agent_messages = [{ ...currentMessage, data }]
        agentContext.sources.review_passages = draftPassages.choices.map(({ id, text }) => [id, text])
        agentContext.categories.push('review_passages')
      }
      agentContext.sources.review_outcomes = draftPassages?.outcomes ?? outcomes
      agentContext.categories.push('review_outcomes')
    }
    return { activationState, activationVersions, stateToolAccess: [], agentContext, attachments: [], scopedReview: request.compactReview,
      draftLane, draftPassages, directDraftReview, writerPresentationReview: request.writerPresentation !== undefined }
  }
}

export function selectMessages({ run, agent, request, requestId }) {
  let messages = run.communication.allMessages()
  if (request?.simulation && (simulationCitationOptions(run.config, request)?.choices ?? memberOption(agent, 'groundChoices')) && simulationGroundChoiceIds(request.request.data).length) {
    messages = messages.filter(message => message.type === 'request' && message.requestId === requestId && message.to === agent.id)
      .map(message => {
        const people = Object.fromEntries(Object.entries(message.data.people).map(([who, { ground_refs, ...material }]) => [who, material]))
        return { ...message, data: { ...message.data, people } }
      })
  }
  return messages
}

export function extendContext({ run, agent, stateStore, activation, activationVersions, request, requestId, agentContext }) {
  primeLivedHistoryPackReaders({ run, agent, stateStore, versions: activationVersions })
  const worldFacts = createLivedHistoryWorldFacts({ run, agent, stateStore })
  if (worldFacts) {
    agentContext.sources.world_facts = worldFacts
    agentContext.categories.push('world_facts')
  }
  const { vocab } = declarationFor(run.config)
  const focusedWorld = memberOption(agent, 'focused') === true && request?.to === agent.id &&
    requestHasRole(run.config, request, 'adjudicate') && request.request?.data?.mode === vocab.worldMode.adjudicate
  if (focusedWorld) focusLivedHistoryWorldContext(agentContext, requestId)
  const packSource = createLivedHistoryPackSource({ run, agent, stateStore, activation, versions: activationVersions })
  if (packSource) agentContext.sources.material_selection = packSource.selection
  const chronicle = memberPhase(agent) === 'chronicleProvenance'
  const opening = chronicle && run.currentInput?.startsWith(vocab.marker.opening)
  const chronicleSources = chronicle ? scopeChronicleHistory(agentContext, opening, Boolean(memberOption(agent, 'sourceInputs'))) : undefined
  const turn = agent.systemPrompt?.includes('[[rare:')
    ? { input: run.currentInput ?? '', settled: worldHasPeople(run, agent, stateStore) } : undefined
  return {
    suppressAttachments: Boolean(chronicle && !opening),
    ...(packSource ? { packSource } : {}), ...(chronicle ? { chronicleSources } : {}), ...(focusedWorld ? { focusedWorld } : {}),
    ...(turn ? { turn } : {})
  }
}

/** Whether the world record names anyone present. An unreadable record counts as empty, which keeps the rare-case text. */
function worldHasPeople(run, agent, stateStore) {
  const { namespace, paths } = declarationFor(run.config)
  let present
  try {
    present = stateStore.read({ conversationId: run.conversationId, runId: run.runId, agentId: agent.id, namespace, path: paths.world }).value?.now?.present
  } catch {
    return false
  }
  return Array.isArray(present) ? present.length > 0 : typeof present === 'string' && present.trim() !== ''
}

/**
 * A chronicler sees only published prose. With sourceInputs each passage also carries the user message before it:
 * without it the chronicler cannot tell a user's own action from one the prose wrote for her (test Q flagged the
 * user's own handed-over sheet as written on her behalf).
 */
function scopeChronicleHistory(agentContext, opening, inputs) {
  const { sources } = agentContext
  const history = Array.isArray(sources.recent_history) ? sources.recent_history : []
  const published = opening ? [] : publishedSourceCatalog(history, { inputs })
  const omitted = new Set(['recent_history', 'full_history', ...(!opening ? ['current_input'] : [])])
  for (const category of omitted) delete sources[category]
  agentContext.categories = agentContext.categories.filter(category => !omitted.has(category))
  if (!opening) {
    sources.chronicle_sources = published
    agentContext.categories.push('chronicle_sources')
  }
  return published
}

const rareBlocks = /\[\[rare:([^\]]*)\]\]\r?\n?([\s\S]*?)\[\[\/rare\]\]\r?\n?/gu
const clerkBlocks = /\[\[clerk:(single|groups)\]\]\r?\n?([\s\S]*?)\[\[\/clerk\]\]\r?\n?/gu
const roleBlocks = /\[\[role:([^\]]*)\]\]\r?\n?([\s\S]*?)\[\[\/role\]\]\r?\n?/gu

/**
 * Keep the text a member needs this turn. A [[role:roles]] block stays only for a member whose extension role is
 * listed, so one shared text can carry a part for each member. A [[rare:markers]] block is dropped only on a turn
 * known to be ordinary: the input carries none of its markers and the world record has people. A
 * [[clerk:single|groups]] block follows the tools this activation gets. Anything unknown keeps the fuller text.
 */
function turnBlocks(prompt, agent, packet) {
  if (typeof prompt !== 'string' || !['[[rare:', '[[clerk:', '[[role:'].some(marker => prompt.includes(marker))) return prompt
  const turn = packet?.turn
  const single = Boolean(memberOption(agent, 'singleGroup') && packet?.packSource?.present.length === 1)
  const role = agent.execution?.extension?.role
  return prompt
    .replace(roleBlocks, (_block, roles, body) => roles.split(',').some(item => item.trim() === role) ? body : '')
    .replace(rareBlocks, (_block, markers, body) => turn?.settled &&
      !markers.split(',').some(marker => marker.trim() && turn.input.includes(marker.trim())) ? '' : body)
    .replace(clerkBlocks, (_block, kind, body) => kind === (single ? 'single' : 'groups') ? body : '')
    .replace(/(?:\r?\n){3,}/gu, '\n\n')
}

export function resolveSystemPrompt(agent, packet) {
  const prompt = turnBlocks(agent.systemPrompt, agent, packet)
  const resolved = packet?.scopedReview ? scopedReviewPrompt(prompt, packet.scopedReview, { directDraftReview: packet.directDraftReview === true,
      passageChoices: Boolean(packet.draftPassages), independentPremises: memberOption(agent, 'independentPremises') === true,
      draftLane: packet.draftLane })
      : memberOption(agent, 'focused') ? focusedWorldPrompt(prompt, packet?.focusedWorld) : prompt
  // Role blocks arrive inside inserted text, so their line breaks can meet a mode block's; keep one blank line.
  return typeof resolved === 'string' && agent.systemPrompt?.includes('[[role:') ? resolved.replace(/(?:\r?\n){3,}/gu, '\n\n') : resolved
}

export function contextGuidance(packet, config) {
  return packet?.focusedWorld ? declarationFor(config).texts.guidance.focusContext : undefined
}

export function toolGuidance(agent, packet, config) {
  const { guidance } = declarationFor(config).texts
  if (packet?.scopedReview === 'draft' && packet.directDraftReview) {
    const fields = memberOption(agent, 'reviewPresentation') && !packet.writerPresentationReview ? 'pass, issues, presentation' : 'pass, issues'
    return renderExtensionText(guidance.directDraftReview, { fields })
  }
  if (packet?.scopedReview) return guidance.scopedReview
  if (packet?.focusedWorld) {
    const file = agent.communication?.handoffs?.find(handoff => handoffHasRole(handoff, 'file', config))?.id ?? legacyHandoffId('file')
    return renderExtensionText(guidance.focusedWorld, { fileLabel: file[0].toUpperCase() + file.slice(1), fileRef: file + '#1' })
  }
  if (packet?.simulation) return guidance.simulation
  if (packet?.chronicleSource) return guidance.chronicle
  if (memberOption(agent, 'singleGroup') && packet?.packSource?.present.length === 1) return guidance.singleGroup
  if (memberOption(agent, 'lean') && agent.execution.extension.role === 'writer') {
    const access = packet?.stateToolAccess ?? []
    const paths = rows => rows.map(({ namespace, path }) => `${namespace}:${path}`).join(', ') || 'none'
    const readable = access.filter(item => item.read)
    // One request runs a whole verdict group, so only its first handoff is named.
    const groups = new Set()
    const handoffs = (agent.communication?.handoffs ?? []).filter(rule => !rule.group || (!groups.has(rule.group) && groups.add(rule.group)))
    return renderExtensionText(guidance.writer, {
      handoffs: handoffs.map(rule => `${rule.id} → ${rule.to}${rule.mode === 'notify' ? ' (rp_team_send)' : ''}`).join(', ') || 'none',
      readable: paths(readable), writable: paths(agent.outputAuthority.state ? access.filter(item => item.write) : []),
      collections: (config.memory?.collections ?? []).filter(collection => readable.some(item => item.namespace === collection.namespace && item.path === collection.path))
        .map(collection => collection.id).join(', ') || 'none'
    })
  }
}
