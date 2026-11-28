import assert from 'node:assert/strict'
import test from 'node:test'
import { defaultTeamConfig } from '../src/shared/schema.mjs'
import { exportComponent, prepareComponentImport } from '../src/shared/components.mjs'
import { resolveAuthorParameters } from '../src/shared/author-parameters.mjs'

test('component export/import remaps author agent/state references, memory ports, and parameter tokens', () => {
  const source = defaultTeamConfig()
  source.agents[0].systemPrompt = 'Speak {{param:tone}}.'
  source.state.definitions = [{ namespace: 'shared', path: '/memory', type: 'array', default: [] }]
  source.memory = { collections: [{ id: 'diary', name: 'Diary', namespace: 'shared', path: '/memory' }] }
  source.authorParameters = [
    { id: 'tone', name: 'Tone', type: 'text', default: 'calm', bindings: [
      { target: { kind: 'agent', agentId: 'agent-1', path: '/systemPrompt' }, mode: 'text' }
    ] },
    { id: 'reviewer', name: 'Reviewer', type: 'agent', default: 'agent-2', bindings: [] },
    { id: 'memoryPath', name: 'Memory path', type: 'state', default: { namespace: 'shared', path: '/memory' }, bindings: [
      { target: { kind: 'state_default', namespace: 'shared', path: '/memory' }, mode: 'set' }
    ] }
  ]
  const component = exportComponent(source, ['agent-1'], 'Parameterized observer')
  const agentPort = component.ports.find(port => port.kind === 'agent')
  const statePort = component.ports.find(port => port.kind === 'state')
  assert.ok(agentPort)
  assert.ok(statePort)
  assert.equal(component.dependencies.minimumPluginVersion, '0.4.0')
  assert.ok(component.agents[0].systemPrompt.includes('{{param:component-parameter-1}}'))
  assert.equal(component.authorParameters[0].id, 'component-parameter-1')
  assert.equal(component.authorParameters[1].default, `@rp-team-agent-port:${agentPort.id}`)
  assert.equal(component.authorParameters[2].default.namespace, `@rp-team-state-port:${statePort.id}`)
  assert.equal(component.memory.collections[0].namespace, `@rp-team-state-port:${statePort.id}`)

  const imported = prepareComponentImport({
    config: defaultTeamConfig(), component, importId: 'parameterized-observer',
    bindings: { agents: { [agentPort.id]: 'agent-2' }, states: { [statePort.id]: { namespace: 'shared', path: '/imported-memory' } } }
  })
  assert.ok(imported.config)
  const newAgentId = imported.agentIdMap['component-agent-1']
  const tone = imported.config.authorParameters.find(parameter => parameter.name === 'Tone')
  const reviewer = imported.config.authorParameters.find(parameter => parameter.name === 'Reviewer')
  const memoryPath = imported.config.authorParameters.find(parameter => parameter.name === 'Memory path')
  assert.notEqual(tone.id, component.authorParameters[0].id)
  assert.equal(imported.config.agents.at(-1).systemPrompt, `Speak {{param:${tone.id}}}.`)
  assert.equal(tone.bindings[0].target.agentId, newAgentId)
  assert.equal(reviewer.default, 'agent-2')
  assert.deepEqual(memoryPath.default, { namespace: 'shared', path: '/imported-memory' })
  assert.deepEqual(memoryPath.bindings[0].target, { kind: 'state_default', namespace: 'shared', path: '/imported-memory' })
  assert.equal(imported.config.memory.collections[0].path, '/imported-memory')
  assert.ok(imported.config.state.definitions.some(definition => definition.namespace === 'shared' && definition.path === '/imported-memory'))
})

test('component import remaps state snapshot paths along with their read permissions', () => {
  const source = defaultTeamConfig()
  const agent = source.agents[0]
  const privateNamespace = `private:${agent.id}`
  source.state.definitions = [{ namespace: 'shared', path: '/board', type: 'object', default: { note: 'Shared' } },
    { namespace: privateNamespace, path: '/own', type: 'object', default: { note: 'Private' } }]
  agent.statePermissions = [{ namespace: 'shared', path: '/board', access: 'read' },
    { namespace: privateNamespace, path: '/own', access: 'read' }]
  agent.context.sources = [{ type: 'state_snapshot', namespace: 'shared', path: '/board/note' },
    { type: 'state_snapshot', namespace: privateNamespace, path: '/own/note' }]
  const component = exportComponent(source, [agent.id], 'Reader')
  assert.equal(component.dependencies.minimumPluginVersion, '0.9.2')
  const port = component.ports.find(item => item.kind === 'state')
  const peerPort = component.ports.find(item => item.kind === 'agent')
  const imported = prepareComponentImport({ config: defaultTeamConfig(), component, importId: 'reader',
    bindings: { agents: { [peerPort.id]: 'agent-2' }, states: { [port.id]: { namespace: 'shared', path: '/imported' } } } })
  const added = imported.config.agents.at(-1)
  assert.deepEqual(added.context.sources, [{ type: 'state_snapshot', namespace: 'shared', path: '/imported/note' },
    { type: 'state_snapshot', namespace: `private:${added.id}`, path: '/own/note' }])
  assert.ok(added.statePermissions.some(rule => rule.namespace === 'shared' && rule.path === '/imported' && rule.access === 'read'))
})

test('unbound component references stay unresolved and block a draft', () => {
  const source = defaultTeamConfig()
  source.state.definitions = [{ namespace: 'shared', path: '/memory', type: 'array', default: [] }]
  source.memory = { collections: [{ id: 'diary', name: 'Diary', namespace: 'shared', path: '/memory' }] }
  source.authorParameters = [{ id: 'reviewer', name: 'Reviewer', type: 'agent', default: 'agent-2', bindings: [] }]
  const component = exportComponent(source, ['agent-1'], 'Observer')
  const imported = prepareComponentImport({ config: defaultTeamConfig(), component, importId: 'unbound-observer' })
  assert.equal(imported.config, undefined)
  assert.ok(imported.issues.some(issue => issue.code === 'author-parameter-agent-unresolved' && issue.severity === 'error'))
  assert.ok(imported.issues.some(issue => issue.code === 'unbound-port' && issue.kind === 'state'))
})

test('components without 0.4 features keep the older minimum plugin dependency', () => {
  const component = exportComponent(defaultTeamConfig(), ['agent-1'], 'Plain observer')
  assert.equal(component.dependencies.minimumPluginVersion, '0.3.0')
  assert.equal(Object.hasOwn(component, 'authorParameters'), false)
  assert.equal(Object.hasOwn(component, 'memory'), false)
})

test('components remap option exclusions, prompt owners and tokens before applying the selected structure', () => {
  const source = defaultTeamConfig()
  source.output.agentId = 'agent-1'
  source.agents[0].outputAuthority.user = true
  source.agents[0].systemPrompt = 'Default {{param:tone}}.'
  source.authorParameters = [
    { id: 'tone', name: 'Tone', type: 'text', default: 'calm', bindings: [
      { target: { kind: 'agent', agentId: 'agent-1', path: '/systemPrompt' }, mode: 'text' }
    ] },
    { id: 'mode', name: 'Mode', type: 'choice', default: 'base', bindings: [], options: [
      { label: 'Base', value: 'base' },
      { label: 'Compact', value: 'compact', structure: {
        excludeAgents: ['agent-2'], prompts: { 'agent-1': 'Compact {{param:tone}}.' }
      } }
    ] }
  ]
  const component = exportComponent(source, ['agent-1', 'agent-2'], 'Modes')
  assert.equal(component.dependencies.minimumPluginVersion, '0.7.19')
  const imported = prepareComponentImport({ config: defaultTeamConfig(), component, importId: 'modes', bindings: { publisher: null } })
  assert.ok(imported.config, JSON.stringify(imported.issues))
  const mode = imported.config.authorParameters.find(parameter => parameter.name === 'Mode')
  const resolved = resolveAuthorParameters(imported.config, { [mode.id]: 'compact' }).config
  const [lead, inactive] = ['component-agent-1', 'component-agent-2'].map(ref => imported.agentIdMap[ref])
  assert.equal(resolved.agents.find(agent => agent.id === lead).systemPrompt, 'Compact calm.')
  assert.equal(resolved.agents.some(agent => agent.id === inactive), false)
})
