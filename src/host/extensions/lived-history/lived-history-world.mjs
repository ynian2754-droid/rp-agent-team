import { declarationFor, memberPhase } from '../../../shared/extensions/lived-history.mjs'
import { describeStateToolAccess } from '../../state-store.mjs'

const lazySources = ['recent_history', 'full_history', 'character_card', 'worldbook']
const worldSections = /\[\[world:(focused|other)\]\]\s*([\s\S]*?)\[\[\/world\]\]/gu
const maxPreviousBeatChars = 2400

const text = { type: 'string' }
const requiredText = { ...text, required: true }
const array = items => ({ type: 'array', items })
const object = properties => ({ type: 'object', additionalProperties: false, properties })
const strings = array(text)

export function worldStartParameters({ vocab, texts } = declarationFor(), sceneCues = false) {
  const { eventSource, perception, eventWeight, shown } = vocab
  const descriptions = texts.tool
  return {
    summary: { ...requiredText, description: descriptions.worldStartSummary },
    stimuli: { ...array(object({
      content: { ...requiredText, description: descriptions.stimulusContent },
      record: { ...object({
        content: text, storyTime: requiredText, people: { ...strings, required: true },
        source: { ...text, enum: [eventSource.user] },
        perceivers: { ...array(object({ who: requiredText,
          how: { ...requiredText, enum: [perception.firsthand, perception.witnessed, perception.hearsay, perception.perceptible, perception.unknown] }, what: text })), required: true },
        weight: { ...requiredText, enum: [eventWeight.ordinary, eventWeight.important, eventWeight.turning] },
        shown: { ...requiredText, enum: [shown.presented, shown.trace, shown.unshown, shown.pending] },
        tags: strings, because: strings, changed: text
      }), required: true }
    })), required: true },
    file: object({
      player: text, present: { ...strings, required: true },
      midbeat: array(object({ content: requiredText, when: text })),
      first: { ...text, description: descriptions.fileFirst },
      ...(sceneCues ? { sceneCues: { ...array(object({ content: requiredText, perceivers: { ...strings, required: true } })),
        required: true, description: descriptions.sceneCues } } : {})
    }),
    settingsLog: object({
      expectedVersion: { type: 'integer', required: true }, value: { type: 'array', required: true }
    })
  }
}

export const focusedWorldStartParameters = worldStartParameters()
export const focusedWorldStartParametersWithSceneCues = worldStartParameters(undefined, true)

export function worldSubmitParameters({ preparedWorld, requiredDataFields = [], texts }) {
  const openRecord = { type: 'object', additionalProperties: true }
  const json = { type: 'json' }
  const requiredData = requiredDataFields.length ? ` Required data keys: ${requiredDataFields.join(', ')}.` : ''
  const attempts = requiredDataFields.includes('attempts')
    ? ' When a filing receipt supplies the attempts, keep its original {"$ref":"<receipt ref>","pointer":"/groups"}.' : ''
  return {
    summary: { ...requiredText, description: 'Short adjudication summary. Include this key on every submission.' },
    data: { ...openRecord, required: true, description: `Adjudication response object.${requiredData}${attempts}` },
    events: { ...array(object({ key: { ...text, description: 'Optional local key for $event references.' },
      record: { ...openRecord, required: true, description: 'Event record with content, storyTime, source, and the configured ledger fields.' }
    })), description: 'New events in chronological order as [{key,record}]. Put changes to the current scene, agendas, or situations in worldPatch.' },
    hidden: { ...array(object({ record: { ...openRecord, required: true,
      description: 'New hidden record with content, people, known_to, surface, ways_out, since, status, and any configured fields.' }
    })), description: 'New secrets as [{record:{...}}]. Nest all secret fields under record.' },
    state: { ...array(object({ path: requiredText, value: { ...json, required: true },
      expectedVersion: { type: 'integer', required: true }
    })), description: 'Versioned writes as [{path,value,expectedVersion}]. Use paths separate from the worldPatch changes.' },
    ...(preparedWorld ? { worldPatch: { ...object({
      now: object({ storyTime: json, place: json, present: json, doing: json }), situations: openRecord,
      clocks: json, agendas: json, ties: json, offstage_until: json
    }), description: texts.tool.worldPatch } } : {})
  }
}

/** Objective evidence for the adjudicator. Reads use the same per-path ACLs as Team tools. */
export function createLivedHistoryWorldFacts({ run, agent, stateStore }) {
  if (memberPhase(agent) !== 'world') return
  const { namespace, paths: { world, situations, settingsLog, events, hidden } } = declarationFor(run.config)
  const paths = { world, situations, settings_log: settingsLog, events, hidden }
  const readable = new Set(describeStateToolAccess(agent, run.config.state.definitions)
    .filter(item => item.namespace === namespace && item.read).map(item => item.path))
  const facts = Object.fromEntries(Object.entries(paths).filter(([, path]) => readable.has(path)).map(([key, path]) => [
    key, stateStore.read({ conversationId: run.conversationId, runId: run.runId, agentId: agent.id, namespace, path })
  ]))
  const cast = new Set(facts.world?.value?.now?.present ?? [])
  if (Array.isArray(facts.events?.value)) {
    facts.events.value = startRecords(facts.events.value, cast, 12)
  }
  if (Array.isArray(facts.hidden?.value)) {
    facts.hidden.value = startRecords(facts.hidden.value, cast, 8)
  }
  return facts
}

/** Keep current facts and the end of the latest published beat in the initial prompt. The configured
 * source projections are still available through the existing authorized context tools. */
export function focusLivedHistoryWorldContext(agentContext, requestId) {
  const { sources } = agentContext
  const originals = lazySources.filter(key => Object.hasOwn(sources, key))
  const latest = Array.isArray(sources.recent_history) && sources.recent_history.findLast(row =>
    row?.role === 'assistant' && typeof row.content === 'string' && row.content.trim())
  const persona = sources.character_card?.persona ?? sources.character_card
  const names = Object.fromEntries(['user_name', 'assistant_name'].filter(key => typeof persona?.[key] === 'string')
    .map(key => [key, persona[key]]))
  const current = Array.isArray(sources.agent_messages) && sources.agent_messages.find(row =>
    row.type === 'request' && row.requestId === requestId)
  for (const key of originals) delete sources[key]
  if (current) {
    sources.agent_messages = [select(current, ['requestId', 'from', 'handoffId', 'data'])]
    if (typeof current.data?.input === 'string' && current.data.input === sources.current_input?.text &&
      !sources.current_input.attachments?.length) delete sources.current_input
  }
  if (Object.keys(names).length) sources.world_names = names
  if (latest) sources.world_last_beat = { text: latest.content.slice(-maxPreviousBeatChars), clipped: latest.content.length > maxPreviousBeatChars }
  if (originals.length) sources.world_source_lookup = originals
  const facts = sources.world_facts
  if (Array.isArray(facts?.events?.value)) {
    facts.events.value = facts.events.value.map(row => select(row,
      ['id', 'content', 'storyTime', 'people', 'source', 'perceivers', 'weight', 'shown', 'tags', 'because', 'changed', 'confidence', 'covers', 'corrects']))
  }
  if (Array.isArray(facts?.hidden?.value)) {
    facts.hidden.value = facts.hidden.value.map(row => select(row, ['id', 'content', 'people', 'known_to', 'surface', 'ways_out', 'since', 'status', 'tags']))
  }
  agentContext.categories = Object.keys(sources)
}

export function focusedWorldPrompt(prompt, focused) {
  return prompt.replace(worldSections, (_block, section, body) => section === (focused ? 'focused' : 'other') ? body.trim() : '')
}

const select = (record, keys) => Object.fromEntries(keys.filter(key => Object.hasOwn(record, key)).map(key => [key, record[key]]))

// Preserve a recent global tail alongside cast-linked older events. Neither limits the existing lookup tools.
function startRecords(rows, cast, limit) {
  const active = rows.filter(row => row && row.active !== false)
  const latest = new Set(active.slice(-Math.ceil(limit / 2)))
  const hasPresentPerson = row => [row.people, row.known_to, row.perceivers?.map(item => item?.who)]
    .some(names => Array.isArray(names) && names.some(name => cast.has(name)))
  for (const row of active.slice().reverse()) {
    if (latest.size >= limit) break
    if (hasPresentPerson(row)) latest.add(row)
  }
  return active.filter(row => latest.has(row))
}
