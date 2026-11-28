import { statePath } from './state-editor-model.js'
import { resolveAuthorParameters } from '../shared/author-parameters.mjs'
import { renderHandoffPrompt } from '../shared/handoff-prompt.mjs'

export const pointerLabel = path => path === '' ? '/' : path.slice(1).split('/').map(part => part.replace(/~1/g, '/').replace(/~0/g, '~')).join(' › ')
export const stateKey = value => `${value.namespace}\u0000${value.path}`
export const stableContent = value => JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item)

export function removedChildKey(key, parent, index, prefix = '') {
  if (!key.startsWith(`${parent}/${prefix}`)) return key
  const rest = key.slice(`${parent}/${prefix}`.length), match = /^(\d+)(\/.*)?$/.exec(rest)
  if (!match) return key
  const child = Number(match[1])
  return child === index ? null : child > index ? `${parent}/${prefix}${child - 1}${match[2] || ''}` : key
}

export function stateChoices(definitions) {
  const choices = []
  const add = (definition, schema, parts) => {
    const path = statePath(parts)
    choices.push({ namespace: definition.namespace, path, type: schema?.type || definition.type, label: `${definition.namespace} · ${pointerLabel(path)}` })
    for (const [name, child] of Object.entries(schema?.properties || {})) add(definition, child, [...parts, name])
  }
  for (const definition of definitions) add(definition, definition.valueSchema, definition.path === '' ? [] : definition.path.slice(1).split('/').map(part => part.replace(/~1/g, '/').replace(/~0/g, '~')))
  return choices.filter((choice, index) => choices.findIndex(other => stateKey(other) === stateKey(choice)) === index)
}

export function conditionNode(kind, base) {
  if (kind === 'all' || kind === 'any') return { op: kind, conditions: base.conditions || [base] }
  if (kind === 'not') return base.op === 'not' ? base : { op: kind, condition: base }
  if (base.op === 'all' || base.op === 'any') return conditionNode('leaf', base.conditions[0])
  if (base.op === 'not') return conditionNode('leaf', base.condition)
  return base
}

export function conditionBufferKey(key, parent, value, kind) {
  if (key !== parent && !key.startsWith(`${parent}/`)) return key
  let oldPrefix = parent, nextPrefix = parent
  if (kind === 'leaf') {
    while (value.op === 'all' || value.op === 'any' || value.op === 'not') {
      const group = value.op !== 'not'
      oldPrefix += group ? '/0' : '/not'
      value = group ? value.conditions[0] : value.condition
    }
  } else if ((kind === 'all' || kind === 'any') && !['all', 'any'].includes(value.op)) nextPrefix += '/0'
  else if (kind === 'not' && value.op !== 'not') nextPrefix += '/not'
  return key === oldPrefix || key.startsWith(`${oldPrefix}/`) ? `${nextPrefix}${key.slice(oldPrefix.length)}` : null
}

export function comparePresets(before, after) {
  const changes = []
  const left = new Map((before?.agents || []).map(agent => [agent.id, agent]))
  for (const agent of after.agents) {
    const old = left.get(agent.id)
    if (!old) changes.push({ name: agent.name, field: 'added' })
    else for (const field of ['name', 'systemPrompt', 'modelRef', 'triggers', 'context', 'communication', 'statePermissions', 'execution', 'outputAuthority']) {
      if (stableContent(old[field]) !== stableContent(agent[field])) changes.push({ name: agent.name, field, before: old[field], after: agent[field] })
    }
    left.delete(agent.id)
  }
  for (const old of left.values()) changes.push({ name: old.name, field: 'removed' })
  for (const field of ['state', 'execution', 'output', 'metadata']) if (stableContent(before?.[field]) !== stableContent(after[field])) changes.push({ name: '', field, before: before?.[field], after: after[field] })
  return changes
}

export function effectivePromptPreviews(template, parameterValues) {
  const { config } = resolveAuthorParameters(template, parameterValues)
  const prompts = new Map(config.agents.map(agent => [agent.id, [
    { handoffId: null, text: renderHandoffPrompt(agent.systemPrompt) }
  ]]))
  const agents = new Map(config.agents.map(agent => [agent.id, agent]))
  for (const sender of config.agents) {
    for (const handoff of sender.communication.handoffs ?? []) {
      if (handoff.mode === 'notify') continue
      prompts.get(handoff.to).push({
        from: sender.id, fromName: sender.name, handoffId: handoff.id,
        text: renderHandoffPrompt(agents.get(handoff.to).systemPrompt, handoff.id)
      })
    }
  }
  return prompts
}

export function previewHandoffChoices(template, parameterValues) {
  const { config } = resolveAuthorParameters(template, parameterValues)
  const members = new Map(config.agents.map(agent => [agent.id, agent]))
  return config.agents.flatMap(sender => (sender.communication.handoffs ?? [])
    .filter(handoff => handoff.mode !== 'notify' && members.has(handoff.to))
    .map(handoff => ({
      key: JSON.stringify([sender.id, handoff.to, handoff.id]),
      from: sender.id, fromName: sender.name, to: handoff.to, toName: members.get(handoff.to).name,
      handoffId: handoff.id
    })))
}

export function previewHandoffSample(choice, { data, summary }) {
  if (!choice) return undefined
  return {
    from: choice.from, to: choice.to, handoffId: choice.handoffId,
    ...(summary ? { summary } : {}),
    ...(data.trim() ? { data: JSON.parse(data) } : {})
  }
}

export function previewMemberMaterials(member) {
  const { scoped_records: scopedRecords, citation_catalog: citationCatalog, ...context } = member.context ?? {}
  const reasons = [], missingSelections = []
  for (const missing of member.missingSelections ?? []) {
    const destination = ['scoped_records', 'citation_catalog'].includes(missing.type) ? reasons : missingSelections
    destination.push(missing)
  }
  return { scopedRecords, citationCatalog, reasons, context, missingSelections }
}

export function previewIsStale(preview, draft, sourceVersion, inputText, manualAgentIds, parameterValues, incomingDraft) {
  return Boolean(preview && (preview.draftContent !== stableContent(draft) || (sourceVersion && preview.sourceVersion !== sourceVersion)
    || (inputText !== undefined && preview.inputText !== inputText) || (manualAgentIds !== undefined && stableContent(preview.manualAgentIds) !== stableContent(manualAgentIds))
    || (parameterValues !== undefined && preview.parameterContent !== stableContent(parameterValues))
    // The raw JSON keeps actor key order, which determines the displayed citation numbers.
    || (incomingDraft !== undefined && preview.incomingContent !== stableContent(incomingDraft))))
}

export function stateEditRequest(snapshot, values) {
  return { conversationId: snapshot.conversationId, operationId: globalThis.crypto.randomUUID(), expectedRevision: snapshot.revision,
    expectedWorldHash: snapshot.worldHash, anchor: snapshot.anchor, operations: values }
}
