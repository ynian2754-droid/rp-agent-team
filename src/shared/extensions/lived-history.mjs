import { valueSchemaAtPath } from '../value-schema.mjs'
import { legacyRoutes, legacySimulatorSlots, livedHistoryAddedKeys, livedHistoryDefaults, migrateLivedHistoryFlags } from '../migrations/lived-history-flags.mjs'

export const extensionId = 'livedHistory'

export const legacyExecutionMapping = {
  livedHistoryWorldTurn: ['adjudicator', 'turnTools'],
  livedHistorySingleGroup: ['clerk', 'singleGroup'],
  recoverSkippedDraftReview: ['writer', 'recoverDraftReview'],
  livedHistoryGroundRefs: ['simulator', 'groundRefs'],
  livedHistoryFocusedWorld: ['adjudicator', 'focused'],
  livedHistoryDirectDraftReview: ['reviewer', 'directDraftReview'],
  livedHistoryTypedSimulation: ['simulator', 'typedSimulation'],
  livedHistoryDialoguePremises: ['reviewer', 'dialoguePremises'],
  livedHistorySceneCues: ['adjudicator', 'sceneCues'],
  livedHistoryPreparedWorldClose: ['adjudicator', 'preparedWorldClose'],
  livedHistoryReviewPresentation: ['reviewer', 'reviewPresentation'],
  livedHistoryGroundChoices: ['simulator', 'groundChoices'],
  livedHistoryPassageChoices: ['reviewer', 'passageChoices'],
  livedHistoryIndependentPremises: ['reviewer', 'independentPremises'],
  livedHistoryWriterPresentation: ['writer', 'writerPresentation'],
  livedHistoryParallelDraftReview: ['writer', 'parallelDraftReview'],
  livedHistoryDraftFactLane: ['reviewer', 'draftFactLane'],
  livedHistoryDraftPresentationLane: ['reviewer', 'draftPresentationLane']
}

const flags = Object.keys(legacyExecutionMapping)
const optionFlags = Object.fromEntries(Object.entries(legacyExecutionMapping).map(([key, [, option]]) => [option, key]))

export const legacyExecutionKeys = ['livedHistoryPhase', ...flags]
export const legacyHandoffFlags = ['simulation', 'materialPack']
export const legacyHandoffKeys = [...legacyHandoffFlags, 'compactReview', 'scopedReview', 'extensionReview']

/** Legacy fallback is used by pre-migration host records and detached extension fixtures. */
export function memberOption(member, option) {
  const execution = member?.execution
  return execution?.extension?.id === extensionId ? execution.extension.options?.[option] : execution?.[optionFlags[option]]
}

export function memberPhase(member) {
  const execution = member?.execution
  const extension = execution?.extension
  if (extension?.id !== extensionId) return execution?.livedHistoryPhase
  const { role, options } = extension
  if (role === 'adjudicator' && options?.worldFacts !== false) return 'world'
  if (role === 'chronicler') return options?.chronicleProvenance ? 'chronicleProvenance' : 'chronicle'
}

/** The original standalone typed batch keeps its historical argument names. */
export function legacyProvenanceOperation(member) {
  const operation = member?.execution?.submitSchema?.properties?.data?.properties
  if (memberPhase(member) === 'chronicleProvenance' && operation?.events?.type === 'array' && operation?.state?.type === 'object') {
    return { items: operation.events.items, field: 'submitSchema.properties.data.properties.events.items' }
  }
}

export function handoffMode(handoff, flag) {
  if (handoff?.extensionRole !== 'simulate') return handoff?.[flag]
  return flag === 'simulation' ? handoff.extensionMode !== 'materialOnly' : handoff.extensionMode !== 'submitOnly'
}

export function declarationFor(config) {
  return config?.extensions?.[extensionId] ?? livedHistoryDefaults
}

export function renderExtensionText(template, values = {}) {
  return template.replace(/\{([A-Za-z][\w]*)\}/gu, (source, key) => Object.hasOwn(values, key) ? String(values[key]) : source)
}

const publishGuardLimit = 40
const publishGuardFlags = /^[iu]*$/u

/** Validates an author's publish guard: at most 40 rules of { pattern, label, flags? } whose patterns compile. */
function normalizePublishGuard(rules, field, invalid) {
  if (!Array.isArray(rules) || !rules.length || rules.length > publishGuardLimit) {
    throw invalid(`${field} must be an array of 1 to ${publishGuardLimit} rules`)
  }
  return rules.map((rule, index) => {
    const path = `${field}[${index}]`
    declaredKeys(rule, ['pattern', 'label', 'flags'], path, invalid)
    for (const key of ['pattern', 'label']) {
      if (typeof rule[key] !== 'string' || !rule[key].trim()) throw invalid(`${path}.${key} must be a nonempty string`)
    }
    if (rule.flags !== undefined && (typeof rule.flags !== 'string' || !publishGuardFlags.test(rule.flags))) {
      throw invalid(`${path}.flags may only contain i and u`)
    }
    try { new RegExp(rule.pattern, publishFlags(rule.flags)) } catch (error) { throw invalid(`${path}.pattern does not compile: ${error.message}`) }
    return { pattern: rule.pattern, label: rule.label, ...(rule.flags ? { flags: rule.flags } : {}) }
  })
}

const publishFlags = flags => [...new Set(['g', 'u', ...(flags ?? '')])].join('')

/** Passages of a body that an author's publish guard forbids, each with the rule's label and a short quote around it. */
export function publishGuardHits(config, body) {
  const rules = config?.extensions?.[extensionId]?.publishGuard
  if (!Array.isArray(rules) || typeof body !== 'string') return []
  const hits = []
  for (const rule of rules) {
    for (const match of body.matchAll(new RegExp(rule.pattern, publishFlags(rule.flags)))) {
      if (!match[0]) break
      const start = Math.max(0, match.index - 6)
      hits.push({ label: rule.label, quote: body.slice(start, match.index + match[0].length + 6).replace(/\s+/gu, ' ').trim() })
      if (hits.length >= 10) return hits
    }
  }
  return hits
}

export function extensionText(config, key, values) {
  const [group, name] = key.split('.')
  const texts = config?.extensions?.[extensionId]?.texts ?? livedHistoryDefaults.texts
  return renderExtensionText(texts[group][name], values)
}

export function legacyHandoffId(role, qualifier) {
  const names = legacyRoutes[role]
  if (role === 'simulate') return names[(qualifier ?? 1) - 1]
  if (role === 'draftReview') return names[qualifier ?? 'fact']
  return names
}

export function handoffHasRole(handoff, role, config) {
  if (!handoff) return false
  if (handoff.extensionRole !== undefined) return handoff.extensionRole === role
  if (config?.extensions?.[extensionId]) return false
  const id = handoff.handoffId ?? handoff.id
  if (role === 'simulate') return legacyRoutes.simulate.includes(id)
  if (role === 'draftReview') return Object.values(legacyRoutes.draftReview).includes(id)
  return id === legacyHandoffId(role)
}

const text = { type: 'string' }
const array = items => ({ type: 'array', items })
const strings = array(text)
const exact = (properties, required) => ({ type: 'object', properties, additionalProperties: false, ...(required ? { required } : {}) })
const submission = data => ({ type: 'object', properties: { summary: text, data }, required: ['summary', 'data'] })

export function simulationSubmitSchema(declaration) {
  return submission(exact({
    beats: array(exact({
      who: text, says: strings, does: text, withheld: text, if_then: strings,
      intent: text, options: array(exact({ option: text, why_not: text }, ['option', 'why_not'])),
      grounds: array(exact({ ref: text, note: text }, ['ref', 'note'])),
      departs: { oneOf: [text, { type: 'null' }, strings], description: declaration.texts.tool.simulationDeparts },
      self_explanation: text
    }, ['who', 'says', 'does', 'grounds'])),
    stateOps: array(exact({ person: text, area: { ...text, enum: ['selves', 'memories'] }, path: strings, value: { type: 'any' } },
      ['person', 'area', 'path', 'value']))
  }, ['beats', 'stateOps']))
}

/**
 * The chronicler's submission contract. `eventReferences` lets because and covers hold {"$event": key} for an event added
 * in the same batch, which the host resolves; `recordShown` lets an added record carry shown, which the host replaces.
 * Both accept what the prompt teaches instead of sending the whole batch back. They are off by default, so a preset that
 * embeds no contract keeps the one it was published with; a preset opts in by embedding the contract built with them.
 */
export function chronicleSubmitSchema(declaration, { eventReferences = false, recordShown = false } = {}) {
  const { vocab: { shown, eventSource, eventWeight }, texts } = declaration
  const eventRefs = eventReferences ? array({ oneOf: [text, exact({ $event: text }, ['$event'])] }) : strings
  const data = {
    state: exact({
      practices: { type: 'object', additionalProperties: true },
      readings: { type: 'object', additionalProperties: true },
      storyNotes: exact({
        threads: { type: 'array' }, clocks_near: strings, rhythm: text, bridging: text,
        audit: { type: 'array' }, style_patterns: { type: 'array' }
      })
    }),
    events: array(exact({
      op: { ...text, enum: ['add', 'shown', 'archive'] }, key: text, id: text,
      value: { ...text, enum: [shown.presented, shown.trace] },
      sourceId: { ...text, description: texts.tool.chronicleSourceId },
      quote: { ...text, description: texts.tool.chronicleQuote },
      record: exact({
        source: { ...text, enum: [eventSource.transcript, eventSource.overreach, eventSource.summary] },
        content: { ...text, description: texts.tool.chronicleContent }, storyTime: text, people: strings, tags: strings,
        perceivers: array(exact({ who: text, how: text, what: text }, ['who', 'how'])),
        weight: { ...text, enum: [eventWeight.ordinary, eventWeight.important, eventWeight.turning] }, because: eventRefs,
        changed: text, covers: eventRefs,
        ...(recordShown ? { shown: { ...text, enum: [shown.presented, shown.trace, shown.unshown, shown.pending] } } : {})
      }, ['source', 'storyTime', 'people', 'perceivers', 'weight'])
    }, ['op']))
  }
  return submission(exact(data, Object.keys(data)))
}

export function draftPresentationSchema(passages = false) {
  const evidenceField = passages ? 'passages' : 'quotes'
  return array(exact({
    event: text, coverage: { ...text, enum: ['full', 'partial'] },
    [evidenceField]: passages ? array({ type: 'integer' }) : strings
  }, ['event', 'coverage', evidenceField]))
}

export function directDraftSubmitSchema(reviewPresentation, passageChoices) {
  return {
    type: 'object',
    properties: {
      pass: { type: 'boolean' }, issues: array(exact({ kind: text, quote: text, note: text }, ['kind', 'quote', 'note'])),
      ...(reviewPresentation ? { presentation: draftPresentationSchema(passageChoices) } : {})
    },
    required: reviewPresentation ? ['pass', 'issues', 'presentation'] : ['pass', 'issues']
  }
}

export function reviewTransport(handoff) {
  return handoff?.extensionReview ?? handoff?.compactReview ?? (handoff?.verdict && handoff.extensionRole === 'draftReview' ? 'draft'
    : handoff?.verdict && handoff.extensionRole === 'simulationReview' ? 'simulation' : undefined)
}

export function scopedReviewTransport(handoff) {
  return handoff?.scopedReview === true || Boolean(handoff?.verdict && reviewTransport(handoff))
}

export function allowsSummarylessSubmit(handoff, member) {
  const properties = handoff?.submitSchema?.properties
  const flat = properties && !Object.hasOwn(properties, 'summary') && Object.hasOwn(properties, 'pass') && Object.hasOwn(properties, 'issues')
  return reviewTransport(handoff) === 'draft' && scopedReviewTransport(handoff) &&
    Boolean(flat || memberOption(member, 'directDraftReview'))
}

export function directDraftReviewFor(config, row, member) {
  return allowsSummarylessSubmit(configuredHandoff(config, row) ?? row, member) ||
    (row?.compactReview === 'draft' && Boolean(memberOption(member, 'directDraftReview')))
}

export function usesLegacyReviewTransport(config) {
  return config.agents.some(agent => agent.communication?.handoffs?.some(handoff => handoff.extensionReview))
}

function bindLegacySubmitContracts(config) {
  const declaration = declarationFor(config)
  const agents = new Map(config.agents.map(agent => [agent.id, agent]))
  for (const agent of config.agents) {
    if (memberPhase(agent) === 'chronicleProvenance') agent.execution.submitSchema ??= chronicleSubmitSchema(declaration)
    for (const handoff of agent.communication.handoffs ?? []) {
      if (handoff.submitTool !== undefined || !handoff.responseSchema) continue
      const target = agents.get(handoff.to)
      if (handoffMode(handoff, 'simulation') && memberOption(target, 'typedSimulation')) {
        handoff.submitTool = true
        handoff.submitSchema = simulationSubmitSchema(declaration)
      } else if (allowsSummarylessSubmit(handoff, target)) {
        const reviewPresentation = memberOption(target, 'reviewPresentation') && !memberOption(agent, 'writerPresentation')
        handoff.submitTool = true
        handoff.submitSchema = directDraftSubmitSchema(reviewPresentation, memberOption(target, 'passageChoices'))
      }
    }
  }
}

const originalDraftSelectors = ['/summary', '/data']
const worldSelector = '/data/world_return/'
const factDraftSelectors = ['/summary', '/data/draft', '/data/current_input',
  ...['now', 'refusal', 'established', 'perceivable', 'surface', 'open'].map(field => worldSelector + field),
  ...['slot', 'people'].map(field => worldSelector + 'attempts/*/' + field),
  ...['who', 'says', 'does', 'if_then'].map(field => worldSelector + 'attempts/*/beats/*/' + field)]
const presentationDraftSelectors = ['/summary', '/data/draft',
  ...['now', 'established', 'perceivable', 'surface', 'not_reveal'].map(field => worldSelector + field)]

function sameSelectors(left, right) {
  return left?.length === right.length && right.every((selector, index) => left[index] === selector)
}

export function migratedDraftProjection(handoff) {
  return handoff?.group && reviewTransport(handoff) === 'draft' && (sameSelectors(handoff.requestSelectors, factDraftSelectors) ||
    sameSelectors(handoff.requestSelectors, presentationDraftSelectors))
}

export function authoredReviewSelectors(handoff) {
  return migratedDraftProjection(handoff) ? originalDraftSelectors : handoff.requestSelectors
}

export function migratedDraftProjectionFor(config, row) {
  return migratedDraftProjection(configuredHandoff(config, row))
}

function bindLegacyReviewContracts(config) {
  const agents = new Map(config.agents.map(member => [member.id, member]))
  const moved = new Map()
  function migrateMemberOption(member, option) {
    if (!member?.execution?.extension?.options) return
    const options = moved.get(member) ?? new Set()
    options.add(option)
    moved.set(member, options)
  }
  for (const member of config.agents) {
    const rules = member.communication.handoffs ?? []
    if (memberOption(member, 'parallelDraftReview')) {
      const lanes = rules.filter(rule => reviewTransport(rule) === 'draft' && scopedReviewTransport(rule) &&
        rule.mode === 'await' && rule.parallel && rule.terminal && rule.references)
      const primary = lanes.find(rule => rule.autoPublish)
      const peer = lanes.find(rule => !rule.autoPublish)
      if (lanes.length === 2 && primary && peer && primary.to !== peer.to && !lanes.some(rule => rule.group)) {
        // Use an otherwise unused group ID so an older custom preset's existing groups stay independent.
        let group = 'draft-verdict'
        while (rules.some(rule => rule.group === group)) group += '-review'
        for (const [lane, selectors, option] of [[primary, factDraftSelectors, 'draftFactLane'],
          [peer, presentationDraftSelectors, 'draftPresentationLane']]) {
          lane.group = group
          const target = agents.get(lane.to)
          if (memberOption(target, option) && sameSelectors(lane.requestSelectors, originalDraftSelectors)) {
            lane.requestSelectors = [...selectors]
            migrateMemberOption(target, option)
          }
        }
        migrateMemberOption(member, 'parallelDraftReview')
      }
    }
    for (const rule of rules) {
      const kind = rule.compactReview
      if (!kind) continue
      if (rule.scopedReview) rule.verdict ??= kind === 'draft' ? { quoteFrom: '/draft' } : {}
      const role = kind === 'draft' ? 'draftReview' : 'simulationReview'
      if (!rule.verdict || rule.extensionRole !== role) rule.extensionReview = kind
      if (rule.submitSchema?.properties?.pass && rule.submitSchema?.properties?.issues) {
        migrateMemberOption(agents.get(rule.to), 'directDraftReview')
      }
      delete rule.compactReview
      delete rule.scopedReview
    }
  }
  for (const [member, options] of moved) for (const option of options) delete member.execution.extension.options[option]
}

function configuredHandoff(config, row) {
  const sender = config?.agents?.find(agent => agent.id === row?.from)
  return sender?.communication?.handoffs?.find(rule => rule.id === row.handoffId && rule.to === row.to)
}

export function requestHasRole(config, row, role) {
  return handoffHasRole(configuredHandoff(config, row) ?? row, role, config)
}

export function isDraftLane(config, row, lane) {
  const handoff = configuredHandoff(config, row) ?? row
  if (!handoffHasRole(handoff, 'draftReview', config)) return false
  if (handoff.extensionRole !== 'draftReview') return (row.handoffId ?? row.id) === legacyHandoffId('draftReview', lane)
  const target = config?.agents?.find(agent => agent.id === handoff.to)
  const presentation = handoff.group ? !handoff.autoPublish
    : target ? memberOption(target, 'draftPresentationLane') : !handoff.autoPublish
  return lane === (presentation ? 'presentation' : 'fact')
}

export function simulationSlot(member) {
  if (member?.execution?.extension?.id === extensionId) return memberOption(member, 'slot')
  return legacySimulatorSlots.indexOf(member?.id) + 1 || undefined
}

export function usesExtensionDeclaration(config) {
  return Boolean(config.extensions?.[extensionId] || config.agents.some(agent => agent.execution?.extension?.id === extensionId ||
    agent.communication?.handoffs?.some(handoff => handoff.extensionRole)))
}

const handoffRoles = {
  adjudicate: ['writer', 'adjudicator'],
  file: ['adjudicator', 'clerk'],
  simulate: ['clerk', 'simulator'],
  simulationReview: ['clerk', 'reviewer'],
  draftReview: ['writer', 'reviewer']
}
const memberRoles = new Set(Object.values(handoffRoles).flat().concat('chronicler'))
const booleanOptions = new Set(Object.keys(optionFlags).concat('worldFacts', 'legacyChronicle', 'chronicleProvenance', 'legacyWithoutAdjudication', 'lean', 'reviewAfterWorld', 'sourceInputs'))
const extensionModes = new Set(['submitOnly', 'materialOnly'])
const collectionEnums = {
  events: { perception: ['0', 'perceivers', '0', 'how'], shown: ['0', 'shown'],
    eventSource: ['0', 'source'], eventWeight: ['0', 'weight'] },
  hidden: { hiddenStatus: ['0', 'status'] }
}

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)

function declaredKeys(value, allowed, field, invalid) {
  if (!isRecord(value)) throw invalid(`${field} must be an object`)
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw invalid(`${field}.${key} is unsupported`)
  }
}

function withAddedDefaults(value, shape, added = {}) {
  if (!isRecord(value)) return value
  const filled = structuredClone(value)
  for (const [group, keys] of Object.entries(added)) {
    if (filled[group] === undefined) filled[group] = {}
    if (!isRecord(filled[group])) continue
    for (const key of keys) if (!Object.hasOwn(filled[group], key)) filled[group][key] = shape[group][key]
  }
  return filled
}

/** Older plugins reject the identity keys, so exports keep them only when an author changed them. */
function portableDeclaration(declaration) {
  if (!isRecord(declaration)) return declaration
  const copy = structuredClone(declaration)
  for (const [part, groups] of Object.entries(livedHistoryAddedKeys)) {
    for (const [group, keys] of Object.entries(groups)) {
      const values = copy[part]?.[group]
      if (!isRecord(values)) continue
      for (const key of keys) if (values[key] === livedHistoryDefaults[part][group][key]) delete values[key]
      if (!Object.keys(values).length) delete copy[part][group]
    }
  }
  return copy
}

function usesAddedDeclarationKeys(declaration) {
  const portable = portableDeclaration(declaration)
  return Object.entries(livedHistoryAddedKeys).some(([part, groups]) => Object.entries(groups).some(([group, keys]) =>
    keys.some(key => isRecord(portable?.[part]?.[group]) && Object.hasOwn(portable[part][group], key))))
}

export function portableExtensions(extensions) {
  if (!isRecord(extensions?.[extensionId])) return extensions
  return { ...extensions, [extensionId]: portableDeclaration(extensions[extensionId]) }
}

/**
 * Prompt blocks the host selects per turn or per member role (in a prompt or in an author option's text), the lean and
 * reviewAfterWorld member options, and the publish guard arrived in 0.9.8.
 */
const turnBlocks = /\[\[(?:rare:[^\]]*|clerk:(?:single|groups)|role:[^\]]*)\]\]/u
const textsSince098 = [['guidance', 'writer'], ['error', 'reviewRequired'], ['error', 'publishGuard']]
/** The sourceInputs member option and the split transcript texts arrived in 0.9.11. */
const textsSince0911 = [['chronicleError', 'transcriptSource'], ['chronicleError', 'transcriptElsewhere'], ['chronicleError', 'transcriptVerbatim']]

export function extensionMinimumVersion(config) {
  const declaration = config?.extensions?.[extensionId]
  const texts = isRecord(declaration?.texts) ? portableDeclaration(declaration).texts : undefined
  if (config?.agents?.some(agent => agent.execution?.extension?.options?.sourceInputs) ||
    textsSince0911.some(([group, key]) => isRecord(texts?.[group]) && Object.hasOwn(texts[group], key))) return '0.9.11'
  if (declaration?.publishGuard !== undefined ||
    config?.agents?.some(agent => agent.execution?.extension?.options?.lean || agent.execution?.extension?.options?.reviewAfterWorld ||
    turnBlocks.test(agent.systemPrompt ?? '')) ||
    config?.authorParameters?.some(parameter => parameter.options?.some(option => typeof option.text === 'string' && turnBlocks.test(option.text))) ||
    textsSince098.some(([group, key]) => isRecord(texts?.[group]) && Object.hasOwn(texts[group], key))) return '0.9.8'
  return usesAddedDeclarationKeys(declaration) ? '0.9.4' : undefined
}

function normalizeStringGroups(input, shape, field, invalid, added) {
  const value = withAddedDefaults(input, shape, added)
  declaredKeys(value, Object.keys(shape), field, invalid)
  for (const [group, keys] of Object.entries(shape)) {
    declaredKeys(value[group], Object.keys(keys), `${field}.${group}`, invalid)
    for (const key of Object.keys(keys)) {
      if (!Object.hasOwn(value[group], key) || typeof value[group][key] !== 'string' || !value[group][key].trim()) {
        throw invalid(`${field}.${group}.${key} must be a nonempty string`)
      }
    }
  }
  return structuredClone(value)
}

/** Upgrade legacy flags, then validate declarations against normalized state and members. */
export function normalizeTeamExtensions(config, invalid) {
  migrateLivedHistoryFlags(config, legacyExecutionMapping, invalid)
  const defaults = livedHistoryDefaults
  const field = `extensions.${extensionId}`
  if (config.extensions === undefined && !usesExtensionDeclaration(config) &&
    !config.agents.some(agent => agent.execution.extension !== undefined ||
      agent.communication.handoffs?.some(rule => rule.extensionRole !== undefined || rule.extensionMode !== undefined))) {
    bindLegacyReviewContracts(config)
    return config
  }
  declaredKeys(config.extensions, [extensionId], 'extensions', invalid)
  const declaration = config.extensions[extensionId]
  declaredKeys(declaration, ['version', 'namespace', 'paths', 'vocab', 'texts', 'publishGuard'], field, invalid)
  const publishGuard = declaration.publishGuard === undefined ? undefined : normalizePublishGuard(declaration.publishGuard, `${field}.publishGuard`, invalid)
  if (declaration.version !== defaults.version) throw invalid(`${field}.version must be ${defaults.version}`)
  const { namespace, paths } = declaration
  if (typeof namespace !== 'string' || (namespace !== 'shared' && namespace !== 'world' &&
    !config.agents.some(agent => namespace === `private:${agent.id}`))) {
    throw invalid(`${field}.namespace must be a declared state namespace`)
  }
  declaredKeys(paths, Object.keys(defaults.paths), `${field}.paths`, invalid)
  const definitions = new Map()
  for (const [key, path] of Object.entries(paths)) {
    const definition = config.state.definitions.find(candidate => candidate.namespace === namespace && candidate.path === path)
    if (!definition) throw invalid(`${field}.paths.${key} must identify declared state in ${namespace}`)
    if (Object.hasOwn(collectionEnums, key) && !config.memory?.collections?.some(collection =>
      collection.namespace === namespace && collection.path === path)) {
      throw invalid(`${field}.paths.${key} must identify a declared memory collection`)
    }
    definitions.set(key, definition)
  }
  if (paths.events !== undefined && paths.events === paths.hidden) {
    throw invalid(`${field}.paths.hidden must identify a distinct memory collection`)
  }
  const vocab = normalizeStringGroups(declaration.vocab, defaults.vocab, `${field}.vocab`, invalid, livedHistoryAddedKeys.vocab)
  const texts = normalizeStringGroups(declaration.texts, defaults.texts, `${field}.texts`, invalid, livedHistoryAddedKeys.texts)
  for (const [pathKey, groups] of Object.entries(collectionEnums)) {
    const schema = definitions.get(pathKey)?.valueSchema
    for (const [group, segments] of Object.entries(groups)) {
      const values = valueSchemaAtPath(schema, segments)?.enum
      if (!values) continue
      for (const [key, value] of Object.entries(vocab[group])) {
        if (!values.includes(value)) throw invalid(`${field}.vocab.${group}.${key} must appear in ${namespace}${paths[pathKey]} valueSchema enum`)
      }
    }
  }
  for (const [index, agent] of config.agents.entries()) {
    const member = agent.execution.extension
    if (member === undefined) continue
    const path = `agents[${index}].execution.extension`
    declaredKeys(member, ['id', 'role', 'options'], path, invalid)
    if (member.id !== extensionId) throw invalid(`${path}.id must be ${extensionId}`)
    if (!memberRoles.has(member.role)) throw invalid(`${path}.role is unsupported`)
    const options = member.options ?? {}
    declaredKeys(options, [...booleanOptions, 'slot'], `${path}.options`, invalid)
    for (const [key, value] of Object.entries(options)) {
      if (key === 'slot' ? member.role !== 'simulator' || ![1, 2].includes(value) : typeof value !== 'boolean') {
        throw invalid(`${path}.options.${key} must be ${key === 'slot' ? 'a simulator slot of 1 or 2' : 'a boolean'}`)
      }
    }
    agent.execution.extension = { id: extensionId, role: member.role, options: { ...options } }
  }

  validateTopology(config, invalid)
  config.extensions = { [extensionId]: { version: defaults.version, namespace, paths: { ...paths }, vocab, texts, ...(publishGuard ? { publishGuard } : {}) } }
  bindLegacySubmitContracts(config)
  bindLegacyReviewContracts(config)
  return config
}

function validateTopology(config, invalid) {
  const members = new Map(config.agents.map(agent => [agent.id, agent.execution.extension]))
  for (const [index, agent] of config.agents.entries()) {
    const where = `agents[${index}].communication.handoffs`
    const member = agent.execution.extension
    const counts = new Map()
    const slots = new Set()
    const lanes = new Set()
    for (const [ruleIndex, handoff] of (agent.communication.handoffs ?? []).entries()) {
      const { extensionRole: role, extensionMode: mode } = handoff
      const field = `${where}[${ruleIndex}].extensionRole`
      if (mode !== undefined && (role !== 'simulate' || !extensionModes.has(mode))) {
        throw invalid(`${where}[${ruleIndex}].extensionMode requires a supported simulation mode`)
      }
      if (role === undefined) continue
      const directions = typeof role === 'string' && Object.hasOwn(handoffRoles, role) && handoffRoles[role]
      if (!directions) throw invalid(`${field} is unsupported`)
      const target = members.get(handoff.to)
      if (member?.role !== directions[0] || target?.role !== directions[1]) {
        throw invalid(`${field} must connect ${directions[0]} to ${directions[1]}`)
      }
      if (handoff.mode !== 'await' || !handoff.terminal || !handoff.references) {
        throw invalid(`${field} requires terminal await and references`)
      }
      const count = (counts.get(role) ?? 0) + 1
      counts.set(role, count)
      if (role === 'simulate' && target.options.slot !== undefined) {
        if (slots.has(target.options.slot)) throw invalid(`${field} duplicates simulation slot ${target.options.slot}`)
        slots.add(target.options.slot)
      }
      if (role === 'draftReview') {
        const lane = (handoff.group ? !handoff.autoPublish : target.options.draftPresentationLane) ? 'presentation' : 'fact'
        if (lanes.has(lane)) throw invalid(`${field} duplicates the ${lane} review lane`)
        lanes.add(lane)
      }
      if (['adjudicate', 'file', 'simulationReview'].includes(role) && count > 1) {
        throw invalid(`${field} duplicates the ${role} role`)
      }
    }
    if (member?.role === 'writer' && !member.options.legacyWithoutAdjudication && counts.get('adjudicate') !== 1) {
      throw invalid(`${where} requires exactly one adjudicate handoff for a writer`)
    }
  }
}

export function normalizeLegacyPhase(value, invalid) {
  const phase = value.livedHistoryPhase
  if (phase !== undefined && !['world', 'chronicle', 'chronicleProvenance'].includes(phase)) {
    throw invalid('Invalid Lived History execution phase')
  }
  return phase === undefined ? {} : { livedHistoryPhase: phase }
}

export function normalizeLegacyFlags(value, invalid) {
  for (const flag of flags) {
    if (value[flag] !== undefined && typeof value[flag] !== 'boolean') {
      throw invalid(`Agent execution.${flag} must be a boolean`)
    }
  }
  return Object.fromEntries(flags.filter(flag => value[flag]).map(flag => [flag, true]))
}

export function legacyMinimumPluginPatch(config) {
  if (config.agents.some(agent => agent.communication?.handoffs?.some(handoff => handoff.scopedReview))) return 8
  if (config.agents.some(agent => agent.communication?.handoffs?.some(handoff => handoff.compactReview))) return 7
  return -1
}

export function normalizeLegacyReview(item, result, invalid) {
  if (item.extensionReview !== undefined) {
    if (item.compactReview !== undefined || item.scopedReview !== undefined || !['simulation', 'draft'].includes(item.extensionReview) ||
      item.mode !== 'await' || !item.terminal || !item.references) {
      throw invalid('Handoff extensionReview requires a supported legacy transport with terminal await and references')
    }
    result.extensionReview = item.extensionReview
  }
  if (item.compactReview !== undefined) {
    if (!['simulation', 'draft'].includes(item.compactReview) || item.mode !== 'await' || !item.terminal || !item.references) {
      throw invalid('Handoff compactReview requires simulation or draft, terminal await and references')
    }
    result.compactReview = item.compactReview
  }
  if (item.scopedReview !== undefined && (typeof item.scopedReview !== 'boolean' || (item.scopedReview && !result.compactReview))) {
    throw invalid('Handoff scopedReview requires compactReview')
  }
  if (item.scopedReview) result.scopedReview = true
}
