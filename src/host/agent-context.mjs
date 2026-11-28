import { extensions } from './extensions/index.mjs'
import { buildAgentContext, selectPointer } from './context-policy.mjs'
import { setPointerValue } from './context-world-adapter.mjs'
import { describeStateToolAccess, projectStateValueForAgent } from './state-store.mjs'
import { projectScopedRecords, resolveKnowledgeSubjects } from './knowledge-scopes.mjs'
import { citationCatalogContext } from './citations.mjs'
import { publishedSourceCatalog } from './provenance.mjs'
import { describeValueSchema } from '../shared/value-schema.mjs'
import { renderHandoffPrompt } from '../shared/handoff-prompt.mjs'

/** Build the host context categories from a captured roleplay snapshot. */
export function projectAvailableSources(context, { currentInput, attachments = [], worldState = {} } = {}) {
  const snapshot = context ?? {}
  const input = {
    text: currentInput ?? String(snapshot.currentUserInput ?? ''),
    attachments: attachments.map((part, index) => ({
      index, type: part.type, name: part.name ?? part.attachment?.name, mediaType: part.mediaType ?? part.attachment?.mediaType, id: part.attachment?.attachmentId ?? part.attachment?.id
    }))
  }
  return {
    current_input: input,
    recent_history: Array.isArray(snapshot.history) ? snapshot.history : [],
    full_history: Array.isArray(snapshot.history) ? snapshot.history : [],
    character_card: { id: snapshot.characterId ?? '', name: snapshot.characterName ?? '', persona: snapshot.persona ?? {} },
    worldbook: snapshot.settingLibrary ?? {},
    long_memory: worldState,
    scene_state: worldState.variables?.scene ?? {},
    hidden_state: worldState
  }
}

/** Pure source selection shared by runtime context construction and author preview. */
export function projectAgentContext(agent, availableSources, options = {}) {
  return buildAgentContext(agent, availableSources, options)
}

/** A metadata field selection must not implicitly grant the entire file. */
export function selectedAgentAttachments(agent, attachments = []) {
  const indexes = new Set()
  for (const selection of agent.context.sources.filter(source => source.type === 'current_input')) {
    if (selection.selector === undefined || selection.selector === '' || selection.selector === '/attachments') {
      for (let index = 0; index < Math.min(selection.limit ?? attachments.length, attachments.length); index++) indexes.add(index)
    } else {
      const match = /^\/attachments\/(\d+)$/u.exec(selection.selector)
      if (match && Number(match[1]) < attachments.length) indexes.add(Number(match[1]))
    }
  }
  return attachments.filter((_part, index) => indexes.has(index))
}

export function conditionState(run, agent, stateStore) {
  const projected = {}
  for (const trigger of agent.triggers.filter(item => item.type === 'condition')) {
    for (const ref of conditionRefs(trigger.condition)) {
      const { value } = stateStore.read({
        conversationId: run.conversationId, runId: run.runId, agentId: agent.id,
        namespace: ref.namespace, path: ref.path
      })
      projected[ref.namespace] = setPointerValue(projected[ref.namespace] ?? {}, ref.path, value)
    }
  }
  return projected
}

export function authorizedWorldState(run, agent, stateStore) {
  const projected = {}
  for (const permission of agent.statePermissions) {
    if (permission.namespace !== 'world' || !['read', 'readwrite'].includes(permission.access)) continue
    for (const definition of run.config.state.definitions.filter(item => item.namespace === 'world')) {
      const intersects = pathWithin(permission.path, definition.path) || pathWithin(definition.path, permission.path)
      if (!intersects) continue
      const path = pathWithin(definition.path, permission.path) ? permission.path : definition.path
      const { value } = stateStore.read({ conversationId: run.conversationId, runId: run.runId, agentId: agent.id, namespace: 'world', path })
      projected.world = setPointerValue(projected.world ?? {}, path, value)
    }
  }
  return projected.world ?? {}
}

export function makeSources(run, conversation) {
  const context = run.rawConversationContext ?? conversation
  return projectAvailableSources(context, { currentInput: run.currentInput, attachments: run.attachments })
}

/** Resolve explicit state fields without widening the access of a state read tool. */
export function projectStateSnapshot(agent, definitions, state) {
  return ({ namespace, path }) => {
    if (!definitions.some(definition => definition.namespace === namespace && pathWithin(definition.path, path))) {
      return { missing: { reason: 'The selected state path is not declared.' } }
    }
    if (!describeStateToolAccess(agent, [{ namespace, path }])[0]?.read) {
      return { missing: { reason: 'The selected state path is not readable by this member.' } }
    }
    const value = projectStateValueForAgent(agent, namespace, path, selectPointer(state?.[namespace], path))
    return value === undefined ? { missing: { reason: 'The selected state path has no value in this snapshot.' } }
      : { value: { namespace, path, value } }
  }
}

/** Resolve each declared scope using only the state and incoming data already available to this member. */
export function projectAgentKnowledge(agent, { config, readState, stateAvailable = true, requestData, characterName }) {
  const projections = new Map()
  for (const selection of agent.context.sources) {
    if (selection.type !== 'scoped_records') continue
    const scope = config.knowledge.scopes.find(item => item.id === selection.scope)
    const collection = config.memory.collections.find(item => item.id === scope.collection)
    const subjects = resolveKnowledgeSubjects(selection.subjects, { requestData, characterName })
    let missing
    if (!subjects?.length) {
      if (selection.subjects.fromRequest !== undefined) {
        const reason = requestData === undefined ? 'Incoming handoff data is needed for this scope.'
          : 'The selected incoming handoff path does not contain a subject name or list of subject names.'
        missing = { reasonCode: 'request-subjects-unresolved', reason, path: selection.subjects.fromRequest }
      } else missing = { reasonCode: 'character-unresolved', reason: 'The current snapshot has no character name.' }
    } else if (!stateAvailable) {
      missing = { reasonCode: 'state-unavailable', reason: 'The saved state snapshot is unavailable.' }
    }
    if (missing) {
      projections.set(selection, { missing })
      continue
    }
    const { namespace, path } = collection
    const records = readState(namespace, path)
    if (!Array.isArray(records)) {
      projections.set(selection, { missing: { reasonCode: 'collection-unavailable', reason: 'The configured collection is unavailable to this member.', path } })
      continue
    }
    const subjectMaps = Object.fromEntries((scope.subjectMaps ?? []).map(map => [map.path, readState(namespace, map.path)]))
    const readable = target => projectStateValueForAgent(agent, namespace, target, true) === true
    const value = projectScopedRecords(scope, subjects, records, subjectMaps, {
      isReadable: (index, relativePath) => readable(path + '/' + index + relativePath),
      isSubjectReadable: readable
    })
    projections.set(selection, { value })
  }
  return selection => projections.get(selection)
}

/** Published history can be selected in either scope. Avoid counting the same authorized projection twice. */
export function selectedPublishedSources(agentContext) {
  const rows = value => (Array.isArray(value) ? value : [value])
    .filter(item => item?.role === 'assistant' && typeof item.content === 'string')
  const full = rows(agentContext.sources.full_history)
  const recent = rows(agentContext.sources.recent_history)
  const remaining = new Map()
  for (const { content } of full) remaining.set(content, (remaining.get(content) ?? 0) + 1)
  const additional = recent.filter(({ content }) => {
    const count = remaining.get(content) ?? 0
    if (!count) return true
    remaining.set(content, count - 1)
    return false
  })
  return publishedSourceCatalog([...full, ...additional])
}

export function createChildContextData({ run, agent, stateStore, activation }) {
  const transaction = { conversationId: run.conversationId, runId: run.runId }
  const activationState = stateStore.snapshot(transaction)
  const activationVersions = stateStore.versionsSnapshot(transaction)
  const stateToolAccess = describeStateToolAccess(agent, run.config.state.definitions)
  const requestId = activation?.requestId
  const request = requestId && !activation.resumeFromRequestId && run.communication.getRequest?.(requestId)
  const handoffId = request?.to === agent.id && request.mode !== 'notify' ? request.handoffId : undefined
  const citation = handoffId && run.communication.citationBindingFor?.(requestId)
  const scopedRecords = projectAgentKnowledge(agent, {
    config: run.config, requestData: handoffId ? request.request?.data : undefined, characterName: run.sources?.character_card?.name,
    readState: (namespace, path) => projectStateValueForAgent(agent, namespace, path, selectPointer(activationState[namespace], path))
  })
  const scoped = extensions.context.scopedContext({ run, agent, stateStore, request, requestId, activationState, activationVersions, scopedRecords })
  if (scoped) {
    if (citation) attachCitationCatalog(scoped.agentContext, citation.catalog)
    return { ...scoped, handoffId }
  }
  const worldState = authorizedWorldState(run, agent, stateStore)
  const sources = {
    ...run.sources, hidden_state: worldState, long_memory: worldState,
    scene_state: worldState.variables?.scene ?? {}
  }
  const messages = extensions.context.selectMessages({ run, agent, request, requestId })
  const stateSnapshot = projectStateSnapshot(agent, run.config.state.definitions, activationState)
  const agentContext = projectAgentContext(agent, sources, { messages, drafts: run.drafts, scopedRecords, stateSnapshot })
  if (citation) attachCitationCatalog(agentContext, citation.catalog)
  const { suppressAttachments, ...extra } = extensions.context.extendContext({
    run, agent, stateStore, activation, activationVersions, request, requestId, agentContext
  })
  const attachments = suppressAttachments ? [] : structuredClone(selectedAgentAttachments(agent, run.attachments))
  return {
    activationState, activationVersions, stateToolAccess, agentContext, attachments, handoffId,
    ...extra
  }
}

function attachCitationCatalog(agentContext, catalog) {
  agentContext.sources.citation_catalog = citationCatalogContext(catalog)
  agentContext.categories.push('citation_catalog')
}

export function childPolicy(agent, run, activation, pendingChildren) {
  const packet = pendingChildren && [...pendingChildren.values()].find(item => item.agentId === agent.id && item.activationNo === activation)
  const context = packet?.agentContext?.sources ?? {}
  const policy = [
    // No run id here: the system message stays identical across turns, so the provider can cache it.
    `You are configured agent “${agent.name}” (id ${agent.id}).`,
    renderHandoffPrompt(extensions.context.resolveSystemPrompt(agent, packet), packet?.handoffId),
    extensions.context.contextGuidance(packet, run.config) ??
      'Use only the context categories explicitly supplied below. Do not infer or request access to omitted parent history, role cards, hidden state, variables, world books, or attachments.',
    `Agent context categories: ${Object.keys(context).join(', ') || '(none)'}.`,
    teamToolGuidance(agent, run, packet),
    agent.id === run.outputAgentId && agent.outputAuthority.user
      ? 'You are the only user-output agent. Publish exactly one final response with rp_team_publish.'
      : `Only configured output agent ${run.outputAgentId} may publish with rp_team_publish; you are not that agent.`
  ].filter(Boolean)
  return policy.join('\n\n')
}

function teamToolGuidance(agent, run, packet) {
  const guidance = extensions.context.toolGuidance(agent, packet, run.config)
  if (guidance) return guidance
  const lines = [`Team tools for ${agent.id}:`]
  lines.push('Use rp_team_read_context({ source, path }) or rp_team_search_context({ source, query }) to inspect only your configured context. Read authorized file contents with rp_team_read_attachment({ index, offset }). Paths are relative to the filtered packet. ElecKoi native product tools and update_roleplay_plan are unavailable; do not use them. Write variables/settings through declared world state paths with rp_team_write_state, never host tools.')
  const targets = run.communication.targetsFor(agent.id)
  const stateToolAccess = packet?.stateToolAccess ?? []
  const hasDraftContext = packet?.agentContext?.categories?.includes('drafts') === true
  if (agent.outputAuthority.internal) {
    lines.push('Use rp_team_submit_internal with a non-empty summary (required) and optional structured data for orchestration results.')
    lines.push(targets.sendTo.length
      ? `You may send with rp_team_send only to: ${targets.sendTo.join(', ')}.`
      : 'You have no authorized rp_team_send targets.')
    const outboundHandoffs = Array.isArray(targets.handoffs) ? targets.handoffs : (agent.communication.handoffs ?? [])
    if (outboundHandoffs.length) {
      lines.push(`Configured handoffs: ${outboundHandoffs.map(handoff => formatHandoff(handoff, run.config)).join(' ')}`)
      lines.push('Use the exact handoffId for a configured target. A target with declared handoffs cannot be called by omitting handoffId. Use rp_team_send({ to, handoffId, summary, data }) for notify; use rp_team_request({ to, handoffId, summary, data }) for await/resume. Legacy body calls remain available only where no handoff contract applies.')
      lines.push('Handoff modes: notify sends a message and returns immediately without scheduling the target; await blocks this native tool call, then resumes this same Session with the target’s validated terminal {summary,data}; resume queues a later activation after this activation and the target finish. The target’s terminal result is delivered back automatically; do not poll, add an after dependency, or send an extra rp_team_send to return it.')
      if (outboundHandoffs.some(isGenericVerdictGroup)) {
        lines.push('For a verdict group, use rp_team_request with one configured handoffId. The host runs the whole group and returns its combined verdict.')
      }
      if (outboundHandoffs.some(rule => rule.redo && !rule.extensionRole)) {
        lines.push('For a handoff marked redo:true, use rp_team_request once. The host handles the configured retries and review.')
      }
      if (new Set(outboundHandoffs.filter(rule => rule.mode === 'await' && rule.parallel && !rule.redo && !isGenericVerdictGroup(rule)).map(rule => rule.to)).size > 1) {
        lines.push('Use rp_team_request_many({ requests: [{ to, handoffId, summary, data }, ...] }) for independent await handoffs marked parallel:true to distinct agents. Start them in one call when their inputs are ready. Its results follow the input order and each has a handoffId, status and a successful {summary,data} result or {error: {code,message}}. Keep a handoff that needs another result in a later call.')
      }
      lines.push('Handoff selectors project the {summary,data} envelope: omitted selectors pass the whole envelope, an empty selector list passes no fields, and a non-empty list passes only those JSON Pointer fields.')
    } else {
      lines.push(targets.requestTo.length
        ? `You may queue legacy rp_team_request only to: ${targets.requestTo.join(', ')}. A legacy request notifies the target and returns immediately; do not wait or poll for its result in this activation. Finish this activation so the scheduler can run the target; consume its message in a later activation.`
        : 'You have no authorized rp_team_request targets.')
    }
  } else {
    lines.push('Internal messages, activation requests, and internal-result submissions are unavailable to this agent.')
  }

  const incomingHandoffs = Array.isArray(targets.incomingHandoffs) ? targets.incomingHandoffs.filter(item => item.mode !== 'notify') : []
  if (incomingHandoffs.length) {
    lines.push(`Incoming handoffs: ${incomingHandoffs.map(formatIncomingHandoff).join(' ')}`)
    lines.push(agent.outputAuthority.internal
      ? 'For an incoming handoff with a responseSchema, return the terminal result through rp_team_submit_internal({ summary, data }). A submission that breaks the responseSchema is rejected with every problem listed; fix them all and submit again. Without a responseSchema, your terminal assistant text is captured as summary. The requester receives the terminal result automatically; do not send an extra rp_team_send.'
      : 'This agent has no rp_team_submit_internal tool. An incoming handoff with a responseSchema cannot succeed because that contract requires typed {summary,data}; without responseSchema, terminal assistant text is captured as summary and returned automatically. Do not send an extra rp_team_send.')
    if (agent.outputAuthority.internal && incomingHandoffs.some(item => item.terminal)) {
      lines.push('For a handoff marked terminal:true, finish all other tools before calling rp_team_submit_internal. The first accepted result ends this activation immediately.')
    }
  }

  // Only requests a member sent can be referenced, so a member without outbound handoffs gets no reference guidance.
  const outbound = Array.isArray(targets.handoffs) ? targets.handoffs : []
  const referenceHandoffs = [...outbound, ...incomingHandoffs].filter(item => item.references)
  if (agent.outputAuthority.internal && outbound.length && referenceHandoffs.length) {
    lines.push(`Handoff references (${[...new Set(referenceHandoffs.map(item => item.id))].join(', ')}): every handoff result you receive carries a ref such as "ask-file#1" (your 1st ask-file request this run). In data for a handoff marked references:true you may write {"$ref": "ask-file#1"} instead of copying that result's data; add "pointer": "/groups" to take one part of it, or "side": "request" to forward the data you sent in that request. The host replaces the reference with the exact original before validation, so never re-type what a reference can carry. Only requests you sent in this run can be referenced.`)
  }

  if (agent.outputAuthority.draft) {
    lines.push('Save a private draft with rp_team_save_draft({ text: "..." });')
    lines.push(hasDraftContext
      ? 'This activation has a drafts source: you can read your own drafts; peer drafts still require sharing plus the configured source agentIds and receive permission.'
      : 'This activation has no readable drafts source. Saving still works, but configure a drafts context source before expecting a later activation to read draft contents.')
    if (targets.sendTo.length) {
      lines.push(`Share a draft only with an authorized recipient, for example rp_team_save_draft({ text: "...", visibleTo: ["${targets.sendTo[0]}"] });.`)
    }
  }

  const readable = stateToolAccess.filter(item => item.read)
  const versionable = stateToolAccess.filter(item => item.version)
  const writable = agent.outputAuthority.state ? stateToolAccess.filter(item => item.write) : []
  if (readable.length) lines.push(`Read only these declared state paths with rp_team_read_state: ${readable.map(formatStatePath).join(', ')}.`)
  if (versionable.length) {
    lines.push(`CAS versions are available without revealing values for: ${versionable.map(formatStatePath).join(', ')}; use rp_team_state_version before a permitted write.`)
  }
  if (writable.length) {
    lines.push(`Write only these declared paths with rp_team_write_state after reading the current version: ${writable.map(formatStatePath).join(', ')}. Include that expectedVersion and do not mutate product state directly.`)
    // An empty default array shows a member nothing about the items it must write, so spell out declared shapes.
    const shapes = writable.flatMap(item => {
      const definition = run.config?.state?.definitions?.find(row => row.namespace === item.namespace && row.path === item.path)
      return definition?.valueSchema ? [`${formatStatePath(item)} ${describeValueSchema(definition.valueSchema)}`] : []
    })
    if (shapes.length) {
      lines.push(`Declared value shapes (* marks a required key; a write below one of these paths must keep the whole value valid): ${shapes.join('; ')}.`)
    }
    lines.push('Remove a permitted object property with rp_team_remove_state({ namespace, path, expectedVersion }); whole namespaces and world setting files cannot be removed.')
  } else if (agent.outputAuthority.state) {
    lines.push('You have no state paths that can be safely replaced with rp_team_write_state.')
  }
  return lines.join('\n')
}

function formatStatePath({ namespace, path }) { return JSON.stringify({ namespace, path }) }

function isGenericVerdictGroup(handoff) {
  return Boolean(handoff.group && !handoff.extensionRole)
}

function verdictGuidance(handoff) {
  if (!handoff.verdict || handoff.extensionRole) return {}
  return { verdict: handoff.verdict, ...(handoff.group ? { group: handoff.group } : {}) }
}

function formatHandoff(value, config) {
  const handoff = value?.handoff ?? value
  return JSON.stringify({
    id: handoff.id, to: handoff.to, mode: handoff.mode,
    ...(extensions.handoffs.handoffMode(handoff, 'materialPack')
      ? extensions.handoffs.materialPackGuidance(config)
      : { requestSchema: handoff.requestSchema, requestSelectors: extensions.handoffs.authoredReviewSelectors(handoff) }),
    responseSchema: handoff.responseSchema, responseSelectors: handoff.responseSelectors,
    timeoutMs: handoff.timeoutMs, onFailure: handoff.onFailure,
    ...(handoff.references ? { references: true } : {}), ...(handoff.terminal ? { terminal: true } : {}),
    ...(handoff.parallel ? { parallel: true } : {}),
    ...(handoff.redo && !handoff.extensionRole ? { redo: true } : {}),
    ...verdictGuidance(handoff)
  })
}

function formatIncomingHandoff(value) {
  const handoff = value?.handoff ?? value
  return JSON.stringify({
    from: value.from, id: handoff.id, mode: handoff.mode,
    requestSchema: handoff.requestSchema, responseSchema: handoff.responseSchema,
    requestSelectors: extensions.handoffs.authoredReviewSelectors(handoff), responseSelectors: handoff.responseSelectors,
    timeoutMs: handoff.timeoutMs, onFailure: handoff.onFailure,
    ...(handoff.references ? { references: true } : {}), ...(handoff.terminal ? { terminal: true } : {}),
    ...verdictGuidance(handoff)
  })
}

export function childPrompt(agent, run, agentContext, activationNo, pendingChildren) {
  return [{ type: 'text', text: [
    // The member's instructions already reach it as the scoped system-prompt section; only the run identity is new here.
    `You are configured agent “${agent.name}” (id ${agent.id}) for run ${run.runId}, activation ${activationNo}.`,
    'Filtered context packet:', JSON.stringify(agentContext.sources, null,
      agentContext.sources.world_last_beat || agentContext.sources.world_source_lookup || agentContext.sources.review_passages ? undefined : 2)
  ].join('\n\n') }]
}

function pathWithin(parent, child) { return parent === '' || parent === child || child.startsWith(`${parent}/`) }

function conditionRefs(condition) {
  if (!condition) return []
  if (condition.op === 'all' || condition.op === 'any') return condition.conditions.flatMap(conditionRefs)
  if (condition.op === 'not') return conditionRefs(condition.condition)
  return [{ namespace: condition.namespace, path: condition.path }]
}
