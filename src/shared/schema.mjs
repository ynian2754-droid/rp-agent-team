import { allowsSummarylessSubmit, legacyExecutionKeys, legacyHandoffFlags, legacyHandoffKeys, legacyMinimumPluginPatch, legacyProvenanceOperation,
  normalizeTeamExtensions, normalizeLegacyFlags, normalizeLegacyPhase, normalizeLegacyReview, extensionMinimumVersion, portableExtensions,
  usesExtensionDeclaration, usesLegacyReviewTransport } from './extensions/lived-history.mjs'
import { compileSubmitParameters, declaresSubmitBatchField, formatValueIssues, isJsonValue, normalizeValueSchema, submitParameterSchema, usesExtendedValueSchema,
  validateValueSchema, valueSchemaAtPath } from './value-schema.mjs'
import { normalizeAuthorParameters, usesParameterInsertions, usesParameterStructure } from './author-parameters.mjs'
import { normalizeMemoryConfig } from './memory.mjs'
import { hasHandoffPromptSections } from './handoff-prompt.mjs'
export { normalizeValueSchema, validateValueSchema } from './value-schema.mjs'
export { portableExtensions, usesExtensionDeclaration }

const PARAMETER_NAMES = new Set(['temperature', 'topP', 'maxTokens', 'reasoningEffort'])
const CONTEXT_TYPES = new Set([
  'current_input', 'recent_history', 'full_history', 'character_card', 'worldbook',
  'long_memory', 'scene_state', 'agent_messages', 'drafts', 'hidden_state', 'scoped_records', 'state_snapshot'
])
const ACCESS = new Set(['none', 'read', 'write', 'readwrite'])
const VALUE_TYPES = new Set(['any', 'string', 'number', 'boolean', 'object', 'array', 'null'])
const FAILURE_POLICIES = new Set(['continue', 'stop'])
const CONDITION_OPERATORS = new Set(['eq', 'ne', 'gt', 'gte', 'lt', 'lte'])
const DEFAULT_LIMITS = Object.freeze({ concurrency: 4, maxActivations: 32, maxPerAgent: 3, maxDepth: 4 })

export function teamError(code, message) {
  return Object.assign(new Error(message), { code })
}

export function createAgent(overrides = {}) {
  const base = {
    id: 'agent',
    name: 'Agent',
    description: '',
    systemPrompt: '',
    modelRef: 'inherit',
    parameters: {},
    presetId: '',
    capabilities: [],
    compaction: {},
    triggers: [{ type: 'always' }],
    context: { sources: [{ type: 'current_input' }, { type: 'recent_history' }] },
    communication: { sendTo: [], receiveFrom: [], requestTo: [], requestFrom: [] },
    statePermissions: [],
    outputAuthority: { internal: true, draft: true, state: false, user: false },
    execution: { after: [], onFailure: 'continue', trustedTools: [] },
    ...overrides
  }
  return {
    ...base,
    context: { sources: base.context?.sources ?? [] },
    communication: { sendTo: [], receiveFrom: [], requestTo: [], requestFrom: [], ...(base.communication ?? {}) },
    outputAuthority: { internal: true, draft: true, state: false, user: false, ...(base.outputAuthority ?? {}) },
    execution: { after: [], onFailure: 'continue', trustedTools: [], ...(base.execution ?? {}) }
  }
}

export function defaultTeamConfig() {
  return normalizeTeamConfig({
    schemaVersion: 2,
    id: 'roleplay-team',
    name: 'Roleplay Team',
    version: '1.0.0',
    metadata: {},
    agents: [
      createAgent({
        id: 'agent-1', name: 'Agent 1', description: 'Notice the details that should guide the next scene.',
        systemPrompt: 'Review the current input and recent history. Identify relevant character, continuity, and scene details. Send a concise context note to Agent 2; do not write the user-facing scene.',
        context: { sources: [{ type: 'current_input' }, { type: 'recent_history' }, { type: 'character_card' }] },
        communication: { sendTo: ['agent-2'], receiveFrom: ['agent-2'], requestTo: ['agent-2'], requestFrom: [] },
        outputAuthority: { internal: true, draft: true, state: true, user: false }
      }),
      createAgent({
        id: 'agent-2', name: 'Agent 2', description: 'Continue the scene using the supplied context.',
        systemPrompt: 'Write a natural roleplay continuation grounded in the current character and scene. Use Agent 1’s context note, preserve the established voice, and return the finished scene for the user.',
        triggers: [{ type: 'always' }],
        context: { sources: [
          { type: 'current_input' }, { type: 'recent_history' }, { type: 'character_card' },
          { type: 'agent_messages', agentIds: ['agent-1'] }
        ] },
        communication: { sendTo: ['agent-1'], receiveFrom: ['agent-1'], requestTo: [], requestFrom: ['agent-1'] },
        execution: { after: ['agent-1'], onFailure: 'continue', trustedTools: [] },
        outputAuthority: { internal: true, draft: true, state: true, user: true }
      })
    ],
    state: { definitions: [] },
    execution: { ...DEFAULT_LIMITS },
    output: { agentId: 'agent-2' }
  })
}

export function examplePresets() {
  const generic = defaultTeamConfig()
  const asymmetric = normalizeTeamConfig({
    schemaVersion: 2,
    id: 'asymmetric-example',
    name: 'Asymmetric Coordination Example',
    version: '1.0.0',
    metadata: { example: true },
    agents: [
      createAgent({
        id: 'agent-1', name: 'World Observer',
        description: 'Read private world truth and turn relevant details into a safe observation for the perception agent.',
        systemPrompt: 'Read declared world truth and form a concise observation for Perception. If a prior memory would help, request Long Memory with rp_team_request; a request only queues work, so do not wait or poll during this activation. Finish this activation so the scheduler can run the requested work before Perception, then send only safe observations. Never send raw hidden state to the scene actor or write the user-facing scene.',
        context: { sources: [{ type: 'current_input' }, { type: 'recent_history' }, { type: 'hidden_state', selector: '/variables/truth' }] },
        communication: { sendTo: ['agent-2', 'agent-3'], receiveFrom: [], requestTo: ['agent-2'], requestFrom: [] },
        statePermissions: [
          { namespace: 'world', path: '/variables/truth', access: 'read' },
          { namespace: 'world', path: '/variables/memory', access: 'read' },
          { namespace: 'shared', path: '/observations/agent-1', access: 'write' }
        ],
        outputAuthority: { internal: true, draft: true, state: true, user: false }
      }),
      createAgent({
        id: 'agent-2', name: 'Long Memory',
        description: 'Retrieve only the prior memories relevant to this scene and share a short excerpt when requested.',
        systemPrompt: 'When requested, select only the few long-term memories that matter to the current scene and preserve their source and uncertainty. Send the concise result to Perception with rp_team_send before returning. You are intentionally skipped when no memory lookup is needed.',
        triggers: [{ type: 'requested_by_agent', from: ['agent-1'] }],
        context: { sources: [{ type: 'long_memory', selector: '/variables/memory' }, { type: 'current_input' }] },
        communication: { sendTo: ['agent-3'], receiveFrom: ['agent-1'], requestTo: [], requestFrom: ['agent-1'] },
        statePermissions: [
          { namespace: 'world', path: '/variables/memory', access: 'read' },
          { namespace: 'shared', path: '/memory-context/agent-2', access: 'write' }
        ],
        outputAuthority: { internal: true, draft: true, state: true, user: false }
      }),
      createAgent({
        id: 'agent-3', name: 'Perception',
        description: 'Transform world observations and optional memories into a character’s subjective view.',
        systemPrompt: 'You do not have direct access to private world truth. Wait for the Observer and any requested Long Memory activation to settle, then transform their messages into what the character might notice, believe, or misunderstand. If memory was not requested or its activation failed, continue from the available observation without inventing a memory result. Keep beliefs separate from facts.',
        triggers: [{ type: 'always' }],
        execution: { after: ['agent-1', 'agent-2'], onFailure: 'continue', trustedTools: [] },
        context: { sources: [{ type: 'current_input' }, { type: 'recent_history' }, { type: 'character_card' }, { type: 'agent_messages', agentIds: ['agent-1', 'agent-2'] }] },
        communication: { sendTo: ['agent-4'], receiveFrom: ['agent-1', 'agent-2'], requestTo: [], requestFrom: [] },
        statePermissions: [
          { namespace: 'shared', path: '/observations/agent-1', access: 'read' },
          { namespace: 'shared', path: '/memory-context/agent-2', access: 'read' },
          { namespace: 'shared', path: '/perceptions/agent-3', access: 'readwrite' }
        ],
        outputAuthority: { internal: true, draft: false, state: true, user: false }
      }),
      createAgent({
        id: 'agent-4', name: 'Scene Actor',
        description: 'Write the user-facing scene using character perceptions and relevant memories.',
        systemPrompt: 'Write the finished roleplay scene from the character’s available perspective. Use observations as clues and memories as recollections; either may be incomplete or mistaken. You have no access to hidden world truth. Preserve the established character voice.',
        triggers: [{ type: 'always' }],
        execution: { after: ['agent-3'], onFailure: 'continue', trustedTools: [] },
        context: { sources: [{ type: 'current_input' }, { type: 'recent_history' }, { type: 'character_card' }, { type: 'agent_messages', agentIds: ['agent-2', 'agent-3'] }] },
        communication: { sendTo: [], receiveFrom: ['agent-2', 'agent-3'], requestTo: [], requestFrom: [] },
        statePermissions: [
          { namespace: 'shared', path: '/perceptions/agent-3', access: 'read' },
          { namespace: 'shared', path: '/memory-context/agent-2', access: 'read' }
        ],
        outputAuthority: { internal: true, draft: true, state: false, user: true }
      })
    ],
    state: { definitions: [
      { namespace: 'world', path: '/variables/truth', type: 'object', default: { visitor: 'Mara', purpose: 'She left a warning.' } },
      { namespace: 'world', path: '/variables/memory', type: 'array', default: [] },
      { namespace: 'shared', path: '/observations/agent-1', type: 'object', default: {} },
      { namespace: 'shared', path: '/memory-context/agent-2', type: 'array', default: [] },
      { namespace: 'shared', path: '/perceptions/agent-3', type: 'object', default: { belief: 'The visitor may be a courier.' } },
      { namespace: 'shared', path: '/drafts/scene', type: 'string', default: '' }
    ] },
    execution: { ...DEFAULT_LIMITS },
    output: { agentId: 'agent-4' }
  })
  return [generic, asymmetric]
}

export function migrateV1ToV2(value) {
  if (!isRecord(value) || !value.lead || !Array.isArray(value.members)) {
    throw teamError('RP_TEAM_INVALID_CONFIG', 'Legacy team config requires a lead and members array')
  }
  if (value.members.length < 2) throw teamError('RP_TEAM_INVALID_CONFIG', 'Legacy roleplay teams require at least two members')

  const leadId = identifier(value.lead.id, 'legacy lead id')
  const roster = [value.lead, ...value.members]
  const ids = new Set()
  for (const member of roster) {
    const id = identifier(member?.id, 'legacy member id')
    if (ids.has(id)) throw teamError('RP_TEAM_INVALID_CONFIG', `Duplicate legacy member id: ${id}`)
    ids.add(id)
  }
  const teammateIds = value.members.map(member => identifier(member?.id, 'legacy member id'))
  const requiredAgentIds = roster.filter(member => member.required === true).map(member => member.id)
  const agents = roster.map((member, index) => {
    const isLead = index === 0
    const task = textOrEmpty(member.task, 'legacy task')
    const systemPrompt = [textOrEmpty(member.systemPrompt, 'systemPrompt'), task ? `Legacy task: ${task}` : ''].filter(Boolean).join('\n\n')
    const trustedTools = Array.isArray(member.capabilities)
      ? member.capabilities.filter(capability => capability?.enabled === true).map(capability => capability.id)
      : []
    const sources = [
      { type: 'current_input' }, { type: 'recent_history' }, { type: 'character_card' },
      { type: 'worldbook' }, { type: 'scene_state' }, { type: 'hidden_state' }
    ]
    if (member.context === 'fork' || (member.context === undefined && isLead)) sources.push({ type: 'full_history' })
    return createAgent({
      id: identifier(member.id, 'legacy member id'),
      name: text(member.name, 'legacy member name'),
      description: task,
      systemPrompt,
      modelRef: member.modelRef ?? 'inherit',
      parameters: member.parameters ?? {},
      presetId: member.presetId ?? '',
      capabilities: Array.isArray(member.capabilities) ? member.capabilities : [],
      compaction: member.compaction ?? {},
      triggers: [{ type: 'always' }],
      context: { sources },
      communication: isLead
        ? { sendTo: teammateIds, receiveFrom: teammateIds, requestTo: teammateIds, requestFrom: [] }
        : { sendTo: [leadId], receiveFrom: [leadId], requestTo: [], requestFrom: [leadId] },
      statePermissions: [{ namespace: 'world', path: '', access: 'readwrite' }],
      outputAuthority: { internal: true, draft: true, state: true, user: isLead },
      execution: {
        after: isLead ? teammateIds : [],
        onFailure: member.required === true ? 'stop' : 'continue',
        trustedTools
      }
    })
  })

  return normalizeTeamConfig({
    schemaVersion: 2,
    id: 'migrated-roleplay-team',
    name: 'Migrated Roleplay Team',
    version: '1.0.0',
    metadata: { migration: 'rp-team-config-v1', fixedLegacyTopology: true, requiredAgentIds },
    agents,
    state: { definitions: [{ namespace: 'world', path: '', type: 'object' }] },
    execution: { ...DEFAULT_LIMITS },
    output: { agentId: leadId }
  })
}

export function normalizeTeamConfig(value) {
  if (!isRecord(value) || value.schemaVersion !== 2) {
    throw teamError('RP_TEAM_INVALID_CONFIG', 'Team config must use schemaVersion 2')
  }
  rejectUnknown(value, ['schemaVersion', 'id', 'name', 'version', 'metadata', 'agents', 'state', 'execution', 'output', 'authorParameters', 'memory', 'knowledge', 'presentation', 'extensions'], 'Team config')
  if (!Array.isArray(value.agents) || value.agents.length === 0) {
    throw teamError('RP_TEAM_INVALID_CONFIG', 'Team config requires at least one agent')
  }
  const agents = value.agents.map(normalizeAgent)
  const agentIds = new Set()
  for (const agent of agents) {
    if (agentIds.has(agent.id)) throw teamError('RP_TEAM_INVALID_CONFIG', `Duplicate agent id: ${agent.id}`)
    agentIds.add(agent.id)
  }

  const state = normalizeState(value.state ?? { definitions: [] })
  for (const definition of state.definitions) {
    if (definition.namespace.startsWith('private:') && !agentIds.has(definition.namespace.slice('private:'.length))) {
      throw teamError('RP_TEAM_INVALID_CONFIG', `State definition references unknown private agent ${definition.namespace.slice('private:'.length)}`)
    }
  }
  for (const agent of agents) validateAgentReferences(agent, agentIds, state.definitions)
  validateExecutionGraph(agents)

  const execution = normalizeLimits(value.execution ?? {})
  const output = normalizeOutput(value.output, agents)
  const memory = value.memory === undefined ? undefined : normalizeMemoryConfig(value.memory, agents, state.definitions)
  const knowledge = value.knowledge === undefined ? undefined : normalizeKnowledge(value.knowledge, memory, state.definitions)
  const presentation = value.presentation === undefined ? undefined : normalizePresentation(value.presentation, memory, state.definitions)
  validateKnowledgeSources(agents, knowledge)
  const config = {
    schemaVersion: 2,
    id: identifier(value.id, 'team id'),
    name: text(value.name, 'team name'),
    version: text(value.version, 'team version'),
    metadata: cloneJsonRecord(value.metadata ?? {}, 'Team metadata'),
    agents,
    state,
    execution,
    output,
    ...(value.authorParameters === undefined ? {} : { authorParameters: normalizeAuthorParameters(value.authorParameters, agents, state.definitions, output.agentId) }),
    ...(memory === undefined ? {} : { memory }),
    ...(knowledge === undefined ? {} : { knowledge }),
    ...(presentation === undefined ? {} : { presentation }),
    ...(value.extensions === undefined ? {} : { extensions: value.extensions })
  }
  const invalid = message => teamError('RP_TEAM_INVALID_CONFIG', message)
  const normalized = normalizeTeamExtensions(config, invalid)
  const byId = new Map(normalized.agents.map(agent => [agent.id, agent]))
  for (const [index, agent] of normalized.agents.entries()) {
    const { provenance, submitSchema } = agent.execution
    if (provenance) {
      validateProvenanceBinding(provenance, submitSchema, `agents[${index}].execution.provenance`, legacyProvenanceOperation(agent))
    }
    for (const handoff of agent.communication.handoffs ?? []) {
      if (handoff.submitSchema && !allowsSummarylessSubmit(handoff, byId.get(handoff.to))) {
        validateSubmitSummary(handoff.submitSchema, `Handoff ${handoff.id}.submitSchema`)
      }
    }
    validateVerdictGroups(agent, byId)
    validateRedoLinks(agent)
  }
  return normalized
}

function normalizeAgent(value, index) {
  if (!isRecord(value)) throw teamError('RP_TEAM_INVALID_CONFIG', 'Each agent must be an object')
  rejectUnknown(value, [
    'id', 'name', 'description', 'systemPrompt', 'modelRef', 'parameters', 'presetId', 'capabilities', 'compaction',
    'triggers', 'context', 'communication', 'statePermissions', 'outputAuthority', 'execution'
  ], 'Agent')

  const base = createAgent()
  const candidate = { ...base, ...value, outputAuthority: { ...base.outputAuthority, ...(value.outputAuthority ?? {}) } }
  const modelRef = candidate.modelRef
  if (modelRef !== 'inherit' && (!isRecord(modelRef) || !text(modelRef.provider, 'model provider') || !text(modelRef.model, 'model id'))) {
    throw teamError('RP_TEAM_INVALID_CONFIG', `Agent ${candidate.name ?? candidate.id} has an invalid modelRef`)
  }
  if (modelRef !== 'inherit') rejectUnknown(modelRef, ['provider', 'model'], 'modelRef')

  return {
    id: identifier(candidate.id, 'agent id'),
    name: text(candidate.name, 'agent name'),
    description: textOrEmpty(candidate.description, 'agent description'),
    systemPrompt: textOrEmpty(candidate.systemPrompt, 'systemPrompt'),
    modelRef: modelRef === 'inherit' ? 'inherit' : { provider: text(modelRef.provider, 'model provider'), model: text(modelRef.model, 'model id') },
    parameters: normalizeParameters(candidate.parameters),
    presetId: textOrEmpty(candidate.presetId, 'presetId'),
    capabilities: normalizeCapabilities(candidate.capabilities),
    compaction: normalizeCompaction(candidate.compaction),
    triggers: normalizeTriggers(candidate.triggers),
    context: normalizeContext(candidate.context, `agents[${index}].context`),
    communication: normalizeCommunication(candidate.communication, `agents[${index}].communication`),
    statePermissions: normalizeStatePermissions(candidate.statePermissions),
    outputAuthority: normalizeAuthority(candidate.outputAuthority),
    execution: normalizeAgentExecution(candidate.execution, `agents[${index}].execution`)
  }
}

function normalizeParameters(value = {}) {
  if (!isRecord(value)) throw teamError('RP_TEAM_INVALID_CONFIG', 'Agent parameters must be an object')
  const unsupported = Object.keys(value).filter(key => !PARAMETER_NAMES.has(key))
  if (unsupported.length) throw teamError('RP_TEAM_INVALID_CONFIG', `Unsupported model parameters: ${unsupported.join(', ')}`)
  const result = {}
  for (const [key, candidate] of Object.entries(value)) {
    if (key === 'temperature' && (!Number.isFinite(candidate) || candidate < 0 || candidate > 2)) {
      throw teamError('RP_TEAM_INVALID_CONFIG', 'temperature must be between 0 and 2')
    }
    if (key === 'topP' && (!Number.isFinite(candidate) || candidate < 0 || candidate > 1)) {
      throw teamError('RP_TEAM_INVALID_CONFIG', 'topP must be between 0 and 1')
    }
    if (key === 'maxTokens' && (!Number.isSafeInteger(candidate) || candidate < 1)) {
      throw teamError('RP_TEAM_INVALID_CONFIG', 'maxTokens must be a positive integer')
    }
    if (key === 'reasoningEffort' && (typeof candidate !== 'string' || !candidate.trim())) {
      throw teamError('RP_TEAM_INVALID_CONFIG', 'reasoningEffort must be non-empty text')
    }
    result[key] = candidate
  }
  return result
}

function normalizeCapabilities(value = []) {
  if (!Array.isArray(value)) throw teamError('RP_TEAM_INVALID_CONFIG', 'capabilities must be an array')
  return value.map(item => {
    if (!isRecord(item) || typeof item.enabled !== 'boolean') throw teamError('RP_TEAM_INVALID_CONFIG', 'Each capability requires an enabled flag')
    rejectUnknown(item, ['id', 'enabled'], 'Capability')
    return { id: text(item.id, 'capability id'), enabled: item.enabled }
  })
}

function normalizeCompaction(value = {}) {
  if (!isRecord(value)) throw teamError('RP_TEAM_INVALID_CONFIG', 'compaction must be an object')
  rejectUnknown(value, ['historyCompactionInstructions', 'autoCompactTokenLimit'], 'Compaction')
  const result = {}
  if (Object.hasOwn(value, 'historyCompactionInstructions')) result.historyCompactionInstructions = textOrEmpty(value.historyCompactionInstructions, 'compaction instructions')
  if (Object.hasOwn(value, 'autoCompactTokenLimit')) {
    if (!Number.isSafeInteger(value.autoCompactTokenLimit) || value.autoCompactTokenLimit < 1) {
      throw teamError('RP_TEAM_INVALID_CONFIG', 'autoCompactTokenLimit must be a positive integer')
    }
    result.autoCompactTokenLimit = value.autoCompactTokenLimit
  }
  return result
}

function normalizeTriggers(value = []) {
  if (!Array.isArray(value)) throw teamError('RP_TEAM_INVALID_CONFIG', 'triggers must be an array')
  const ids = new Set()
  return value.map(trigger => {
    if (!isRecord(trigger)) throw teamError('RP_TEAM_INVALID_CONFIG', 'Each trigger must be an object')
    const extra = {}
    if (trigger.id !== undefined) {
      extra.id = identifier(trigger.id, 'trigger id')
      if (ids.has(extra.id)) throw teamError('RP_TEAM_INVALID_CONFIG', `Duplicate trigger id: ${extra.id}`)
      ids.add(extra.id)
    }
    if (trigger.cooldownTurns !== undefined) {
      if (!Number.isSafeInteger(trigger.cooldownTurns) || trigger.cooldownTurns < 0) throw teamError('RP_TEAM_INVALID_CONFIG', 'cooldownTurns must be a non-negative integer')
      extra.cooldownTurns = trigger.cooldownTurns
    }
    const allowed = ['id', 'cooldownTurns']
    if (trigger.type === 'always' || trigger.type === 'manual') {
      rejectUnknown(trigger, ['type', ...allowed], 'Trigger')
      return { type: trigger.type, ...extra }
    }
    if (trigger.type === 'requested_by_agent') {
      rejectUnknown(trigger, ['type', 'from', ...allowed], 'Trigger')
      return { type: trigger.type, from: normalizeAllowlist(trigger.from ?? [], 'trigger.from'), ...extra }
    }
    if (trigger.type === 'condition') {
      rejectUnknown(trigger, ['type', 'condition', ...allowed], 'Trigger')
      return { type: trigger.type, condition: normalizeCondition(trigger.condition), ...extra }
    }
    if (trigger.type === 'periodic') {
      rejectUnknown(trigger, ['type', 'every', 'offset', ...allowed], 'Trigger')
      if (!Number.isSafeInteger(trigger.every) || trigger.every < 1 || !Number.isSafeInteger(trigger.offset ?? 0) || (trigger.offset ?? 0) < 0) throw teamError('RP_TEAM_INVALID_CONFIG', 'Periodic trigger requires a positive interval and non-negative offset')
      return { type: trigger.type, every: trigger.every, offset: trigger.offset ?? 0, ...extra }
    }
    if (trigger.type === 'state_changed') {
      rejectUnknown(trigger, ['type', 'namespace', 'path', ...allowed], 'Trigger')
      return { type: trigger.type, namespace: normalizeNamespace(trigger.namespace), path: jsonPointer(trigger.path), ...extra }
    }
    if (trigger.type === 'message_received') {
      rejectUnknown(trigger, ['type', 'from', 'messageTypes', 'topic', ...allowed], 'Trigger')
      const messageTypes = uniqueStrings(trigger.messageTypes ?? ['message'], 'messageTypes')
      if (!messageTypes.length || messageTypes.some(type => !['message', 'request', 'handoff_result'].includes(type))) throw teamError('RP_TEAM_INVALID_CONFIG', 'Unsupported message trigger category')
      return { type: trigger.type, from: normalizeAllowlist(trigger.from ?? [], 'trigger.from'), messageTypes, ...(trigger.topic === undefined ? {} : { topic: text(trigger.topic, 'message topic') }), ...extra }
    }
    if (trigger.type === 'keyword') {
      rejectUnknown(trigger, ['type', 'keywords', 'match', 'caseSensitive', ...allowed], 'Trigger')
      const keywords = uniqueStrings(trigger.keywords, 'keywords'), match = trigger.match ?? 'any'
      if (!keywords.length || !['any', 'all'].includes(match) || (trigger.caseSensitive !== undefined && typeof trigger.caseSensitive !== 'boolean')) throw teamError('RP_TEAM_INVALID_CONFIG', 'Invalid keyword trigger')
      return { type: trigger.type, keywords, match, caseSensitive: trigger.caseSensitive ?? false, ...extra }
    }
    throw teamError('RP_TEAM_INVALID_CONFIG', `Unsupported trigger type: ${String(trigger.type)}`)
  })
}

function normalizeCondition(value) {
  if (!isRecord(value)) throw teamError('RP_TEAM_INVALID_CONFIG', 'Condition must be an object')
  if (value.op === 'exists') {
    rejectUnknown(value, ['op', 'namespace', 'path'], 'exists condition')
    return { op: 'exists', namespace: normalizeNamespace(value.namespace), path: jsonPointer(value.path) }
  }
  if (value.op === 'compare') {
    rejectUnknown(value, ['op', 'namespace', 'path', 'operator', 'value'], 'compare condition')
    if (!CONDITION_OPERATORS.has(value.operator)) throw teamError('RP_TEAM_INVALID_CONFIG', `Unsupported comparison operator: ${String(value.operator)}`)
    return {
      op: 'compare', namespace: normalizeNamespace(value.namespace), path: jsonPointer(value.path),
      operator: value.operator, value: cloneJson(value.value, 'condition value')
    }
  }
  if (value.op === 'all' || value.op === 'any') {
    rejectUnknown(value, ['op', 'conditions'], `${value.op} condition`)
    if (!Array.isArray(value.conditions) || value.conditions.length === 0) throw teamError('RP_TEAM_INVALID_CONFIG', `${value.op} requires conditions`)
    return { op: value.op, conditions: value.conditions.map(normalizeCondition) }
  }
  if (value.op === 'not') {
    rejectUnknown(value, ['op', 'condition'], 'not condition')
    return { op: 'not', condition: normalizeCondition(value.condition) }
  }
  throw teamError('RP_TEAM_INVALID_CONFIG', `Unsupported condition operation: ${String(value.op)}`)
}

function normalizeContext(value = {}, field) {
  if (!isRecord(value)) throw teamError('RP_TEAM_INVALID_CONFIG', 'context must be an object')
  rejectUnknown(value, ['sources'], 'Context')
  if (!Array.isArray(value.sources)) throw teamError('RP_TEAM_INVALID_CONFIG', 'context.sources must be an array')
  const sources = value.sources.map((source, index) => {
    if (!isRecord(source) || !CONTEXT_TYPES.has(source.type)) throw teamError('RP_TEAM_INVALID_CONFIG', `Unsupported context source: ${String(source?.type)}`)
    if (source.type === 'scoped_records') return normalizeKnowledgeSource(source, `${field}.sources[${index}]`)
    if (source.type === 'state_snapshot') {
      rejectUnknown(source, ['type', 'namespace', 'path'], 'State snapshot source')
      return { type: source.type, namespace: normalizeNamespace(source.namespace),
        path: concretePointer(source.path, `${field}.sources[${index}].path`, { field: true }) }
    }
    rejectUnknown(source, ['type', 'selector', 'limit', 'agentIds'], 'Context source')
    const result = { type: source.type }
    if (source.selector !== undefined) result.selector = jsonPointer(source.selector)
    if (source.limit !== undefined) {
      if (!Number.isSafeInteger(source.limit) || source.limit < 1) throw teamError('RP_TEAM_INVALID_CONFIG', 'Context source limit must be a positive integer')
      result.limit = source.limit
    }
    if (source.type === 'recent_history' && result.limit === undefined) result.limit = 12
    if (source.agentIds !== undefined) result.agentIds = normalizeAllowlist(source.agentIds, 'context agentIds', false)
    return result
  })
  return { sources }
}

function normalizePresentation(value, memory, definitions) {
  const invalid = message => teamError('RP_TEAM_INVALID_CONFIG', message)
  if (!isRecord(value)) throw invalid('presentation must be an object')
  rejectUnknown(value, ['collection', 'statusField', 'candidates', 'values', 'excludeSources', 'proof', 'downgradeIssueKinds'], 'presentation')
  const collection = identifier(value.collection, 'presentation.collection')
  const binding = memory?.collections.find(item => item.id === collection)
  if (!binding) throw invalid('presentation.collection must name a configured memory collection')
  const statusField = concretePointer(value.statusField, 'presentation.statusField', { field: true })
  const statusParts = pointerParts(statusField)
  if (['id', 'content', 'active', 'createdAt', 'updatedAt'].includes(statusParts[0])) {
    throw invalid('presentation.statusField must preserve memory record identity, content, and metadata')
  }
  const definition = definitions.find(item => item.namespace === binding.namespace && item.path === binding.path)
  const statusSchema = valueSchemaAtPath(definition.valueSchema?.items, statusParts)
  if (!statusSchema) throw invalid('presentation.statusField must name a declared record field')

  if (!isRecord(value.candidates)) throw invalid('presentation.candidates must be an object')
  rejectUnknown(value.candidates, ['statusIn'], 'presentation.candidates')
  const statusIn = uniqueStrings(value.candidates.statusIn, 'presentation.candidates.statusIn')
  if (!statusIn.length) throw invalid('presentation.candidates.statusIn must be nonempty')
  if (statusIn.some(status => validateValueSchema(status, statusSchema).length)) {
    throw invalid('presentation.candidates.statusIn must contain values allowed by presentation.statusField')
  }

  if (!isRecord(value.values)) throw invalid('presentation.values must be an object')
  const names = ['full', 'partial', 'none', 'keepPending']
  rejectUnknown(value.values, names, 'presentation.values')
  const values = Object.fromEntries(names.map(name => {
    const field = `presentation.values.${name}`
    const status = text(value.values[name], field)
    if (validateValueSchema(status, statusSchema).length) throw invalid(`${field} must be allowed by presentation.statusField`)
    return [name, status]
  }))
  if (new Set(Object.values(values)).size !== names.length) throw invalid('presentation.values must use four distinct statuses')

  let excludeSources
  if (value.excludeSources !== undefined) {
    if (!isRecord(value.excludeSources)) throw invalid('presentation.excludeSources must be an object')
    rejectUnknown(value.excludeSources, ['field', 'values'], 'presentation.excludeSources')
    excludeSources = { field: concretePointer(value.excludeSources.field, 'presentation.excludeSources.field', { field: true }),
      values: uniqueStrings(value.excludeSources.values, 'presentation.excludeSources.values') }
    if (!excludeSources.values.length) throw invalid('presentation.excludeSources.values must be nonempty')
  }
  const proof = value.proof
  if (proof !== 'writer' && proof !== 'review') throw invalid('presentation.proof must be writer or review')
  const downgradeIssueKinds = value.downgradeIssueKinds === undefined ? [] :
    uniqueStrings(value.downgradeIssueKinds, 'presentation.downgradeIssueKinds')
  return { collection, statusField, candidates: { statusIn }, values, ...(excludeSources && { excludeSources }), proof, downgradeIssueKinds }
}

function normalizeKnowledge(value, memory, definitions) {
  if (!isRecord(value)) throw teamError('RP_TEAM_INVALID_CONFIG', 'knowledge must be an object')
  rejectUnknown(value, ['scopes'], 'knowledge')
  if (!Array.isArray(value.scopes)) throw teamError('RP_TEAM_INVALID_CONFIG', 'knowledge.scopes must be an array')
  const collections = new Map((memory?.collections ?? []).map(collection => [collection.id, collection]))
  const ids = new Set()
  return { scopes: value.scopes.map((scope, index) => {
    const field = `knowledge.scopes[${index}]`
    if (!isRecord(scope)) throw teamError('RP_TEAM_INVALID_CONFIG', `${field} must be an object`)
    rejectUnknown(scope, ['id', 'collection', 'knowers', 'knowingModes', 'conditionalModes', 'sameView', 'activeWhen', 'subjectMaps'], field)
    const id = identifier(scope.id, `${field}.id`)
    if (ids.has(id)) throw teamError('RP_TEAM_INVALID_CONFIG', `${field}.id duplicates scope ${id}`)
    ids.add(id)
    const collection = collections.get(identifier(scope.collection, `${field}.collection`))
    if (!collection) throw teamError('RP_TEAM_INVALID_CONFIG', `${field}.collection must name a configured memory collection`)
    if (!Array.isArray(scope.knowers) || !scope.knowers.length) {
      throw teamError('RP_TEAM_INVALID_CONFIG', `${field}.knowers must be a nonempty list`)
    }
    const knowers = scope.knowers.map((rule, position) => normalizeKnower(rule, `${field}.knowers[${position}]`))
    const knowingModes = scope.knowingModes === undefined ? [] : uniqueStrings(scope.knowingModes, `${field}.knowingModes`)
    const modes = new Set(knowingModes)
    const conditionalModes = optionalConfigList(scope.conditionalModes, `${field}.conditionalModes`).map((rule, position) => {
      const label = `${field}.conditionalModes[${position}]`
      if (!isRecord(rule)) throw teamError('RP_TEAM_INVALID_CONFIG', `${label} must be an object`)
      rejectUnknown(rule, ['mode', 'requires'], label)
      const mode = text(rule.mode, `${label}.mode`)
      if (modes.has(mode)) throw teamError('RP_TEAM_INVALID_CONFIG', `${label}.mode repeats knowing mode ${mode}`)
      if (rule.requires !== 'view') throw teamError('RP_TEAM_INVALID_CONFIG', `${label}.requires must be view`)
      modes.add(mode)
      return { mode, requires: 'view' }
    })
    if (scope.sameView !== undefined && typeof scope.sameView !== 'boolean') {
      throw teamError('RP_TEAM_INVALID_CONFIG', `${field}.sameView must be a boolean`)
    }
    const activeWhen = scope.activeWhen === undefined ? {} : scope.activeWhen
    if (!isRecord(activeWhen)) throw teamError('RP_TEAM_INVALID_CONFIG', `${field}.activeWhen must map paths to JSON values`)
    for (const [path, expected] of Object.entries(activeWhen)) {
      locatedPointer(path, `${field}.activeWhen[${JSON.stringify(path)}]`, { field: true })
      if (!isJsonValue(expected)) throw teamError('RP_TEAM_INVALID_CONFIG', `${field}.activeWhen[${JSON.stringify(path)}] must be JSON`)
    }
    const paths = new Set()
    const subjectMaps = optionalConfigList(scope.subjectMaps, `${field}.subjectMaps`).map((map, position) => {
      const label = `${field}.subjectMaps[${position}]`
      if (!isRecord(map)) throw teamError('RP_TEAM_INVALID_CONFIG', `${label} must be an object`)
      rejectUnknown(map, ['path', 'privateField', 'doneField'], label)
      const path = locatedPointer(map.path, `${label}.path`, { field: true })
      if (paths.has(path) || !definitions.some(definition => definition.namespace === collection.namespace &&
        definition.path === path && definition.type === 'object')) {
        throw teamError('RP_TEAM_INVALID_CONFIG', `${label}.path must name a distinct object state definition in ${collection.namespace}`)
      }
      paths.add(path)
      return { path, ...Object.fromEntries(['privateField', 'doneField'].filter(key => map[key] !== undefined)
        .map(key => [key, locatedPointer(map[key], `${label}.${key}`, { field: true })])) }
    })
    return { id, collection: collection.id, knowers, knowingModes, conditionalModes, sameView: scope.sameView ?? false,
      activeWhen: cloneJson(activeWhen, `${field}.activeWhen`), subjectMaps }
  }) }
}

function normalizeKnower(rule, label) {
  if (!isRecord(rule)) throw teamError('RP_TEAM_INVALID_CONFIG', `${label} must be an object`)
  rejectUnknown(rule, ['list', 'who', 'mode', 'view'], label)
  const list = locatedPointer(rule.list, `${label}.list`, { field: true })
  const keys = ['who', 'mode', 'view']
  if (keys.every(key => rule[key] === undefined)) return { list }
  return { list, ...Object.fromEntries(keys.map(key => [key, locatedPointer(rule[key], `${label}.${key}`, { field: true })])) }
}

function normalizeKnowledgeSource(source, label) {
  rejectUnknown(source, ['type', 'scope', 'subjects'], label)
  const scope = identifier(source.scope, `${label}.scope`)
  const { subjects } = source
  const field = `${label}.subjects`
  if (!isRecord(subjects) || Object.keys(subjects).length !== 1) {
    throw teamError('RP_TEAM_INVALID_CONFIG', `${field} must use exactly one of fixed, fromRequest or character`)
  }
  rejectUnknown(subjects, ['fixed', 'fromRequest', 'character'], field)
  if (Object.hasOwn(subjects, 'fixed')) {
    const fixed = uniqueStrings(subjects.fixed, `${field}.fixed`)
    if (!fixed.length) throw teamError('RP_TEAM_INVALID_CONFIG', `${field}.fixed must be nonempty`)
    return { type: source.type, scope, subjects: { fixed } }
  }
  if (Object.hasOwn(subjects, 'fromRequest')) {
    return { type: source.type, scope, subjects: { fromRequest: locatedPointer(subjects.fromRequest, `${field}.fromRequest`) } }
  }
  if (subjects.character !== true) throw teamError('RP_TEAM_INVALID_CONFIG', `${field}.character must be true`)
  return { type: source.type, scope, subjects: { character: true } }
}

function validateKnowledgeSources(agents, knowledge) {
  const scopes = new Set(knowledge?.scopes.map(scope => scope.id))
  for (const [index, agent] of agents.entries()) {
    for (const [position, source] of agent.context.sources.entries()) {
      if (source.type === 'scoped_records' && !scopes.has(source.scope)) {
        throw teamError('RP_TEAM_INVALID_CONFIG', `agents[${index}].context.sources[${position}].scope names unknown knowledge scope ${source.scope}`)
      }
    }
  }
}

function locatedPointer(value, label, { field = false } = {}) {
  try {
    if (field && value === '') throw new Error('empty field pointer')
    return jsonPointer(value)
  } catch {
    throw teamError('RP_TEAM_INVALID_CONFIG', `${label} must be a ${field ? 'nonempty ' : ''}JSON Pointer`)
  }
}

function optionalConfigList(value, label) {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw teamError('RP_TEAM_INVALID_CONFIG', `${label} must be an array`)
  return value
}

function normalizeCommunication(value = {}, field) {
  if (!isRecord(value)) throw teamError('RP_TEAM_INVALID_CONFIG', 'communication must be an object')
  rejectUnknown(value, ['sendTo', 'receiveFrom', 'requestTo', 'requestFrom', 'handoffs'], 'Communication')
  return {
    sendTo: normalizeAllowlist(value.sendTo ?? [], 'communication.sendTo'),
    receiveFrom: normalizeAllowlist(value.receiveFrom ?? [], 'communication.receiveFrom'),
    requestTo: normalizeAllowlist(value.requestTo ?? [], 'communication.requestTo'),
    requestFrom: normalizeAllowlist(value.requestFrom ?? [], 'communication.requestFrom'),
    ...(value.handoffs === undefined ? {} : { handoffs: normalizeHandoffs(value.handoffs, `${field}.handoffs`) })
  }
}

const TERMINAL_AWAIT_FLAGS = [...legacyHandoffFlags, 'autoPublish']

function normalizeHandoffs(value, field) {
  if (!Array.isArray(value)) throw teamError('RP_TEAM_INVALID_CONFIG', 'communication.handoffs must be a list')
  const ids = new Set()
  return value.map((item, index) => {
    if (!isRecord(item)) throw teamError('RP_TEAM_INVALID_CONFIG', 'Each handoff must be an object')
    rejectUnknown(item, ['id', 'to', 'mode', 'requestSchema', 'responseSchema', 'requestSelectors', 'responseSelectors', 'timeoutMs', 'onFailure', 'references', 'terminal', 'parallel', 'autoPublish', 'extensionRole', 'extensionMode', 'submitTool', 'submitSchema', 'verdict', 'group', 'redo', 'citations', 'provenance', ...legacyHandoffKeys], 'Handoff')
    const id = identifier(item.id, 'handoff id')
    if (ids.has(id)) throw teamError('RP_TEAM_INVALID_CONFIG', `Duplicate handoff id: ${id}`)
    ids.add(id)
    if (!['notify', 'await', 'resume'].includes(item.mode)) throw teamError('RP_TEAM_INVALID_CONFIG', `Unsupported handoff mode: ${String(item.mode)}`)
    const timeoutMs = item.timeoutMs ?? 300000, onFailure = item.onFailure ?? 'return_error'
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw teamError('RP_TEAM_INVALID_CONFIG', 'Handoff timeoutMs must be a positive integer')
    if (!['return_error', 'stop'].includes(onFailure)) throw teamError('RP_TEAM_INVALID_CONFIG', 'Handoff onFailure must be return_error or stop')
    if (item.references !== undefined && typeof item.references !== 'boolean') throw teamError('RP_TEAM_INVALID_CONFIG', 'Handoff references must be true or false')
    if (item.terminal !== undefined && typeof item.terminal !== 'boolean') throw teamError('RP_TEAM_INVALID_CONFIG', 'Handoff terminal must be true or false')
    if (item.terminal && (item.mode === 'notify' || item.responseSchema === undefined)) {
      throw teamError('RP_TEAM_INVALID_CONFIG', 'A terminal handoff must await or resume and have a responseSchema')
    }
    if (item.parallel !== undefined && typeof item.parallel !== 'boolean') throw teamError('RP_TEAM_INVALID_CONFIG', 'Handoff parallel must be true or false')
    if (item.parallel && item.mode !== 'await') throw teamError('RP_TEAM_INVALID_CONFIG', 'Only await handoffs can participate in a parallel request')
    const result = { id, to: identifier(item.to, 'handoff target'), mode: item.mode, timeoutMs, onFailure, ...(item.references ? { references: true } : {}) }
    if (item.terminal) result.terminal = true
    if (item.parallel) result.parallel = true
    if (item.verdict !== undefined) {
      if (item.mode === 'notify') throw teamError('RP_TEAM_INVALID_CONFIG', `Handoff ${id}.verdict requires await or resume`)
      result.verdict = normalizeVerdict(item.verdict, id)
    }
    if (item.group !== undefined) {
      const field = `Handoff ${id}.group`
      if (typeof item.group !== 'string' || !item.group.trim()) throw teamError('RP_TEAM_INVALID_CONFIG', `${field} must be a nonempty string`)
      if (!result.verdict) throw teamError('RP_TEAM_INVALID_CONFIG', `${field} requires verdict`)
      if (item.mode !== 'await' || item.parallel === false) throw teamError('RP_TEAM_INVALID_CONFIG', `${field} requires parallel await`)
      result.group = item.group.trim()
      result.parallel = true
    }
    if (item.redo !== undefined) {
      const field = `Handoff ${id}.redo`
      if (item.mode !== 'await') throw teamError('RP_TEAM_INVALID_CONFIG', `${field} requires an await handoff`)
      result.redo = normalizeRedo(item.redo, field)
    }
    for (const option of TERMINAL_AWAIT_FLAGS) {
      if (item[option] !== undefined && typeof item[option] !== 'boolean') throw teamError('RP_TEAM_INVALID_CONFIG', `Handoff ${option} must be true or false`)
      if (item[option]) {
        if (item.mode !== 'await' || !item.terminal || !item.references) throw teamError('RP_TEAM_INVALID_CONFIG', `Handoff ${option} requires terminal await and references`)
        result[option] = true
      }
    }
    normalizeLegacyReview(item, result, message => teamError('RP_TEAM_INVALID_CONFIG', message))
    if (item.extensionRole !== undefined) result.extensionRole = item.extensionRole
    if (item.extensionMode !== undefined) result.extensionMode = item.extensionMode
    for (const direction of ['request', 'response']) {
      if (item[`${direction}Schema`] !== undefined) result[`${direction}Schema`] = normalizeValueSchema(item[`${direction}Schema`], `handoff ${direction} requirements`)
      const selectors = item[`${direction}Selectors`]
      if (selectors !== undefined) {
        if (!Array.isArray(selectors)) throw teamError('RP_TEAM_INVALID_CONFIG', `Handoff ${direction}Selectors must be a list`)
        result[`${direction}Selectors`] = [...new Set(selectors.map(jsonPointer))]
      }
    }
    const submitLabel = `Handoff ${id}.submitSchema`
    let submissionParameters
    if (item.submitTool !== undefined && typeof item.submitTool !== 'boolean') {
      throw teamError('RP_TEAM_INVALID_CONFIG', `Handoff ${id}.submitTool must be a boolean`)
    }
    if (item.submitTool) {
      if (!result.responseSchema) throw teamError('RP_TEAM_INVALID_CONFIG', `Handoff ${id}.submitTool requires responseSchema`)
      result.submitTool = true
      if (item.submitSchema !== undefined) {
        result.submitSchema = normalizeValueSchema(item.submitSchema, submitLabel)
        validateSubmitBatchSchema(result.submitSchema, submitLabel)
        if (item.mode === 'notify' && usesSubmitBatch(result.submitSchema)) {
          throw teamError('RP_TEAM_INVALID_CONFIG', `${submitLabel} batch fields require await or resume`)
        }
      }
      submissionParameters = compileSubmitParameters(submitParameterSchema(result), submitLabel)
    } else if (item.submitSchema !== undefined) {
      throw teamError('RP_TEAM_INVALID_CONFIG', `${submitLabel} requires submitTool: true`)
    }
    if (item.citations !== undefined) {
      const location = `${field}[${index}].citations`
      if (item.mode !== 'await' || !result.responseSchema) {
        throw teamError('RP_TEAM_INVALID_CONFIG', `${location} requires an await handoff with responseSchema`)
      }
      result.citations = normalizeCitations(item.citations, location, submissionParameters)
    }
    if (item.provenance !== undefined) {
      const location = `${field}[${index}].provenance`
      result.provenance = normalizeProvenance(item.provenance, location)
      validateProvenanceBinding(result.provenance, result.submitSchema, location)
    }
    return result
  })
}

function normalizeCitations(value, field, submissionParameters) {
  const invalid = message => teamError('RP_TEAM_INVALID_CONFIG', message)
  if (!isRecord(value)) throw invalid(`${field} must be an object`)
  rejectUnknown(value, ['field', 'actor', 'catalog', 'choices', 'forbidActor', 'rules'], field)
  const reference = locatedPointer(value.field, `${field}.field`, { field: true })
  const actor = locatedPointer(value.actor, `${field}.actor`, { field: true })
  if (reference === actor) throw invalid(`${field}.field must differ from actor`)
  const referenceParts = pointerParts(reference)
  const actorCoordinates = wildcardCoordinates(pointerParts(actor))
  if (!actorCoordinates.every((part, index) => referenceParts[index] === part)) {
    throw invalid(`${field}.field wildcards must include the same actor coordinates as actor`)
  }
  const catalog = normalizeCitationCatalog(value.catalog, `${field}.catalog`)
  if (value.choices !== undefined && typeof value.choices !== 'boolean') throw invalid(`${field}.choices must be a boolean`)
  if (value.choices) {
    if (!submissionParameters) throw invalid(`${field}.choices requires submitTool`)
    const parameter = referenceParts.reduce((node, part) => part === '*' ? node?.items : node?.properties?.[part], submissionParameters.data)
    if (parameter?.type !== 'string' || parameter.enum) {
      throw invalid(`${field}.field must name a native string argument without a static enum for citation choices`)
    }
  }
  let forbidActor
  if (value.forbidActor !== undefined) {
    const label = `${field}.forbidActor`
    if (!isRecord(value.forbidActor)) throw invalid(`${label} must be an object`)
    rejectUnknown(value.forbidActor, ['field', 'issueKind'], label)
    forbidActor = { field: concretePointer(value.forbidActor.field, `${label}.field`),
      issueKind: text(value.forbidActor.issueKind, `${label}.issueKind`) }
  }
  const rules = optionalConfigList(value.rules, `${field}.rules`).map((rule, index) => {
    const label = `${field}.rules[${index}]`
    if (!isRecord(rule)) throw invalid(`${label} must be a minDistinctTimes rule object`)
    rejectUnknown(rule, ['when', 'count', 'historicalOnly', 'excludeShared', 'issueKind', 'note'], label)
    const when = locatedPointer(rule.when, `${label}.when`, { field: true })
    const coordinates = wildcardCoordinates(pointerParts(when))
    if (coordinates.length !== actorCoordinates.length || coordinates.some((part, position) => part !== actorCoordinates[position])) {
      throw invalid(`${label}.when wildcards must match the actor coordinates`)
    }
    if (!Number.isSafeInteger(rule.count) || rule.count < 1) throw invalid(`${label}.count must be a positive safe integer`)
    for (const key of ['historicalOnly', 'excludeShared']) {
      if (rule[key] !== undefined && typeof rule[key] !== 'boolean') throw invalid(`${label}.${key} must be a boolean`)
    }
    return { when, count: rule.count, historicalOnly: rule.historicalOnly ?? false, excludeShared: rule.excludeShared ?? false,
      issueKind: text(rule.issueKind, `${label}.issueKind`), note: text(rule.note, `${label}.note`) }
  })
  return { field: reference, actor, catalog, choices: value.choices ?? false, ...(forbidActor ? { forbidActor } : {}), rules }
}

function normalizeCitationCatalog(catalog, field) {
  const invalid = message => teamError('RP_TEAM_INVALID_CONFIG', message)
  if (!isRecord(catalog)) throw invalid(`${field} must be an object`)
  rejectUnknown(catalog, ['perActor', 'entries', 'fixed', 'shared'], field)
  const perActor = locatedPointer(catalog.perActor, `${field}.perActor`, { field: true })
  const parts = pointerParts(perActor)
  if (parts.filter(part => part === '{actor}').length !== 1 || parts.some(part => part === '*' ||
    (part.includes('{') && part !== '{actor}'))) {
    throw invalid(`${field}.perActor must contain one complete {actor} segment and no other templates or wildcards`)
  }
  if (!Array.isArray(catalog.entries)) throw invalid(`${field}.entries must be an array`)
  const entries = catalog.entries.map((entry, index) => normalizeCitationEntry(entry, `${field}.entries[${index}]`, true))
  const shared = optionalConfigList(catalog.shared, `${field}.shared`)
    .map((entry, index) => normalizeCitationEntry(entry, `${field}.shared[${index}]`, false))
  const fixed = catalog.fixed === undefined ? [] : uniqueStrings(catalog.fixed, `${field}.fixed`)
  return { perActor, entries, fixed, shared }
}

function normalizeCitationEntry(entry, field, perActor) {
  const invalid = message => teamError('RP_TEAM_INVALID_CONFIG', message)
  if (!isRecord(entry)) throw invalid(`${field} must be an object`)
  rejectUnknown(entry, perActor ? ['from', 'id', 'time', 'historical'] : ['from', 'id', 'time'], field)
  if (entry.historical !== undefined && typeof entry.historical !== 'boolean') throw invalid(`${field}.historical must be a boolean`)
  const from = concretePointer(entry.from, `${field}.from`)
  const id = concretePointer(entry.id, `${field}.id`)
  const time = entry.time === undefined ? undefined : concretePointer(entry.time, `${field}.time`)
  return { from, id, ...(time === undefined ? {} : { time }), ...(perActor ? { historical: entry.historical ?? false } : {}) }
}

function concretePointer(value, label, options) {
  const path = locatedPointer(value, label, options)
  if (pointerParts(path).some(part => part === '*' || part === '{actor}')) {
    throw teamError('RP_TEAM_INVALID_CONFIG', `${label} must be a concrete JSON Pointer`)
  }
  return path
}

function pointerParts(path) {
  return path === '' ? [] : path.slice(1).split('/').map(part => part.replace(/~1/gu, '/').replace(/~0/gu, '~'))
}

function wildcardCoordinates(parts) {
  return parts.slice(0, parts.lastIndexOf('*') + 1)
}

function normalizeVerdict(verdict, id) {
  const field = `Handoff ${id}.verdict`
  if (!isRecord(verdict)) throw teamError('RP_TEAM_INVALID_CONFIG', `${field} must be an object`)
  rejectUnknown(verdict, ['quoteFrom'], field)
  if (verdict.quoteFrom === undefined) return {}
  try {
    return { quoteFrom: jsonPointer(verdict.quoteFrom) }
  } catch {
    throw teamError('RP_TEAM_INVALID_CONFIG', `${field}.quoteFrom must be a JSON Pointer into raw request data`)
  }
}

function normalizeRedo(value, field) {
  const invalid = message => teamError('RP_TEAM_INVALID_CONFIG', message)
  if (!isRecord(value)) throw invalid(`${field} must be an object`)
  rejectUnknown(value, ['retryFailed', 'review', 'reviewRequest', 'maxRedo', 'issuesField'], field)
  const retryFailed = value.retryFailed === undefined ? 0 : value.retryFailed
  const maxRedo = value.maxRedo === undefined ? 0 : value.maxRedo
  for (const [name, count] of Object.entries({ retryFailed, maxRedo })) {
    if (!Number.isSafeInteger(count) || count < 0) throw invalid(`${field}.${name} must be a nonnegative safe integer`)
  }
  if (value.review === undefined) {
    if (value.reviewRequest !== undefined || value.maxRedo !== undefined || value.issuesField !== undefined) {
      throw invalid(`${field}.review is required when reviewRequest, maxRedo or issuesField is configured`)
    }
    return { retryFailed }
  }
  const review = identifier(value.review, `${field}.review`)
  if (!isJsonValue(value.reviewRequest)) throw invalid(`${field}.reviewRequest must be a JSON value`)
  const reviewRequest = cloneJson(value.reviewRequest, `${field}.reviewRequest`)
  const issuesField = maxRedo > 0 || value.issuesField !== undefined
    ? text(value.issuesField, `${field}.issuesField`)
    : undefined
  return { retryFailed, review, reviewRequest, maxRedo, ...(issuesField === undefined ? {} : { issuesField }) }
}

function validateRedoLinks(agent) {
  const rules = new Map((agent.communication.handoffs ?? []).map(rule => [rule.id, rule]))
  for (const rule of rules.values()) {
    if (rule.redo && rule.group) {
      throw teamError('RP_TEAM_INVALID_CONFIG', `Agent ${agent.id} handoff ${rule.id}.redo requires an ungrouped await handoff`)
    }
    if (!rule.redo?.review) continue
    const field = `Agent ${agent.id} handoff ${rule.id}.redo.review`
    const reviewer = rules.get(rule.redo.review)
    if (!reviewer?.verdict || reviewer.mode !== 'await') {
      throw teamError('RP_TEAM_INVALID_CONFIG', `${field} must identify an await verdict handoff from the same agent`)
    }
    if (hasAttemptReference(rule.redo.reviewRequest)) {
      const reviewers = reviewer.group ? [...rules.values()].filter(peer => peer.group === reviewer.group) : [reviewer]
      if (reviewers.some(peer => !peer.references)) {
        throw teamError('RP_TEAM_INVALID_CONFIG', `${field} must enable references on every review lane when reviewRequest uses $self`)
      }
    }
    const visited = new Set([rule.id])
    for (let next = reviewer; next; next = rules.get(next.redo?.review)) {
      if (visited.has(next.id)) throw teamError('RP_TEAM_INVALID_CONFIG', `${field} creates a redo cycle`)
      visited.add(next.id)
    }
  }
}

function hasAttemptReference(value) {
  if (value === '$self') return true
  return value !== null && typeof value === 'object' && Object.values(value).some(hasAttemptReference)
}

function validateVerdictGroups(agent, agents) {
  const groups = new Map()
  for (const handoff of agent.communication.handoffs ?? []) {
    if (!handoff.group) continue
    const siblings = groups.get(handoff.group) ?? []
    siblings.push(handoff)
    groups.set(handoff.group, siblings)
  }
  for (const [group, rules] of groups) {
    const field = `Agent ${agent.id} handoff group ${group}`
    if (rules.length < 2) throw teamError('RP_TEAM_INVALID_CONFIG', `${field} requires at least two verdict handoffs`)
    if (rules.some(rule => !rule.verdict || rule.mode !== 'await' || rule.parallel !== true)) {
      throw teamError('RP_TEAM_INVALID_CONFIG', `${field} requires parallel await verdict handoffs`)
    }
    const targets = new Set(rules.map(rule => rule.to))
    if (targets.size !== rules.length || rules.some(rule => hasPeerPrerequisite(rule.to, targets, agents))) {
      throw teamError('RP_TEAM_INVALID_CONFIG', `${field} requires distinct targets that do not depend on each other`)
    }
  }
}

function hasPeerPrerequisite(target, peers, agents, visited = new Set()) {
  if (visited.has(target)) return false
  visited.add(target)
  return agents.get(target).execution.after.some(prerequisite => peers.has(prerequisite) ||
    hasPeerPrerequisite(prerequisite, peers, agents, visited))
}

function normalizeStatePermissions(value = []) {
  if (!Array.isArray(value)) throw teamError('RP_TEAM_INVALID_CONFIG', 'statePermissions must be an array')
  const permissions = value.map(permission => {
    if (!isRecord(permission)) throw teamError('RP_TEAM_INVALID_CONFIG', 'Each state permission must be an object')
    rejectUnknown(permission, ['namespace', 'path', 'access'], 'State permission')
    if (!ACCESS.has(permission.access)) throw teamError('RP_TEAM_INVALID_CONFIG', 'State permission access must be none, read, write, or readwrite')
    return { namespace: normalizeNamespace(permission.namespace), path: jsonPointer(permission.path), access: permission.access }
  })
  const paths = new Set()
  for (const permission of permissions) {
    const key = JSON.stringify([permission.namespace, permission.path])
    if (paths.has(key)) throw teamError('RP_TEAM_INVALID_CONFIG', `Duplicate state permission: ${permission.namespace}${permission.path}`)
    paths.add(key)
  }
  return permissions
}

function normalizeAuthority(value = {}) {
  if (!isRecord(value)) throw teamError('RP_TEAM_INVALID_CONFIG', 'outputAuthority must be an object')
  rejectUnknown(value, ['internal', 'draft', 'state', 'user'], 'outputAuthority')
  return Object.fromEntries(['internal', 'draft', 'state', 'user'].map(key => {
    if (typeof value[key] !== 'boolean') throw teamError('RP_TEAM_INVALID_CONFIG', `outputAuthority.${key} must be a boolean`)
    return [key, value[key]]
  }))
}

function normalizeAgentExecution(value = {}, field) {
  if (!isRecord(value)) throw teamError('RP_TEAM_INVALID_CONFIG', 'Agent execution must be an object')
  rejectUnknown(value, ['after', 'onFailure', 'trustedTools', 'malformedRetries', 'bracketRepair', 'memoryAppend', 'extension', 'submitSchema', 'provenance', ...legacyExecutionKeys], 'Agent execution')
  const onFailure = value.onFailure ?? 'continue'
  if (!FAILURE_POLICIES.has(onFailure)) throw teamError('RP_TEAM_INVALID_CONFIG', 'Agent onFailure must be continue or stop')
  const invalid = message => teamError('RP_TEAM_INVALID_CONFIG', message)
  const { malformedRetries = 0 } = value
  if (!Number.isInteger(malformedRetries) || malformedRetries < 0 || malformedRetries > 3) {
    throw invalid('Agent execution.malformedRetries must be an integer from 0 to 3')
  }
  if (value.bracketRepair !== undefined && typeof value.bracketRepair !== 'boolean') throw invalid('Agent execution.bracketRepair must be a boolean')
  const phase = normalizeLegacyPhase(value, invalid)
  if (value.memoryAppend !== undefined && typeof value.memoryAppend !== 'boolean') throw invalid('Agent execution.memoryAppend must be a boolean')
  const flags = normalizeLegacyFlags(value, invalid)
  const submitSchema = value.submitSchema === undefined ? undefined : normalizeValueSchema(value.submitSchema, 'Agent execution.submitSchema')
  if (submitSchema) {
    compileSubmitParameters(submitSchema, 'Agent execution.submitSchema')
    validateSubmitSummary(submitSchema, 'Agent execution.submitSchema')
    validateSubmitBatchSchema(submitSchema, 'Agent execution.submitSchema')
  }
  return {
    after: normalizeAllowlist(value.after ?? [], 'execution.after', false),
    onFailure,
    trustedTools: uniqueStrings(value.trustedTools ?? [], 'execution.trustedTools'),
    ...(malformedRetries ? { malformedRetries } : {}),
    ...(value.bracketRepair ? { bracketRepair: true } : {}),
    ...phase,
    ...(value.memoryAppend ? { memoryAppend: true } : {}),
    ...(value.extension === undefined ? {} : { extension: value.extension }),
    ...(submitSchema === undefined ? {} : { submitSchema }),
    ...(value.provenance === undefined ? {} : { provenance: normalizeProvenance(value.provenance, `${field}.provenance`) }),
    ...flags
  }
}

function normalizeProvenance(value, field) {
  const invalid = message => teamError('RP_TEAM_INVALID_CONFIG', message)
  if (!isRecord(value)) throw invalid(`${field} must be an object`)
  rejectUnknown(value, ['sourceField', 'transcriptSources', 'summarySource', 'quoteField', 'sourceIdField', 'contentFrom', 'dedupeBy', 'maxOps', 'archive'], field)
  const recordPath = key => concretePointer(value[key], `${field}.${key}`, { field: true })
  const hostFields = ['/content', '/id', '/active', '/createdAt', '/updatedAt']
  const sourceField = recordPath('sourceField')
  if (hostFields.some(path => pointerPathsOverlap(sourceField, path))) throw invalid(`${field}.sourceField must preserve managed record fields`)
  const transcriptSources = uniqueStrings(value.transcriptSources, `${field}.transcriptSources`)
  if (!transcriptSources.length) throw invalid(`${field}.transcriptSources must be nonempty`)
  const summarySource = text(value.summarySource, `${field}.summarySource`)
  if (transcriptSources.includes(summarySource)) throw invalid(`${field}.summarySource must differ from transcriptSources`)
  const quoteField = recordPath('quoteField')
  const sourceIdField = recordPath('sourceIdField')
  for (const [key, path] of Object.entries({ quoteField, sourceIdField })) {
    if (['collectionId', 'record', 'key'].includes(pointerParts(path)[0])) {
      throw invalid(`${field}.${key} must name its own append metadata field`)
    }
  }
  if (pointerPathsOverlap(quoteField, sourceIdField)) throw invalid(`${field}.sourceIdField must differ from quoteField`)
  if (value.contentFrom !== 'quote') throw invalid(`${field}.contentFrom must be quote`)
  if (!Array.isArray(value.dedupeBy) || !value.dedupeBy.length) throw invalid(`${field}.dedupeBy must be a nonempty list`)
  const dedupeBy = [...new Set(value.dedupeBy.map((path, index) => concretePointer(path, `${field}.dedupeBy[${index}]`, { field: true })))]
  if (!Number.isSafeInteger(value.maxOps) || value.maxOps < 1) throw invalid(`${field}.maxOps must be a positive safe integer`)
  const archive = value.archive === undefined ? undefined : normalizeProvenanceArchive(value.archive, `${field}.archive`)
  if (archive) {
    const { coversField } = archive.requireCoveringSummary
    if ([...hostFields, sourceField].some(path => pointerPathsOverlap(coversField, path))) {
      throw invalid(`${field}.archive.requireCoveringSummary.coversField must preserve managed record fields and the source`)
    }
    if ([...hostFields, sourceField, coversField].some(path => pointerPathsOverlap(archive.requireStatusIn.field, path))) {
      throw invalid(`${field}.archive.requireStatusIn.field must preserve managed record fields, the source and summary coverage`)
    }
  }
  return { sourceField, transcriptSources, summarySource, quoteField, sourceIdField, contentFrom: 'quote', dedupeBy,
    maxOps: value.maxOps, ...(archive === undefined ? {} : { archive }) }
}

function normalizeProvenanceArchive(value, field) {
  const invalid = message => teamError('RP_TEAM_INVALID_CONFIG', message)
  if (!isRecord(value)) throw invalid(`${field} must be an object`)
  rejectUnknown(value, ['requireCoveringSummary', 'forbidWhen', 'requireStatusIn'], field)
  const { requireCoveringSummary, requireStatusIn, forbidWhen } = value
  if (!isRecord(requireCoveringSummary)) throw invalid(`${field}.requireCoveringSummary must be an object`)
  rejectUnknown(requireCoveringSummary, ['coversField'], `${field}.requireCoveringSummary`)
  const coversField = concretePointer(requireCoveringSummary.coversField, `${field}.requireCoveringSummary.coversField`, { field: true })
  if (!isRecord(requireStatusIn)) throw invalid(`${field}.requireStatusIn must be an object`)
  rejectUnknown(requireStatusIn, ['field', 'values'], `${field}.requireStatusIn`)
  const path = concretePointer(requireStatusIn.field, `${field}.requireStatusIn.field`, { field: true })
  const values = uniqueStrings(requireStatusIn.values, `${field}.requireStatusIn.values`)
  if (!values.length) throw invalid(`${field}.requireStatusIn.values must be nonempty`)
  if (!Array.isArray(forbidWhen)) throw invalid(`${field}.forbidWhen must be an array`)
  const forbidden = forbidWhen.map((item, index) => {
    const location = `${field}.forbidWhen[${index}]`
    if (!isRecord(item)) throw invalid(`${location} must be an object`)
    rejectUnknown(item, ['field', 'equals'], location)
    return { field: concretePointer(item.field, `${location}.field`, { field: true }), equals: cloneJson(item.equals, `${location}.equals`) }
  })
  return { requireCoveringSummary: { coversField }, forbidWhen: forbidden, requireStatusIn: { field: path, values } }
}

function validateProvenanceBinding(policy, submitSchema, field, legacyOperation) {
  const invalid = message => teamError('RP_TEAM_INVALID_CONFIG', message)
  if (!legacyOperation && !declaresSubmitBatchField(submitSchema, 'appends')) throw invalid(`${field} requires a typed submitSchema with appends`)
  const operation = legacyOperation ?? { items: submitSchema.properties.appends.items, field: 'submitSchema.properties.appends.items' }
  for (const key of ['quoteField', 'sourceIdField']) {
    let schema = operation.items
    for (const part of pointerParts(policy[key])) {
      if (schema?.additionalProperties === false && !Object.hasOwn(schema.properties ?? {}, part)) {
        throw invalid(`${field}.${key} must be allowed by ${operation.field}`)
      }
      schema = valueSchemaAtPath(schema, [part])
    }
    if (schema?.type && !['any', 'string'].includes(schema.type)) throw invalid(`${field}.${key} must permit native text`)
  }
}

function pointerPathsOverlap(left, right) {
  return left === right || left.startsWith(`${right}/`) || right.startsWith(`${left}/`)
}

function validateSubmitSummary(schema, label) {
  if (schema.properties?.summary?.type !== 'string' || !schema.required?.includes('summary')) {
    throw teamError('RP_TEAM_INVALID_CONFIG', `${label} must declare summary as a required string`)
  }
}

const submitBatchFields = ['writes', 'appends']

function usesSubmitBatch(schema) {
  return submitBatchFields.some(field => declaresSubmitBatchField(schema, field))
}

function validateSubmitBatchSchema(schema, label) {
  for (const key of submitBatchFields) {
    if (!declaresSubmitBatchField(schema, key) && !schema.required?.includes(key)) continue
    const field = schema.properties?.[key]
    const position = `${label}.properties.${key}`
    if (field?.type !== 'array') throw teamError('RP_TEAM_INVALID_CONFIG', `${position} must explicitly declare an array`)
    const item = field.items
    if (item?.type && !['any', 'object'].includes(item.type)) {
      throw teamError('RP_TEAM_INVALID_CONFIG', `${position}.items must describe an operation object`)
    }
    const required = key === 'writes' ? ['namespace', 'path', 'value', 'expectedVersion'] : ['collectionId', 'record']
    if (item?.additionalProperties === false && required.some(property => !Object.hasOwn(item.properties ?? {}, property))) {
      throw teamError('RP_TEAM_INVALID_CONFIG', `${position}.items must allow ${required.join(', ')}`)
    }
  }
}

function normalizeState(value) {
  if (!isRecord(value)) throw teamError('RP_TEAM_INVALID_CONFIG', 'state must be an object')
  rejectUnknown(value, ['definitions'], 'State')
  if (!Array.isArray(value.definitions ?? [])) throw teamError('RP_TEAM_INVALID_CONFIG', 'state.definitions must be an array')
  const definitions = (value.definitions ?? []).map(definition => {
    if (!isRecord(definition)) throw teamError('RP_TEAM_INVALID_CONFIG', 'Each state definition must be an object')
    rejectUnknown(definition, ['namespace', 'path', 'type', 'default', 'description', 'valueSchema'], 'State definition')
    if (!VALUE_TYPES.has(definition.type)) throw teamError('RP_TEAM_INVALID_CONFIG', `Unsupported state value type: ${String(definition.type)}`)
    const result = { namespace: normalizeNamespace(definition.namespace), path: jsonPointer(definition.path), type: definition.type }
    if (definition.valueSchema !== undefined) result.valueSchema = normalizeValueSchema(definition.valueSchema, 'state valueSchema')
    if (Object.hasOwn(definition, 'default')) {
      result.default = cloneJson(definition.default, 'state default')
      if (!matchesType(result.default, result.type)) throw teamError('RP_TEAM_INVALID_CONFIG', `State default does not match ${result.type}`)
      const issues = validateValueSchema(result.default, result.valueSchema)
      if (issues.length) throw teamError('RP_TEAM_INVALID_CONFIG', `State default at ${formatValueIssues(issues, { prefix: `${result.namespace}${result.path}` })}`)
    }
    if (definition.description !== undefined) result.description = textOrEmpty(definition.description, 'state description')
    return result
  })
  const keys = new Set()
  for (const definition of definitions) {
    const key = definitionKey(definition)
    if (keys.has(key)) throw teamError('RP_TEAM_INVALID_CONFIG', `Duplicate state definition: ${key}`)
    keys.add(key)
  }
  return { definitions }
}

function normalizeLimits(value) {
  if (!isRecord(value)) throw teamError('RP_TEAM_INVALID_CONFIG', 'execution must be an object')
  rejectUnknown(value, ['concurrency', 'maxActivations', 'maxPerAgent', 'maxDepth', 'budget'], 'Execution limits')
  const limits = { ...DEFAULT_LIMITS, ...value }
  for (const key of Object.keys(DEFAULT_LIMITS)) {
    if (!Number.isSafeInteger(limits[key]) || limits[key] < 1) throw teamError('RP_TEAM_INVALID_CONFIG', `${key} must be a positive integer`)
  }
  if (limits.concurrency > limits.maxActivations || limits.maxPerAgent > limits.maxActivations) {
    throw teamError('RP_TEAM_INVALID_CONFIG', 'Execution concurrency limits cannot exceed maxActivations')
  }
  if (value.budget !== undefined) {
    if (!isRecord(value.budget)) throw teamError('RP_TEAM_INVALID_CONFIG', 'Execution budget must be an object')
    rejectUnknown(value.budget, ['maxRequests', 'maxReportedTokens', 'maxElapsedMs'], 'Execution budget')
    limits.budget = {}
    for (const [key, number] of Object.entries(value.budget)) {
      if (!Number.isSafeInteger(number) || number < 1) throw teamError('RP_TEAM_INVALID_CONFIG', `${key} must be a positive integer`)
      limits.budget[key] = number
    }
  }
  return limits
}

function normalizeOutput(value, agents) {
  if (!isRecord(value)) throw teamError('RP_TEAM_INVALID_CONFIG', 'output must be an object')
  rejectUnknown(value, ['agentId'], 'Output')
  const agentId = identifier(value.agentId, 'output.agentId')
  const agent = agents.find(item => item.id === agentId)
  if (!agent) throw teamError('RP_TEAM_INVALID_CONFIG', `output.agentId references unknown agent ${agentId}`)
  if (!agent.outputAuthority.user) throw teamError('RP_TEAM_INVALID_CONFIG', `Output agent ${agentId} must have user output authority`)
  return { agentId }
}

function validateAgentReferences(agent, agentIds, stateDefinitions) {
  const checkAllowlist = (items, label) => {
    for (const id of items) if (id !== '*' && !agentIds.has(id)) throw teamError('RP_TEAM_INVALID_CONFIG', `${label} references unknown agent ${id}`)
  }
  checkAllowlist(agent.communication.sendTo, `${agent.name} sendTo`)
  checkAllowlist(agent.communication.receiveFrom, `${agent.name} receiveFrom`)
  checkAllowlist(agent.communication.requestTo, `${agent.name} requestTo`)
  checkAllowlist(agent.communication.requestFrom, `${agent.name} requestFrom`)
  for (const handoff of agent.communication.handoffs || []) {
    if (!agentIds.has(handoff.to)) throw teamError('RP_TEAM_INVALID_CONFIG', `Handoff ${handoff.id} references unknown agent ${handoff.to}`)
    if (handoff.to === agent.id && handoff.mode !== 'notify') throw teamError('RP_TEAM_INVALID_CONFIG', `Handoff ${handoff.id} cannot wait for the same agent`)
  }
  checkAllowlist(agent.execution.after, `${agent.name} execution.after`)
  for (const trigger of agent.triggers) {
    if (trigger.type === 'requested_by_agent') checkAllowlist(trigger.from, `${agent.name} trigger.from`)
    if (trigger.type === 'condition') validateConditionReferences(trigger.condition, stateDefinitions, agent)
    if (trigger.type === 'state_changed') validateConditionReferences({ op: 'exists', namespace: trigger.namespace, path: trigger.path }, stateDefinitions, agent)
    if (trigger.type === 'message_received') {
      checkAllowlist(trigger.from, `${agent.name} trigger.from`)
      if (!agent.context.sources.some(source => source.type === 'agent_messages')) throw teamError('RP_TEAM_INVALID_CONFIG', `${agent.name} needs visible agent messages for a message trigger`)
    }
    if (trigger.type === 'keyword' && !agent.context.sources.some(source => source.type === 'current_input' && (source.selector === undefined || source.selector === '' || source.selector === '/text'))) throw teamError('RP_TEAM_INVALID_CONFIG', `${agent.name} needs visible current input text for a keyword trigger`)
  }
  for (const source of agent.context.sources) {
    if (source.agentIds) checkAllowlist(source.agentIds, `${agent.name} context.agentIds`)
    if (source.type === 'state_snapshot' && source.namespace.startsWith('private:') && !agentIds.has(source.namespace.slice('private:'.length))) {
      throw teamError('RP_TEAM_INVALID_CONFIG', `${agent.name} state snapshot references unknown private agent`)
    }
  }
  for (const permission of agent.statePermissions) {
    if (permission.namespace.startsWith('private:') && !agentIds.has(permission.namespace.slice('private:'.length))) {
      throw teamError('RP_TEAM_INVALID_CONFIG', `${agent.name} state permission references unknown private agent`)
    }
  }
}

function validateExecutionGraph(agents) {
  const byId = new Map(agents.map(agent => [agent.id, agent]))
  const visiting = new Set()
  const visited = new Set()
  const visit = id => {
    if (visiting.has(id)) throw teamError('RP_TEAM_INVALID_CONFIG', `Agent execution dependencies contain a cycle at ${id}`)
    if (visited.has(id)) return
    visiting.add(id)
    for (const dependency of byId.get(id).execution.after) visit(dependency)
    visiting.delete(id)
    visited.add(id)
  }
  for (const agent of agents) visit(agent.id)
}

function validateConditionReferences(condition, stateDefinitions, agent) {
  if (condition.op === 'all' || condition.op === 'any') {
    condition.conditions.forEach(item => validateConditionReferences(item, stateDefinitions, agent))
  } else if (condition.op === 'not') {
    validateConditionReferences(condition.condition, stateDefinitions, agent)
  } else {
    if (!stateDefinitions.some(definition => definition.namespace === condition.namespace && pointerContains(definition.path, condition.path))) {
      throw teamError('RP_TEAM_INVALID_CONFIG', `Condition references undeclared state path ${condition.namespace}${condition.path}`)
    }
    const permission = agent.statePermissions
      .filter(item => item.namespace === condition.namespace && pointerContains(item.path, condition.path))
      .sort((left, right) => right.path.length - left.path.length)[0]
    if (permission?.access !== 'read' && permission?.access !== 'readwrite') {
      throw teamError('RP_TEAM_INVALID_CONFIG', `Condition references unreadable state path ${condition.namespace}${condition.path}`)
    }
  }
}

export function evaluateCondition(projected, condition) {
  const ast = normalizeCondition(condition)
  return evaluate(projected ?? {}, ast)
}

function evaluate(projected, condition) {
  if (condition.op === 'all') return condition.conditions.every(item => evaluate(projected, item))
  if (condition.op === 'any') return condition.conditions.some(item => evaluate(projected, item))
  if (condition.op === 'not') return !evaluate(projected, condition.condition)
  const found = lookupPointer(projected?.[condition.namespace], condition.path)
  if (condition.op === 'exists') return found.exists
  if (!found.exists) return condition.operator === 'ne'
  switch (condition.operator) {
    case 'eq': return deepEqual(found.value, condition.value)
    case 'ne': return !deepEqual(found.value, condition.value)
    case 'gt': return found.value > condition.value
    case 'gte': return found.value >= condition.value
    case 'lt': return found.value < condition.value
    case 'lte': return found.value <= condition.value
    default: return false
  }
}

/** True when any handoff lets its writer forward earlier handoff data by reference (plugin 0.7.4). */
export function usesHandoffReferences(config) {
  return (config?.agents ?? []).some(agent => (agent.communication?.handoffs ?? []).some(handoff => handoff.references === true))
}

export function usesTerminalHandoffs(config) {
  return config.agents.some(agent => agent.communication?.handoffs?.some(handoff => handoff.terminal === true))
}

export function usesParallelHandoffs(config) {
  return config.agents.some(agent => agent.communication?.handoffs?.some(handoff => handoff.parallel === true))
}

export function collaborationMinimumVersion(config, authorParameters) {
  // bracketRepair (0.9.10) sits between the extension's 0.9.11 keys (sourceInputs, split transcript texts) and its
  // older ones, which top out at 0.9.8.
  const extensionMinimum = extensionMinimumVersion(config)
  if (extensionMinimum === '0.9.11') return extensionMinimum
  if (config.agents.some(agent => agent.execution?.bracketRepair === true)) return '0.9.10'
  if (extensionMinimum) return extensionMinimum
  if (config.agents.some(agent => agent.execution?.malformedRetries > 0)) return '0.9.3'
  if (config.agents.some(agent => agent.context?.sources?.some(source => source.type === 'state_snapshot'))) return '0.9.2'
  if (config.knowledge || config.presentation || config.agents.some(agent => agent.context?.sources?.some(source => source.type === 'scoped_records') ||
    agent.execution?.provenance || usesSubmitBatch(agent.execution?.submitSchema) ||
    agent.communication?.handoffs?.some(handoff => handoff.citations || handoff.provenance || usesSubmitBatch(handoff.submitSchema)))) return '0.9.0'
  const newerMember = config.agents.some(agent => agent.execution?.submitSchema || hasHandoffPromptSections(agent.systemPrompt) ||
    agent.communication?.handoffs?.some(handoff => handoff.submitTool || handoff.verdict || handoff.redo ||
      usesExtendedValueSchema(handoff.requestSchema) || usesExtendedValueSchema(handoff.responseSchema) ||
      [handoff.requestSelectors, handoff.responseSelectors].some(selectors => selectors?.some(path => path.split('/').includes('*')))))
  const newerParameter = authorParameters?.some(parameter => usesExtendedValueSchema(parameter.valueSchema) ||
    parameter.options?.some(option => Object.values(option.structure?.prompts ?? {}).some(hasHandoffPromptSections)))
  if (usesExtensionDeclaration(config) || usesLegacyReviewTransport(config) || newerMember || newerParameter ||
    config.state?.definitions?.some(definition => usesExtendedValueSchema(definition.valueSchema))) return '0.8.0'
  if (usesParameterStructure(authorParameters)) return '0.7.19'
  const extensionPatch = legacyMinimumPluginPatch(config)
  const patch = Math.max(extensionPatch,
    config.agents.some(agent => agent.execution?.memoryAppend) ? 10 : -1,
    config.agents.some(agent => agent.communication?.handoffs?.some(handoff => handoff.autoPublish)) ? 7 : -1,
    usesParallelHandoffs(config) ? 6 : -1,
    usesTerminalHandoffs(config) ? 5 : -1,
    usesHandoffReferences(config) ? 4 : -1,
    usesParameterInsertions(authorParameters) ? 0 : -1)
  return patch < 0 ? undefined : '0.7.' + patch
}

export function exportPreset(config) {
  const normalized = normalizeTeamConfig(config)
  const minimumPluginVersion = collaborationMinimumVersion(normalized, normalized.authorParameters)
  const dependencies = {
    ...(minimumPluginVersion ? { minimumPluginVersion } : normalized.authorParameters?.length || normalized.memory?.collections?.length || normalized.execution.budget || normalized.agents.some(agent => agent.triggers.some(trigger => ['periodic', 'state_changed', 'message_received', 'keyword'].includes(trigger.type) || trigger.cooldownTurns !== undefined || trigger.id !== undefined)) ? { minimumPluginVersion: '0.4.0' } : normalized.state.definitions.some(item => item.valueSchema) || normalized.agents.some(agent => agent.communication.handoffs?.length) ? { minimumPluginVersion: '0.3.0' } : {}),
    presets: [...new Set(normalized.agents.map(agent => agent.presetId).filter(Boolean))].sort(),
    models: [...new Map(normalized.agents
      .filter(agent => agent.modelRef !== 'inherit')
      .map(agent => [`${agent.modelRef.provider}\u0000${agent.modelRef.model}`, agent.modelRef]))]
      .map(([, model]) => ({ ...model }))
      .sort((left, right) => `${left.provider}/${left.model}`.localeCompare(`${right.provider}/${right.model}`)),
    toolGroups: [...new Set(normalized.agents.flatMap(agent => [
      ...agent.capabilities.filter(capability => capability.enabled).map(capability => capability.id),
      ...agent.execution.trustedTools
    ]))].sort()
  }
  return {
    format: 'rp-team-preset-v2',
    dependencies,
    config: { ...normalized, metadata: stripSecrets(normalized.metadata),
      ...(normalized.extensions ? { extensions: portableExtensions(normalized.extensions) } : {}) }
  }
}

export function parsePreset(value) {
  let parsed = value
  if (typeof parsed === 'string') {
    try { parsed = JSON.parse(parsed) } catch (error) { throw teamError('RP_TEAM_PRESET_INVALID', `Preset JSON is invalid: ${error.message}`) }
  }
  if (!isRecord(parsed)) throw teamError('RP_TEAM_PRESET_INVALID', 'Preset must be a JSON object')
  if (parsed.format === 'rp-team-config-v1') return migrateV1ToV2(parsed.config)
  if (parsed.lead && Array.isArray(parsed.members)) return migrateV1ToV2(parsed)
  if (parsed.format === 'rp-team-preset-v2' || parsed.format === 'rp-team-config-v2') return normalizeTeamConfig(parsed.config)
  if (parsed.schemaVersion === 2) return normalizeTeamConfig(parsed)
  throw teamError('RP_TEAM_PRESET_INVALID', 'Unsupported RP Team preset format')
}

function stripSecrets(value) {
  const secretKey = /(?:api[-_]?key|secret|password|credential|authorization|private[-_]?key|access[-_]?token|refresh[-_]?token)/iu
  if (Array.isArray(value)) return value.map(stripSecrets)
  if (!isRecord(value)) return value
  return Object.fromEntries(Object.entries(value).filter(([key]) => !secretKey.test(key)).map(([key, child]) => [key, stripSecrets(child)]))
}

function normalizeAllowlist(value, label, allowStar = true) {
  if (!Array.isArray(value)) throw teamError('RP_TEAM_INVALID_CONFIG', `${label} must be an array`)
  const items = uniqueStrings(value, label)
  if (!allowStar && items.includes('*')) throw teamError('RP_TEAM_INVALID_CONFIG', `${label} cannot contain *`)
  if (items.includes('*') && items.length !== 1) throw teamError('RP_TEAM_INVALID_CONFIG', `${label} must use * alone`)
  return items
}

function uniqueStrings(value, label) {
  if (!Array.isArray(value)) throw teamError('RP_TEAM_INVALID_CONFIG', `${label} must be an array`)
  const result = value.map(item => text(item, label))
  return [...new Set(result)]
}

function normalizeNamespace(value) {
  const namespace = text(value, 'state namespace')
  if (namespace === 'shared' || namespace === 'world') return namespace
  if (namespace.startsWith('private:') && namespace.length > 'private:'.length) return namespace
  throw teamError('RP_TEAM_INVALID_CONFIG', `Unsupported state namespace: ${namespace}`)
}

function jsonPointer(value) {
  if (typeof value !== 'string' || (value !== '' && !value.startsWith('/'))) {
    throw teamError('RP_TEAM_INVALID_CONFIG', 'State path and selector must be JSON Pointers')
  }
  if (value.split('/').slice(1).some(segment => /~(?![01])/u.test(segment))) {
    throw teamError('RP_TEAM_INVALID_CONFIG', `Invalid JSON Pointer: ${value}`)
  }
  return value
}

function lookupPointer(value, pointer) {
  if (pointer === '') return { exists: value !== undefined, value }
  let current = value
  for (const raw of pointer.slice(1).split('/')) {
    const key = raw.replace(/~1/g, '/').replace(/~0/g, '~')
    if (current === null || typeof current !== 'object' || !Object.hasOwn(current, key)) return { exists: false }
    current = current[key]
  }
  return { exists: true, value: current }
}

function pointerContains(parent, child) {
  if (parent === '' || parent === child) return true
  return child.startsWith(`${parent}/`)
}

function definitionKey(definition) { return JSON.stringify([definition.namespace, definition.path]) }
function matchesType(value, type) {
  return type === 'any' || (type === 'null' ? value === null
    : type === 'array' ? Array.isArray(value)
      : type === 'object' ? isRecord(value)
        : typeof value === type)
}

function cloneJsonRecord(value, label) {
  if (!isRecord(value)) throw teamError('RP_TEAM_INVALID_CONFIG', `${label} must be an object`)
  const clone = cloneJson(value, label)
  return clone
}

function cloneJson(value, label) {
  try {
    const serialized = JSON.stringify(value)
    if (serialized === undefined) throw new Error('value is not JSON serializable')
    return JSON.parse(serialized)
  } catch (error) {
    throw teamError('RP_TEAM_INVALID_CONFIG', `${label} must contain JSON values: ${error.message}`)
  }
}

function deepEqual(left, right) {
  return stableJson(left) === stableJson(right)
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  if (isRecord(value)) return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`
  return JSON.stringify(value)
}

function identifier(value, label) {
  const result = text(value, label)
  if (result.length > 128 || /[\u0000-\u001f\u007f]/u.test(result)) throw teamError('RP_TEAM_INVALID_CONFIG', `${label} has an invalid format`)
  return result
}

function text(value, label) {
  if (typeof value !== 'string' || !value.trim()) throw teamError('RP_TEAM_INVALID_CONFIG', `${label} must not be empty`)
  return value.trim()
}

function textOrEmpty(value, label) {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') throw teamError('RP_TEAM_INVALID_CONFIG', `${label} must be text`)
  return value
}

function rejectUnknown(value, allowed, label) {
  const unknown = Object.keys(value).filter(key => !allowed.includes(key))
  if (unknown.length) throw teamError('RP_TEAM_INVALID_CONFIG', `${label} has unsupported fields: ${unknown.join(', ')}`)
}

function isRecord(value) { return value !== null && typeof value === 'object' && !Array.isArray(value) }
