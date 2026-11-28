import { extensions } from './extensions/index.mjs'
import { observeStatePath } from './execution-trace.mjs'
import { teamError } from '../shared/schema.mjs'
import { buildAgentContext } from './context-policy.mjs'

/** Register the scheduled agent's collaboration, state, draft, and publication tools. */
export function registerTeamTools({
  agentCtx, defineTool, member, run, stateStore,
  assertActiveCaller, assertInternalAuthority, requestDepth, requestExecutionId,
  record, persistRun, saveDraft, submitInternal, publish, simulation, submissionParameters, simulationSubmitParameters, scopedReview, chronicle, requestWithPublication,
  singleGroup, worldStart, worldSubmit, worldResultFields, requestWorldWithPresentation, directDraftReview, writerPresentationReview,
  offersTool = () => true, exposeSubmit
}) {
  const disposers = []
  const register = definition => offersTool(definition.name) && disposers.push(agentCtx.tools.register(defineTool({
    ...definition,
    parameters: describeJson(definition.parameters),
    async execute(args, exec) {
      assertActiveCaller(exec.agent)
      return losslessJson(await definition.execute(parseStringJson(definition.parameters, args ?? {}), exec))
    }
  })))
  const output = { schema: { type: 'object', additionalProperties: true }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }] }
  const submit = extensions.tools.submitTool({ config: run?.config, member, simulation, submissionParameters, simulationSubmitParameters, scopedReview, chronicle,
    directDraftReview, writerPresentationReview, submitInternal, requiredSummary })
  const submitDefinition = {
    name: 'rp_team_submit_internal',
    description: submit?.description ?? 'Store a structured internal result. For a terminal handoff, submit only after all other work; an accepted result ends this activation.',
    parameters: submit?.parameters ?? submissionParameters ?? { summary: { type: 'string', required: true }, data: { type: 'json' } },
    output,
    execute: submit?.execute ?? ((args, exec) => submitInternal({ ...args, summary: requiredSummary(args.summary) }, exec))
  }
  register(submitDefinition)
  // The host may submit arguments it restored from a malformed call; they take the path a model call takes.
  if (offersTool(submitDefinition.name)) exposeSubmit?.({
    parameters: describeJson(submitDefinition.parameters),
    async execute(args, exec) {
      assertActiveCaller(exec.agent)
      return losslessJson(await submitDefinition.execute(parseStringJson(submitDefinition.parameters, args ?? {}), exec))
    }
  })
  if (extensions.tools.registerTurnTools({ config: run?.config, register, output, member, simulation, scopedReview, chronicle,
    singleGroup, worldStart, worldSubmit, worldResultFields, requiredSummary })) {
    return () => { for (const dispose of disposers.reverse()) dispose?.() }
  }
  register({
    name: 'rp_team_send', description: 'Send an ACL-checked logical message to configured agents.',
    parameters: {
      to: { type: 'string', required: true }, body: { type: 'string' }, handoffId: { type: 'string' },
      summary: { type: 'string' }, data: { type: 'json' }, topic: { type: 'string' }
    }, output,
    execute: (args, exec) => {
      assertInternalAuthority()
      return run.communication.send({
        from: member.id, to: args.to, body: args.body, handoffId: args.handoffId,
        summary: args.summary, data: args.data, topic: args.topic, executionId: requestExecutionId(exec.agent)
      })
    }
  })
  register({
    name: 'rp_team_request', description: 'Request a configured agent activation through the run scheduler.',
    parameters: {
      to: { type: 'string', required: true }, body: { type: 'string' }, handoffId: { type: 'string' },
      summary: { type: 'string' }, data: { type: 'json' }, reason: { type: 'string' }, topic: { type: 'string' },
      ...(member.communication?.handoffs?.some(rule => rule.autoPublish)
        ? { publishOnPass: { type: 'boolean', description: 'Authorize exact publication of this draft on approval for an enabled review handoff.' } }
        : {}),
      ...extensions.tools.requestPresentationParameter(member, run?.config),
      ...(run?.config?.presentation?.proof === 'writer' && !extensions.runtime.legacyPresentationPolicy(run.config) && run.outputAgentId === member.id ? {
        presentation: { type: 'array', description: 'Exact quotes from this draft for visible new records.', items: {
          type: 'object', additionalProperties: false, properties: {
            event: { type: 'string', required: true },
            coverage: { type: 'string', enum: ['full', 'partial'], required: true },
            quotes: { type: 'array', items: { type: 'string' }, required: true }
          }
        } }
      } : {})
    }, output,
    execute: (args, exec) => {
      assertInternalAuthority()
      if (args.publishOnPass === true) return requestWithPublication(args, exec)
      if (requestWorldWithPresentation && extensions.handoffs.isAdjudicationHandoff(member, args.handoffId, run?.config)) return requestWorldWithPresentation(args, exec)
      return run.communication.request({
        from: member.id, to: args.to, body: args.body, handoffId: args.handoffId,
        summary: args.summary, data: args.data, topic: args.topic, depth: requestDepth(exec.agent),
        reason: args.reason, executionId: requestExecutionId(exec.agent), presentation: args.presentation
      })
    }
  })
  if (new Set(member.communication?.handoffs?.filter(rule => rule.mode === 'await' && rule.parallel && !rule.redo && !rule.group).map(rule => rule.to)).size > 1) register({
    name: 'rp_team_request_many', description: 'Start independent, parallel-enabled await handoffs to distinct agents and wait once for the ordered results.',
    parameters: { requests: { type: 'array', required: true, description: 'At least two independent requests.', items: {
      type: 'object', additionalProperties: false, properties: {
        to: { type: 'string', required: true }, handoffId: { type: 'string', required: true },
        summary: { type: 'string' }, data: { type: 'json' }, topic: { type: 'string' }, reason: { type: 'string' }
      }
    } } }, output,
    execute: (args, exec) => {
      assertInternalAuthority()
      return run.communication.requestMany({
        from: member.id, requests: args.requests, depth: requestDepth(exec.agent), executionId: requestExecutionId(exec.agent)
      })
    }
  })
  register({
    name: 'rp_team_read_messages', description: 'Read messages this agent is authorized to receive.',
    isConcurrencySafe: () => true,
    parameters: { from: { type: 'array', items: { type: 'string' } } }, output,
    execute: args => {
      const messages = run.communication.messagesFor(member.id, args.from)
      return { messages: buildAgentContext(member, {}, { messages }).sources.agent_messages ?? [] }
    }
  })
  register({
    name: 'rp_team_read_state', description: 'Read one declared state path allowed by this agent’s state permissions.',
    isConcurrencySafe: () => true,
    parameters: { namespace: { type: 'string', required: true }, path: { type: 'string', required: true } }, output,
    execute: args => {
      const result = stateStore.read({ conversationId: run.conversationId, runId: run.runId, agentId: member.id, namespace: args.namespace, path: args.path })
      record({ type: 'state.operation', agentId: member.id, data: { namespace: args.namespace, path: args.path, operation: 'read', version: result.version, after: result.value ?? null, afterMissing: result.value === undefined, valuesRecorded: true } })
      return result
    }
  })
  register({
    name: 'rp_team_state_version', description: 'Read a write-only CAS version without revealing the state value.',
    isConcurrencySafe: () => true,
    parameters: { namespace: { type: 'string', required: true }, path: { type: 'string', required: true } }, output,
    execute: args => stateStore.version({ conversationId: run.conversationId, runId: run.runId, agentId: member.id, namespace: args.namespace, path: args.path })
  })
  register({
    name: 'rp_team_write_state', description: 'Stage one declared state path for receipt-backed publication.',
    parameters: { namespace: { type: 'string', required: true }, path: { type: 'string', required: true }, value: { type: 'json', required: true }, expectedVersion: { type: 'integer', required: true } }, output,
    execute: async args => {
      if (!member.outputAuthority.state) throw teamError('RP_TEAM_OUTPUT_FORBIDDEN', `Agent ${member.id} has no state-write authority`)
      const beforeState = run.captureStateBefore?.(args.namespace, args.path, member.id)
      const before = observeStatePath(stateStore, run, args.namespace, args.path)
      const result = stateStore.write({ conversationId: run.conversationId, runId: run.runId, agentId: member.id, namespace: args.namespace, path: args.path, value: args.value, expectedVersion: args.expectedVersion })
      run.stateTransaction = stateStore.status({ conversationId: run.conversationId, runId: run.runId })
      const { version } = stateStore.version({ conversationId: run.conversationId, runId: run.runId, agentId: member.id, namespace: args.namespace, path: args.path })
      record({ type: 'state.operation', agentId: member.id, data: { namespace: args.namespace, path: args.path, operation: 'write', version, ...before, after: args.value, valuesRecorded: true } })
      if (beforeState && run.notifyStateChanged) await run.notifyStateChanged(beforeState)
      else await run.scheduler?.notify()
      persistRun()
      return result
    }
  })
  register({
    name: 'rp_team_remove_state', description: 'Stage removal of a declared object property with state authority, ACL and CAS checks. World setting deletion is unsupported.',
    parameters: { namespace: { type: 'string', required: true }, path: { type: 'string', required: true }, expectedVersion: { type: 'integer', required: true } }, output,
    execute: async args => {
      if (!member.outputAuthority.state) throw teamError('RP_TEAM_OUTPUT_FORBIDDEN', `Agent ${member.id} has no state-write authority`)
      const beforeState = run.captureStateBefore?.(args.namespace, args.path, member.id)
      const before = observeStatePath(stateStore, run, args.namespace, args.path)
      const result = stateStore.remove({ conversationId: run.conversationId, runId: run.runId, agentId: member.id, namespace: args.namespace, path: args.path, expectedVersion: args.expectedVersion })
      run.stateTransaction = stateStore.status({ conversationId: run.conversationId, runId: run.runId })
      const { version } = stateStore.version({ conversationId: run.conversationId, runId: run.runId, agentId: member.id, namespace: args.namespace, path: args.path })
      record({ type: 'state.operation', agentId: member.id, data: { namespace: args.namespace, path: args.path, operation: 'remove', version, ...before, afterMissing: true, valuesRecorded: true } })
      if (beforeState && run.notifyStateChanged) await run.notifyStateChanged(beforeState)
      else await run.scheduler?.notify()
      persistRun()
      return result
    }
  })
  register({
    name: 'rp_team_save_draft', description: 'Save a private or explicitly shared draft for configured agents.',
    parameters: { text: { type: 'string', required: true }, visibleTo: { type: 'array', items: { type: 'string' } }, draftId: { type: 'string' } }, output,
    execute: args => saveDraft(args)
  })
  if (member.id === run.outputAgentId) register({
    name: 'rp_team_publish', description: 'Stage the sole user-facing response. Supply only one of body text or bodyRef, a request-side /draft reference to an approved handoff.',
    parameters: { body: { type: 'string' }, bodyRef: { type: 'json' }, selectedDraftIds: { type: 'array', items: { type: 'string' } } }, output,
    execute: (args, exec) => publish(args, exec)
  })
  return () => { for (const dispose of disposers.reverse()) dispose?.() }
}

function losslessJson(value) { const serialized = JSON.stringify(value); return serialized === undefined ? {} : JSON.parse(serialized) }

const DATA_DESCRIPTION = 'A JSON object, not a JSON-encoded string, matching the handoff contract.'
const JSON_DESCRIPTION = 'Send objects and arrays as JSON values, not as JSON-encoded strings.'

/** Tell the model to send JSON arguments as values; the schema stays open so a string still reaches the repair below. */
function describeJson(parameters) {
  if (!parameters) return parameters
  const described = (key, spec) => spec?.type === 'json' && spec.description === undefined
    ? { ...spec, description: key === 'data' ? DATA_DESCRIPTION : JSON_DESCRIPTION } : spec
  const next = Object.fromEntries(Object.entries(parameters).map(([key, spec]) => [key, described(key, spec)]))
  const items = next.requests?.items
  if (items?.properties?.data) next.requests = { ...next.requests, items: { ...items, properties: { ...items.properties, data: described('data', items.properties.data) } } }
  return next
}

/** Some models serialize nested tool arguments; turn a JSON argument that is an object or array in string form back into that value. */
function parseStringJson(parameters, args) {
  const parsed = value => {
    if (typeof value !== 'string' || !/^\s*[[{]/u.test(value)) return value
    try {
      const result = JSON.parse(value)
      return result !== null && typeof result === 'object' ? result : value
    } catch {
      return value
    }
  }
  const next = { ...args }
  for (const [key, spec] of Object.entries(parameters ?? {})) if (spec?.type === 'json' && key in next) next[key] = parsed(next[key])
  if (parameters?.requests?.items?.properties?.data?.type === 'json' && Array.isArray(next.requests)) {
    next.requests = next.requests.map(item => item && typeof item === 'object' && 'data' in item ? { ...item, data: parsed(item.data) } : item)
  }
  return next
}

function requiredSummary(value) {
  if (typeof value !== 'string' || !value.trim()) throw teamError('RP_TEAM_INVALID_REQUEST', 'summary is required')
  return value.trim()
}
