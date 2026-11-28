import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createRpAgentTeam } from '../../src/host/runtime.mjs'
import { runFilePath } from '../../src/host/run-persistence.mjs'
import { TEAM_DELIVERY_MODEL, TEAM_DELIVERY_PROVIDER } from '../../src/host/delivery-adapter.mjs'
import { defaultTeamConfig } from '../../src/shared/schema.mjs'

export const CONVERSATION_ID = 'native-hook-conversation'
export const ROOT_SESSION_ID = 'native-root-session'
export const INPUT_ID = 'native-input-message'

export function fixture({ receiptOutcome = 'pending', preparedTurn = 1, sessionListed = true,
  stageGate, stageError, onStageRequest, receiptGate, onReceiptQuery, executeChild,
  finishBeforeActivationReceipt = false, interruptChild, disposeChild,
  currentInput = 'Continue from the doorway.', priorAssistant = 'A quiet arrival.', persona, opening,
  defineNativeTool = definition => definition, localDeliveryLifecycle } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'rp-team-native-hooks-'))
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  const globalHooks = new Map()
  const scopes = new Map()
  const agents = new Map()
  const sessionEvents = new Map()
  const registeredAdapters = []
  const stageCalls = []
  const invokedTools = []
  const childRequests = []
  const concludedTurns = new Set()
  const childContextReads = []
  const childTasks = new Set()
  const presetBindings = new Map()
  const registeredPresetDefinitions = []
  const nativePresetRegistrations = new Map()
  const presetSelections = []
  let nextChildId = 1
  let seq = 4
  let preparedAvailable = false
  let preparedRoute
  let rootStepSelection
  let currentTurnLookups = 0
  let runtime
  let uninstallRuntimeHooks
  let disposed = false
  let rootAssistantAppended = false
  let rootAssistantSeq
  let receipt = { outcome: receiptOutcome }
  let nativeTools
  let prepared = {
    conversationId: CONVERSATION_ID, sessionId: ROOT_SESSION_ID, operationId: 'prepared-op-1',
    turn: preparedTurn, inputMessageId: INPUT_ID, inputEventSeq: 7, worldHash: 'world-hash-1',
    model: { provider: 'frozen-provider', model: 'frozen-model', reasoningEffort: 'high' }
  }
  const inputMessage = {
    id: INPUT_ID, role: 'user', content: [{ type: 'text', text: currentInput }],
    source: { kind: 'user', rpcId: 'rpc-input-1' }
  }
  sessionEvents.set(ROOT_SESSION_ID, [
    { type: 'user/message', seq: 1, data: { id: 'prior-user', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'Earlier scene.' }] } },
    { type: 'user/message', seq: 2, data: { id: 'runtime-context-history', role: 'user', source: { kind: 'runtime-context' }, content: [{ type: 'text', text: 'Injected context must not count.' }] } },
    { type: 'assistant/message', seq: 3, data: { turn: 0, message: { id: 'prior-assistant', role: 'assistant', content: [{ type: 'text', text: priorAssistant }] } } },
    { type: 'user/message', seq: 4, data: { id: 'settled-history', role: 'user', source: { kind: 'subagent-settled', senderSessionId: 'native-child-1' }, content: [{ type: 'text', text: 'Child notice must not count.' }] } }
  ])

  function onHook(bucket, name, listener, options = {}) {
    const list = bucket.get(name) ?? []
    if (options.prepend) list.unshift(listener)
    else list.push(listener)
    bucket.set(name, list)
    return () => {
      const index = list.indexOf(listener)
      if (index >= 0) list.splice(index, 1)
    }
  }

  function scopeFor(key) {
    let scope = scopes.get(key)
    if (scope) return scope
    const localTools = new Map()
    const guards = []
    const declarationFilters = []
    const systemSections = []
    const listeners = new Map()
    const baseTools = [
      { name: 'eleckoi_read_variables' },
      { name: 'eleckoi_apply_variable_patch' },
      { name: 'ordinary_extension_tool' }
    ]
    const tools = {
      register(definition) {
        localTools.set(definition.name, definition)
        return () => localTools.delete(definition.name)
      },
      schemas() {
        return [...baseTools, ...localTools.values()].filter(declaration => declarationFilters.every(accept => accept(declaration)))
      },
      restrictDeclarations(accept) {
        declarationFilters.push(accept)
        return () => { const index = declarationFilters.indexOf(accept); if (index >= 0) declarationFilters.splice(index, 1) }
      },
      guard(guard) {
        guards.push(guard)
        return () => { const index = guards.indexOf(guard); if (index >= 0) guards.splice(index, 1) }
      },
      async invoke(name, args = {}, agent, signal = new AbortController().signal) {
        const execution = { name, agent, signal, concludeTurn: () => concludedTurns.add(agent.session.id) }
        if (declarationFilters.some(accept => !accept(localTools.get(name) ?? { name }))) throw new Error(`Tool "${name}" is denied in this scope`)
        for (const guard of guards) {
          const denial = guard(execution)
          if (denial) throw new Error(denial === true ? `Tool "${name}" is not authorized` : String(denial))
        }
        invokedTools.push({ sessionId: agent?.session?.id, name })
        const tool = localTools.get(name)
        if (!tool) return { inherited: true, name }
        return await tool.execute(args, execution)
      },
      localTools, guards, declarationFilters
    }
    const ctx = {
      tools,
      systemPrompt: {
        section(section) { systemSections.push(section); return () => { const i = systemSections.indexOf(section); if (i >= 0) systemSections.splice(i, 1) } },
        getSectionOrder() { return 0 },
        async assemble(assembly, context, next = async () => assembly) {
          const listenersForEvent = listeners.get('system-prompt/assemble') ?? []
          async function invoke(index) {
            if (index >= listenersForEvent.length) return await next()
            return await listenersForEvent[index](assembly, context, () => invoke(index + 1))
          }
          return await invoke(0)
        }
      },
      on(name, listener, options) { return onHook(listeners, name, listener, options) },
      effect() {},
      async dispatch(name, event, next = async () => ({})) {
        const listenersForEvent = listeners.get(name) ?? []
        async function invoke(index) {
          if (index < 0) return await next()
          return await listenersForEvent[index](event, () => invoke(index - 1))
        }
        return await invoke(listenersForEvent.length - 1)
      },
      listeners
    }
    scope = { key, ctx, systemSections, dispose() { for (const toolsRow of [...localTools.values()]) localTools.delete(toolsRow.name); listeners.clear() } }
    scopes.set(key, scope)
    return scope
  }

  const rootAgent = makeAgent(ROOT_SESSION_ID, 'root-scope', undefined, {
    agentPreset: 'base-preset', disabledToolGroupIds: []
  })
  agents.set(ROOT_SESSION_ID, rootAgent)

  const ctx = {
    get: name => name === 'eleckoiConversationLifecycle' ? localDeliveryLifecycle : undefined,
    on(name, listener, options) { return onHook(globalHooks, name, listener, options) },
    agents: { get: id => agents.get(String(id)) },
    tools: { schemas: () => [{ name: 'eleckoi_read_variables' }, { name: 'eleckoi_apply_variable_patch' }] },
    agentPresets: {
      async list() { return [
        { id: 'base-preset', name: 'Base preset' },
        { id: 'member-preset', name: 'Member preset' },
        ...[...nativePresetRegistrations.values()].map(({ id, name }) => ({ id, name }))
      ] },
      async acquireScope(id) {
        assert.ok(['base-preset', 'member-preset'].includes(id))
        return { key: `${id}-scope`, async [Symbol.asyncDispose]() {} }
      },
      async readDocument(id) {
        assert.equal(id, 'member-preset')
        return {
          agentPreset: id, name: 'Member preset',
          content: JSON.stringify([{ id: 'compaction-basic', config: { thresholdRatio: 0.9 } }])
        }
      },
      async register(definition) {
        registeredPresetDefinitions.push(structuredClone(definition))
        if (nativePresetRegistrations.has(definition.id)) throw new Error(`Duplicate preset ${definition.id}`)
        nativePresetRegistrations.set(definition.id, structuredClone(definition))
        return async () => { nativePresetRegistrations.delete(definition.id) }
      },
      async resolve(id) {
        if (!nativePresetRegistrations.has(id) && !['base-preset', 'member-preset'].includes(id)) {
          throw new Error(`Unknown preset ${id}`)
        }
        return { id }
      },
      composedPreset(agentCtx) {
        return presetBindings.get(String(agentCtx.scope))
      },
      async select(agent, id) {
        presetBindings.set(String(agent.ctx.scope), id)
        presetSelections.push({ sessionId: agent.session.id, agentPreset: id })
        await agent.session.append('agent-preset/selected', { agentPreset: id })
      }
    },
    subagents: {
      interrupt(childId, authority) { interruptChild?.(childId, authority) },
      async startActivation(specification) {
        const { childId, parent: root } = specification
        assert.ok(childId, 'DSH requires a reserved child id before Agent creation')
        assert.equal(specification.delivery, 'caller')
        assert.equal(specification.provider, 'spawn')
        const child = makeAgent(childId, `scope-${childId}`, root.session.id, { agentPreset: 'base-preset', disabledToolGroupIds: [] })
        // DSH composes the parent Agent's current public preset onto the
        // child before emitting agent/created. The immutable creation header
        // can still contain the older preset ID.
        presetBindings.set(String(child.ctx.scope), ctx.agentPresets.composedPreset(root.ctx))
        agents.set(childId, child)
        await emitGlobal('agent/created', { agent: child })
        const task = new Promise(resolve => setImmediate(resolve)).then(async () => {
          const childScope = scopeFor(child.ctx.scope)
          await emitGlobal('agent/prepare-step', { agent: child, turn: 1, step: 1, signal: AbortSignal.timeout(2000) })
          const selection = child.model.current()
          const model = await childScope.ctx.dispatch('agent/request', { turn: 1 }, async () => ({ ...selection, temperature: 0.6 }))
          assert.equal(model.provider, selection.provider)
          assert.equal(model.model, selection.model)
          assert.equal(model.reasoningEffort, selection.reasoningEffort)
          const requestAssembly = await childScope.ctx.systemPrompt.assemble({
            tools: childScope.ctx.tools.schemas(),
            sections: [{ name: 'ui:deliverable-file-references', text: 'Link every file.' }, { name: 'harness:source', text: 'Source checkout.' },
              { name: 'app:web-surface', text: 'Web GUI.' }, { name: 'host:other', text: 'Kept.' }],
            contexts: ['working-directory:cwd', 'sandbox:policy', 'approval:policy', 'subagent:delegation', 'harness:source', 'app:web-surface']
              .map(name => ({ name, text: name }))
          }, { agent: child, scope: child.ctx.scope })
          childRequests.push({ sessionId: childId, model, tools: requestAssembly.tools, sections: requestAssembly.sections.map(section => section.name),
            contexts: requestAssembly.contexts.map(context => context.name),
            agentPreset: ctx.agentPresets.composedPreset(child.ctx) })
          let turnReason = { kind: 'completed' }
          if (executeChild) {
            // A member reads its instructions in the scoped system section and its packet in the spawn prompt.
            // Test children get both as one text, in the order the model receives them.
            const spawned = specification.prompt[0]?.text ?? ''
            const identity = /^You are configured agent .+ \(id ([^)]+)\) for run (\S+), activation (\d+)\./u.exec(spawned)
            const instructions = identity && childScope.systemSections.findLast(section => section.name === `rp-agent-team:${identity[2]}:${identity[1]}:${identity[3]}`)
            const gap = '\n\n'
            const seen = instructions ? { ...specification, prompt: [{ ...specification.prompt[0], text: spawned.replace(gap, gap + instructions.text + gap) },
              ...specification.prompt.slice(1)] } : specification
            await executeChild({ agent: child, specification: seen, tools: requestAssembly.tools, invoke: (name, args) => childScope.ctx.tools.invoke(name, args, child),
              concluded: () => concludedTurns.has(childId),
              async startStep(step) {
                await child.session.append('step/start', { turn: 1, step })
              },
              async failRequest(step, code = 'MALFORMED_RESPONSE', message, { signal = specification.signal, next = () => undefined } = {}) {
                return childScope.ctx.dispatch('agent/request-error', {
                  agent: child, turn: 1, step, provider: model.provider, failure: { code, message }, signal
                }, next)
              },
              endWithFailure(message) { turnReason = { kind: 'error', error: { message } } },
              async stopWithDraft(text, finish = 'stop') {
                await child.session.append('assistant/message', { turn: 1, message: { role: 'assistant', content: [{ type: 'text', text }] },
                  stream: [{ type: 'chunk', chunk: { type: 'finish', reason: { kind: finish } } }] })
                await childScope.ctx.dispatch('agent/turn-stopping', { agent: child, turn: 1, signal: AbortSignal.timeout(2000) })
              } })
          } else if (childId === 'native-child-1') {
            await assert.rejects(() => childScope.ctx.tools.invoke('eleckoi_apply_variable_patch', {}, child), /denied|not authorized/u)
            childContextReads.push(await childScope.ctx.tools.invoke('rp_team_read_context', { source: 'worldbook' }, child))
            childContextReads.push(await childScope.ctx.tools.invoke('rp_team_read_context', { source: 'recent_history' }, child))
            // The member's own model request passes the llm/stream hook while its activation is running.
            await dispatchLlmStream({ sessionId: childId, provider: model.provider, model: model.model,
              messages: [{ role: 'user', content: 'member request' }] }, async () => ({}))
            // DSH repeats a step whose tool arguments were malformed when the provider retryPolicy allows it.
            await emitSessionEvent(child.session, { type: 'llm/retry', seq: seq++, data: {
              retryId: 'retry-1', turn: 1, step: 1, provider: model.provider, mode: 'normal', retry: 1, maxRetries: 5, delayMs: 500,
              failure: { code: 'MALFORMED_RESPONSE', message: 'Tool call "rp_team_submit_internal": Expected a comma after an array element' }
            } })
            await childScope.ctx.tools.invoke('rp_team_submit_internal', { summary: 'Observed the doorway.' }, child)
            assert.equal(concludedTurns.has(childId), false, 'an ordinary internal result does not end a native turn')
          } else {
            await childScope.ctx.tools.invoke('rp_team_publish', { body: 'The door opened onto the rain-lit street.' }, child)
          }
          await emitSessionEvent(child.session, {
            type: 'turn/end', seq: seq++, data: { turn: 1, reason: turnReason }
          })
        })
        childTasks.add(task)
        void task.finally(() => childTasks.delete(task))
        if (finishBeforeActivationReceipt) await task
        return {
          childId, name: specification.name, result: task.then(() => ({ stopReason: 'completed' })),
          async dispose() { disposeChild?.(childId); await task }
        }
      }
    },
    sessionQuery: { async observeSession(sessionId) {
      return { events: sessionEvents.get(String(sessionId)) ?? [], [Symbol.dispose]() {} }
    } },
    sessionController: { async cancel() { return { cancelled: true } } },
    llm: {
      registerAdapter(providers, adapter) {
        registeredAdapters.push({ providers, adapter })
        return () => undefined
      },
      listProviders: () => [{ id: 'frozen-provider' }],
      listModels: () => [{ id: 'frozen-model', provider: 'frozen-provider' }],
      async resolveModelInfo(provider, model) {
        return { provider, id: model, reasoning: { efforts: [{ id: 'high' }] }, context: { contextWindow: 1000 } }
      }
    },
    eleckoiConversationsApi: {
      async list() {
        return sessionListed ? [{ id: CONVERSATION_ID, runtimeSessionId: ROOT_SESSION_ID }] : []
      },
      preparedTurn({ sessionId }) {
        return preparedRoute?.sessionId === sessionId ? structuredClone(preparedRoute) : null
      },
      async currentTurn(input = {}) {
        currentTurnLookups++
        if (!preparedAvailable) return null
        if (input.conversationId && input.conversationId !== prepared.conversationId) return null
        if (input.sessionId && input.sessionId !== prepared.sessionId) return null
        return structuredClone(prepared)
      },
      async authorState(conversationId) {
        assert.equal(conversationId, CONVERSATION_ID)
        return {
          currentVariableStateJson: '{"scene":{"mood":"quiet"}}', variableConfig: null,
          editableSettingLibrary: {
            groups: [{ id: 'group-1', name: 'Rules', metadata: { private: 'raw source detail' } }],
            entries: [{ id: 'setting-1', groupId: 'group-1', title: 'Street', content: '{{weather}}' },
              { id: 'unselected-setting', title: 'Other', content: 'raw sibling' }]
          },
          settingLibrary: { groups: [], entries: [{ id: 'setting-1', title: 'Street', content: 'Rain outside.' }] }
        }
      },
      async details(conversationId) {
        assert.equal(conversationId, CONVERSATION_ID)
        return { metadata: {
          characterId: 'synthetic-character', characterName: 'Aster',
          characterPersona: persona ?? { description: 'A careful traveler.', hiddenInstruction: 'must not leak by default' }
        }, ...(opening === undefined ? {} : { messages: [
          // The product keeps the card opening as its own message; it never becomes a native Session event.
          { id: 'opening', role: 'assistant', sequence: 0, status: 'complete', content: opening }
        ] }) }
      },
      async stageTurnState(input) {
        stageCalls.push(structuredClone(input))
        const ack = { outcome: 'pending', conversationId: input.conversationId, runId: input.runId, operationId: input.operationId }
        receipt = { ...ack }
        onStageRequest?.(structuredClone(input))
        if (stageGate) await stageGate
        if (stageError) throw stageError
        return { ...ack }
      },
      async turnCommitStatus({ conversationId, runId }) {
        onReceiptQuery?.()
        if (receiptGate) await receiptGate
        return { ...receipt, conversationId, runId, active: receipt.outcome === 'committed' }
      },
      async editCurrentState() { throw new Error('not used by this fixture') },
      async stateEditStatus() { return { outcome: 'unknown' } },
      async listStateEdits() { return { edits: [] } }
    },
    eleckoiConversationModelsApi: {
      async current(conversationId) {
        assert.equal(conversationId, CONVERSATION_ID)
        return structuredClone(prepared.model)
      }
    }
  }
  nativeTools = ctx.tools
  rootAgent.ctx.tools = nativeTools

  function makeAgent(id, scope, parentSession, header = {}) {
    if (!sessionEvents.has(id)) sessionEvents.set(id, [])
    const session = {
      id,
      header: { ...(parentSession ? { parentSession } : {}), ...header },
      snapshotEvents: () => [...(sessionEvents.get(id) ?? [])],
      async append(type, data) {
        await emitSessionEvent(session, { type, seq: seq++, data })
      }
    }
    presetBindings.set(String(scope), header.agentPreset)
    let selection = structuredClone(prepared.model)
    return {
      id, session, model: {
        current: () => selection,
        select(value) { selection = structuredClone(value) }
      }, ctx: {
        scope, effect() {}, tools: nativeTools,
        systemPrompt: { section() { return () => undefined }, getSectionOrder() { return 0 } }
      },
      cancel() {}, whenIdle: async () => undefined
    }
  }

  async function emitGlobal(name, ...args) {
    const listeners = globalHooks.get(name) ?? []
    for (const listener of listeners) await listener(...args)
  }

  async function dispatchPreStep(event, next = async () => ({ kind: 'enter', messages: event.messages })) {
    const listeners = globalHooks.get('agent/pre-step') ?? []
    async function invoke(index) {
      if (index < 0) return await next()
      return await listeners[index](event, () => invoke(index - 1))
    }
    return await invoke(listeners.length - 1)
  }

  async function dispatchLlmStream(options, next) {
    const listeners = globalHooks.get('llm/stream') ?? []
    async function invoke(index) {
      if (index < 0) return await next()
      return await listeners[index](options, () => invoke(index - 1))
    }
    return await invoke(listeners.length - 1)
  }

  async function emitSessionEvent(session, event) {
    const events = sessionEvents.get(String(session.id)) ?? []
    events.push(structuredClone(event))
    sessionEvents.set(String(session.id), events)
    for (const listener of globalHooks.get('session/event') ?? []) await listener(session, event)
  }

  function createRuntime() {
    return createRpAgentTeam(ctx, {
      defineTool: defineNativeTool,
      parseYaml: JSON.parse,
      stringifyYaml: JSON.stringify,
      allocateChildSessionId: () => `native-child-${nextChildId++}`,
      scopeOf: agentCtx => agentCtx.scope,
      createScope: (agentCtx, key) => {
        if (!agentCtx?.systemPrompt) throw new Error('cannot get property "systemPrompt" without inject')
        assert.ok(agentCtx.tools, 'an Agent child scope must inherit the native tools injection')
        return scopeFor(key)
      }
    })
  }

  runtime = createRuntime()
  uninstallRuntimeHooks = runtime.install()

  return {
    ctx, rootAgent, scopes, registeredAdapters, stageCalls, childRequests, childContextReads, invokedTools,
    registeredPresetDefinitions, presetSelections, presetBindings,
    sessionEvents,
    emitSessionEvent, dispatchPreStep, dispatchLlmStream,
    get runtime() { return runtime },
    get spawnCount() { return nextChildId - 1 },
    get currentTurnLookups() { return currentTurnLookups },
    async configure(config = defaultTeamConfig(), { enabled = true, expectedRevision = 0, parameterValues, preserveConfig = false } = {}) {
      if (!preserveConfig && config.agents?.[0] && !config.agents[0].context.sources.some(source => source.type === 'worldbook')) {
        config.agents[0].context.sources.push({ type: 'worldbook' })
      }
      return await runtime.api.saveConfig({
        conversationId: CONVERSATION_ID, expectedRevision,
        enabled, config, parameterValues
      })
    },
    async startRootTurn({ turn = prepared.turn, message = inputMessage } = {}) {
      await emitGlobal('agent/created', { agent: rootAgent })
      await emitSessionEvent(rootAgent.session, { type: 'turn/start', seq: seq++, data: { turn } })
      preparedRoute = sessionListed && message.source?.kind === 'user' ? { ...prepared, turn } : undefined
      if (sessionListed) rootAgent.model.select(prepared.model)
      const signal = AbortSignal.timeout(2000)
      await emitGlobal('agent/prepare-step', { agent: rootAgent, turn, step: 1, signal })
      rootStepSelection = rootAgent.model.current()
      const decision = await dispatchPreStep({
        agent: rootAgent, turn, step: 1, messages: [message], signal
      }, async () => ({ kind: 'enter', messages: [message] }))
      if (decision.kind === 'enter' && decision.messages.length > 0) {
        await emitSessionEvent(rootAgent.session, { type: 'step/start', seq: seq++, data: { turn, step: 1 } })
      }
      return { decision, message }
    },
    async prepareRootRequest({ turn = prepared.turn } = {}) {
      const rootScope = scopeFor(rootAgent.ctx.scope)
      const result = await rootScope.ctx.dispatch('agent/request', { turn }, async () => ({
        ...rootStepSelection, temperature: 0.8, topP: 0.7, maxTokens: 150
      }))
      assert.equal(result.provider, rootStepSelection.provider)
      assert.equal(result.model, rootStepSelection.model)
      assert.equal(result.reasoningEffort, rootStepSelection.reasoningEffort)
      return result
    },
    async runLocalDelivery({ messages = [{ role: 'user', id: INPUT_ID, content: 'Actual current input.' }], route, turn = prepared.turn } = {}) {
      route ??= await this.prepareRootRequest({ turn })
      if (route.provider !== TEAM_DELIVERY_PROVIDER || route.model !== TEAM_DELIVERY_MODEL) {
        return { body: '', route }
      }
      await emitSessionEvent(rootAgent.session, {
        type: 'system/message', seq: seq++, data: { turn, step: 1, message: { role: 'system', content: 'Committed system prompt.' } }
      })
      await emitSessionEvent(rootAgent.session, {
        type: 'user/message', seq: prepared.inputEventSeq, data: inputMessage
      })
      preparedAvailable = true
      await emitSessionEvent(rootAgent.session, {
        type: 'request/header', seq: seq++, data: { header: { config: { provider: route.provider, model: route.model } } }
      })
      const options = {
        sessionId: rootAgent.session.id, provider: route.provider, model: route.model,
        requestId: 'native-local-request', messages, signal: new AbortController().signal
      }
      const source = registeredAdapters.at(-1).adapter.stream(options)
      let body = ''
      for await (const chunk of source) if (chunk.type === 'text-delta') body += chunk.text
      await Promise.all([...childTasks])
      return { body, route }
    },
    async appendRootAssistant(body = 'The door opened onto the rain-lit street.') {
      if (rootAssistantAppended) return rootAssistantSeq
      rootAssistantSeq = seq++
      await emitSessionEvent(rootAgent.session, {
        type: 'assistant/message', seq: rootAssistantSeq, data: {
          turn: prepared.turn,
          message: { id: 'native-assistant-message', role: 'assistant', content: [{ type: 'text', text: body }] }
        }
      })
      rootAssistantAppended = true
      return rootAssistantSeq
    },
    async commitRootTurn(body = 'The door opened onto the rain-lit street.', reason = { kind: 'completed' }) {
      const assistantSeq = await this.appendRootAssistant(body)
      receipt = {
        outcome: 'committed', conversationId: CONVERSATION_ID, runId: stageCalls.at(-1)?.runId,
        operationId: prepared.operationId, sessionId: ROOT_SESSION_ID, turn: prepared.turn,
        inputMessageId: INPUT_ID, assistantMessageId: 'native-assistant-message', assistantSeq,
        baseHash: 'world-hash-1', active: true
      }
      await emitSessionEvent(rootAgent.session, {
        type: 'turn/end', seq: seq++, data: { turn: prepared.turn, reason }
      })
      for (let attempt = 0; attempt < 30; attempt++) {
        const status = await runtime.api.getStatus({ conversationId: CONVERSATION_ID })
        if (status.run?.phase === 'complete') return status
        await new Promise(resolve => setTimeout(resolve, 5))
      }
      return await runtime.api.getStatus({ conversationId: CONVERSATION_ID })
    },
    setReceipt(value) { receipt = { ...value } },
    setPreparedTurn(turn) {
      prepared = { ...prepared, turn, inputEventSeq: seq + 1, operationId: `prepared-op-${turn}` }
    },
    dropPersistedTopLevelStageFlag(runId) {
      const traceRoot = join(dirname(runtime.authoring.store.path), 'traces')
      const path = runFilePath(traceRoot, CONVERSATION_ID, runId)
      const row = JSON.parse(readFileSync(path, 'utf8'))
      delete row.productCommitStaged
      writeFileSync(path, `${JSON.stringify(row, null, 2)}\n`, 'utf8')
    },
    async restart() {
      runtime = createRuntime()
      await runtime.ready
      uninstallRuntimeHooks = runtime.install()
      return runtime
    },
    async crashRestart() {
      const abandonedRuntime = runtime
      uninstallRuntimeHooks?.()
      runtime = createRuntime()
      await runtime.ready
      uninstallRuntimeHooks = runtime.install()
      return abandonedRuntime
    },
    async dispose({ removeHome = true } = {}) {
      if (disposed && removeHome) return
      disposed = true
      await runtime.dispose()
      if (removeHome) {
        rmSync(home, { recursive: true, force: true })
        if (previousHome === undefined) delete process.env.DSH_HOME
        else process.env.DSH_HOME = previousHome
      }
    }
  }
}
